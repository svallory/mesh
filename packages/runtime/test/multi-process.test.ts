// Delivery from several processes, the parts that need no database: MESH_HANDLER_LOST, the several-processes wording of
// MESH_DELIVERER_TAKEN, testBus ending a handler another process holds for the round without reporting it, and the
// choice of the claim strategy by the bus's manifest over a fake data layer, the argument checks of adopt and keep, and
// the calls that lock mesh_outbox_state outside the delivery loop (open, forget, adopt, keep) repeated past a
// serialization failure or a deadlock.
import { describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  DatabaseBusyError, DelivererTakenError, FrameworkError, HandlerLostError, MeshError, adoptByName, adoptHandler, bindDomain, forgetByName, forgetHandler, forgetSubscription, keepByValue, subscribe, type BusCapability, type BusCore, type ClaimHolder, type DataLayer,
} from "@meshfw/runtime";
import { testBus } from "@meshfw/runtime/testing";

describe("HandlerLostError", () => {
  test("carries the handler, the reason and the row's position, is not retryable, and its message is the detail", () => {
    const taken = new HandlerLostError("notify", "taken", 812, "the handler \"notify\" was taken over");
    expect(taken).toBeInstanceOf(MeshError);
    expect([taken.code, taken.handler, taken.reason, taken.position, taken.retryable, taken.message, taken.name])
      .toEqual(["MESH_HANDLER_LOST", "notify", "taken", 812, false, "the handler \"notify\" was taken over", "HandlerLostError"]);
    const cause = new Error("x");
    const pending = new HandlerLostError("notify", "pending", 3, "pending", { cause });
    expect([pending.reason, pending.cause]).toEqual(["pending", cause]);
  });
});

describe("MESH_DELIVERER_TAKEN for the nil claim", () => {
  const holder = (changes: Partial<ClaimHolder>): ClaimHolder => ({
    database: "app.db", pid: 77, host: "api-3", startedAt: new Date(Date.UTC(2026, 0, 1, 12, 4, 18)), renewedAgoMs: 2000,
    lapsesAt: new Date(Date.UTC(2026, 0, 1, 12, 4, 31)), thisProcess: false, multiProcess: false, ...changes,
  });

  test("a claim of several processes says so, and its fix names the bus to configure", () => {
    const error = new DelivererTakenError(holder({ pid: null, host: null, startedAt: null, multiProcess: true }));
    expect(error.message).toBe("Another process delivers this database's events: app.db is delivered from several processes (multi-process; renewed 2 s ago). One process delivers per database unless the bus declares multi-process.\n"
      + "  fix: Configure the same bus as those processes, such as localBus({ processes: \"many\" }), or stop them first.");
    expect(error.holder.multiProcess).toBe(true);
    expect(error.retryable).toBe(true);
  });

  test("a single process's claim keeps its wording, and so does one of this process", () => {
    expect(new DelivererTakenError(holder({})).message).toStartWith("Another process delivers this database's events: app.db is claimed by pid 77 on host api-3 (started 12:04:18, renewed 2 s ago). One process delivers per database.\n  fix: Stop that process first");
    expect(new DelivererTakenError(holder({ thisProcess: true })).message).toStartWith("Another binding or round of this process delivers");
  });
});

describe("testBus and a handler this process no longer holds", () => {
  test("MESH_HANDLER_LOST from position or retry ends that handler for the round, unreported; the others and the deletion pass go on", async () => {
    const fed: string[] = [];
    let passes = 0;
    const lost = (name: string) => new HandlerLostError(name, "taken", 0, `${name} was taken over`);
    const core = {
      handlers: [{ name: "a" }, { name: "b" }, { name: "c" }],
      position: async (handler: { name: string }) => { if (handler.name === "a") throw lost("a"); return 0; },
      rows: async (after: number) => ({ rows: after === 0 ? [{ position: 1, name: "x.E" }] : [], deletedThrough: 0, highest: 1, settled: 1 }),
      lists: () => true,
      retry: async (handler: { name: string }) => { fed.push(handler.name); if (handler.name === "b") throw lost("b"); return null; },
      subscriptions: () => [],
      deletionPass: async () => { passes++; },
      onClaimLost: () => () => undefined,
      onPublished: () => () => undefined,
    } as unknown as BusCore;
    const errors: unknown[] = [];
    const instance = testBus({ onError: (error) => { errors.push(error); } }).create(core, { keep: "until-delivered" });
    await instance.deliver();
    expect(fed).toEqual(["b", "c"]);
    expect(passes).toBe(1);
    expect(errors).toEqual([]);
  });

  test("testBus declares multi-process when its capabilities list it, and not by default", () => {
    expect(testBus().manifest.capabilities).toEqual(["ordered-delivery", "replay", "subscribe"]);
    expect(testBus({ capabilities: ["ordered-delivery", "multi-process"] }).manifest.capabilities).toEqual(["ordered-delivery", "multi-process"]);
  });
});

