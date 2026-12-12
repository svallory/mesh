import type { HandlerProgressRow, OutboxPage, OutboxRow, SubscriptionFilter } from "./data-layer.ts";
import type { StoppedHandler } from "./errors.ts";
import { FrameworkError } from "./errors.ts";
import type { EventRecord } from "./events.ts";
import type { ActionContext } from "./index.ts";

/**
 * The event-bus contract (spec, Events and commands, "The event-bus contract"): what an adapter (`localBus`, a broker
 * adapter later) declares and what core hands it. Core owns everything that touches the database (the claim, the
 * handler transaction and progress, registration, subscriptions' rows, deletion); a bus decides only when to read and
 * whom to feed, and reaches the outbox and the handlers through `BusCore` alone.
 */

/**
 * The promises a bus can make beyond the mandatory set, a closed list as the data layer's is.
 *
 * - `ordered-delivery`: each handler gets events in position order, one at a time. Every handler needs it.
 * - `replay`: `readEvents` from any kept position. `#mesh` exports `readEvents` only when the bus declares it.
 * - `subscribe`: live subscriptions. `#mesh` exports `subscribe` only when the bus declares it.
 * - `dead-letters`: `onFailure: "skip"` and `retryFailed`.
 * - `multi-process`: handlers and subscriptions in every process on the database (`localBus({ processes: "many" })`).
 */
export const BUS_CAPABILITIES = ["ordered-delivery", "replay", "subscribe", "dead-letters", "multi-process"] as const;

export type BusCapability = (typeof BUS_CAPABILITIES)[number];

/**
 * The configured bus's capabilities, merged in by `mesh build` (`declare module "@meshfw/runtime"` in `#mesh`), one
 * `true` member per capability: a handler option the bus cannot honour is then a type error. Empty until a build merges it.
 */
// biome-ignore lint/suspicious/noEmptyInterface: merged by generated code
export interface EventBusCapabilities {}

/** What a bus declares, as static data the build reads without starting it. */
export interface BusManifest {
  readonly adapter: string;
  readonly capabilities: readonly BusCapability[];
}

/**
 * A bus descriptor, what `events.bus` holds (`localBus()`): it holds no state and starts nothing, so the build may
 * construct one each time it imports the config and several bindings may share one. Core calls `create` once per binding
 * that delivers.
 */
export interface EventBus {
  readonly manifest: BusManifest;
  create(core: BusCore, options: BusOptions): EventBusInstance;
}

/** What core passes to `create` beside the core: the settings in force for this deliverer. */
export interface BusOptions {
  /** The deliverer's `events.keep`. Core deletes by it; a bus only needs to know a passed row may be gone, or kept. */
  readonly keep: "until-delivered" | "all";
}

/** One bus instance, made by core for one binding that delivers. It starts nothing when constructed. */
export interface EventBusInstance {
  /** Run on its own until `stop()`. */
  start(): Promise<void>;
  /** Wait for the running round and clear every timer; core ends the live subscriptions after this resolves. */
  stop(): Promise<void>;
  /** One round, then resolve; rejects with `HandlerStoppedError` naming every handler that stopped, or with the error that ended the round. */
  deliver(): Promise<void>;
  /**
   * Resume a handler this instance stopped after `start()`: feed it again from its progress row, in the next round, with
   * a fresh retry schedule. Optional; core calls it for `resumeHandler(name)` of `#mesh` (spec, Events and commands,
   * "Handler failures") and refuses that call when the started bus has none. A handler that is not stopped is left as it is.
   */
  resumeHandler?(handler: RegisteredHandler): void;
}

/** A handler as core registered it for this claim: what a bus feeds. */
export interface RegisteredHandler {
  /** The handler's name, unique across every kind. */
  readonly name: string;
  /** `"process"`, `"listen"`, or the name of a kind an extension contributes (`HandlerKind`), such as `"project"`. */
  readonly kind: string;
  /** The sorted FQNs it lists. */
  readonly events: readonly string[];
  readonly onFailure: "stop" | "skip";
}

