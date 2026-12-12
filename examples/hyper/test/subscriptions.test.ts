// PROTOCOL.md §8: connection lifetime owns streams; a stream Mesh stops on its own is reported with `events.stopped` and
// the connection stays open.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { createSchema, sqlite } from "@meshfw/data-sqlite";
import { serve, type Call, type Connection, type Server } from "@meshfw/jsonrpc";
import { CursorAheadError, DelivererLostError, SubscriptionOverflowError, type BusCore, type Delivery, type DeliveryOperations, type EventBus } from "@meshfw/runtime";
import { bind, tables } from "#mesh";
import { StoppedNotification } from "../conformance/schemas/protocol";
import { Client, gate, socketDir } from "../../../packages/jsonrpc/test/client.ts";
import { bootstrap } from "../src/daemon/bootstrap";
import { wireError } from "../src/rpc/errors";
import { attachEventLog } from "../src/rpc/event-log";
import { closeAll, closeSubscription, stopReasonOf, openSubscription } from "../src/rpc/subscriptions";
import { events } from "./world";

let dir: Awaited<ReturnType<typeof socketDir>>;
let db: ReturnType<typeof sqlite>;
let server: Server;
let core: BusCore;
let delivery: Delivery;
let connection: Connection;
let binding: ReturnType<typeof bind>;
const clients: Client[] = [];

beforeEach(async () => {
  dir = await socketDir();
  db = sqlite({ file: ":memory:" });
  await createSchema(db, tables);
  // A manually driven real bus/core: no poll timer, and the test can overflow just one stream deterministically.
  const bus: EventBus = {
    manifest: { adapter: "subscription-test", capabilities: ["ordered-delivery", "replay", "subscribe"] },
    create(value) {
      core = value;
      return { async start() {}, async stop() {}, async deliver() {} };
    },
  };
  binding = bind(db, { events: { ...events, bus } });
  attachEventLog({ binding });
  await bootstrap(binding);
  delivery = await binding.startDelivery();
  server = await serve({
    socket: dir.path(), binding,
    context: (call) => { connection = call.connection; return null; },
    methods: {
      subscribe: { run: (params, _context, call) => openSubscription({ after: Number(params.after) }, call.connection) },
      unsubscribe: { run: (params) => closeSubscription(String(params.subscriptionId)) },
    },
  });
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.end();
  await server?.close();
  await closeAll();
  await delivery?.stop();
  attachEventLog(undefined);
  await db?.close();
  await dir?.remove();
});

async function connect() {
  const client = await Client.open(server.socket);
  clients.push(client);
  return client;
}

async function subscribe(client: Client, after: number, id = 1): Promise<string> {
  client.send({ jsonrpc: "2.0", id, method: "subscribe", params: { after } });
  const answer = await client.next();
  expect(answer.error).toBeUndefined();
  expect(answer.id).toBe(id);
  return answer.result.subscriptionId;
}

async function rows() {
  // The sqlite transaction exposes the optional delivery contract because createSchema installed its core tables.
  return db.transaction((tx) => (tx as typeof tx & DeliveryOperations).readSubscriptionProgress());
}

test("connection close ends its subscription in the close hook, without waiting for a sweep", async () => {
  const client = await connect();
  const id = await subscribe(client, 3);
  expect(core.subscriptions()).toHaveLength(1);
  const closed = gate();
  // Registered after openSubscription's hook: by this hook, synchronous stream teardown has already happened.
  connection.onClose(() => { closed.resolve(); });
  client.end();
  await closed.promise;
  expect(core.subscriptions()).toHaveLength(0);
  await closeAll(); // Wait for the hook's asynchronous row removal, not for a timer.
  expect((await rows()).map((row) => row.name)).not.toContain(id);
});

/** Reads lines until `events.stopped` for `id`, returning it and the lines before it. */
async function untilStopped(client: Client, id: string) {
  const before: any[] = [];
  for (;;) {
    const line = await client.next();
    if (line.method === "events.stopped" && line.params.subscriptionId === id) return { stopped: line, before };
    before.push(line);
  }
}

/** Every stream stopped on its own is logged; the tests silence and check that log. */
function quietLog() {
  return spyOn(console, "error").mockImplementation(() => {});
}