describe("the strategy follows the bus's manifest (rule M1), and multi mode needs the multi-process operations (rule M4)", () => {
  /** A layer whose transactions have the single-mode delivery operations only, each recording its call. */
  function layerWithout(missing: readonly string[] = []) {
    const calls: string[] = [];
    const state = { deletedThrough: 0, highest: 0, generation: 0, claim: null, now: new Date() };
    const tx: Record<string, unknown> = {};
    for (const name of ["readDeliveryState", "writeClaim", "renewClaim", "releaseClaim", "readHandlerProgress", "writeHandlerProgress", "deleteHandlerProgress",
      "readSubscriptionProgress", "writeSubscriptionProgress", "deleteSubscriptionProgress", "firstOutboxRow",
      "lockDeliveryState", "readDeliveryStateUnlocked", "writeKeep", "lockHandlerProgress", "readHandlerLeases", "writeHandlerLease", "moveHandler", "moveSubscription",
      "readProcesses", "writeProcess", "renewProcess", "deleteProcess", "readSubscriptionOwners", "writeSubscriptionOwner"]) {
      if (missing.includes(name)) continue;
      tx[name] = async () => {
        calls.push(name);
        if (name === "readDeliveryState" || name === "readDeliveryStateUnlocked" || name === "lockDeliveryState") return { ...state, keep: null };
        if (name.startsWith("read")) return [];
        return true;
      };
    }
    const layer = {
      database: `fake #${Math.random()}`,
      transaction: async <T>(run: (ops: never) => Promise<T>) => run(tx as never),
      refuseIfFailed: () => false,
      close: async () => {},
    } as unknown as DataLayer;
    return { layer, calls };
  }
  const bind = (layer: DataLayer, capabilities: readonly BusCapability[]) =>
    bindDomain({}, layer, { events: { bus: testBus({ capabilities }), load: async () => ({}) } }, new AsyncLocalStorage() as never);

  test("a bus without multi-process delivers in single mode: no multi-process operation is called", async () => {
    const { layer, calls } = layerWithout();
    // the fake keeps no state, so the round loses its claim at the deletion pass; only the calls matter here
    await bind(layer, ["ordered-delivery"]).deliver().catch(() => undefined);
    expect(calls).toContain("readDeliveryState");
    expect(calls.filter((name) => ["lockDeliveryState", "writeProcess", "readProcesses", "lockHandlerProgress"].includes(name))).toEqual([]);
  });

  test("a bus with multi-process locks mesh_outbox_state, writes the nil claim and its process row", async () => {
    const { layer, calls } = layerWithout();
    await bind(layer, ["ordered-delivery", "multi-process"]).deliver().catch(() => undefined);
    expect(calls.slice(0, 4)).toEqual(["lockDeliveryState", "writeClaim", "readProcesses", "writeProcess"]);
  });

  test("a multi-mode start on a data layer that lacks one of them is a FrameworkError naming it, before anything is written", async () => {
    for (const missing of ["lockDeliveryState", "writeProcess", "writeSubscriptionOwner"]) {
      const { layer, calls } = layerWithout([missing]);
      const error = await bind(layer, ["ordered-delivery", "multi-process"]).deliver().then(() => undefined, (thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(FrameworkError);
      expect((error as Error).message).toBe(`The data layer's transactions have no ${missing}: delivering events from several processes needs a data adapter with the multi-process delivery operations (MultiProcessOperations in @meshfw/runtime)`);
      expect(calls).toEqual([]);
    }
    // a layer without the single-mode ones gets their own message first
    const { layer } = layerWithout(["readDeliveryState"]);
    const error = await bind(layer, ["ordered-delivery", "multi-process"]).deliver().then(() => undefined, (thrown: unknown) => thrown);
    expect((error as Error).message).toStartWith("The data layer's transactions have no readDeliveryState: delivering events needs a data adapter with the delivery operations");
  });
});

describe("adoptByName, adoptHandler and keepByValue: arguments and mode (rules R5, K4, M6)", () => {
  /** A layer whose every operation reads nothing; only the refusals before or at the first read matter here. */
  const empty = (calls: string[] = []) => ({
    database: `fake #${Math.random()}`,
    transaction: async <T>(run: (ops: never) => Promise<T>) => run(new Proxy({}, {
      get: (_target, name) => async () => { calls.push(String(name)); return String(name).endsWith("DeliveryState") ? { deletedThrough: 0, highest: 0, generation: 0, claim: null, now: new Date(), keep: null } : String(name).startsWith("read") ? [] : undefined; },
    }) as never),
    refuseIfFailed: () => false,
    close: async () => {},
  }) as unknown as DataLayer;
  const bind = (layer: DataLayer, capabilities: readonly BusCapability[]) =>
    bindDomain({}, layer, { events: { bus: testBus({ capabilities }), load: async () => ({}) } }, new AsyncLocalStorage() as never);
  const rejection = (run: () => Promise<unknown>) => run().then(() => undefined, (error: unknown) => error as Error);

  test("outside multi mode each refuses before it opens a transaction, saying it applies to a bus that declares multi-process", async () => {
    const calls: string[] = [];
    const layer = empty(calls);
    expect((await rejection(() => adoptByName(layer, "h")))?.message).toBe("mesh events adopt applies to a project whose bus declares multi-process: in single mode a handler's events are the list its one deliverer registered");
    expect((await rejection(() => adoptByName(layer, "h", { multiProcess: false })))?.message).toStartWith("mesh events adopt applies to a project whose bus declares multi-process");
    expect((await rejection(() => keepByValue(layer, "all")))?.message).toBe("mesh events keep applies to a project whose bus declares multi-process: in single mode the deliverer's own keep is the one in force");
    expect((await rejection(() => adoptHandler(bind(layer, ["ordered-delivery"]), "h")))?.message).toStartWith("adoptHandler applies to a project whose bus declares multi-process");
    expect(calls).toEqual([]);
  });

  test("a bad name, drop list or keep is a FrameworkError worded as its neighbours", async () => {
    const layer = empty();
    const multi = bind(layer, ["ordered-delivery", "multi-process"]);
    expect(await rejection(() => adoptByName(layer, "", { multiProcess: true }))).toBeInstanceOf(FrameworkError);
    expect((await rejection(() => adoptByName(layer, "h", { drop: "multi.A" as never, multiProcess: true })))?.message).toBe('mesh events adopt: drop is a list of event names, such as ["billing.InvoiceVoided"], and is a string');
    expect((await rejection(() => adoptByName(layer, "h", { drop: [""], multiProcess: true })))?.message).toStartWith("mesh events adopt: drop is a list of event names");
    expect((await rejection(() => adoptHandler(multi, 3 as never)))?.message).toBe("adoptHandler takes a handler's name, and was given a number");
    expect((await rejection(() => adoptHandler(multi, "h", { drop: [1] as never })))?.message).toStartWith("adoptHandler: drop is a list of event names");
    expect((await rejection(() => keepByValue(layer, "forever" as never, { multiProcess: true })))?.message).toBe('mesh events keep takes "until-delivered" or "all", and was given a string');
  });

  test("adoptHandler on a multi-process binding runs adopt on its layer: a handler no live process registers is refused, named with the caller", async () => {
    const calls: string[] = [];
    const error = await rejection(() => adoptHandler(bind(empty(calls), ["ordered-delivery", "multi-process"]), "notify"));
    expect(error?.message).toBe('adoptHandler: no live process registers the handler "notify", so there is no list to adopt: if it was removed, drop its progress with `mesh events forget notify`');
    expect(calls.slice(0, 2)).toEqual(["lockDeliveryState", "readProcesses"]);
  });
});

/**
 * A layer whose transactions read an empty delivery state, except that the first `failures` locks of mesh_outbox_state
 * throw the given errors, as Postgres does when a live process's tick wrote that row (40001). `answers` gives what an
 * operation resolves with, by name; `calls` records every operation called, in order.
 */
function busy(failures: unknown[], answers: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const layer = {
    database: `fake #${Math.random()}`,
    transaction: async <T>(run: (ops: never) => Promise<T>) => run(new Proxy({}, {
      get: (_target, name) => async () => {
        calls.push(String(name));
        if (name === "lockDeliveryState" && failures.length > 0) throw failures.shift();
        if (Object.hasOwn(answers, name)) return answers[name as string];
        if (String(name).endsWith("DeliveryState")) return { deletedThrough: 0, highest: 0, generation: 0, claim: null, now: new Date(), keep: null, holes: [] };
        return String(name).startsWith("read") ? [] : undefined;
      },
    }) as never),
    refuseIfFailed: () => false,
    close: async () => {},
  } as unknown as DataLayer;
  const binding = bindDomain({}, layer, { events: { bus: testBus({ capabilities: ["ordered-delivery", "subscribe", "multi-process"] }), load: async () => ({}) } }, new AsyncLocalStorage() as never);
  const count = (name: string) => calls.filter((each) => each === name).length;
  return { layer, binding, calls, count };
}
const serialization = () => new DatabaseBusyError("fake", 0, { reason: "serialization", sqlstate: "40001" });
const deadlock = () => new DatabaseBusyError("fake", 0, { reason: "deadlock", sqlstate: "40P01" });
const rejectionOf = (run: () => Promise<unknown>) => run().then(() => undefined, (error: unknown) => error);
/** A live process row other than this one, as another process's registration writes it. */
const otherProcess = (fields: Record<string, unknown> = {}) => {
  const now = new Date();
  return { runId: "other-run", host: "api-2", pid: 4242, startedAt: now, renewedAt: now, keep: "until-delivered", declared: [], handlers: {}, ...fields };
};

describe("subscribe in multi mode repeats its transaction past a serialization failure or a deadlock, and nothing else", () => {
  test("an open that meets 40001 and 40P01 is run again and opens, writing its row once", async () => {
    const { binding, calls } = busy([serialization(), deadlock(), serialization()]);
    const subscription = await subscribe(binding as never, { name: "feed" }, () => {});
    expect(calls.filter((name) => name === "lockDeliveryState")).toHaveLength(4);
    expect(calls.filter((name) => name === "writeSubscriptionOwner")).toHaveLength(1);
    await subscription.close();
  });

  test("a lock wait is not repeated: the open rejects with it at once", async () => {
    for (const reason of ["lock-timeout", "locked"] as const) {
      const waited = new DatabaseBusyError("fake", 100, { reason });
      const { binding, calls } = busy([waited]);
      const error = await subscribe(binding as never, { name: "feed" }, () => {}).then(() => undefined, (thrown: unknown) => thrown);
      expect(error).toBe(waited);
      expect(calls.filter((name) => name === "lockDeliveryState")).toHaveLength(1);
      expect(calls).not.toContain("writeSubscriptionOwner");
    }
  });

  test("a name open in another live process is refused after the repeat, and the refusal itself is not repeated", async () => {
    const { binding, calls } = busy([serialization()], {
      readSubscriptionOwners: [{ name: "feed", position: 0, filter: {}, open: true, generation: 0, runId: "other-run" }],
      readProcesses: [otherProcess()],
    });
    const error = await subscribe(binding as never, { name: "feed" }, () => {}).then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(FrameworkError);
    expect((error as Error).message).toContain("pid 4242");
    expect(calls.filter((name) => name === "lockDeliveryState")).toHaveLength(2);
    expect(calls).not.toContain("writeSubscriptionOwner");
  });
});

describe("forget, adopt and keep in multi mode repeat their transaction past a serialization failure or a deadlock, and nothing else", () => {
  const leftover = { name: "feed", position: 7, filter: {}, open: true, generation: 0, runId: "crashed-run" };
  const progress = { name: "notify", position: 3, events: ["billing.InvoicePaid", "billing.InvoiceVoided"], holder: null, generation: 1 };

  test("forgetting a crash's leftover subscription meets 40001 and 40P01, is run again and deletes the row once", async () => {
    const { layer, count } = busy([serialization(), deadlock()], { readSubscriptionOwners: [leftover] });
    expect(await forgetByName(layer, "feed", { multiProcess: true })).toEqual({ kind: "subscription", name: "feed", position: 7 });
    expect(count("lockDeliveryState")).toBe(3);
    expect(count("deleteSubscriptionProgress")).toBe(1);
  });

  test("forgetHandler and forgetSubscription on a multi-process binding repeat as well", async () => {
    const handler = busy([serialization()], { readHandlerLeases: [progress] });
    await forgetHandler(handler.binding as never, "notify");
    expect(handler.count("lockDeliveryState")).toBe(2);
    expect(handler.count("deleteHandlerProgress")).toBe(1);
    const subscription = busy([deadlock()], { readSubscriptionOwners: [leftover] });
    await forgetSubscription(subscription.binding as never, "feed");
    expect(subscription.count("lockDeliveryState")).toBe(2);
    expect(subscription.count("deleteSubscriptionProgress")).toBe(1);
  });

  test("adopting meets 40001, is run again and writes the shrunk union once", async () => {
    const { layer, count } = busy([serialization(), deadlock()], {
      readProcesses: [otherProcess({ handlers: { notify: ["billing.InvoicePaid"] } })],
      lockHandlerProgress: progress,
    });
    const adopted = await adoptByName(layer, "notify", { drop: ["billing.InvoiceVoided"], multiProcess: true });
    expect(adopted.union).toEqual(["billing.InvoicePaid"]);
    expect(adopted.changed).toBe(true);
    expect(count("lockDeliveryState")).toBe(3);
    expect(count("writeHandlerLease")).toBe(1);
    const again = busy([serialization()], { readProcesses: [otherProcess({ handlers: { notify: ["billing.InvoicePaid"] } })], lockHandlerProgress: progress });
    expect((await adoptHandler(again.binding as never, "notify")).changed).toBe(false);
    expect(again.count("lockDeliveryState")).toBe(2);
  });

  test("setting the keep meets 40001 and 40P01, is run again and writes it once", async () => {
    const { layer, count } = busy([deadlock(), serialization()]);
    expect(await keepByValue(layer, "all", { multiProcess: true })).toEqual({ before: null, after: "all" });
    expect(count("lockDeliveryState")).toBe(3);
    expect(count("writeKeep")).toBe(1);
  });

  test("a lock wait is not repeated: each rejects with it at once and writes nothing", async () => {
    for (const reason of ["lock-timeout", "locked"] as const) {
      const runs: [string, (fake: ReturnType<typeof busy>) => Promise<unknown>][] = [
        ["forget", (fake) => forgetByName(fake.layer, "feed", { multiProcess: true })],
        ["adopt", (fake) => adoptByName(fake.layer, "notify", { drop: ["billing.InvoiceVoided"], multiProcess: true })],
        ["keep", (fake) => keepByValue(fake.layer, "all", { multiProcess: true })],
      ];
      for (const [what, run] of runs) {
        const waited = new DatabaseBusyError("fake", 100, { reason });
        const fake = busy([waited], { readSubscriptionOwners: [leftover], readProcesses: [otherProcess({ handlers: { notify: ["billing.InvoicePaid"] } })], lockHandlerProgress: progress });
        expect([what, await rejectionOf(() => run(fake))]).toEqual([what, waited]);
        expect([what, fake.count("lockDeliveryState")]).toEqual([what, 1]);
        expect(fake.calls.filter((name) => /^(write|delete)/.test(name))).toEqual([]);
      }
    }
  });

  test("a refusal after the repeat is not itself repeated: each names the live process and writes nothing", async () => {
    const open = busy([serialization()], { readSubscriptionOwners: [{ ...leftover, runId: "other-run" }], readProcesses: [otherProcess()] });
    expect(String((await rejectionOf(() => forgetByName(open.layer, "feed", { multiProcess: true })) as Error).message)).toContain("open in a live process (pid 4242");
    const listed = busy([serialization()], { readProcesses: [otherProcess({ handlers: { notify: ["billing.InvoicePaid"] } })], lockHandlerProgress: progress });
    expect(String((await rejectionOf(() => adoptByName(listed.layer, "notify", { drop: ["billing.InvoicePaid"], multiProcess: true })) as Error).message)).toContain("by a live process (pid 4242");
    const keeper = busy([deadlock()], { readProcesses: [otherProcess({ keep: "all" })] });
    expect(String((await rejectionOf(() => keepByValue(keeper.layer, "until-delivered", { multiProcess: true })) as Error).message)).toContain('pid 4242');
    for (const fake of [open, listed, keeper]) {
      expect(fake.count("lockDeliveryState")).toBe(2);
      expect(fake.calls.filter((name) => /^(write|delete)/.test(name))).toEqual([]);
    }
  });
});