/**
 * A live subscription, a core object: its own cursor (the read head, filtered rows included) and `feed(page)`, which
 * hands the page's matching rows to the subscription's callback and moves the cursor. A bus reads `rows(cursor)` for it
 * and feeds what came back, and ends it with `end(error)` when the read failed.
 */
export interface LiveSubscription {
  readonly name: string;
  /** The read head: the position of the last row read for it. */
  readonly cursor: number;
  readonly filter: SubscriptionFilter;
  /** True once it was closed or its stream ended: a bus feeds it no more. */
  readonly ended: boolean;
  /**
   * Hand the page's rows above the cursor to the callback, in order, and move the cursor to the page's last row. Resolves
   * once they are queued; the callback runs from the queue, one row at a time. A queue past `maxQueue` (default 10 000)
   * ends the subscription with `mesh_subscription_overflow`; a row no declared event matches ends it with
   * `mesh_outbox_undeclared_event`.
   */
  feed(page: OutboxPage, options?: { readonly maxQueue?: number }): Promise<void>;
  /** End the stream with `error`, as a failed read does (`mesh_outbox_deleted`, `mesh_outbox_cursor_ahead`). */
  end(error: unknown): void;
}

/** What core hands a bus instance. */
export interface BusCore {
  /** The one read of the outbox: the committed rows above `after`, at most `limit`, checked against both positions. */
  rows(after: number, limit: number): Promise<OutboxPage>;
  /**
   * The handlers this instance delivers now, in name order: every registered handler in single mode; in delivery from
   * several processes (the bus declares `multi-process`) the ones whose lease this process holds, which changes between
   * rounds. A bus re-reads it each round.
   */
  readonly handlers: readonly RegisteredHandler[];
  /**
   * The handler's cursor: its progress row's low-water position, read now. A bus re-reads it each round. Rejects with
   * `mesh_handler_lost` for a handler this process no longer holds.
   */
  position(handler: RegisteredHandler): Promise<number>;
  /** True when the handler is to be handed `row`: it lists the row's event, or no declared event matches the row's name. */
  lists(handler: RegisteredHandler, row: OutboxRow): boolean;
  /**
   * Deliver `row` to `handler`, the only way a bus delivers: the handler transaction, the generation check, the
   * progress check and write. Rejects with the handler's error (nothing recorded), `mesh_database_busy` (the round ends;
   * never a handler failure), `mesh_delivery_lost` (the instance is over), `mesh_outbox_undeclared_event`, or, in delivery
   * from several processes, `mesh_handler_lost` (this process no longer holds the handler: the end of that handler in
   * this instance until it is back in `handlers`; never a failure, never reported, no retry, and the round goes on).
   */
  runHandler(handler: RegisteredHandler, row: OutboxRow): Promise<void>;
  /**
   * Core's retry path: `runHandler`, retried after each of `delays` (milliseconds; the bus's schedule) while the error is
   * retryable. Resolves with null once handled, or with the stop to report: at once for an error whose `retryable` is
   * false, after the schedule otherwise. `mesh_database_busy`, `mesh_delivery_lost` and `mesh_handler_lost` reject, and do
   * not count as a try.
   */
  retry(handler: RegisteredHandler, row: OutboxRow, delays: readonly number[]): Promise<StoppedHandler | null>;
  /** Whether a retry of a handler that threw `error` makes sense: its own `retryable`, true for an error that sets none. */
  isRetryable(error: unknown): boolean;
  /**
   * Set `row` aside for `handler`, a handler whose `onFailure` is `"skip"`, once its retries are used up or its error
   * says `retryable: false` (spec, "Handler failures"): in one transaction fenced as a handler transaction is, core copies
   * the event whole into `mesh_outbox_failures` with `error` and moves the handler's progress to the row; then it reports
   * the set-aside once, and the bus goes on with the next row. Resolves at once when the handler has passed the row
   * already. Rejects with `mesh_outbox_undeclared_event` for a row no declared event matches (never set aside: the handler stops
   * there), `mesh_database_busy`, `mesh_delivery_lost`, `mesh_handler_lost`, or a `FrameworkError` for a misuse (a
   * handler whose `onFailure` is `"stop"`, a busy or lost error handed as `error`, a row the handler does not list or
   * that would skip a listed row). Calling it is what a bus that declares `dead-letters` promises.
   */
  setAside(handler: RegisteredHandler, row: OutboxRow, error: unknown): Promise<void>;
  /** The subscriptions open on this database in this process, now. */
  subscriptions(): readonly LiveSubscription[];
  /** Core's deletion pass, by `keep`, in batches; takes no position. A bus calls it after each round. */
  deletionPass(): Promise<void>;
  /**
   * Call `listener` after each outermost commit in this process that published on this database, once a subscription
   * opens on it in this process (its backlog waits for a round), and, when the data layer reports them
   * (`DataLayer.onAppended`), after such commits in other processes; best effort, so a bus keeps its poll. Returns the
   * unsubscribe.
   */
  onPublished(listener: () => void): () => void;
  /** Call `listener` once the claim is lost; the instance must make no further call into core. Returns the unsubscribe. */
  onClaimLost(listener: (error: Error) => void): () => void;
}

