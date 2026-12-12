import { HANDLER_KIND, type BusCapability, type BusCore, type EventBus, type EventBusInstance, type Handler, type HandlerKind, type KindHandler, type Registration } from "./bus.ts";
import type { ClaimRenewalOptions, DataLayer, DataOperations, DeliveryOperations, DeliveryState, FailureOperations, FailureRow, HandlerProgressRow, OutboxRow, SubscriptionProgressRow } from "./data-layer.ts";
import { DECLARATION, type Declaration } from "./declarations.ts";
import { forgetSubscription, listSubscriptions, markNoDeliver, retryFailed, setDeliveryTiming, subscribe, type Subscription } from "./deliverer.ts";
import { bindDomain, type AsyncFrame, type Binding } from "./entity.ts";
import {
  CursorAheadError, DatabaseBusyError, DelivererLostError, DelivererTakenError, EventUndeclaredError, EventsDeletedError, ForbiddenError, FrameworkError,
  HandlerLostError, HandlerOptionError, HandlerStoppedError, SubscriptionOverflowError, type StoppedHandler,
} from "./errors.ts";
import { publishEvent, type EventRecord, type EventsConfig, type EventsModule } from "./events.ts";
import type { ActionContext } from "./index.ts";
import { multiProcessChecks, type MultiProcessFixture } from "./bus-multi-process.ts";

/**
 * The event-bus conformance suite (spec, Events and commands, "The event-bus contract", "Conformance"), and `testBus`, the
 * plain bus the suite runs core with when no adapter is at hand. Exported from `@meshfw/runtime/testing`.
 */

// ---- testBus ------------------------------------------------------------------------------------------------

/** What `testBus` takes. */
export interface TestBusOptions {
  /** The capabilities it declares; default `ordered-delivery`, `replay` and `subscribe`. */
  readonly capabilities?: readonly BusCapability[];
  /** The retry schedule handed to core's retry path, in milliseconds; default `[0, 0]`. */
  readonly retryDelays?: readonly number[];
  /** After `start()`, a round also runs this often, in milliseconds; default 50. */
  readonly pollMs?: number;
  /** Where a background round's failure goes; default `console.error`. */
  readonly onError?: (error: unknown) => void;
}

const PAGE = 100;

/**
 * A bus that does what every bus must and nothing more: a round feeds each handler from its own cursor, in position
 * order, through core's retry path (a handler with `onFailure: "skip"` has a stop set aside through `core.setAside`
 * instead, which only a bus that declares `dead-letters` is handed), then each subscription from its own cursor, then
 * runs the deletion pass. After
 * `start()` a round runs at once, after each commit that published in this process, and every `pollMs`. A handler this
 * process no longer holds (`mesh_handler_lost`, delivery from several processes) ends for the round and is not reported;
 * the other handlers go on. It declares `multi-process` when `capabilities` lists it.
 */
export function testBus(options: TestBusOptions = {}): EventBus {
  const capabilities = Object.freeze([...(options.capabilities ?? ["ordered-delivery", "replay", "subscribe"])]);
  const retryDelays = Object.freeze([...(options.retryDelays ?? [0, 0])]);
  const pollMs = options.pollMs ?? 50;
  const onError = options.onError ?? ((error: unknown) => console.error("testBus: a round failed:", error));
  return Object.freeze({
    manifest: Object.freeze({ adapter: "test", capabilities }),
    create(core: BusCore): EventBusInstance {
      let lost = false;
      let started = false;
      let running: Promise<void> | undefined;
      let again = false;
      let timer: ReturnType<typeof setInterval> | undefined;
      const unsubscribe: (() => void)[] = [];
      unsubscribe.push(core.onClaimLost(() => { lost = true; }));
      const round = async (): Promise<void> => {
        const stopped: StoppedHandler[] = [];
        for (const handler of core.handlers) {
          try {
            let cursor = await core.position(handler);
            handled: for (;;) {
              const page = await core.rows(cursor, PAGE);
              for (const row of page.rows) {
                if (core.lists(handler, row)) {
                  const stop = await core.retry(handler, row, retryDelays);
                  if (stop) {
                    // dead-letters: a skip handler's failed event is set aside and the handler goes on; a row no
                    // declared event matches is never set aside, and a set-aside that fails stops the handler there.
                    const set = handler.onFailure === "skip" && !(stop.cause instanceof EventUndeclaredError)
                      && await core.setAside(handler, row, stop.cause).then(() => true, (error: unknown) => {
                        if (error instanceof DatabaseBusyError || error instanceof DelivererLostError || error instanceof HandlerLostError) throw error;
                        stopped.push({ ...stop, cause: error });
                        return null;
                      });
                    if (set === null) break handled;
                    if (!set) { stopped.push(stop); break handled; }
                  }
                }
                cursor = row.position;
              }
              if (page.rows.length < PAGE) break;
            }
          } catch (error) {
            // This process no longer holds the handler (multi-process): that handler ends for the round, unreported.
            if (!(error instanceof HandlerLostError)) throw error;
          }
        }
        for (const subscription of core.subscriptions()) {
          try {
            while (!subscription.ended) {
              const page = await core.rows(subscription.cursor, PAGE);
              await subscription.feed(page);
              if (page.rows.length < PAGE) break;
            }
          } catch (error) {
            if (error instanceof DelivererLostError || error instanceof DatabaseBusyError) throw error;
            subscription.end(error);
          }
        }
        await core.deletionPass();
        if (stopped.length > 0) throw new HandlerStoppedError(stopped);
      };
      const wake = (): void => {
        if (!started || lost) return;
        if (running) { again = true; return; }
        running = (async () => {
          try {
            do {
              again = false;
              try { await round(); } catch (error) {
                if (!(error instanceof DelivererLostError)) try { onError(error); } catch { /* a reporter that throws ends nothing */ }
              }
            } while (again && started && !lost);
          } finally {
            // Cleared in the same turn as the loop's last check, so a wake-up that comes after it starts a new round
            // instead of setting `again` for a loop that already ended.
            running = undefined;
          }
        })();
      };
      return Object.freeze({
        async start() {
          started = true;
          unsubscribe.push(core.onPublished(wake));
          timer = setInterval(wake, pollMs);
          wake();
        },
        async stop() {
          started = false;
          clearInterval(timer);
          for (const off of unsubscribe.splice(0)) off();
          await running;
        },
        deliver: () => round(),
      });
    },
  });
}

// ---- the suite ----------------------------------------------------------------------------------------------

