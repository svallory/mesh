import {
  DatabaseBusyError, DelivererLostError, EventUndeclaredError, FrameworkError, HandlerLostError, HandlerStoppedError,
  type BusCore, type BusManifest, type EventBus, type EventBusInstance, type LiveSubscription, type OutboxRow, type RegisteredHandler, type StoppedHandler,
} from "@meshfw/runtime";

/**
 * `localBus` (spec, Events and commands, "`localBus`, the first adapter"): a round feeds each handler from its own
 * cursor, in position order, one event at a time, then each live subscription from its own cursor, then runs core's
 * deletion pass. After `start()` a round runs at once, after each outermost commit that published in this process, and
 * every `pollInterval`; a failing handler is retried on its own timer, outside the round, so its back-off delays no
 * other reader. A `deliver()` round retries inline, through core's retry path. A handler with `onFailure: "skip"` whose
 * retries are used up has the event set aside through `core.setAside` and goes on (the bus declares `dead-letters`).
 * The claim and its renewal are core's.
 */

/** What `localBus` takes. */
export interface LocalBusOptions {
  /** After `start()`, a round also runs this often, in milliseconds, for the commits of processes that only publish; default 1000. */
  readonly pollInterval?: number;
  /**
   * The delays before each retry of a failing handler, in milliseconds; once they are used up the handler stops. Default
   * `[100, 1000, 10000]` after `start()` and `[0, 0, 0]` in `deliver()` rounds; a value given here applies to both.
   */
  readonly retryDelays?: readonly number[];
  /** The rows a live subscription may have waiting for its callback before it ends with `mesh_subscription_overflow`; default 10 000. */
  readonly maxQueue?: number;
  /**
   * After `start()`, called with the `HandlerStoppedError` each time a handler stops, in place of the line the bus
   * writes to stderr by default. A `deliver()` round does not call it: its rejection is that error.
   */
  readonly onStopped?: (error: HandlerStoppedError) => void;
  /**
   * How many processes may deliver the database: `"one"` (the default), as one deliverer per database; `"many"`, several at
   * once, each handler held by one of them at a time (the manifest then declares `multi-process`).
   */
  readonly processes?: "one" | "many";
}

/** The timer functions the bus uses; tests pass their own to count what is left after `stop()`. */
export interface LocalBusTimers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(timer: unknown): void;
}

/** What the internal factory takes beside the public options. Not exported from the package. */
export interface LocalBusInternals {
  readonly timers?: LocalBusTimers;
  /** Where a stopped handler and a failed background round are reported, in place of `onStopped` and `console.error`. */
  readonly report?: (error: unknown) => void;
}

const STARTED_DELAYS: readonly number[] = Object.freeze([100, 1000, 10_000]);
const DELIVER_DELAYS: readonly number[] = Object.freeze([0, 0, 0]);
const POLL_INTERVAL = 1000;
const OPTION_NAMES = new Set(["pollInterval", "retryDelays", "maxQueue", "onStopped", "processes"]);
/** The rows one read asks for. */
const PAGE = 100;

const MANIFEST: BusManifest = Object.freeze({ adapter: "local", capabilities: Object.freeze(["ordered-delivery", "replay", "subscribe", "dead-letters"] as const) });
/** The manifest of `localBus({ processes: "many" })`: delivery from several processes on one database. */
const MANY_MANIFEST: BusManifest = Object.freeze({ adapter: "local", capabilities: Object.freeze(["ordered-delivery", "replay", "subscribe", "dead-letters", "multi-process"] as const) });

/** True when `handler`'s failure at a row is set aside rather than reported: `onFailure: "skip"`, and a row some event matches. */
const setsAside = (handler: RegisteredHandler, cause: unknown): boolean => handler.onFailure === "skip" && !(cause instanceof EventUndeclaredError);
/** An error that ends the round, the instance or this handler's turn, never a failure of the event. */
const ends = (error: unknown): boolean => error instanceof DatabaseBusyError || error instanceof DelivererLostError || error instanceof HandlerLostError;