test("one overflowing stream gets events.stopped overflow; the connection and its other subscription carry on", async () => {
  const client = await connect();
  const first = await subscribe(client, 0);
  const second = await subscribe(client, 1, 2);
  expect(core.subscriptions()).toHaveLength(2);
  const log = quietLog();
  try {
    const stream = core.subscriptions().find((entry) => entry.name === first)!;
    await stream.feed(await core.rows(0, 10), { maxQueue: 1 });
    const { stopped, before } = await untilStopped(client, first);
    expect(stopped).toEqual({ jsonrpc: "2.0", method: "events.stopped", params: { subscriptionId: first, reason: "overflow" } });
    expect(Value.Check(StoppedNotification, stopped)).toBe(true);
    // Overflow stops the stream before its queue drains: no event of the first subscription was sent.
    expect(before.filter((line) => line.params?.subscriptionId === first)).toEqual([]);
    expect(connection.closed).toBe(false);
    expect(core.subscriptions().map((entry) => entry.name)).toEqual([second]);
    await closeSubscription(first); // already over: answered the same
    expect(log.mock.calls.some((call) => String(call[0]).includes(`subscription ${first} stopped on its own`))).toBe(true);

    // The other subscription still delivers on the same connection.
    const other = core.subscriptions().find((entry) => entry.name === second)!;
    await other.feed(await core.rows(other.cursor, 10));
    const delivered = [await client.next(), await client.next()];
    expect(delivered.map((line) => [line.method, line.params.subscriptionId, line.params.event.seq])).toEqual([["events.event", second, 2], ["events.event", second, 3]]);

    // The stopped subscription's row is gone; the client resumes it from its cursor on the same connection.
    await closeAll();
    expect((await rows()).map((row) => row.name)).not.toContain(first);
    const resumed = await subscribe(client, 0, 3);
    const stream2 = core.subscriptions().find((entry) => entry.name === resumed)!;
    await stream2.feed(await core.rows(0, 10));
    const again = [await client.next(), await client.next(), await client.next()];
    expect(again.map((line) => line.params.event.seq)).toEqual([1, 2, 3]);
    expect(again.every((line) => line.method === "events.event" && line.params.subscriptionId === resumed && !("id" in line))).toBe(true);
  } finally { log.mockRestore(); }
});

test("a lost delivery claim stops the stream with events.stopped unavailable and keeps the connection", async () => {
  const client = await connect();
  const id = await subscribe(client, 3);
  const log = quietLog();
  try {
    core.subscriptions().find((entry) => entry.name === id)!.end(new DelivererLostError("test", "another process took it over"));
    const { stopped } = await untilStopped(client, id);
    expect(stopped.params).toEqual({ subscriptionId: id, reason: "unavailable" });
    expect(connection.closed).toBe(false);
    // The connection still answers requests.
    client.send({ jsonrpc: "2.0", id: 9, method: "unsubscribe", params: { subscriptionId: id } });
    expect(await client.next()).toEqual({ jsonrpc: "2.0", id: 9, result: { ok: true } });
  } finally { log.mockRestore(); }
});

test("a callback that throws stops the stream with events.stopped error, sent once and after nothing else of it", async () => {
  const client = await connect();
  const failing = await subscribe(client, 0);
  const live = await subscribe(client, 0, 2);
  const log = quietLog();
  // The callback reads each event inside the event log's binding: make its next run throw, as a failed read would.
  const run = spyOn(binding, "run").mockImplementationOnce(() => { throw new Error("read failed"); });
  try {
    const stream = core.subscriptions().find((entry) => entry.name === failing)!;
    await stream.feed(await core.rows(0, 10));
    const { stopped, before } = await untilStopped(client, failing);
    expect(stopped.params).toEqual({ subscriptionId: failing, reason: "error" });
    expect(before).toEqual([]);
    expect(connection.closed).toBe(false);
    expect(core.subscriptions().map((entry) => entry.name)).toEqual([live]);
    // Nothing more for the stopped subscription: the next lines are the live one's events.
    const other = core.subscriptions()[0]!;
    await other.feed(await core.rows(other.cursor, 10));
    const next = [await client.next(), await client.next(), await client.next()];
    expect(next.map((line) => [line.method, line.params.subscriptionId])).toEqual(Array(3).fill(["events.event", live]));
  } finally { run.mockRestore(); log.mockRestore(); }
});