/** The context a handler runs with: what the events module's `context(event)` returns, by default `{ system: true }`. */
export interface HandlerTools {
  readonly context: ActionContext;
}

/** What `onFailure` may be: `"skip"` only when the bus declares `dead-letters` (through `EventBusCapabilities`). */
export type OnFailure = "stop" | ("dead-letters" extends keyof EventBusCapabilities ? "skip" : never);

/** An event class as a handler lists it. */
export type ListedEvent<E extends object = object> = abstract new (fields: never) => E;

/**
 * A handler, registered under a kind and a name in the events module's `handlers`: the events it lists, and `run`, which
 * gets each as a record whose `payload` is an instance of its class.
 */
export interface Handler<E extends object = object> {
  readonly events: readonly ListedEvent<E>[];
  run(event: EventRecord<E>, tools: HandlerTools): void | Promise<void>;
  /** Default `"stop"`: retry, report and stop at the event. `"skip"` needs the bus's `dead-letters`. */
  readonly onFailure?: OnFailure;
  /** The handler's former name, whose progress row it takes over at registration. */
  readonly renamedFrom?: string;
  /** The kind an extension contributes, set by that extension's helper (such as `project()`), never by hand. */
  readonly [HANDLER_KIND]?: HandlerKind;
}

/**
 * The key under which a handler made by an extension carries its kind (ADR-0094). Owned by the runtime, as `DECLARATION`
 * is: a project with two copies of `@meshfw/runtime` would not recognise the other copy's kinds.
 */
export const HANDLER_KIND: unique symbol = Symbol("mesh.handlerKind");

/**
 * A handler kind an extension contributes (ADR-0094), beside core's `process` and `listen`. Its handlers are listed under
 * `handlers.<name>` in the events module and run as `process` handlers do (the body in the handler transaction, the
 * progress written in it), with a quiet call chain: a publish or a dispatch anywhere in it, until the handler call
 * settles, is a `FrameworkError`. The kind decides where a new handler starts, may refuse a start, and names what the
 * progress row stores as its kind.
 */