const SYSTEM_TIMERS: LocalBusTimers = Object.freeze({
  setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
  clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  setInterval: (run: () => void, ms: number) => setInterval(run, ms),
  clearInterval: (timer: unknown) => clearInterval(timer as ReturnType<typeof setInterval>),
});

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "undefined") return String(value);
  return `a value of type ${typeof value}`;
}

/** The longest delay a timer keeps: `setTimeout` runs a longer one at once. */
const MAX_DELAY = 2_147_483_647;
const isDelay = (value: unknown, least: number): boolean => typeof value === "number" && Number.isInteger(value) && value >= least && value <= MAX_DELAY;

/** The options, checked: a `FrameworkError` names the first one that is wrong. */
function checked(options: LocalBusOptions | undefined): {
  pollInterval: number; retryDelays: readonly number[] | undefined; maxQueue: number | undefined; onStopped: ((error: HandlerStoppedError) => void) | undefined;
  processes: "one" | "many";
} {
  if (options === undefined) return { pollInterval: POLL_INTERVAL, retryDelays: undefined, maxQueue: undefined, onStopped: undefined, processes: "one" };
  if (typeof options !== "object" || options === null || Array.isArray(options))
    throw new FrameworkError("mesh_config_invalid_option", `localBus takes { pollInterval, retryDelays, maxQueue, onStopped, processes }, and was given ${describe(options)}`);
  for (const key of Object.keys(options))
    if (!OPTION_NAMES.has(key)) throw new FrameworkError("mesh_config_invalid_option", `localBus has no option ${JSON.stringify(key)}; its options are pollInterval, retryDelays, maxQueue, onStopped and processes`);
  const { pollInterval, retryDelays, maxQueue, onStopped, processes } = options;
  if (pollInterval !== undefined && !isDelay(pollInterval, 1))
    throw new FrameworkError("mesh_config_invalid_option", `localBus: pollInterval is how often a round runs after start(), in milliseconds, a whole number from 1 to ${MAX_DELAY}, and is ${describe(pollInterval)}`);
  if (retryDelays !== undefined && (!Array.isArray(retryDelays) || retryDelays.some((delay) => !isDelay(delay, 0))))
    throw new FrameworkError("mesh_config_invalid_option", `localBus: retryDelays is the delay before each retry, in milliseconds, an array of whole numbers from 0 to ${MAX_DELAY} (such as [100, 1000, 10000]), and is ${describe(retryDelays)}`);
  if (maxQueue !== undefined && (typeof maxQueue !== "number" || !Number.isSafeInteger(maxQueue) || maxQueue < 1))
    throw new FrameworkError("mesh_config_invalid_option", `localBus: maxQueue is how many rows a subscription may have waiting for its callback, a whole number of 1 or more, and is ${describe(maxQueue)}`);
  if (onStopped !== undefined && typeof onStopped !== "function")
    throw new FrameworkError("mesh_config_invalid_option", `localBus: onStopped is the function called with the HandlerStoppedError when a handler stops after start(), and is ${describe(onStopped)}`);
  if (processes !== undefined && processes !== "one" && processes !== "many")
    throw new FrameworkError("mesh_config_invalid_option", `localBus: processes is how many processes may deliver the database, "one" or "many", and is ${describe(processes)}`);
  return { pollInterval: pollInterval ?? POLL_INTERVAL, retryDelays: retryDelays === undefined ? undefined : Object.freeze([...retryDelays]), maxQueue, onStopped, processes: processes ?? "one" };
}

/** The line a stopped handler gets on stderr when the application takes no `onStopped`, or its `onStopped` fails. */
const logStopped = (error: HandlerStoppedError): void => {
  console.error("Mesh (localBus): a handler stopped. Fix the cause, then call resumeHandler(name), or restart delivery:", error);
};