test("stopReasonOf maps overflow, a lost claim and anything else", () => {
  expect(stopReasonOf(new SubscriptionOverflowError("s", 1))).toBe("overflow");
  expect(stopReasonOf(new DelivererLostError("db", "taken"))).toBe("unavailable");
  expect(stopReasonOf(new Error("boom"))).toBe("error");
  expect(stopReasonOf("not an error")).toBe("error");
});

test("events.unsubscribe sends no events.stopped", async () => {
  const client = await connect();
  const id = await subscribe(client, 3);
  client.send({ jsonrpc: "2.0", id: 2, method: "unsubscribe", params: { subscriptionId: id } });
  expect(await client.next()).toEqual({ jsonrpc: "2.0", id: 2, result: { ok: true } });
  client.send({ jsonrpc: "2.0", id: 3, method: "unsubscribe", params: { subscriptionId: id } });
  // The very next line is the second answer: no notification came between.
  expect(await client.next()).toEqual({ jsonrpc: "2.0", id: 3, result: { ok: true } });
});

test("teardown still closes the stream when the event log was detached", async () => {
  const client = await connect();
  const id = await subscribe(client, 3);
  expect(core.subscriptions()).toHaveLength(1);
  attachEventLog(undefined);
  await expect(closeSubscription(id)).rejects.toThrow();
  expect(core.subscriptions()).toHaveLength(0);
});

test("unsubscribe ends only its own stream and keeps the connection and other subscription open", async () => {
  const client = await connect();
  const first = await subscribe(client, 3);
  const second = await subscribe(client, 3, 2);
  client.send({ jsonrpc: "2.0", id: 3, method: "unsubscribe", params: { subscriptionId: first } });
  expect((await client.next()).result).toEqual({ ok: true });
  expect(core.subscriptions().map((entry) => entry.name)).toEqual([second]);
  expect(connection.closed).toBe(false);
  const closed = gate();
  connection.onClose(() => { closed.resolve(); });
  client.end();
  await closed.promise;
  expect(core.subscriptions()).toHaveLength(0);
});

test("unsubscribing an id that names no subscription is answered { ok: true } and keeps the connection and its stream", async () => {
  const client = await connect();
  const open = await subscribe(client, 3);
  client.send({ jsonrpc: "2.0", id: 3, method: "unsubscribe", params: { subscriptionId: crypto.randomUUID() } });
  expect(await client.next()).toEqual({ jsonrpc: "2.0", id: 3, result: { ok: true } });
  expect(core.subscriptions().map((entry) => entry.name)).toEqual([open]);
  expect(connection.closed).toBe(false);
});

// `src/rpc/errors.ts` maps a cursor above the log's head for events.read or events.subscribe; the read side is
// `events.test.ts`. This calls the deliverer and the mapping function directly: the registered `events.subscribe`
// method and serve's `error` option are not run here. The refused cursor is the first one past the head.
test("a subscription after the log's head is refused CursorAheadError, which wireError maps to -32602 on after, and opens no stream", async () => {
  const client = await connect();
  await subscribe(client, 0);
  const head = (await core.rows(0, 1_000)).highest;
  const before = core.subscriptions().map((entry) => entry.name);
  // As the server runs a method: inside the binding.
  const error = await binding.run(() => openSubscription({ after: head + 1 }, connection)).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(CursorAheadError);
  const wired = wireError(error, { method: "events.subscribe", id: 1, params: { after: head + 1 } } as unknown as Call);
  expect(wired).toMatchObject({ code: -32602, message: "invalid_params", data: { phase: "shape", failures: [{ check: "schema", details: { path: ["after"], head } }] } });
  expect(core.subscriptions().map((entry) => entry.name)).toEqual(before);
  // The legal neighbour: a cursor at the head opens a stream.
  await binding.run(() => openSubscription({ after: head }, connection));
  expect(core.subscriptions()).toHaveLength(before.length + 1);
});