export interface HandlerKind {
  /** The key it is listed under in the events module's `handlers`, and `RegisteredHandler.kind`: one lowercase word, never `process` or `listen`. */
  readonly name: string;
  /** The package that contributes it, for messages: `"@meshfw/event-sourcing"`. */
  readonly owner: string;
  /** Checked at start with core's option checks, before them and before anything is claimed; throws `HandlerOptionError`. */
  check(handler: KindHandler, bus: BusManifest): void;
  /** In the registration transaction, for a handler with no progress row: the position it starts after, from `deletedThrough` to `highest`. */
  start(handler: KindHandler, registration: Registration): Promise<number>;
  /**
   * In the registration transaction, for a handler whose row exists (its own, or its `renamedFrom`'s), before the row is
   * rewritten; `added` is what its list gained over the row's. Throws to fail the whole start.
   */
  adopt(handler: KindHandler, row: HandlerProgressRow, added: readonly string[], registration: Registration): Promise<void>;
  /**
   * The progress row's stored `kind`, written in the same transaction after `start` or `adopt` (`row` is the existing
   * row, or undefined for a new one; `added` as for `adopt`, empty for a new row): `name`, or `name:` followed by one
   * lowercase word (`"project:now"`). Core stores it as it is and hands it back to `adopt` as `row.kind`.
   */
  stored(handler: KindHandler, row: HandlerProgressRow | undefined, added: readonly string[]): string;
}

/** A handler of a contributed kind, as core hands it to its kind. */
export interface KindHandler {
  readonly name: string;
  /** The sorted FQNs it lists. */
  readonly events: readonly string[];
  readonly handler: Handler;
}

/** What a kind reads in the registration transaction. */
export interface Registration {
  readonly deletedThrough: number;
  /**
   * True when any outbox row has ever been deleted on this database: `deletedThrough > 0`, or a non-empty hole record (rows
   * deleted above a kept one, under a per-event `events.keep`).
   */
  readonly deletedAny: boolean;
  /** The highest position ever assigned. */
  readonly highest: number;
  /** The `keep` in force. */
  readonly keep: "until-delivered" | "all";
  /**
   * The position of the first kept row above `after` and below `before` whose name is in `names` or matches no declared
   * event; null when there is none. One indexed query.
   */
  firstRow(after: number, before: number, names: readonly string[]): Promise<number | null>;
}

/**
 * `Mesh.handler(options)`: returns `options` as it is. It exists so that TypeScript infers the type of `run`'s event from
 * `events`, which it cannot do through a plain object literal.
 */
export function handler<const C extends readonly ListedEvent[]>(options: {
  readonly events: C;
  run(event: EventRecord<InstanceType<C[number]>>, tools: HandlerTools): void | Promise<void>;
  readonly onFailure?: OnFailure;
  readonly renamedFrom?: string;
}): Handler<InstanceType<C[number]>> {
  return options as unknown as Handler<InstanceType<C[number]>>;
}

/**
 * Check a bus descriptor read from a config (the build) or handed to a binding (start): a manifest with a non-empty
 * adapter name and capabilities from the closed list, and a `create` function. Returns the problem, or null.
 */
export function busProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return "it must be an event-bus descriptor, such as localBus()";
  const { manifest, create } = value as { manifest?: unknown; create?: unknown };
  if (typeof create !== "function") return "it has no create function: an event-bus descriptor has { manifest, create(core, options) }";
  if (typeof manifest !== "object" || manifest === null) return "it has no manifest: an event-bus descriptor declares { adapter, capabilities }";
  const { adapter, capabilities } = manifest as { adapter?: unknown; capabilities?: unknown };
  if (typeof adapter !== "string" || adapter.trim() === "") return "its manifest's adapter must be a non-empty string";
  if (!Array.isArray(capabilities)) return "its manifest's capabilities must be an array";
  const seen = new Set<unknown>();
  for (const name of capabilities) {
    if (typeof name !== "string" || !(BUS_CAPABILITIES as readonly string[]).includes(name))
      return `its manifest lists the unknown capability ${JSON.stringify(name)}; the closed set is ${BUS_CAPABILITIES.join(", ")}`;
    if (seen.has(name)) return `its manifest lists the capability "${name}" twice`;
    seen.add(name);
  }
  return null;
}

/** `busProblem` as a throw: the bus of a binding that is asked to deliver. */
export function checkedBus(value: unknown): EventBus {
  const problem = busProblem(value);
  if (problem) throw new FrameworkError("mesh_adapter_contract", `events.bus is not a valid event bus: ${problem}`);
  return value as EventBus;
}