/**
 * Hand a stop to the application's `onStopped`. The callback runs in the round loop, with no caller to throw to: one
 * that throws, or whose promise rejects (an unhandled rejection ends the process), is logged, and the stop it was
 * handed goes to stderr as it does without a callback, so no stop is lost with it.
 */
function handStopped(onStopped: (error: HandlerStoppedError) => unknown, error: HandlerStoppedError): void {
  const failed = (thrown: unknown): void => {
    console.error("Mesh (localBus): onStopped threw:", thrown);
    logStopped(error);
  };
  try {
    const result = onStopped(error);
    if (typeof (result as { then?: unknown } | null | undefined)?.then === "function") Promise.resolve(result).catch(failed);
  } catch (thrown) { failed(thrown); }
}

/** A started handler's state: stopped at an event, or backing off before the next try of one. */
interface Lane {
  stopped: boolean;
  backoff: { readonly position: number; readonly tries: number; timer: unknown; ready: boolean } | undefined;
}

/**
 * `localBus(options?)`: the bus descriptor for `events: { bus: localBus() }`. It holds no state and starts nothing, so
 * the build may make one each time it loads the config; core makes one instance per binding that delivers.
 */
export function localBus(options?: LocalBusOptions): EventBus {
  return createLocalBus(options);
}

/** `localBus` with the timers and the reporter it uses, for tests. */
export function createLocalBus(options: LocalBusOptions | undefined, internals: LocalBusInternals = {}): EventBus {
  const settings = checked(options);
  const startedDelays = settings.retryDelays ?? STARTED_DELAYS;
  const deliverDelays = settings.retryDelays ?? DELIVER_DELAYS;
  // Core's default maxQueue applies unless the project sets one: the option is handed to feed only when given.
  const feedOptions = settings.maxQueue === undefined ? undefined : Object.freeze({ maxQueue: settings.maxQueue });
  const timers = internals.timers ?? SYSTEM_TIMERS;
  const { onStopped } = settings;
  const report = internals.report ?? ((error: unknown) => {
    if (!(error instanceof HandlerStoppedError)) console.error("Mesh (localBus): a delivery round failed; the next round runs at the next commit or poll:", error);
    else if (onStopped === undefined) logStopped(error);
    else handStopped(onStopped, error);
  });
  return Object.freeze({
    manifest: settings.processes === "many" ? MANY_MANIFEST : MANIFEST,
    create(core: BusCore): EventBusInstance {
      return instance(core, { pollInterval: settings.pollInterval, startedDelays, deliverDelays, feedOptions, timers, report });
    },
  });
}

interface InstanceSettings {
  readonly pollInterval: number;
  readonly startedDelays: readonly number[];
  readonly deliverDelays: readonly number[];
  readonly feedOptions: { readonly maxQueue: number } | undefined;
  readonly timers: LocalBusTimers;
  readonly report: (error: unknown) => void;
}