/** What `busConformance` needs from the adapter under test. */
export interface BusConformanceFixture {
  /** A fresh database with core's tables (a project that declares an event) and no row in them. Each check closes it. */
  makeLayer(): Promise<DataLayer>;
  /** The project's async frame, as the generated `binding.ts` makes it (`new AsyncLocalStorage()`); one per call. */
  frame(): AsyncFrame;
  /** The bus under test, built with the suite's retry schedule and polling interval. */
  bus(settings: { readonly retryDelays: readonly number[]; readonly pollMs: number }): EventBus;
  /**
   * Delivery from several processes: file databases and worker processes. The "multi-process" group runs when this is
   * set and the bus declares `multi-process`; `makeLayer` then returns databases built for such a bus too.
   */
  readonly multiProcess?: MultiProcessFixture;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Bus conformance: ${message}`);
}

/** An event class shaped as `mesh build` generates one. */
function eventClass(fqn: string) {
  const name = fqn.slice(fqn.lastIndexOf(".") + 1);
  const made = {
    [name]: class {
      readonly #brand = true;
      static readonly [DECLARATION]: Declaration = {
        kind: "event", fqn, is: (value: unknown): value is object => typeof value === "object" && value !== null && #brand in value,
      };
      readonly n: number;
      constructor(fields: { n: number }) { this.n = fields.n; Object.freeze(this); }
    },
  };
  return made[name]!;
}
const Alpha = eventClass("conformance.Alpha");
const Beta = eventClass("conformance.Beta");
const Never = eventClass("conformance.Never");
const Echo = eventClass("conformance.Echo");
type Fields = { n: number };
const FULL = Object.freeze({ Alpha, Beta, Never, Echo });
/** The domain after `conformance.Beta` was moved away: its rows name no declared event. */
const WITHOUT_BETA = Object.freeze({ Alpha, Never, Echo });
/** `conformance.Beta` after its declaration moved to `conformance.moved` (events.renamed). */
const MovedBeta = eventClass("conformance.moved.Beta");
/** The domain after the move, and the rename map that reads the old rows as the moved event. */
const MOVED_BETA = Object.freeze({ Alpha, MovedBeta, Never, Echo });
const RENAMES = Object.freeze({ "conformance.Beta": "conformance.moved.Beta" });

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(test: () => boolean | Promise<boolean>, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`Bus conformance: timed out waiting until ${what}`);
    await sleep(5);
  }
}
async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try { await run(); } catch (error) { return error; }
  return undefined;
}
const ops = (tx: DataOperations) => tx as DataOperations & DeliveryOperations;
/** One database, its bindings and what their handlers saw. */
interface World {
  readonly layer: DataLayer;
  readonly frame: AsyncFrame;
  readonly keep: "until-delivered" | "all";
  /** What each handler body was called with, by handler name, in order. */
  readonly seen: Map<string, EventRecord[]>;
  /** A binding with `module` as its events module, over the world's layer and frame. */
  bind(module: EventsModule, options?: { domain?: object; bus?: EventBus; renamed?: Readonly<Record<string, string>> }): Binding;
  /** Publish one event per `[class, n]` in one outermost transaction of `binding`; resolves with their positions. */
  publish(binding: Binding, ...events: [typeof Alpha, number][]): Promise<number[]>;
  state(): Promise<{ state: DeliveryState; handlers: readonly HandlerProgressRow[]; subscriptions: readonly SubscriptionProgressRow[] }>;
  outbox(): Promise<readonly OutboxRow[]>;
  /** A handler that records each event it is handed under `name`. */
  recorder(name: string, events: readonly (typeof Alpha)[], extra?: Partial<Handler<object>>): Handler<object>;
  readonly bus: EventBus;
}

const CLOCK = () => new Date();

/**
 * The bus checks, as named, runner-independent asynchronous checks like `dataLayerConformanceV1`, each under both `keep`
 * values: what every bus must do, the cursor model, the claim and registration, and one group per capability the bus
 * declares. Each check owns and closes its layer, stops what it started, and restores the deliverer's timing.
 */
export function busConformance(fixture: BusConformanceFixture): Record<string, () => Promise<void>> {
  const checks: Record<string, () => Promise<void>> = {};
  const probe = fixture.bus({ retryDelays: [0, 0], pollMs: 20 });
  const declares = new Set<string>(probe.manifest.capabilities);
  for (const keep of ["until-delivered", "all"] as const) {
    const add = (name: string, run: (world: World) => Promise<void>) => {
      checks[`[keep: ${keep}] ${name}`] = async () => {
        const layer = await fixture.makeLayer();
        const frame = fixture.frame();
        const bus = fixture.bus({ retryDelays: [0, 0], pollMs: 20 });
        const seen = new Map<string, EventRecord[]>();
        const stops: (() => Promise<void>)[] = [];
        const world: World = {
          layer, frame, keep, seen, bus,
          bind(module, options = {}) {
            const config: EventsConfig = { bus: options.bus ?? bus, keep, load: async () => module, ...(options.renamed ? { renamed: options.renamed } : {}) };
            return bindDomain(options.domain ?? FULL, layer, { events: config }, frame);
          },
          publish(binding, ...events) {
            return binding.transaction(() => layer.transaction(async (tx) => {
              const positions: number[] = [];
              for (const [Class, n] of events) {
                const record = await publishEvent(tx, undefined, { entity: "conformance.Thing", action: "make", key: { id: `k${n}` }, at: "conformance" }, new Class({ n }), {}, CLOCK);
                positions.push(record.position);
              }
              return positions;
            }));
          },
          state: () => layer.transaction(async (tx) => ({
            state: await ops(tx).readDeliveryState(), handlers: await ops(tx).readHandlerProgress(), subscriptions: await ops(tx).readSubscriptionProgress(),
          })),
          async outbox() {
            const out: OutboxRow[] = [];
            let after = (await layer.readOutbox!(0, 1)).deletedThrough;
            for (;;) {
              const page = await layer.readOutbox!(after, 500);
              out.push(...page.rows);
              if (page.rows.length < 500) return out;
              after = page.rows.at(-1)!.position;
            }
          },
          recorder(name, events, extra = {}) {
            return {
              events, ...extra,
              run: (event: EventRecord<object>, tools: { context: ActionContext }) => {
                const list = seen.get(name) ?? [];
                list.push(event);
                seen.set(name, list);
                return extra.run?.(event, tools);
              },
            };
          },
        };
        const startDelivery = async (binding: Binding) => { const delivery = await binding.startDelivery(); stops.push(() => delivery.stop()); return delivery; };
        (world as { start?: typeof startDelivery }).start = startDelivery;
        try {
          await run(world);
        } finally {
          for (const stop of stops.splice(0).reverse()) await stop().catch(() => undefined);
          setDeliveryTiming(null);
          // A stream that ended (a lost claim, a stop) closes its row in a transaction of its own after `done`
          // settled; on a networked server that write takes longer than a tick, and a layer refuses to close while
          // a transaction runs. So the close is retried for up to 2 s.
          for (let tries = 0; ; tries++) {
            await sleep(5);
            try { await layer.close(); break; } catch (error) { if (tries >= 400) throw error; }
          }
        }
      };
    };
    const start = (world: World, binding: Binding) => (world as World & { start: (b: Binding) => Promise<{ stop(): Promise<void> }> }).start(binding);
    const positions = (world: World, name: string) => (world.seen.get(name) ?? []).map((event) => event.position);
    const deliverRejects = async (binding: Binding) => {
      const error = await rejection(() => binding.deliver());
      assert(error instanceof HandlerStoppedError, `deliver() was to reject with mesh_handler_stopped, and ${error === undefined ? "resolved" : `rejected with ${String(error)}`}`);
      return error;
    };

    // ---- what every bus must do ----

    add("every listed event reaches every handler that lists it once, in position order, and an unlisted one none", async (world) => {
      const binding = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]), ab: world.recorder("ab", [Alpha, Beta]) } } });
      await binding.deliver();
      await world.publish(binding, [Alpha, 1], [Beta, 2], [Alpha, 3]);
      await world.publish(binding, [Echo, 4]);
      await binding.deliver();
      assert(JSON.stringify(positions(world, "a")) === "[1,3]", `a got ${JSON.stringify(positions(world, "a"))}`);
      assert(JSON.stringify(positions(world, "ab")) === "[1,2,3]", `ab got ${JSON.stringify(positions(world, "ab"))}`);
      await binding.deliver();
      assert(positions(world, "ab").length === 3, "a second round handled an event again");
      const event = world.seen.get("ab")![1]!;
      assert(event.name === "conformance.Beta" && (event.payload as Fields).n === 2 && event.payload instanceof Beta && typeof event.id === "string", "a handler gets the event as published, its payload an instance of its class");
    });

    add("a process handler's work commits with its progress, in one transaction, and what it publishes carries causedBy", async (world) => {
      const echoes: EventRecord[] = [];
      const binding = world.bind({ handlers: { process: { echo: world.recorder("echo", [Alpha], {
        run: async (event) => {
          await world.layer.transaction(async (tx) => {
            echoes.push(await publishEvent(tx, undefined, { entity: "conformance.Thing", action: "echo", key: { id: "e" }, at: "conformance" }, new Echo({ n: event.position }), {}, CLOCK));
          });
        },
      }) } } });
      await binding.deliver();
      const [first] = await world.publish(binding, [Alpha, 1]);
      await binding.deliver();
      assert(echoes.length === 1 && echoes[0]!.causedBy === world.seen.get("echo")![0]!.id, "the event a process handler publishes carries the handled event's id as causedBy");
      const { handlers } = await world.state();
      assert(handlers.find((row) => row.name === "echo")!.position >= first!, "the handler's progress moved past the event");
    });

    add("a handler body that throws records nothing, and the event is handed again", async (world) => {
      let fail = 1;
      const binding = world.bind({ handlers: { process: { flaky: world.recorder("flaky", [Alpha], { run: () => { if (fail-- > 0) throw new Error("once"); } }) } } });
      await binding.deliver();
      await world.publish(binding, [Alpha, 1]);
      await binding.deliver();
      assert(JSON.stringify(positions(world, "flaky")) === "[1,1]", `the failing event was to be retried once, got ${JSON.stringify(positions(world, "flaky"))}`);
    });

    add("a listen handler runs outside any transaction", async (world) => {
      let joined: boolean | undefined;
      const binding = world.bind({ handlers: { listen: { mail: world.recorder("mail", [Alpha], { run: () => { joined = world.layer.refuseIfFailed(); } }) } } });
      await binding.deliver();
      await world.publish(binding, [Alpha, 1]);
      await binding.deliver();
      assert(joined === false, "a listen handler's body ran inside a transaction");
    });

    add("handlers run with { system: true }, or with what the module's context(event) returns", async (world) => {
      const contexts: unknown[] = [];
      const first = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], { run: (_e, { context }) => { contexts.push(context); } }) } } });
      await first.deliver();
      await world.publish(first, [Alpha, 1]);
      await first.deliver();
      const second = world.bind({
        handlers: { process: { h: world.recorder("h", [Alpha], { run: (_e, { context }) => { contexts.push(context); } }) } },
        // SAFETY: This fixture tests system-only contexts; importing projects may augment ActionContext with a required actor.
        context: (event) => ({ system: true, origin: event.position } as unknown as ActionContext),
      });
      await world.publish(second, [Alpha, 2]);
      await second.deliver();
      assert(JSON.stringify(contexts) === JSON.stringify([{ system: true }, { system: true, origin: 2 }]), `got ${JSON.stringify(contexts)}`);
    });

    add("retryable: a ForbiddenError stops the handler at its event with no retry, as does an error with retryable: false; a plain Error is retried", async (world) => {
      let plain = 0;
      const binding = world.bind({ handlers: { process: {
        denied: world.recorder("denied", [Alpha], { run: () => { throw new ForbiddenError({ entity: "conformance.Thing", action: "make", policies: [], reason: "failed", breakdown: [] } as never); } }),
        final: world.recorder("final", [Alpha], { run: () => { throw Object.assign(new Error("final"), { retryable: false }); } }),
        plain: world.recorder("plain", [Alpha], { run: () => { if (++plain < 3) throw new Error("try again"); } }),
      } } });
      await binding.deliver();
      const [p] = await world.publish(binding, [Alpha, 1]);
      const error = await deliverRejects(binding);
      assert(JSON.stringify(error.stopped.map((s) => s.handler).sort()) === '["denied","final"]', `stopped ${JSON.stringify(error.stopped.map((s) => s.handler))}`);
      assert(error.stopped.every((s) => s.position === p && s.event === "conformance.Alpha"), "a stop names the event's position and name");
      assert(positions(world, "denied").length === 1 && positions(world, "final").length === 1, "a non-retryable error was retried");
      assert(positions(world, "plain").length === 3, `a plain Error was to be retried until it passed, tried ${positions(world, "plain").length} times`);
    });

    add("a stopped handler holds deletion, and the next deliver() retries it", async (world) => {
      let broken = true;
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], { run: () => { if (broken) throw Object.assign(new Error("down"), { retryable: false }); } }) } } });
      await binding.deliver();
      const [p] = await world.publish(binding, [Alpha, 1], [Alpha, 2]);
      await deliverRejects(binding);
      let rows = await world.outbox();
      assert(rows.some((row) => row.position === p), "a row a stopped handler has not handled was deleted");
      broken = false;
      await binding.deliver();
      assert(JSON.stringify(positions(world, "h")) === "[1,1,2]", `got ${JSON.stringify(positions(world, "h"))}`);
      rows = await world.outbox();
      if (world.keep === "until-delivered") assert(rows.length === 0, "every delivered row was to be deleted");
      else assert(rows.length === 2, "keep: all deletes nothing");
    });

    add("deletion follows keep: until-delivered deletes what every reader passed, all deletes nothing", async (world) => {
      const binding = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]) } } });
      await binding.deliver();
      await world.publish(binding, [Alpha, 1], [Beta, 2], [Echo, 3]);
      await binding.deliver();
      const { state } = await world.state();
      assert(state.deletedThrough === (world.keep === "all" ? 0 : 3), `deleted through ${state.deletedThrough}`);
    });

    // Single mode only: in delivery from several processes a handler's union keeps the events an earlier registration
    // listed, so a row of one of them yields the handler instead (rule R2(b)); the group "multi-process" checks that.
    if (!declares.has("multi-process")) add("a row whose name matches no declared event stops every handler there, and is never deleted", async (world) => {
      const before = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]), b: world.recorder("b", [Beta]) } } });
      await before.deliver();
      const [, renamed] = await world.publish(before, [Alpha, 1], [Beta, 2], [Alpha, 3]);
      const after = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]), b: world.recorder("b", [Alpha]) } } }, { domain: WITHOUT_BETA });
      const error = await deliverRejects(after);
      assert(error.stopped.length === 2 && error.stopped.every((s) => s.position === renamed && s.cause instanceof EventUndeclaredError), "every handler stops at the undeclared row with mesh_outbox_undeclared_event");
      assert((await world.outbox()).some((row) => row.position === renamed), "the undeclared row was deleted");
      assert(!positions(world, "a").includes(3), "a handler went past the undeclared row");
    });

    // ---- the rename map (events.renamed) ----

    add("the rename map: a handler gets rows stored under a former FQN as the event it now is, the deletion pass passes them, and its stored list naming the former FQN lists no new event", async (world) => {
      const before = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]), b: world.recorder("b", [Beta]) } } });
      await before.deliver();
      await world.publish(before, [Alpha, 1], [Beta, 2], [Alpha, 3], [Beta, 4]);
      const after = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]), b: world.recorder("b", [MovedBeta]) } } }, { domain: MOVED_BETA, renamed: RENAMES });
      const infos: string[] = [];
      const info = console.info;
      console.info = (...args: unknown[]) => { infos.push(args.map(String).join(" ")); };
      try { await after.deliver(); } finally { console.info = info; }
      await world.publish(after, [MovedBeta, 5]);
      await after.deliver();
      const b = world.seen.get("b") ?? [];
      assert(JSON.stringify(b.map((event) => event.position)) === "[2,4,5]", `b got ${JSON.stringify(b.map((event) => event.position))}`);
      assert(b.every((event) => event.name === "conformance.moved.Beta" && event.payload instanceof MovedBeta), "a row stored under the former FQN reaches the handler as the moved event, an instance of its class");
      assert(JSON.stringify(positions(world, "a")) === "[1,3]", `a got ${JSON.stringify(positions(world, "a"))}`);
      assert(!infos.some((line) => line.includes("now lists")), `a stored list naming the former FQN was reported as newly listing the moved event: ${infos.join(" | ")}`);
      const { state, handlers } = await world.state();
      assert(handlers.find((row) => row.name === "b")!.events.includes("conformance.moved.Beta"), "the handler's row lists the event by its new name");
      assert(state.deletedThrough === (world.keep === "all" ? 0 : 5), `deleted through ${state.deletedThrough}`);
      if (world.keep === "all") assert((await world.outbox()).find((row) => row.position === 2)?.name === "conformance.Beta", "the stored row was rewritten");
    });

    add("the rename map: core.lists and runHandler agree on a row stored under a former FQN that a bus hands without reading it through core.rows", async (world) => {
      let body = async (_core: BusCore) => {};
      const rawBus: EventBus = Object.freeze({
        manifest: Object.freeze({ adapter: "raw", capabilities: ["ordered-delivery", "subscribe"] as BusCapability[] }),
        create: (core: BusCore) => ({ start: async () => {}, stop: async () => {}, deliver: () => body(core) }),
      });
      const before = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]), b: world.recorder("b", [Beta]) } } }, { bus: rawBus });
      await before.deliver();
      await world.publish(before, [Alpha, 1], [Beta, 2]);
      const listed: Record<string, boolean[]> = { a: [], b: [] };
      body = async (core) => {
        for (const handler of core.handlers) {
          // The rows as the data layer stores them: row 2 still names conformance.Beta.
          for (const row of (await world.layer.readOutbox!(0, 10)).rows) {
            const takes = core.lists(handler, row);
            listed[handler.name]!.push(takes);
            if (takes) await core.runHandler(handler, row);
          }
        }
      };
      const after = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]), b: world.recorder("b", [MovedBeta]) } } }, { domain: MOVED_BETA, renamed: RENAMES, bus: rawBus });
      await after.deliver();
      assert(JSON.stringify(listed.b) === "[false,true]", `core.lists answered ${JSON.stringify(listed.b)} for b`);
      // a lists only Alpha: unmapped, row 2 would name no declared event, so core.lists would take it as undeclared (a
      // stop) while runHandler, which reads it as the moved event, would refuse it as not listed.
      assert(JSON.stringify(listed.a) === "[true,false]", `core.lists answered ${JSON.stringify(listed.a)} for a, which lists only Alpha`);
      assert(JSON.stringify(positions(world, "a")) === "[1]", `a got ${JSON.stringify(positions(world, "a"))}`);
      assert(JSON.stringify(positions(world, "b")) === "[2]" && world.seen.get("b")![0]!.name === "conformance.moved.Beta", "runHandler ran the row core.lists took, as the moved event");
    });

    // Delivery from several processes: a handler's stored union may name an event by its former FQN (an earlier
    // registration wrote it). It is read as the event it now is, and a registration writes it back under the new name.
    if (declares.has("multi-process")) add("the rename map: a stored union naming a former FQN is read as the moved event and written back under its new name", async (world) => {
      const before = world.bind({ handlers: { process: { b: world.recorder("b", [Beta]) } } });
      await before.deliver();
      assert(JSON.stringify((await world.state()).handlers.find((row) => row.name === "b")!.events) === "[\"conformance.Beta\"]", "the first registration stores the former FQN");
      await world.publish(before, [Beta, 1], [Alpha, 2]);
      const after = world.bind({ handlers: { process: { b: world.recorder("b", [MovedBeta]) } } }, { domain: MOVED_BETA, renamed: RENAMES });
      await after.deliver();
      await world.publish(after, [MovedBeta, 3]);
      await after.deliver();
      assert(JSON.stringify(positions(world, "b")) === "[1,3]", `b got ${JSON.stringify(positions(world, "b"))}`);
      const events = (await world.state()).handlers.find((row) => row.name === "b")!.events;
      assert(JSON.stringify(events) === "[\"conformance.moved.Beta\"]", `the union was to be written back as the moved event alone, got ${JSON.stringify(events)}`);
    });

    add("the rename map: runHandler past an unhandled row stored under a former FQN of a listed event is refused, and the row stays", async (world) => {
      let caught: unknown;
      let target = 0;
      // The world's manifest: in delivery from several processes the multi fence is the one checked.
      const bus: EventBus = Object.freeze({
        manifest: world.bus.manifest,
        create: (core: BusCore) => ({
          start: async () => {}, stop: async () => {},
          deliver: async () => {
            const handler = core.handlers.find((each) => each.name === "b");
            if (handler === undefined || target === 0) return;
            const row = (await core.rows(0, 10)).rows.find((each) => each.position === target)!;
            caught = await rejection(() => core.runHandler(handler, row));
          },
        }),
      });
      const before = world.bind({ handlers: { process: { b: world.recorder("b", [Beta]) } } });
      await before.deliver();
      const [old] = await world.publish(before, [Beta, 1]);
      const after = world.bind({ handlers: { process: { b: world.recorder("b", [MovedBeta]) } } }, { domain: MOVED_BETA, renamed: RENAMES, bus });
      await after.deliver();
      [target] = await world.publish(after, [MovedBeta, 2]) as [number];
      await after.deliver();
      assert(caught instanceof FrameworkError && caught.message.includes(`while the row at ${old}, which it lists, is not handled`),
        `runHandler past the row stored as conformance.Beta was to be refused as skipping a listed row, got ${String(caught)}`);
      assert(positions(world, "b").length === 0, "the handler ran");
      assert((await world.outbox()).some((row) => row.position === old), "the unhandled row was deleted");
    });

    add("the rename map: a contributed kind's registration.firstRow reads a row stored under a former FQN as the event it now is", async (world) => {
      const publisher = world.bind({});
      const [, old] = await world.publish(publisher, [Alpha, 1], [Beta, 2]);
      const found: (number | null)[] = [];
      const kind: HandlerKind = Object.freeze({
        name: "conformance", owner: "@meshfw/runtime/testing", check() {}, adopt: async () => {}, stored: () => "conformance",
        start: async (handler: KindHandler, registration: Registration) => {
          // Listed: the row stored as conformance.Beta is a conformance.moved.Beta. Not listed: it is declared, not a stop.
          found.push(await registration.firstRow(0, registration.highest + 1, handler.events), await registration.firstRow(0, registration.highest + 1, []));
          return registration.highest;
        },
      });
      const binding = world.bind({ handlers: { conformance: { model: { ...world.recorder("model", [MovedBeta]), [HANDLER_KIND]: kind } } } }, { domain: MOVED_BETA, renamed: RENAMES });
      await binding.deliver();
      assert(JSON.stringify(found) === JSON.stringify([old, null]), `firstRow answered ${JSON.stringify(found)}, was to be [${old}, null]`);
    });

    // ---- the cursor model, through fake buses ----

    const fakeBus = (body: (core: BusCore) => Promise<void>): EventBus => Object.freeze({
      manifest: Object.freeze({ adapter: "fake", capabilities: ["ordered-delivery", "subscribe"] as BusCapability[] }),
      create: (core: BusCore) => ({ start: async () => {}, stop: async () => {}, deliver: () => body(core) }),
    });

    add("runHandler for a row while an earlier listed row is unhandled is refused, and the earlier row stays", async (world) => {
      let caught: unknown;
      const bus = fakeBus(async (core) => {
        const handler = core.handlers[0]!;
        const page = await core.rows(0, 10);
        caught = await rejection(() => core.runHandler(handler, page.rows[1]!));
        await core.deletionPass();
      });
      const publisher = world.bind({});
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } }, { bus });
      await binding.deliver();
      await world.publish(publisher, [Alpha, 1], [Alpha, 2]);
      await binding.deliver();
      assert(caught instanceof FrameworkError, `runHandler skipping a listed row was to be a FrameworkError, got ${String(caught)}`);
      assert(positions(world, "h").length === 0, "the handler ran");
      assert((await world.outbox()).some((row) => row.position === 1), "the unhandled row was deleted");
    });

    add("a bus that hands rows out of order and twice still produces each effect once", async (world) => {
      const bus = fakeBus(async (core) => {
        const handler = core.handlers[0]!;
        const page = await core.rows(await core.position(handler), 10);
        for (const index of [0, 0, 1, 0, 1, 2, 2]) {
          const row = page.rows[index];
          if (row) await core.runHandler(handler, row);
        }
        await core.deletionPass();
      });
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } }, { bus });
      await binding.deliver();
      await world.publish(binding, [Alpha, 1], [Alpha, 2], [Alpha, 3]);
      await binding.deliver();
      await binding.deliver();
      assert(JSON.stringify(positions(world, "h")) === "[1,2,3]", `got ${JSON.stringify(positions(world, "h"))}`);
    });

    add("rows(after): a cursor below a delete is mesh_outbox_deleted, one above the highest position mesh_outbox_cursor_ahead", async (world) => {
      const errors: unknown[] = [];
      const bus = fakeBus(async (core) => {
        errors.push(await rejection(() => core.rows(0, 10)), await rejection(() => core.rows(99, 10)));
      });
      const plain = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      await plain.deliver();
      await world.publish(plain, [Alpha, 1], [Alpha, 2]);
      await plain.deliver();
      await world.layer.transaction(async (tx) => { await tx.deleteOutboxThrough!(1); });
      const binding = world.bind({}, { bus });
      await binding.deliver();
      assert(errors[0] instanceof EventsDeletedError, `rows(0) after a delete gave ${String(errors[0])}`);
      assert(errors[1] instanceof CursorAheadError, `rows(99) gave ${String(errors[1])}`);
    });

    add("a round run while an action's transaction is open, which then rolls back, delivers nothing, and the event that reuses the position is delivered", async (world) => {
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      await binding.deliver();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let held = 0;
      const action = world.publish(binding, [Alpha, 1]).then(async () => undefined);
      const rolledBack = binding.transaction(() => world.layer.transaction(async (tx) => {
        held = (await publishEvent(tx, undefined, { entity: "conformance.Thing", action: "make", key: { id: "x" }, at: "conformance" }, new Alpha({ n: 2 }), {}, CLOCK)).position;
        await gate;
        throw new Error("rolled back");
      })).catch(() => undefined);
      await action;
      await until(() => held > 0, "the action's transaction holds a row");
      const round = binding.deliver();
      await sleep(20);
      release();
      await rolledBack;
      await round;
      assert(JSON.stringify(positions(world, "h")) === "[1]", `got ${JSON.stringify(positions(world, "h"))}`);
      const [again] = await world.publish(binding, [Alpha, 3]);
      await binding.deliver();
      assert(JSON.stringify(positions(world, "h")) === JSON.stringify([1, again]), `got ${JSON.stringify(positions(world, "h"))}`);
    });

    // ---- the claim ----

    add("bind with a bus starts nothing and writes no row until deliver() or startDelivery()", async (world) => {
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      await world.publish(binding, [Alpha, 1]);
      await sleep(30);
      const { state, handlers } = await world.state();
      assert(state.generation === 0 && state.claim === null && handlers.length === 0, "bind claimed or registered");
    });

    add("deliver() on a started binding is a FrameworkError", async (world) => {
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      await start(world, binding);
      assert(await rejection(() => binding.deliver()) instanceof FrameworkError, "deliver() on a started binding");
    });

    add("a second delivering binding is mesh_delivery_taken, as is an overlapping deliver(); two awaited one after the other both deliver", async (world) => {
      const first = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      const second = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      await first.deliver();
      await world.publish(first, [Alpha, 1]);
      await first.deliver();
      await world.publish(second, [Alpha, 2]);
      await second.deliver();
      assert(JSON.stringify(positions(world, "h")) === "[1,2]", `got ${JSON.stringify(positions(world, "h"))}`);
      const delivery = await start(world, first);
      const taken = await rejection(() => second.deliver());
      assert(taken instanceof DelivererTakenError && taken.holder.thisProcess && taken.retryable, `got ${String(taken)}`);
      const startedTwice = await rejection(() => second.startDelivery());
      assert(startedTwice instanceof DelivererTakenError, `a second startDelivery() gave ${String(startedTwice)}`);
      await delivery.stop();
      let slow!: () => void;
      const gate = new Promise<void>((resolve) => { slow = resolve; });
      const third = world.bind({ handlers: { process: { g: world.recorder("g", [Alpha], { run: () => gate }) } } });
      await third.deliver();
      await world.publish(third, [Alpha, 3]);
      const round = third.deliver();
      await sleep(20);
      const overlap = await rejection(() => second.deliver());
      slow();
      await round;
      assert(overlap instanceof DelivererTakenError, `an overlapping deliver() gave ${String(overlap)}`);
    });

    add("a deliverer claims after the first stops, and after a claim of another process lapses", async (world) => {
      // A short lapse, so the other process's claim lapses within the sleep below, and renewals well inside it: on a
      // bus that declares multi-process every deliver() writes this process's row, and the default 5 s renewal let
      // that row lapse whenever a round outlasted the lapse, losing the instance (seen on Postgres in CI). These are
      // the multi-process group's numbers.
      setDeliveryTiming({ renewMs: 50, lapseMs: 300 });
      const first = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      const delivery = await start(world, first);
      await delivery.stop();
      const second = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      await second.deliver();
      await world.layer.transaction(async (tx) => {
        const { generation } = await ops(tx).readDeliveryState();
        await ops(tx).writeClaim({ runId: "00000000-0000-4000-8000-0000000000aa", generation: generation + 1, host: "elsewhere", pid: 4242, startedAt: new Date() });
      });
      const taken = await rejection(() => second.deliver());
      assert(taken instanceof DelivererTakenError && !taken.holder.thisProcess && taken.holder.pid === 4242 && taken.holder.host === "elsewhere", `a live claim of another process gave ${String(taken)}`);
      await sleep(400);
      await second.deliver();
    });

    add("a replaced deliverer is mesh_delivery_lost, and neither handles nor deletes afterwards", async (world) => {
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      const publisher = world.bind({});
      markNoDeliver(publisher);
      await start(world, binding);
      await world.publish(publisher, [Alpha, 1]);
      await until(() => positions(world, "h").length === 1, "the started deliverer handles the event of a deliver: false binding");
      await world.layer.transaction(async (tx) => {
        const { generation } = await ops(tx).readDeliveryState();
        await ops(tx).writeClaim({ runId: "00000000-0000-4000-8000-0000000000bb", generation: generation + 1, host: null, pid: null, startedAt: null });
      });
      const [p] = await world.publish(publisher, [Alpha, 2]);
      await sleep(150);
      assert(positions(world, "h").length === 1, "a replaced deliverer handled an event");
      assert((await world.outbox()).some((row) => row.position === p), "a replaced deliverer deleted a row");
      const other = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      const taken = await rejection(() => other.deliver());
      assert(taken instanceof DelivererTakenError && !taken.holder.thisProcess, "the lost deliverer still holds this process's place");
    });

    add("a renewal that updates no row loses the claim", async (world) => {
      setDeliveryTiming({ renewMs: 30 });
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      await start(world, binding);
      await world.layer.transaction(async (tx) => {
        const { generation } = await ops(tx).readDeliveryState();
        await ops(tx).writeClaim({ runId: "00000000-0000-4000-8000-0000000000cc", generation, host: null, pid: null, startedAt: null });
      });
      await sleep(120);
      const other = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      const taken = await rejection(() => other.deliver());
      assert(taken instanceof DelivererTakenError && !taken.holder.thisProcess, `after a failed renewal another binding of this process was to see only the other process's claim, got ${String(taken)}`);
    });

    if (!declares.has("multi-process")) {
      /** `bus` with each instance's `onClaimLost` reported to `lost`. */
      const watching = (bus: EventBus, lost: (error: Error) => void): EventBus => Object.freeze({
        manifest: bus.manifest,
        create: (core: BusCore, options: { readonly keep: "until-delivered" | "all" }) => { core.onClaimLost(lost); return bus.create(core, options); },
      });
      /** The claim's age by the database's clock. */
      const claimAge = async (layer: DataLayer) => {
        const state = await layer.transaction((tx) => ops(tx).readDeliveryState());
        return state.claim === null ? Number.POSITIVE_INFINITY : state.now.getTime() - state.claim.renewedAt.getTime();
      };

      // mesh-yd0i: the layer's queue is held for twice the lapse, as an application's transaction waiting on another
      // connection's locks holds it (the layer counts `waitMs` from the front of its queue, and on Postgres per lock).
      // Through `transaction` the renewal waited behind it past the lapse. A layer with `renewClaim` renews outside the
      // queue, so the claim stays renewed while everything else waits. The hold here is core's side of the queue (the
      // adapter's own queue and its order with its transactions are `claimRenewalConformance`'s); a layer without the
      // method (memory SQLite) has nothing to check here.
      add("a claim renewal never waits behind the layer's other transactions: the queue held for twice the lapse loses nothing", async (world) => {
        if (typeof world.layer.renewClaim !== "function") return;
        setDeliveryTiming({ renewMs: 30, lapseMs: 400 });
        let hold: Promise<void> | undefined;
        const layer: DataLayer = Object.freeze({
          ...world.layer,
          transaction: (async (run, options) => {
            while (hold) await hold;
            return world.layer.transaction(run, options);
          }) as DataLayer["transaction"],
        });
        let lost: unknown;
        const binding = bindDomain(FULL, layer, { events: { bus: watching(world.bus, (error) => { lost = error; }), keep: world.keep, load: async () => ({ handlers: { process: { h: world.recorder("h", [Alpha]) } } }) } }, world.frame);
        await start(world, binding);
        await sleep(100);
        const ages: number[] = [];
        hold = (async () => {
          for (const end = Date.now() + 800; Date.now() < end;) {
            // Read beside the held queue: the claim's age by the database's clock.
            ages.push(await claimAge(world.layer));
            await sleep(50);
          }
        })().finally(() => { hold = undefined; });
        await hold;
        assert(lost === undefined, `a queue held for twice the lapse lost the claim: ${String(lost)}`);
        assert(ages.length > 0 && Math.max(...ages) < 400, `the claim stayed renewed while the queue was held, ages ${JSON.stringify(ages)}`);
      });

      // A renewal that never settles (a connection that stopped answering) is counted from when it was issued: once the
      // claim has lapsed it is lost, instead of waiting on the renewal for good while another process may claim.
      add("a claim renewal outside the queue still unsettled when the claim lapses loses the claim with mesh_delivery_lost", async (world) => {
        setDeliveryTiming({ renewMs: 30, lapseMs: 300 });
        let hanging = false;
        let calls = 0;
        const layer: DataLayer = Object.freeze({
          ...world.layer,
          renewClaim: (runId: string, generation: number, options: { readonly deadline: number }) => {
            calls++;
            if (hanging) return new Promise<boolean>(() => {});
            return world.layer.renewClaim
              ? world.layer.renewClaim(runId, generation, options)
              : world.layer.transaction((tx) => ops(tx).renewClaim(runId, generation));
          },
        });
        let lost: unknown;
        const binding = bindDomain(FULL, layer, { events: { bus: watching(world.bus, (error) => { lost = error; }), keep: world.keep, load: async () => ({ handlers: { process: { h: world.recorder("h", [Alpha]) } } }) } }, world.frame);
        await start(world, binding);
        await sleep(100);
        assert(lost === undefined, `renewals that settle lost nothing, got ${String(lost)}`);
        assert(calls > 0, "core renewed the claim through the layer's renewClaim");
        hanging = true;
        const started = Date.now();
        await until(() => lost !== undefined, "the hanging renewal lost the claim", 3000);
        const took = Date.now() - started;
        const error = lost as unknown;
        assert(error instanceof DelivererLostError && /renewal of the claim was still unsettled when the claim lapsed/.test(error.message), String(error));
        assert(took < 300 + 30 + 500, `lost within the lapse and the grace, after ${took} ms`);
      });

      // The other side of mesh-yd0i: a transaction of this process that holds the claim's row (here a handler's, whose
      // body runs inside it) past the lapse. No other process can take the claim while it holds the row, so the
      // renewal waits for it and the deliverer stays, on every layer, as it did when the renewal went through the queue.
      add("a handler transaction that holds the claim's row past the lapse loses nothing: no other process can take the claim meanwhile", async (world) => {
        setDeliveryTiming({ renewMs: 30, lapseMs: 300 });
        let lost: unknown;
        let handled = false;
        const slow = world.recorder("h", [Alpha], { run: async () => { await sleep(700); handled = true; } });
        const binding = bindDomain(FULL, world.layer, { events: { bus: watching(world.bus, (error) => { lost = error; }), keep: world.keep, load: async () => ({ handlers: { process: { h: slow } } }) } }, world.frame);
        await start(world, binding);
        await sleep(60);
        await world.publish(binding, [Alpha, 1]);
        await until(() => handled, "the slow handler finished", 5000);
        await sleep(150);
        assert(lost === undefined, `a handler transaction held past the lapse lost the claim: ${String(lost)}`);
        const age = await claimAge(world.layer);
        assert(age < 300, `the claim was renewed once the handler's transaction ended, age ${age} ms`);
      });

      // A renewal beside the layer's own transactions must not fail them: on Postgres at SERIALIZABLE a handler
      // transaction whose FOR UPDATE on the state row waited for the renewal failed with 40001 once it committed, a
      // retryable DatabaseBusyError that ended the round, about once per renewal under steady load.
      add("a claim renewal fails none of the layer's own transactions: rounds under steady load with renewals every 30 ms see no DatabaseBusyError", async (world) => {
        setDeliveryTiming({ renewMs: 30, lapseMs: 400 });
        const busy: unknown[] = [];
        const layer: DataLayer = Object.freeze({
          ...world.layer,
          transaction: (async (run, options) => {
            try { return await world.layer.transaction(run, options); }
            catch (error) { if (error instanceof DatabaseBusyError) busy.push(error); throw error; }
          }) as DataLayer["transaction"],
        });
        let lost: unknown;
        let handled = 0;
        const handler = world.recorder("h", [Alpha], { run: async () => { await sleep(3); handled++; } });
        const binding = bindDomain(FULL, layer, { events: { bus: watching(world.bus, (error) => { lost = error; }), keep: world.keep, load: async () => ({ handlers: { process: { h: handler } } }) } }, world.frame);
        await start(world, binding);
        let n = 0;
        for (const end = Date.now() + 800; Date.now() < end;) {
          await world.publish(binding, [Alpha, ++n], [Alpha, ++n]);
          await sleep(10);
        }
        await until(() => handled === n, `every one of the ${n} events was handled`, 10_000);
        assert(lost === undefined, `the claim was lost under load: ${String(lost)}`);
        assert(busy.length === 0, `${busy.length} transactions of the layer failed beside the renewal: ${busy.slice(0, 3).map(String).join("; ")}`);
      });

      // `release` waits for a renewal in flight (`Renewals.settled`): released beside it, the release could wait on the
      // claim's row lock or fail and leave the claim to lapse instead of going at once.
      add("stop() during a claim renewal outside the queue waits for it, then releases the claim at once", async (world) => {
        if (typeof world.layer.renewClaim !== "function") return;
        setDeliveryTiming({ renewMs: 30, lapseMs: 1000 });
        let slow = false;
        let pending: Promise<boolean> | undefined;
        let settledAt = 0;
        const layer: DataLayer = Object.freeze({
          ...world.layer,
          renewClaim: (runId: string, generation: number, options: ClaimRenewalOptions) => {
            if (!slow) return world.layer.renewClaim!(runId, generation, options);
            pending = sleep(300).then(() => world.layer.renewClaim!(runId, generation, options)).finally(() => { settledAt = Date.now(); });
            return pending;
          },
        });
        const binding = bindDomain(FULL, layer, { events: { bus: world.bus, keep: world.keep, load: async () => ({ handlers: { process: { h: world.recorder("h", [Alpha]) } } }) } }, world.frame);
        const delivery = await binding.startDelivery();
        await sleep(60);
        slow = true;
        await until(() => pending !== undefined, "a slow renewal was issued", 2000);
        await delivery.stop();
        const stoppedAt = Date.now();
        assert(settledAt > 0 && settledAt <= stoppedAt, "stop() resolved before the renewal in flight settled");
        const { state } = await world.state();
        assert(state.claim === null, `stop() released the claim at once, found ${JSON.stringify(state.claim)}`);
      });
    }

    // ---- registration ----

    add("a new handler on a database with rows starts at the highest position and handles none of them", async (world) => {
      const publisher = world.bind({});
      await world.publish(publisher, [Alpha, 1], [Alpha, 2]);
      const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
      await binding.deliver();
      assert(positions(world, "h").length === 0, "a new handler handled rows published before it");
      const { handlers } = await world.state();
      assert(handlers[0]!.position === 2 && handlers[0]!.kind === "process" && JSON.stringify(handlers[0]!.events) === '["conformance.Alpha"]', `row ${JSON.stringify(handlers[0])}`);
    });

    add("a handler that gains an event handles every row of it above its position once; one that gains an event never published adopts it", async (world) => {
      const first = world.bind({ handlers: { process: { notify: world.recorder("notify", [Alpha]) } } });
      await first.deliver();
      await world.publish(first, [Beta, 1], [Alpha, 2], [Beta, 3]);
      const wider = world.bind({ handlers: { process: { notify: world.recorder("notify", [Alpha, Beta, Never]) } } });
      const info = console.info;
      const lines: string[] = [];
      console.info = (...args: unknown[]) => { lines.push(args.join(" ")); };
      try { await wider.deliver(); await wider.deliver(); } finally { console.info = info; }
      assert(JSON.stringify(positions(world, "notify")) === "[1,2,3]", `got ${JSON.stringify(positions(world, "notify"))}`);
      assert(lines.some((line) => line.includes("conformance.Beta") && line.includes("conformance.Never")), "registration reports the events a handler gained");
      const { handlers } = await world.state();
      assert(JSON.stringify(handlers[0]!.events) === '["conformance.Alpha","conformance.Beta","conformance.Never"]', "the row takes the new list");
    });

    add("renamedFrom moves the old row to the new name, kind included, and a second start changes nothing", async (world) => {
      const before = world.bind({ handlers: { process: { old: world.recorder("old", [Alpha]) } } });
      await before.deliver();
      await world.publish(before, [Alpha, 1]);
      await before.deliver();
      await world.publish(before, [Alpha, 2]);
      const info = console.info;
      const lines: string[] = [];
      console.info = (...args: unknown[]) => { lines.push(args.join(" ")); };
      try {
        const after = world.bind({ handlers: { listen: { renamed: world.recorder("renamed", [Alpha], { renamedFrom: "old" }) } } });
        await after.deliver();
        await after.deliver();
      } finally { console.info = info; }
      assert(JSON.stringify(positions(world, "renamed")) === "[2]", `got ${JSON.stringify(positions(world, "renamed"))}`);
      assert(lines.some((line) => line.includes('"renamed"') && line.includes('"old"')), "the move is reported naming both names");
      const { handlers } = await world.state();
      assert(handlers.length === 1 && handlers[0]!.name === "renamed" && handlers[0]!.kind === "listen", `rows ${JSON.stringify(handlers)}`);
    });

    add("a handler of a contributed kind is registered under its kind, fed from where its kind starts it, and its row stores what the kind names", async (world) => {
      const publisher = world.bind({});
      await world.publish(publisher, [Alpha, 1], [Alpha, 2], [Alpha, 3]);
      const kind: HandlerKind = Object.freeze({
        name: "conformance", owner: "@meshfw/runtime/testing",
        check() {}, start: async () => 0, adopt: async () => {}, stored: () => "conformance",
      });
      const kinds: string[] = [];
      const watching: EventBus = Object.freeze({
        manifest: world.bus.manifest,
        create(core: BusCore, options: Parameters<EventBus["create"]>[1]) {
          const instance = world.bus.create(core, options);
          // Forward each member rather than spread: a bus whose instance is a class keeps its methods on the prototype.
          return Object.freeze({
            start: () => instance.start(),
            stop: () => instance.stop(),
            deliver: async () => { kinds.push(...core.handlers.map((handler) => handler.kind)); return instance.deliver(); },
            ...(instance.resumeHandler ? { resumeHandler: (handler: Parameters<NonNullable<typeof instance.resumeHandler>>[0]) => instance.resumeHandler!(handler) } : {}),
          });
        },
      });
      const binding = world.bind({ handlers: { conformance: { model: { ...world.recorder("model", [Alpha]), [HANDLER_KIND]: kind } } } }, { bus: watching });
      await binding.deliver();
      assert(JSON.stringify(positions(world, "model")) === "[1,2,3]", `a handler its kind starts at 0 was to be fed rows 1, 2 and 3 in order, got ${JSON.stringify(positions(world, "model"))}`);
      assert(kinds.length > 0 && kinds.every((each) => each === "conformance"), `core.handlers was to hand the bus the kind "conformance", got ${JSON.stringify(kinds)}`);
      const { handlers } = await world.state();
      assert(handlers.length === 1 && handlers[0]!.position === 3 && handlers[0]!.kind === "conformance", `row ${JSON.stringify(handlers)}`);
    });

    add("renamedFrom with no former row starts from now; naming a registered handler, or one former name twice, is mesh_handler_option before any claim", async (world) => {
      const publisher = world.bind({});
      await world.publish(publisher, [Alpha, 1]);
      const fresh = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], { renamedFrom: "nobody" }) } } });
      await fresh.deliver();
      assert(positions(world, "h").length === 0, "a renamedFrom with no former row handled old rows");
      const { state } = await world.state();
      const still = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha]), b: world.recorder("b", [Alpha], { renamedFrom: "a" }) } } });
      const twice = world.bind({ handlers: { process: { a: world.recorder("a", [Alpha], { renamedFrom: "x" }), b: world.recorder("b", [Alpha], { renamedFrom: "x" }) } } });
      for (const binding of [still, twice]) {
        const error = await rejection(() => binding.deliver());
        assert(error instanceof HandlerOptionError && error.code === "mesh_handler_option", `got ${String(error)}`);
      }
      assert((await world.state()).state.generation === state.generation, "a refused start claimed");
    });

    add("a handler with onFailure: \"skip\" is mesh_handler_option on a bus without dead-letters, before any claim, and is registered on one that declares it", async (world) => {
      const skip = () => world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], { onFailure: "skip" as never }) } } }, { bus: testBus({ capabilities: ["ordered-delivery"] }) });
      const error = await rejection(() => skip().deliver());
      assert(error instanceof HandlerOptionError && error.code === "mesh_handler_option" && error.message.includes("needs the bus's dead-letters"), `without dead-letters: got ${String(error)}`);
      assert((await world.state()).handlers.length === 0, "a refused handler was registered");
      // The legal neighbours: onFailure "stop", or left out, on the same bus.
      for (const onFailure of ["stop", undefined] as const)
        await world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], onFailure ? { onFailure } : {}) } } }, { bus: testBus({ capabilities: ["ordered-delivery"] }) }).deliver();
      const accepted = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], { onFailure: "skip" as never }) } } }, { bus: testBus({ capabilities: ["ordered-delivery", "dead-letters"] }) });
      await accepted.deliver();
      const { handlers } = await world.state();
      assert(handlers.length === 1 && handlers[0]!.name === "h", `with dead-letters the handler was to be registered, rows ${JSON.stringify(handlers)}`);
    });

    add("an orphaned handler row is reported once in a run of deliver() rounds", async (world) => {
      setDeliveryTiming({ orphanReportMs: 60_000 });
      const before = world.bind({ handlers: { process: { gone: world.recorder("gone", [Alpha]), kept: world.recorder("kept", [Alpha]) } } });
      await before.deliver();
      const after = world.bind({ handlers: { process: { kept: world.recorder("kept", [Alpha]) } } });
      const warn = console.warn;
      const lines: string[] = [];
      console.warn = (...args: unknown[]) => { lines.push(args.join(" ")); };
      try { for (let i = 0; i < 3; i++) await after.deliver(); } finally { console.warn = warn; }
      const reports = lines.filter((line) => line.includes('"gone"'));
      assert(reports.length === 1 && reports[0]!.includes("mesh events forget gone"), `reports: ${JSON.stringify(lines)}`);
      // In delivery from several processes a row is an orphan only when no live process registers it (rule K5).
      const why = declares.has("multi-process") ? "is registered by no live process" : "is not registered by this deliverer";
      assert(reports[0]!.includes(why), `the report says the handler ${why}: ${reports[0]}`);
    });

    // ---- dead-letters ----

    if (declares.has("dead-letters")) {
      const failures = (world: World, handler: string) => world.layer.transaction((tx) => (tx as DataOperations & FailureOperations).readFailures(handler, null, 1000));
      const warnings = async <T>(run: () => Promise<T>): Promise<{ result: T; lines: string[] }> => {
        const warn = console.warn;
        const lines: string[] = [];
        console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
        try { return { result: await run(), lines }; } finally { console.warn = warn; }
      };
      /** A handler that records each event and throws for the positions in `broken` (`retryable` as given). */
      const breaking = (world: World, name: string, broken: Set<number>, extra: Partial<Handler<object>> = {}, retryable?: boolean) => world.recorder(name, [Alpha], {
        onFailure: "skip" as never, ...extra,
        run: (event) => { if (broken.has(event.position)) throw Object.assign(new Error(`down at ${event.position}`), retryable === undefined ? {} : { retryable }); },
      });

      for (const kind of ["process", "listen"] as const) {
        add(`dead letters: a ${kind} skip handler whose retries are used up has the event set aside whole, its progress moved past it, one warning, and handles the next row`, async (world) => {
          const broken = new Set<number>();
          const binding = world.bind({ handlers: { [kind]: { h: breaking(world, "h", broken) } } });
          await binding.deliver();
          const [p1, p2, p3] = await world.publish(binding, [Alpha, 1], [Alpha, 2], [Alpha, 3]);
          broken.add(p2!);
          const { lines } = await warnings(() => binding.deliver());
          // One try and the schedule's two retries, then the set-aside; the rows on either side are handled once.
          assert(JSON.stringify(positions(world, "h")) === JSON.stringify([p1, p2, p2, p2, p3]), `got ${JSON.stringify(positions(world, "h"))}`);
          const rows = await failures(world, "h");
          assert(rows.length === 1, `one event was to be set aside, got ${rows.length}`);
          const [row] = rows as [FailureRow];
          const stored = (await world.outbox()).find((each) => each.position === p2) ?? row;
          assert(row.position === p2 && row.handler === "h" && row.name === "conformance.Alpha" && row.entity === "conformance.Thing" && (row.payload as Fields).n === 2
            && row.id === stored.id && JSON.stringify(row.key) === JSON.stringify({ id: "k2" }), `the failure row is ${JSON.stringify(row)}`);
          assert(row.error.code === null && row.error.message === `down at ${p2}`, `its error is ${JSON.stringify(row.error)}`);
          const set = lines.filter((line) => line.includes("set aside"));
          assert(set.length === 1 && set[0]!.includes('"h"') && set[0]!.includes(`position ${p2}`) && set[0]!.includes("conformance.Alpha") && set[0]!.includes(`down at ${p2}`)
            && set[0]!.includes('retryFailed("h")'), `one warning naming the handler, position, event, error and retryFailed, got ${JSON.stringify(lines)}`);
          const { handlers } = await world.state();
          assert(handlers.find((each) => each.name === "h")!.position === p3, "the handler's progress was to be past every row");
          // DL6: the failure row outlives its outbox row.
          if (world.keep === "until-delivered") assert((await world.outbox()).length === 0, "every row was passed and was to be deleted");
          await binding.deliver();
          assert((await failures(world, "h")).length === 1 && positions(world, "h").length === 5, "a second round set aside or handled again");
        });
      }

      add("dead letters: an error with retryable: false is set aside at once, with its code, and no retry", async (world) => {
        const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], {
          onFailure: "skip" as never,
          run: () => { throw new ForbiddenError({ entity: "conformance.Thing", action: "make", policies: [], reason: "failed", breakdown: [] } as never); },
        }) } } });
        await binding.deliver();
        const [p] = await world.publish(binding, [Alpha, 1]);
        await warnings(() => binding.deliver());
        assert(positions(world, "h").length === 1, `a non-retryable error was retried: ${JSON.stringify(positions(world, "h"))}`);
        const rows = await failures(world, "h");
        const code = new ForbiddenError({ entity: "conformance.Thing", action: "make", policies: [], reason: "failed", breakdown: [] } as never).code;
        assert(rows.length === 1 && rows[0]!.position === p && rows[0]!.error.code === code, `got ${JSON.stringify(rows.map((row) => [row.position, row.error]))}`);
      });

      add("dead letters: a process skip handler that published and then threw has none of its events in the outbox after the set-aside", async (world) => {
        const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], {
          onFailure: "skip" as never,
          run: async () => {
            await world.layer.transaction((tx) => publishEvent(tx, undefined, { entity: "conformance.Thing", action: "echo", key: { id: "e" }, at: "conformance" }, new Echo({ n: 9 }), {}, CLOCK));
            throw Object.assign(new Error("after the publish"), { retryable: false });
          },
        }) }, listen: { watch: world.recorder("watch", [Echo]) } } });
        await binding.deliver();
        await world.publish(binding, [Alpha, 1]);
        await warnings(() => binding.deliver());
        await binding.deliver();
        assert((await failures(world, "h")).length === 1, "the event was to be set aside");
        assert(!(await world.outbox()).some((row) => row.name === "conformance.Echo") && positions(world, "watch").length === 0, "an event the failed body published was committed");
      });

      add("dead letters: a row no declared event matches stops a skip handler and is never set aside", async (world) => {
        const before = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha]) } } });
        await before.deliver();
        const [beta] = await world.publish(before, [Beta, 1]);
        const after = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha], { onFailure: "skip" as never }) } } }, { domain: WITHOUT_BETA });
        const error = await deliverRejects(after);
        assert(error.stopped.length === 1 && error.stopped[0]!.cause instanceof EventUndeclaredError && error.stopped[0]!.position === beta, `got ${JSON.stringify(error.stopped.map((stop) => [stop.position, String(stop.cause)]))}`);
        assert((await failures(world, "h")).length === 0, "an undeclared row was set aside");
        assert((await world.outbox()).some((row) => row.position === beta), "the undeclared row was deleted");
      });

      add("dead letters: the set-aside and the progress commit together: a progress write that fails leaves no failure row, and the next round sets it aside", async (world) => {
        let armed = true;
        const wrap = (tx: DataOperations): DataOperations => {
          let wrote = false;
          const fail = (name: string) => async (...args: unknown[]) => {
            if (armed && wrote) { armed = false; throw new Error("the progress write failed"); }
            return (tx as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!(...args);
          };
          // The operations object may be frozen: the stubs sit on an object whose prototype it is.
          return Object.create(tx, {
            writeFailure: { value: async (row: unknown) => { const done = await (tx as DataOperations & FailureOperations).writeFailure(row as never); wrote = true; return done; } },
            writeHandlerProgress: { value: fail("writeHandlerProgress") },
            writeHandlerLease: { value: fail("writeHandlerLease") },
          }) as DataOperations;
        };
        const layer: DataLayer = {
          database: world.layer.database,
          readOutbox: (after, limit) => world.layer.readOutbox!(after, limit),
          refuseIfFailed: () => world.layer.refuseIfFailed(),
          close: () => Promise.resolve(),
          transaction: (run, options) => world.layer.transaction((tx) => run(wrap(tx)), options),
        };
        const config: EventsConfig = { bus: world.bus, keep: world.keep, load: async () => ({ handlers: { process: { h: breaking(world, "h", new Set([1]), {}, false) } } }) };
        const binding = bindDomain(FULL, layer, { events: config }, world.frame);
        await binding.deliver();
        const [p] = await world.publish(binding, [Alpha, 1]);
        const error = await deliverRejects(binding);
        assert(error.stopped.length === 1 && String((error.stopped[0]!.cause as Error)?.message).includes("the progress write failed"), `the failed set-aside was to stop the handler, got ${JSON.stringify(error.stopped.map((stop) => String(stop.cause)))}`);
        assert((await failures(world, "h")).length === 0, "the failure row committed without its progress");
        assert((await world.state()).handlers.find((row) => row.name === "h")!.position < p!, "the progress moved without its failure row");
        await warnings(() => binding.deliver());
        assert((await failures(world, "h")).length === 1 && (await world.state()).handlers.find((row) => row.name === "h")!.position === p, "the next round was to set the event aside");
      });

      for (const kind of ["process", "listen"] as const) add(`dead letters: retryFailed replays a ${kind} handler's set-aside events in position order, removes each it handles, and stops at the first that fails again, keeping it and the later ones`, async (world) => {
        const broken = new Set<number>();
        const binding = world.bind({ handlers: { [kind]: { h: breaking(world, "h", broken, {}, false) } } });
        await binding.deliver();
        const published = await world.publish(binding, [Alpha, 1], [Alpha, 2], [Alpha, 3], [Alpha, 4]);
        for (const p of published) broken.add(p);
        await warnings(() => binding.deliver());
        assert((await failures(world, "h")).length === 4, "four events were to be set aside");
        world.seen.clear();
        // The first two now pass, the third still fails: the call stops there.
        broken.delete(published[0]!);
        broken.delete(published[1]!);
        const result = await retryFailed(binding, "h");
        assert(result.handled === 2 && result.failed !== null && result.failed.position === published[2] && result.failed.handler === "h" && result.failed.event === "conformance.Alpha"
          && (result.failed.cause as Error).message === `down at ${published[2]}`, `got ${JSON.stringify({ handled: result.handled, failed: result.failed && { ...result.failed, cause: String(result.failed.cause) } })}`);
        assert(JSON.stringify(positions(world, "h")) === JSON.stringify(published.slice(0, 3)), `the handler ran on ${JSON.stringify(positions(world, "h"))}, in order, and not on the fourth`);
        assert(JSON.stringify((await failures(world, "h")).map((row) => row.position)) === JSON.stringify(published.slice(2)), "the handled rows were to be removed, the failed one and the later kept");
        broken.clear();
        const rest = await retryFailed(binding, "h");
        assert(rest.handled === 2 && rest.failed === null && (await failures(world, "h")).length === 0, `the second call was to handle the rest, got ${JSON.stringify(rest)}`);
        const empty = await retryFailed(binding, "h");
        assert(empty.handled === 0 && empty.failed === null, "a call with nothing set aside resolves with nothing handled");
      });

      add("dead letters: two bindings of one process that start delivery together with a skip handler: one claims, the other is mesh_delivery_taken", async (world) => {
        const module = () => ({ handlers: { process: { h: world.recorder("h", [Alpha], { onFailure: "skip" as never }) } } });
        const first = world.bind(module());
        const second = world.bind(module());
        // The start checks the layer's failure operations in a transaction before it claims: the in-process guard
        // must hold across that await.
        const settled = await Promise.allSettled([start(world, first), start(world, second)]);
        const taken = settled.filter((each) => each.status === "rejected");
        assert(settled.filter((each) => each.status === "fulfilled").length === 1 && taken.length === 1
          && taken[0]!.reason instanceof DelivererTakenError && taken[0]!.reason.holder.thisProcess, `got ${JSON.stringify(settled.map((each) => each.status === "fulfilled" ? "started" : String(each.reason)))}`);
      });

      if (!declares.has("multi-process")) for (const kind of ["process", "listen"] as const) add(`dead letters: a ${kind} handler replayed by retryFailed whose claim moves to another process while its body runs: the call rejects with mesh_delivery_lost and keeps the event it had not removed`, async (world) => {
        const fails = new Set<number>();
        let moved = false;
        const binding = world.bind({ handlers: { [kind]: { h: world.recorder("h", [Alpha], { onFailure: "skip" as never, run: async (event) => {
          if (fails.has(event.position)) throw Object.assign(new Error("down"), { retryable: false });
          if (moved) return;
          moved = true;
          await world.layer.transaction(async (tx) => {
            const { generation } = await ops(tx).readDeliveryState();
            await ops(tx).writeClaim({ runId: "00000000-0000-4000-8000-0000000000dd", generation: generation + 1, host: "elsewhere", pid: 4242, startedAt: new Date() });
          });
        } }) } } });
        await binding.deliver();
        const published = await world.publish(binding, [Alpha, 1], [Alpha, 2]);
        for (const p of published) fails.add(p);
        await warnings(() => binding.deliver());
        assert((await failures(world, "h")).length === 2, "both events were to be set aside");
        fails.clear();
        const lost = await rejection(() => retryFailed(binding, "h"));
        assert(lost instanceof DelivererLostError, `retryFailed was to reject with mesh_delivery_lost, got ${String(lost)}`);
        // A process body commits with the removal it shares a transaction with, and the next event's fence fails; a
        // listen body runs outside, and the transaction that would remove its row is the one fenced.
        const kept = (await failures(world, "h")).map((row) => row.position);
        const expected = kind === "process" ? published.slice(1) : published;
        assert(JSON.stringify(kept) === JSON.stringify(expected), `the rows kept were ${JSON.stringify(kept)}, expected ${JSON.stringify(expected)}`);
        assert(positions(world, "h").filter((p) => published.includes(p)).length === 2 + 1, `the handler ran after the claim moved: ${JSON.stringify(positions(world, "h"))}`);
      });

      add("dead letters: a listen handler replayed by retryFailed runs outside any transaction, and its row is removed after", async (world) => {
        const broken = new Set<number>([1]);
        let joined: boolean | undefined;
        const binding = world.bind({ handlers: { listen: { mail: breaking(world, "mail", broken, { }, false) } } });
        await binding.deliver();
        await world.publish(binding, [Alpha, 1]);
        await warnings(() => binding.deliver());
        broken.clear();
        const replaying = world.bind({ handlers: { listen: { mail: world.recorder("mail", [Alpha], { onFailure: "skip" as never, run: () => { joined = world.layer.refuseIfFailed(); } }) } } });
        const result = await retryFailed(replaying, "mail");
        assert(result.handled === 1 && joined === false && (await failures(world, "mail")).length === 0, `got ${JSON.stringify(result)}, joined ${String(joined)}`);
      });

      add("dead letters: a set-aside event the handler no longer lists, or that no declared event matches, ends retryFailed as failed and is kept", async (world) => {
        const binding = world.bind({ handlers: { process: { h: world.recorder("h", [Alpha, Beta], { onFailure: "skip" as never, run: () => { throw Object.assign(new Error("down"), { retryable: false }); } }) } } });
        await binding.deliver();
        const [a, b] = await world.publish(binding, [Alpha, 1], [Beta, 2]);
        await warnings(() => binding.deliver());
        assert((await failures(world, "h")).length === 2, "both events were to be set aside");
        // The handler now lists Beta only: the Alpha row, first in order, is not run.
        const narrowed = world.bind({ handlers: { process: { h: world.recorder("h", [Beta], { onFailure: "skip" as never }) } } });
        world.seen.clear();
        const unlisted = await retryFailed(narrowed, "h");
        assert(unlisted.handled === 0 && unlisted.failed?.position === a && unlisted.failed!.cause instanceof FrameworkError
          && (unlisted.failed!.cause as Error).message.includes("no longer lists") && (unlisted.failed!.cause as Error).message.includes("conformance.Alpha"), `got ${JSON.stringify(unlisted.failed && String(unlisted.failed.cause))}`);
        assert(positions(world, "h").length === 0 && (await failures(world, "h")).length === 2, "an unlisted set-aside event was run or removed");
        // A build that no longer declares Alpha.
        const moved = world.bind({ handlers: { process: { h: world.recorder("h", [Beta], { onFailure: "skip" as never }) } } }, { domain: { Beta, Never, Echo } });
        const undeclared = await retryFailed(moved, "h");
        assert(undeclared.failed?.position === a && undeclared.failed!.cause instanceof EventUndeclaredError, `got ${JSON.stringify(undeclared.failed && String(undeclared.failed.cause))}`);
        assert((await failures(world, "h")).length === 2, "an undeclared set-aside event was removed");
        void b;
      });

      add("dead letters: retryFailed is refused on a binding with { deliver: false }, one with no bus, for an unknown handler, and while another process holds the claim", async (world) => {
        const module = { handlers: { process: { h: world.recorder("h", [Alpha], { onFailure: "skip" as never }) } } };
        const quiet = world.bind(module);
        markNoDeliver(quiet);
        const noBus = bindDomain(FULL, world.layer, { events: { keep: world.keep, load: async () => module } }, world.frame);
        for (const binding of [quiet, noBus]) {
          const error = await rejection(() => retryFailed(binding, "h"));
          assert(error instanceof FrameworkError && error.message.startsWith("retryFailed was called in a process that does not deliver"), `got ${String(error)}`);
        }
        const unknown = await rejection(() => retryFailed(world.bind(module), "nobody"));
        assert(unknown instanceof FrameworkError && unknown.message.includes('no handler named "nobody"') && unknown.message.includes("the handlers are h"), `got ${String(unknown)}`);
        const { state } = await world.state();
        await world.layer.transaction((tx) => ops(tx).writeClaim({ runId: "00000000-0000-4000-8000-00000000f00d", generation: state.generation + 1, host: "elsewhere", pid: 4242, startedAt: null }));
        const taken = await rejection(() => retryFailed(world.bind(module), "h"));
        assert(taken instanceof DelivererTakenError && taken.holder.pid === 4242, `got ${String(taken)}`);
      });

      for (const started of [false, true]) {
        add(`dead letters: a second retryFailed for the same handler while one runs in this process is refused${started ? ", with delivery started; one for another handler is not" : "; one for another handler is mesh_delivery_taken, since the first holds the claim it took for the call"}`, async (world) => {
          let release!: () => void;
          const gate = new Promise<void>((resolve) => { release = resolve; });
          let blocking = false;
          const fails = new Set<number>([1]);
          const binding = world.bind({ handlers: { process: {
            h: world.recorder("h", [Alpha], { onFailure: "skip" as never, run: async (event) => { if (fails.has(event.position)) throw Object.assign(new Error("down"), { retryable: false }); if (blocking) await gate; } }),
            other: world.recorder("other", [Alpha], { onFailure: "skip" as never, run: (event) => { if (fails.has(event.position)) throw Object.assign(new Error("down"), { retryable: false }); } }),
          } } });
          await binding.deliver();
          await world.publish(binding, [Alpha, 1]);
          await warnings(() => binding.deliver());
          if (started) await start(world, binding);
          fails.clear();
          blocking = true;
          const first = retryFailed(binding, "h");
          await until(() => (world.seen.get("h") ?? []).length >= 2, "the first retryFailed runs its handler");
          const second = await rejection(() => retryFailed(binding, "h"));
          assert(second instanceof FrameworkError && second.message === 'retryFailed("h") is already running in this process: two runs would handle one set-aside event twice', `got ${String(second)}`);
          // With delivery started, another handler's call is not refused; it waits for the layer's transaction the first
          // one's body holds. Without, the first call holds this process's place for the claim it took.
          const other = started ? retryFailed(binding, "other") : undefined;
          if (!started) {
            const taken = await rejection(() => retryFailed(binding, "other"));
            assert(taken instanceof DelivererTakenError && taken.holder.thisProcess, `another handler's retryFailed without started delivery gave ${String(taken)}`);
          }
          release();
          const result = await first;
          if (other) {
            const handled = await other;
            assert(handled.handled === 1, `another handler's retryFailed was to run under the started claim, got ${JSON.stringify(handled)}`);
          }
          assert(result.handled === 1 && result.failed === null, `got ${JSON.stringify(result)}`);
          // The guard is released: a later call runs.
          assert((await retryFailed(binding, "h")).handled === 0, "a later call was refused");
        });
      }

      add("dead letters: a renamedFrom take-over moves the handler's set-aside events, and retryFailed under the new name replays them", async (world) => {
        const before = world.bind({ handlers: { process: { old: world.recorder("old", [Alpha], { onFailure: "skip" as never, run: () => { throw Object.assign(new Error("down"), { retryable: false }); } }) } } });
        await before.deliver();
        const [p] = await world.publish(before, [Alpha, 1]);
        await warnings(() => before.deliver());
        assert((await failures(world, "old")).length === 1, "the event was to be set aside under the old name");
        const after = world.bind({ handlers: { listen: { renamed: world.recorder("renamed", [Alpha], { onFailure: "skip" as never, renamedFrom: "old" }) } } });
        const info = console.info;
        console.info = () => {};
        try { await after.deliver(); } finally { console.info = info; }
        assert((await failures(world, "old")).length === 0 && (await failures(world, "renamed")).length === 1, "the failure row was to move with the progress row");
        const result = await retryFailed(after, "renamed");
        assert(result.handled === 1 && JSON.stringify(positions(world, "renamed")) === JSON.stringify([p]), `got ${JSON.stringify(result)}`);
      });

      add("dead letters: a set-aside event stored under a former FQN is read through the rename map when retryFailed replays it", async (world) => {
        const before = world.bind({ handlers: { process: { h: world.recorder("h", [Beta], { onFailure: "skip" as never, run: () => { throw Object.assign(new Error("down"), { retryable: false }); } }) } } });
        await before.deliver();
        await world.publish(before, [Beta, 1]);
        await warnings(() => before.deliver());
        const after = world.bind({ handlers: { process: { h: world.recorder("h", [MovedBeta as typeof Alpha], { onFailure: "skip" as never }) } } }, { domain: MOVED_BETA, renamed: RENAMES });
        world.seen.clear();
        const result = await retryFailed(after, "h");
        const seen = world.seen.get("h") ?? [];
        assert(result.handled === 1 && seen.length === 1 && seen[0]!.name === "conformance.moved.Beta" && seen[0]!.payload instanceof MovedBeta, `got ${JSON.stringify(result)} and ${JSON.stringify(seen.map((event) => event.name))}`);
      });

      add("dead letters: core.setAside refuses a stop handler, a busy or lost error handed as the failure, and an undeclared row, writing nothing", async (world) => {
        let core: BusCore | undefined;
        const watching: EventBus = Object.freeze({ manifest: world.bus.manifest, create(given: BusCore, options: Parameters<EventBus["create"]>[1]) { core = given; return world.bus.create(given, options); } });
        const binding = world.bind({ handlers: { process: { skip: world.recorder("skip", [Alpha], { onFailure: "skip" as never }), stop: world.recorder("stop", [Alpha]) } } }, { bus: watching });
        const [p, b] = await world.publish(binding, [Alpha, 1], [Beta, 2]);
        await start(world, binding);
        const row = (await core!.rows(0, 10)).rows.find((each) => each.position === p)!;
        const betaRow = (await core!.rows(0, 10)).rows.find((each) => each.position === b)!;
        const skip = core!.handlers.find((handler) => handler.name === "skip")!;
        const stop = core!.handlers.find((handler) => handler.name === "stop")!;
        const refusals = [
          [() => core!.setAside(stop, row, new Error("x")), 'whose onFailure is "stop"'],
          [() => core!.setAside(skip, row, new DatabaseBusyError("db", 0)), "mesh_database_busy as the failure"],
          [() => core!.setAside(skip, row, new DelivererLostError("db", "test")), "mesh_delivery_lost as the failure"],
          [() => core!.setAside(skip, row, new HandlerLostError("skip", "taken", 0, "test")), "mesh_handler_lost as the failure"],
          [() => core!.setAside(skip, betaRow, new Error("x")), "which does not list it"],
        ] as const;
        for (const [run, text] of refusals) {
          const error = await rejection(run);
          assert(error instanceof FrameworkError && error.message.includes(text), `expected a FrameworkError with ${JSON.stringify(text)}, got ${String(error)}`);
        }
        const undeclared = await rejection(() => core!.setAside(skip, { ...row, name: "conformance.Gone" }, new Error("x")));
        assert(undeclared instanceof EventUndeclaredError, `an undeclared row was to be mesh_outbox_undeclared_event, got ${String(undeclared)}`);
        assert((await failures(world, "skip")).length === 0 && (await failures(world, "stop")).length === 0, "a refused set-aside wrote a failure row");
      });
    }

    // ---- replay ----

    if (declares.has("replay")) {
      add("replay: rows(after) reads from any kept position", async (world) => {
        let read: number[] = [];
        const bus = fakeBus(async (core) => { read = (await core.rows(1, 10)).rows.map((row) => row.position); });
        const publisher = world.bind({});
        await world.publish(publisher, [Alpha, 1], [Beta, 2], [Alpha, 3]);
        await world.bind({}, { bus }).deliver();
        assert(JSON.stringify(read) === "[2,3]", `got ${JSON.stringify(read)}`);
      });
    }

    // ---- subscribe ----

    if (declares.has("subscribe")) {
      const received = () => {
        const list: EventRecord[] = [];
        return { list, callback: (event: EventRecord) => { list.push(event); }, positions: () => list.map((event) => event.position) };
      };

      add("listSubscriptions: lists none, one and several persisted subscriptions, their acknowledged progress, and excludes forgotten ones", async (world) => {
        const binding = world.bind({});
        const other = world.bind({});
        assert(JSON.stringify(await listSubscriptions(other)) === "[]", "a fresh database lists no subscriptions");
        const got = received();
        const z = await subscribe(binding, { name: "z", after: 0 }, got.callback);
        const first = await listSubscriptions(other);
        assert(JSON.stringify(first) === '[{"name":"z","position":0}]', `one subscription: ${JSON.stringify(first)}`);
        assert(Object.isFrozen(first) && Object.isFrozen(first[0]), "the list and its entries are frozen snapshots");
        await world.publish(binding, [Alpha, 1], [Alpha, 2]);
        await binding.deliver();
        await until(() => got.list.length === 2, "both rows reach the callback");
        await z.ack(1);
        const a = await subscribe(binding, { name: "a", after: 1 }, () => {});
        await z.close();
        const listed = await listSubscriptions(other);
        assert(JSON.stringify(listed) === '[{"name":"a","position":1},{"name":"z","position":1}]', `open and closed, by acknowledged position not read cursor: ${JSON.stringify(listed)}`);
        assert(first[0]!.position === 0, "a later acknowledgement did not change the earlier snapshot");
        await forgetSubscription(binding, "z");
        assert(JSON.stringify(await listSubscriptions(other)) === '[{"name":"a","position":1}]', "forgotten z is absent");
        await a.close();
        await forgetSubscription(binding, "a");
        assert(JSON.stringify(await listSubscriptions(other)) === "[]", "forgetting every subscription empties the list");
      });

      add("subscribe: a subscription opened on a backlog larger than a page, while commits land during each read, gets every position once, in order", async (world) => {
        const binding = world.bind({});
        const backlog: [typeof Alpha, number][] = Array.from({ length: 250 }, (_, i) => [Alpha, i + 1]);
        await world.publish(binding, ...backlog);
        const got = received();
        await start(world, binding);
        const subscription = await subscribe(binding, { name: "feed", after: 0 }, got.callback);
        let n = 251;
        for (let i = 0; i < 20; i++) { await world.publish(binding, [Alpha, n++]); await sleep(2); }
        await until(() => got.list.length >= 270, "every row reaches the subscription");
        await sleep(50);
        assert(JSON.stringify(got.positions()) === JSON.stringify(Array.from({ length: 270 }, (_, i) => i + 1)), `got ${got.list.length} rows, first gap at ${got.positions().findIndex((p, i) => p !== i + 1)}`);
        await subscription.close();
      });

      add("subscribe: a filter that drops every row still moves the cursor, and the pass moves the acknowledged position, so deletion passes it", async (world) => {
        const binding = world.bind({});
        const got = received();
        const subscription = await subscribe(binding, { name: "never", names: ["conformance.Never"] }, got.callback);
        await world.publish(binding, [Alpha, 1], [Beta, 2]);
        await binding.deliver();
        await binding.deliver();
        const { state, subscriptions } = await world.state();
        assert(got.list.length === 0, "a filtered row reached the callback");
        assert(subscriptions[0]!.position === 2, `acknowledged position ${subscriptions[0]!.position}`);
        assert(state.deletedThrough === (world.keep === "all" ? 0 : 2), `deleted through ${state.deletedThrough}`);
        await subscription.close();
      });

      add("subscribe: an unacknowledged row is never deleted, ack(p) lets deletion pass p, and a reopen gets every unacknowledged row again whatever after it passes", async (world) => {
        const binding = world.bind({});
        const got = received();
        let subscription = await subscribe(binding, { name: "s", after: 0 }, got.callback);
        await world.publish(binding, [Alpha, 1], [Alpha, 2], [Alpha, 3]);
        await binding.deliver();
        await until(() => got.list.length === 3, "three rows are handed over");
        await binding.deliver();
        assert((await world.outbox()).length === 3, "an unacknowledged row was deleted");
        await subscription.ack(2);
        await binding.deliver();
        const kept = (await world.outbox()).map((row) => row.position);
        assert(JSON.stringify(kept) === (world.keep === "all" ? "[1,2,3]" : "[3]"), `kept ${JSON.stringify(kept)}`);
        await subscription.close();
        const again = received();
        subscription = await subscribe(binding, { name: "s", after: 0 }, again.callback);
        await binding.deliver();
        await until(() => again.list.length === 1, "the unacknowledged row is handed again");
        assert(JSON.stringify(again.positions()) === "[3]", `reopen got ${JSON.stringify(again.positions())}`);
        await subscription.close();
      });

      add("subscribe: a first open behind the deleted-through position or above the highest is refused and writes no row", async (world) => {
        const binding = world.bind({});
        await world.publish(binding, [Alpha, 1], [Alpha, 2]);
        await world.layer.transaction(async (tx) => { await tx.deleteOutboxThrough!(1); });
        const behind = await rejection(() => subscribe(binding, { name: "s", after: 0 }, () => {}));
        const ahead = await rejection(() => subscribe(binding, { name: "s", after: 9 }, () => {}));
        assert(behind instanceof EventsDeletedError && ahead instanceof CursorAheadError, `got ${String(behind)} and ${String(ahead)}`);
        assert((await world.state()).subscriptions.length === 0, "a refused open wrote a row");
        const subscription = await subscribe(binding, { name: "s", after: 1 }, () => {});
        await subscription.close();
      });

      add("subscribe: a reopen with another filter is a FrameworkError until forgetSubscription drops the row; forgetSubscription refuses an open one", async (world) => {
        const binding = world.bind({});
        const subscription = await subscribe(binding, { name: "s", names: ["conformance.Alpha"] }, () => {});
        assert(await rejection(() => forgetSubscription(binding, "s")) instanceof FrameworkError, "forgetSubscription dropped an open subscription");
        await subscription.close();
        assert(await rejection(() => subscribe(binding, { name: "s", names: ["conformance.Beta"] }, () => {})) instanceof FrameworkError, "a reopen with another filter");
        await forgetSubscription(binding, "s");
        assert((await world.state()).subscriptions.length === 0, "forgetSubscription left the row");
        await (await subscribe(binding, { name: "s", names: ["conformance.Beta"] }, () => {})).close();
      });

      add("subscribe, the rename map: a closed subscription whose stored filter names a former FQN is not moved past the rows it takes, and a reopen with the new name resumes from its acknowledged position", async (world) => {
        const before = world.bind({});
        const got = received();
        let subscription = await subscribe(before, { name: "s", names: ["conformance.Beta"], after: 0 }, got.callback);
        await world.publish(before, [Beta, 1]);
        await before.deliver();
        await until(() => got.list.length === 1, "the first row is handed over");
        await subscription.ack(1);
        await subscription.close();
        await world.publish(before, [Alpha, 2], [Beta, 3], [Alpha, 4]);
        const after = world.bind({}, { domain: MOVED_BETA, renamed: RENAMES });
        await after.deliver();
        let { state, subscriptions } = await world.state();
        assert(subscriptions[0]!.position === 2, `the pass moved the closed subscription to ${subscriptions[0]!.position}, past a row its filter takes`);
        assert(state.deletedThrough <= 2 && (await world.outbox()).some((row) => row.position === 3), `a row the closed subscription takes was deleted (deleted through ${state.deletedThrough})`);
        const old = await rejection(() => subscribe(after, { name: "s", names: ["conformance.Beta"] }, () => {}));
        assert(old instanceof FrameworkError && old.message.includes("it was renamed to conformance.moved.Beta (events.renamed)"), `a reopen with the former FQN: ${String(old)}`);
        const again = received();
        subscription = await subscribe(after, { name: "s", names: ["conformance.moved.Beta"] }, again.callback);
        await after.deliver();
        await until(() => again.list.length === 1, "the row stored under the former FQN is handed again");
        assert(JSON.stringify(again.positions()) === "[3]" && again.list[0]!.name === "conformance.moved.Beta" && again.list[0]!.payload instanceof MovedBeta, `the reopen got ${JSON.stringify(again.positions())}`);
        ({ state, subscriptions } = await world.state());
        assert(JSON.stringify(subscriptions[0]!.filter.names) === '["conformance.moved.Beta"]', `the row's filter is ${JSON.stringify(subscriptions[0]!.filter)}`);
        await subscription.close();
      });

      add("subscribe: ack above what was handed, ack on a closed handle, a second open under an open name and an open with no name are FrameworkErrors", async (world) => {
        const binding = world.bind({});
        const got = received();
        const subscription = await subscribe(binding, { name: "s", after: 0 }, got.callback);
        await world.publish(binding, [Alpha, 1]);
        await binding.deliver();
        await until(() => got.list.length === 1, "the row is handed over");
        assert(await rejection(() => subscription.ack(2)) instanceof FrameworkError, "ack above what was handed");
        assert(await rejection(() => subscribe(binding, { name: "s" }, () => {})) instanceof FrameworkError, "a second open under an open name");
        assert(await rejection(() => subscribe(binding, { name: "" }, () => {})) instanceof FrameworkError, "an open with no name");
        await subscription.close();
        assert(await rejection(() => subscription.ack(1)) instanceof FrameworkError, "ack on a closed handle");
      });

      add("subscribe: close() and an ended stream clear the open flag and write seenAt", async (world) => {
        const binding = world.bind({});
        const subscription = await subscribe(binding, { name: "s" }, () => {});
        const opened = (await world.state()).subscriptions[0]!;
        assert(opened.open, "an open subscription's row is open");
        await sleep(10);
        await subscription.close();
        const closed = (await world.state()).subscriptions[0]!;
        assert(!closed.open && closed.seenAt.getTime() > opened.seenAt.getTime(), `row ${JSON.stringify(closed)}`);
        const ended = await subscribe(binding, { name: "t", after: 0 }, () => { throw new Error("callback failed"); });
        await world.publish(binding, [Alpha, 1]);
        await binding.deliver();
        const cause = await ended.done;
        assert(cause instanceof Error && cause.message === "callback failed", `the stream ended with ${String(cause)}`);
        assert(!(await world.state()).subscriptions.find((row) => row.name === "t")!.open, "an ended stream left the row open");
      });

      add("subscribe: ack writes the position and the database's now as seenAt", async (world) => {
        const binding = world.bind({});
        const got = received();
        const subscription = await subscribe(binding, { name: "s", after: 0 }, got.callback);
        await world.publish(binding, [Alpha, 1], [Alpha, 2]);
        await binding.deliver();
        await until(() => got.list.length === 2, "two rows are handed over");
        const before = (await world.state()).subscriptions[0]!;
        await sleep(10);
        await subscription.ack(1);
        const acked = (await world.state()).subscriptions[0]!;
        assert(acked.position === 1 && acked.open, `row ${JSON.stringify(acked)}`);
        assert(acked.seenAt.getTime() > before.seenAt.getTime(), `seenAt stayed at ${before.seenAt.toISOString()} through ack`);
        await subscription.close();
      });

      add("subscribe: a round that runs while subscribe writes the row does not feed it; it then reads from its row's position", async (world) => {
        const publisher = world.bind({});
        await world.publish(publisher, [Alpha, 1], [Alpha, 2]);
        const got = received();
        let opening = -1;
        let cursors: number[] = [];
        let opened: Subscription | undefined;
        const bus = fakeBus(async (core) => {
          // subscribe reserves the name in the registry before its first await, then writes the row
          const pending = subscribe(binding, { name: "s" }, got.callback);
          opening = core.subscriptions().length;
          opened = await pending;
          cursors = core.subscriptions().map((subscription) => subscription.cursor);
          await world.publish(publisher, [Alpha, 3]);
          for (const subscription of core.subscriptions()) await subscription.feed(await core.rows(subscription.cursor, 10));
          await core.deletionPass();
        });
        const binding = world.bind({}, { bus });
        await binding.deliver();
        assert(opening === 0, `a round fed a subscription still writing its row (${opening} listed)`);
        assert(JSON.stringify(cursors) === "[2]", `the opened subscription's cursor: ${JSON.stringify(cursors)}`);
        await until(() => got.list.length === 1, "the row published after the open is handed over");
        assert(JSON.stringify(got.positions()) === "[3]", `got ${JSON.stringify(got.positions())}`);
        await opened!.close();
      });

      add("subscribe: a stop while subscribe writes the row ends the stream with null and leaves the row closed", async (world) => {
        const bus = fakeBus(async () => {});
        const binding = world.bind({}, { bus });
        const delivery = await start(world, binding);
        // hold the layer, so subscribe's transaction waits behind it while the stop runs. The holder's callback
        // starts only once the layer has begun the transaction (on a networked server, several round trips), so
        // the check waits for it to enter before going on: `release` is assigned there.
        let release!: () => void;
        let entered!: () => void;
        const inside = new Promise<void>((resolve) => { entered = resolve; });
        const held = world.layer.transaction(() => new Promise<void>((resolve) => { release = resolve; entered(); }));
        await inside;
        const pending = subscribe(binding, { name: "s" }, () => {});
        const stopping = delivery.stop();
        await sleep(10);
        release();
        await held;
        const subscription = await pending;
        await stopping;
        const cause = await Promise.race([subscription.done, sleep(2000).then(() => "timeout")]);
        assert(cause === null, `the stream ended with ${String(cause)}`);
        const row = (await world.state()).subscriptions.find((each) => each.name === "s");
        assert(row !== undefined && !row.open, `row ${JSON.stringify(row)}`);
        // the name is free again: nothing of the ended open stayed in the registry
        await (await subscribe(binding, { name: "s" }, () => {})).close();
      });

      // Single mode only: a subscription opens in every process that delivers from several processes (rule S1).
      if (!declares.has("multi-process")) add("subscribe in a process whose database another process's live claim holds is a FrameworkError naming it, and writes no row", async (world) => {
        setDeliveryTiming({ lapseMs: 150 });
        const binding = world.bind({});
        await world.layer.transaction(async (tx) => {
          const { generation } = await ops(tx).readDeliveryState();
          await ops(tx).writeClaim({ runId: "00000000-0000-4000-8000-0000000000ee", generation: generation + 1, host: "elsewhere", pid: 4242, startedAt: new Date() });
        });
        const error = await rejection(() => subscribe(binding, { name: "s" }, () => {}));
        assert(error instanceof FrameworkError && error.message.startsWith("subscribe was called in a process that does not deliver: another process (pid 4242 on host elsewhere)"), `got ${String(error)}`);
        assert((await world.state()).subscriptions.length === 0, "a refused open wrote a row");
        await sleep(200);
        // once that claim lapses, nothing holds the database, and the open goes ahead
        await (await subscribe(binding, { name: "s" }, () => {})).close();
      });

      // Every mode (rule M5: connect({ deliver: false }) "refuses subscribe, as in single mode").
      add("subscribe on a binding connected with { deliver: false }, or bound with no bus, is a FrameworkError, and writes no row", async (world) => {
        const quiet = world.bind({});
        markNoDeliver(quiet);
        const noBus = bindDomain(FULL, world.layer, { events: { keep: world.keep, load: async () => ({}) } }, world.frame);
        for (const binding of [quiet, noBus]) {
          const error = await rejection(() => subscribe(binding, { name: "s" }, () => {}));
          assert(error instanceof FrameworkError && error.message.startsWith("subscribe was called in a process that does not deliver (connected with { deliver: false }, or bound with no bus)"), `got ${String(error)}`);
        }
        assert((await world.state()).subscriptions.length === 0, "a refused open wrote a row");
        // the same database opens the subscription from a binding that delivers
        await (await subscribe(world.bind({}), { name: "s" }, () => {})).close();
      });

      add("subscribe: an orphaned subscription is reported once, then at most hourly, under until-delivered only", async (world) => {
        setDeliveryTiming({ orphanReportMs: 60_000 });
        const binding = world.bind({});
        const closedOne = await subscribe(binding, { name: "away" }, () => {});
        await closedOne.close();
        const got = received();
        const lagging = await subscribe(binding, { name: "lagging", after: 0 }, got.callback);
        await world.publish(binding, [Alpha, 1]);
        await binding.deliver();
        await until(() => got.list.length === 1, "the row is handed over");
        setDeliveryTiming({ orphanAgeMs: 30 });
        await sleep(60);
        const warn = console.warn;
        const lines: string[] = [];
        console.warn = (...args: unknown[]) => { lines.push(args.join(" ")); };
        try { for (let i = 0; i < 3; i++) await binding.deliver(); } finally { console.warn = warn; }
        const away = lines.filter((line) => line.includes('"away"')).length;
        const lag = lines.filter((line) => line.includes('"lagging"')).length;
        if (world.keep === "until-delivered") assert(away === 1 && lag === 1, `reports: ${JSON.stringify(lines)}`);
        else assert(away === 0 && lag === 0, `keep: all reported ${JSON.stringify(lines)}`);
        await lagging.close();
      });

      add("subscribe: mesh_subscription_overflow is retryable and keeps the row", async (world) => {
        setDeliveryTiming({ maxQueue: 3 });
        const binding = world.bind({});
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const subscription = await subscribe(binding, { name: "slow", after: 0 }, () => gate);
        await world.publish(binding, ...Array.from({ length: 10 }, (_, i) => [Alpha, i + 1] as [typeof Alpha, number]));
        await binding.deliver();
        const cause = await subscription.done;
        release();
        assert(cause instanceof SubscriptionOverflowError && cause.retryable, `the stream ended with ${String(cause)}`);
        const row = (await world.state()).subscriptions[0]!;
        assert(row && !row.open && row.position === 0, `row ${JSON.stringify(row)}`);
      });

      add("subscribe: a subscription of a deliverer that loses its claim ends with mesh_delivery_lost", async (world) => {
        setDeliveryTiming({ renewMs: 30 });
        const binding = world.bind({});
        await start(world, binding);
        const subscription: Subscription = await subscribe(binding, { name: "s" }, () => {});
        await world.layer.transaction(async (tx) => {
          const { generation } = await ops(tx).readDeliveryState();
          await ops(tx).writeClaim({ runId: "00000000-0000-4000-8000-0000000000dd", generation: generation + 1, host: null, pid: null, startedAt: null });
        });
        const cause = await Promise.race([subscription.done, sleep(2000).then(() => "timeout")]);
        assert(cause instanceof DelivererLostError, `the stream ended with ${String(cause)}`);
      });
    }
  }
  if (declares.has("multi-process") && fixture.multiProcess) {
    const multi = fixture.multiProcess;
    Object.assign(checks, multiProcessChecks({ ...multi, makeLayer: () => fixture.makeLayer(), frame: () => fixture.frame() }, () => fixture.bus({ retryDelays: [0, 0], pollMs: 20 })));
  }
  return checks;
}