function instance(core: BusCore, settings: InstanceSettings): EventBusInstance {
  const { timers } = settings;
  /** A reporter that throws must not end the round loop or leave a rejected promise behind. */
  const report = (error: unknown): void => {
    try { settings.report(error); } catch (thrown) { console.error("Mesh (localBus): the reporter threw:", thrown); }
  };
  let started = false;
  /** Set once core says the claim is lost: the instance is over and calls core no more. */
  let lost: Error | undefined;
  let running: Promise<void> | undefined;
  let again = false;
  let poll: unknown;
  let offPublished: (() => void) | undefined;
  const lanes = new Map<string, Lane>();

  const laneOf = (handler: RegisteredHandler): Lane => {
    let lane = lanes.get(handler.name);
    if (!lane) lanes.set(handler.name, lane = { stopped: false, backoff: undefined });
    return lane;
  };
  const clearBackoffs = (): void => {
    for (const lane of lanes.values()) {
      if (lane.backoff?.timer !== undefined) timers.clearTimeout(lane.backoff.timer);
      lane.backoff = undefined;
    }
  };
  const clearTimers = (): void => {
    if (poll !== undefined) timers.clearInterval(poll);
    poll = undefined;
    clearBackoffs();
  };
  // The listener lives as long as core's deliverer, which drops it with the instance.
  core.onClaimLost((error) => {
    lost = error;
    started = false;
    clearTimers();
  });

  /** One try of `row` for a started handler; true once handled, false when it backs off or stops. */
  const tryStarted = async (handler: RegisteredHandler, lane: Lane, row: OutboxRow): Promise<boolean> => {
    try {
      await core.runHandler(handler, row);
      lane.backoff = undefined;
      return true;
    } catch (error) {
      // After stop() or a lost claim the instance schedules and reports nothing: its timers are already cleared.
      if (lost) throw lost;
      // Another process holds the handler now (multi-process): it ends here until it is back in core.handlers.
      if (error instanceof HandlerLostError) { lane.backoff = undefined; return false; }
      if (!started) return false;
      // Busy ends the round and is not a try: the backoff is left as it was, so the next round tries again.
      if (error instanceof DatabaseBusyError || error instanceof DelivererLostError) throw error;
      const tries = lane.backoff?.position === row.position ? lane.backoff.tries : 0;
      if (!core.isRetryable(error) || tries >= settings.startedDelays.length) {
        lane.backoff = undefined;
        // dead-letters: a skip handler's event is set aside through core, and the feed goes on with the next row.
        let cause = error;
        if (setsAside(handler, error)) {
          try {
            await core.setAside(handler, row, error);
            return true;
          } catch (refused) {
            if (lost) throw lost;
            if (refused instanceof HandlerLostError) return false;
            if (refused instanceof DatabaseBusyError || refused instanceof DelivererLostError) throw refused;
            cause = refused;
          }
        }
        lane.stopped = true;
        const stop: StoppedHandler = { handler: handler.name, position: row.position, event: row.name, cause };
        report(new HandlerStoppedError([stop]));
        return false;
      }
      const backoff: NonNullable<Lane["backoff"]> = { position: row.position, tries: tries + 1, timer: undefined, ready: false };
      lane.backoff = backoff;
      backoff.timer = timers.setTimeout(() => {
        backoff.timer = undefined;
        if (lane.backoff !== backoff) return;
        backoff.ready = true;
        wake();
      }, settings.startedDelays[tries]!);
      return false;
    }
  };

  /**
   * Feed `handler` from its own cursor; resolves with its stop in a `deliver()` round, else null. A read of its cursor
   * that fails (`mesh_outbox_deleted`, `mesh_outbox_cursor_ahead`, `mesh_outbox_undeclared_event`) stops this handler alone, at the
   * position after its cursor: the reader that asked ends, with that error, and the round goes on.
   */
  const feedHandler = async (handler: RegisteredHandler, mode: "started" | "deliver"): Promise<StoppedHandler | null> => {
    const lane = mode === "started" ? laneOf(handler) : undefined;
    let cursor: number | undefined;
    try {
      cursor = await core.position(handler);
      return await feedFrom(handler, lane, cursor, (position) => { cursor = position; });
    } catch (error) {
      if (lost) throw lost;
      if (error instanceof DelivererLostError || error instanceof DatabaseBusyError) throw error;
      // Not this process's handler any more (multi-process): no stop, no report; the round goes on with the others.
      if (error instanceof HandlerLostError) {
        if (lane) lane.backoff = undefined;
        return null;
      }
      if (mode === "started" && !started) return null;
      const stop: StoppedHandler = { handler: handler.name, position: (cursor ?? 0) + 1, event: "(the read failed)", cause: error };
      if (!lane) return stop;
      lane.backoff = undefined;
      lane.stopped = true;
      report(new HandlerStoppedError([stop]));
      return null;
    }
  };

  const feedFrom = async (handler: RegisteredHandler, lane: Lane | undefined, from: number, passed: (position: number) => void): Promise<StoppedHandler | null> => {
    let cursor = from;
    for (;;) {
      const page = await core.rows(cursor, PAGE);
      for (const row of page.rows) {
        if (lane && !started) return null;
        if (core.lists(handler, row)) {
          if (lane) {
            if (!(await tryStarted(handler, lane, row))) return null;
          } else {
            const stop = await core.retry(handler, row, settings.deliverDelays);
            if (stop) {
              if (!setsAside(handler, stop.cause)) return stop;
              // dead-letters: set aside instead of stopping; a refused set-aside is the stop, with the refusal as its cause.
              const refused = await core.setAside(handler, row, stop.cause).then(() => undefined, (error: unknown) => error);
              if (refused !== undefined) {
                if (ends(refused)) throw refused;
                return { ...stop, cause: refused };
              }
            }
          }
        }
        cursor = row.position;
        passed(cursor);
      }
      if (page.rows.length < PAGE) return null;
    }
  };

  const feedSubscription = async (subscription: LiveSubscription): Promise<void> => {
    try {
      while (!subscription.ended) {
        const page = await core.rows(subscription.cursor, PAGE);
        await subscription.feed(page, settings.feedOptions);
        if (page.rows.length < PAGE) break;
      }
    } catch (error) {
      if (error instanceof DelivererLostError || error instanceof DatabaseBusyError) throw error;
      // mesh_outbox_deleted, mesh_outbox_cursor_ahead, mesh_outbox_undeclared_event: the reader that asked ends, with that error.
      subscription.end(error);
    }
  };

  const round = async (mode: "started" | "deliver"): Promise<void> => {
    if (lost) throw lost;
    const stopped: StoppedHandler[] = [];
    const handlers = core.handlers;
    // A handler that left core.handlers (multi-process: its lease moved to another process) loses its lane and back-off.
    if (mode === "started") {
      const listed = new Set(handlers.map((handler) => handler.name));
      for (const [name, lane] of lanes) {
        if (listed.has(name)) continue;
        if (lane.backoff?.timer !== undefined) timers.clearTimeout(lane.backoff.timer);
        lanes.delete(name);
      }
    }
    for (const handler of handlers) {
      if (mode === "started") {
        if (!started) return;
        const lane = laneOf(handler);
        if (lane.stopped || (lane.backoff && !lane.backoff.ready)) continue;
      }
      const stop = await feedHandler(handler, mode);
      if (stop) stopped.push(stop);
    }
    if (mode === "started" && !started) return;
    for (const subscription of core.subscriptions()) await feedSubscription(subscription);
    if (mode === "started" && !started) return;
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
          try {
            await round("started");
          } catch (error) {
            // A lost claim ends the instance; a busy database ends the round, and the next one runs at the next wake-up.
            if (!(error instanceof DelivererLostError) && !(error instanceof DatabaseBusyError) && !lost) report(error);
          }
        } while (again && started && !lost);
      } finally {
        // Cleared in the same turn as the loop's last check: a commit or a back-off timer that wakes the bus after it
        // starts a new round, instead of setting `again` for a loop that already ended.
        running = undefined;
      }
    })();
  };

  return Object.freeze({
    async start() {
      if (lost) throw lost;
      if (started) return;
      started = true;
      lanes.clear();
      offPublished = core.onPublished(wake);
      poll = timers.setInterval(wake, settings.pollInterval);
      wake();
    },
    async stop() {
      started = false;
      clearTimers();
      offPublished?.();
      offPublished = undefined;
      await running;
      // The round may have scheduled a back-off before it saw `started` false; nothing outlives stop().
      clearBackoffs();
      lanes.clear();
    },
    async deliver() {
      if (lost) throw lost;
      await round("deliver");
    },
    resumeHandler(handler: RegisteredHandler) {
      const lane = lanes.get(handler.name);
      if (!lane?.stopped) return;
      lane.stopped = false;
      lane.backoff = undefined;
      wake();
    },
  } satisfies EventBusInstance);
}
