/**
 * Every code a run-time Mesh error carries, with its category (rulings D76 and D80). A code is lowercase, its words joined
 * by `_`, and starts with `mesh_` and its category: `mesh_database_busy` is category `database`. The language spec lists
 * each code and when it is thrown (`notes/spec/errors.md`, "Run-time errors"). A validation issue code
 * (`Issue.code`: `too_short`, `expected_version`, or a code an author wrote) is not in this table: it names one failed
 * rule inside an `InvalidInputError`, not an error.
 */
export const MESH_ERROR_CODES = Object.freeze({
  // Raised by their own classes.
  mesh_input_invalid: "input",
  mesh_access_forbidden: "access",
  mesh_record_not_found: "record",
  mesh_database_busy: "database",
  mesh_outbox_deleted: "outbox",
  mesh_outbox_cursor_ahead: "outbox",
  mesh_outbox_undeclared_event: "outbox",
  mesh_config_events: "config",
  mesh_handler_option: "handler",
  mesh_delivery_taken: "delivery",
  mesh_delivery_lost: "delivery",
  mesh_handler_lost: "handler",
  mesh_subscription_overflow: "subscription",
  mesh_handler_stopped: "handler",
  mesh_handler_history: "handler",
  // Raised as a `FrameworkError` (they replace the one generic code it had before).
  mesh_usage_invalid_argument: "usage",
  mesh_usage_wrong_state: "usage",
  mesh_usage_not_connected: "usage",
  mesh_usage_call_cycle: "usage",
  mesh_usage_undeclared_call: "usage",
  mesh_usage_invalid_schema_result: "usage",
  mesh_config_invalid_option: "config",
  mesh_config_missing: "config",
  mesh_config_duplicate_name: "config",
  mesh_query_invalid: "query",
  mesh_query_unavailable: "query",
  mesh_query_unfit_parameter: "query",
  mesh_query_raw_refused: "query",
  mesh_record_changed: "record",
  mesh_record_broken_reference: "record",
  mesh_record_deleted_by_step: "record",
  mesh_transaction_nested: "transaction",
  mesh_transaction_aborted: "transaction",
  mesh_transaction_ended: "transaction",
  mesh_transaction_inside: "transaction",
  mesh_database_failed: "database",
  mesh_database_unavailable: "database",
  mesh_database_unusable: "database",
  mesh_database_unsafe_integer: "database",
  mesh_schema_missing: "schema",
  mesh_schema_unsafe_push: "schema",
  mesh_schema_tool_missing: "schema",
  mesh_schema_reserved_table: "schema",
  mesh_schema_invalid_name: "schema",
  mesh_outbox_invalid_row: "outbox",
  mesh_outbox_payload_outdated: "outbox",
  mesh_adapter_contract: "adapter",
  mesh_adapter_capability: "adapter",
  mesh_extension_contract: "extension",
  mesh_delivery_not_delivering: "delivery",
  mesh_delivery_unknown_name: "delivery",
  mesh_delivery_name_in_use: "delivery",
  mesh_handler_invalid: "handler",
  mesh_handler_forgotten: "handler",
  mesh_subscription_filter_changed: "subscription",
  mesh_subscription_forgotten: "subscription",
  mesh_authored_invalid_result: "authored",
  mesh_authored_invalid_export: "authored",
  mesh_authored_read_only: "authored",
  mesh_authored_unloaded_read: "authored",
  mesh_generated_mismatch: "generated",
  mesh_rpc_socket_unavailable: "rpc",
  mesh_outlet_unknown_event: "outlet",
  mesh_outlet_foreign_stream: "outlet",
  mesh_outlet_unreachable: "outlet",
  mesh_outlet_non_json: "outlet",
  mesh_internal_invariant: "internal",
} as const);

/** A run-time error code: `mesh_<category>_<what>`. */
export type MeshErrorCode = keyof typeof MESH_ERROR_CODES;
/** What part of Mesh, or of the program, an error is about: the second word of its code. */
export type MeshErrorCategory = (typeof MESH_ERROR_CODES)[MeshErrorCode];

/** The codes that have a class of their own; every other code is a `FrameworkError`'s. */
type ClassCode =
  | "mesh_input_invalid" | "mesh_access_forbidden" | "mesh_record_not_found" | "mesh_database_busy" | "mesh_outbox_deleted"
  | "mesh_outbox_cursor_ahead" | "mesh_outbox_undeclared_event" | "mesh_config_events" | "mesh_handler_option"
  | "mesh_delivery_taken" | "mesh_delivery_lost" | "mesh_handler_lost" | "mesh_subscription_overflow"
  | "mesh_handler_stopped" | "mesh_handler_history";
/** The codes a `FrameworkError` takes: a mistake in the program, its configuration or an adapter, by what made it. */
export type FrameworkErrorCode = Exclude<MeshErrorCode, ClassCode>;

/** What every Mesh error's constructor accepts beside its own arguments: the cause, and whether a retry makes sense. */
export interface MeshErrorOptions extends ErrorOptions {
  /** Overrides the class default for this one error. */
  retryable?: boolean;
}

/** Base class for failures reported by Mesh. */
export abstract class MeshError extends Error {
  /**
   * The default of `retryable` for a class's errors: `false` here, since repeating a call unchanged cannot fix a
   * validation, policy, not-found or framework error; a class whose failure is transient (`DatabaseBusyError`) sets `true`.
   */
  static readonly retryableByDefault: boolean = false;
  /**
   * Stable machine-readable code, `mesh_<category>_<what>` (`MESH_ERROR_CODES`). A validation issue code (`Issue.code`
   * inside `InvalidInputError.issues`) never starts with `mesh_` when Mesh gives it.
   */
  abstract readonly code: MeshErrorCode;
  /**
   * Whether the same call may succeed if repeated unchanged. Set on each error when it is made; the class gives only
   * the default. A caller that retries, an event handler's bus among them, reads this instead of guessing from the class.
   */
  readonly retryable: boolean;

  /** The code's category (`MESH_ERROR_CODES`): `database` for `mesh_database_busy`. */
  get category(): MeshErrorCategory {
    return MESH_ERROR_CODES[this.code];
  }

  constructor(message: string, options?: MeshErrorOptions) {
    super(message, options);
    this.name = new.target.name;
    this.retryable = options?.retryable ?? (new.target as unknown as typeof MeshError).retryableByDefault;
  }
}

/** Position of the declared rule that failed; line and column are 1-based. */
export interface IssueSource {
  file: string;
  line: number;
  column: number;
}

/** One input or declared-rule validation failure. */
export interface Issue {
  label: string | null;
  code: string | null;
  path: (string | number)[];
  message: string;
  source: IssueSource | null;
  /** What the failed `check` returned from its `details` function (G22), or `null`: a check without one, or a rule of an attribute line. */
  details: unknown;
}

/**
 * One check of a policy that covered a denied call, as plain data. `check` is the function as written in the entity file;
 * `result` is what it gave: `true`, `false`, or `null` for unknown (ADR-0012). `decisive` marks the checks that made their
 * policy fail: a `forbid-if` that held or was unknown, or, when none did, every `authorize-if` of a policy none of whose
 * `authorize-if` held. A policy's `when` is listed only when it was unknown, which fails the policy.
 */
export interface PolicyCheck {
  policy: string;
  kind: "authorize-if" | "forbid-if" | "when";
  check: string;
  result: boolean | null;
  decisive: boolean;
}

/**
 * Why a call is forbidden: `failed`, a covering policy failed; `not-covered`, no policy covers the action by its scope
 * (`types=`/`actions=`); `not-applied`, policies cover it, but the `when=` of each was false for this call.
 */
export type DenialReason = "failed" | "not-covered" | "not-applied";

/** What a `ForbiddenError` reports: the action, the policies that decided (none when no policy covers it) and the checks that ran. */
export interface PolicyDenial {
  entity: string;
  action: string;
  policies: readonly string[];
  breakdown: readonly PolicyCheck[];
  /** Taken from `policies` when left out: `not-covered` when it is empty, else `failed`. */
  reason?: DenialReason;
}

/**
 * A programming or configuration mistake, rather than invalid caller input. Its `code` says which
 * (`FrameworkErrorCode`): a call made the wrong way (`mesh_usage_*`), a bad option (`mesh_config_*`), a query that cannot
 * run (`mesh_query_*`), an adapter that broke its contract (`mesh_adapter_*`), and so on.
 */
export class FrameworkError extends MeshError {
  readonly code: FrameworkErrorCode;

  constructor(code: FrameworkErrorCode, message: string, options?: MeshErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** Collected input failures, formatted one per line with their input paths. */
export class InvalidInputError extends MeshError {
  readonly code = "mesh_input_invalid";
  /** A frozen copy of the supplied issue array. */
  readonly issues: readonly Issue[];

  constructor(issues: readonly Issue[], options?: MeshErrorOptions) {
    if (issues.length === 0) {
      throw new FrameworkError("mesh_usage_invalid_argument", "InvalidInputError requires at least one issue", options);
    }
    // A rule you declared is named by its label; a field's own rule by the path to the field.
    super(issues.map(({ path, label, message }) => `${path.length ? path.join(".") : (label ?? "(input)")}: ${message}`).join("\n"), options);
    this.issues = Object.freeze([...issues]);
  }
}

/**
 * A policy denied the call, or no policy covers the action (deny by default, ADR-0055). The message names the
 * entity, the action and each covering policy that failed; with no covering policy it shows an open policy to copy.
 */
export class ForbiddenError extends MeshError {
  readonly code = "mesh_access_forbidden";
  /** The entity's FQN, e.g. `blog.Post`. */
  readonly entity: string;
  /** The action, e.g. `publish`. */
  readonly action: string;
  /**
   * The covering policies that failed, in the order the entity file declares them; with `reason` `not-applied`, the covering
   * policies whose `when` was false; empty when no policy covers the action.
   */
  readonly policies: readonly string[];
  /** Why the call is forbidden. */
  readonly reason: DenialReason;
  /** Every check that ran, of every covering policy, as frozen plain data. */
  readonly breakdown: readonly PolicyCheck[];

  constructor(denial: PolicyDenial, options?: MeshErrorOptions) {
    super(denialMessage(denial), options);
    this.entity = denial.entity;
    this.action = denial.action;
    this.policies = Object.freeze([...denial.policies]);
    this.reason = denial.reason ?? (denial.policies.length ? "failed" : "not-covered");
    this.breakdown = Object.freeze(denial.breakdown.map((check) => Object.freeze({ ...check })));
  }
}

function denialMessage({ entity, action, policies, reason }: PolicyDenial): string {
  const names = policies.map((name) => `:${name}`);
  if (reason === "not-applied")
    return `${entity}#${action} is forbidden: ${names.length === 1 ? "policy" : "policies"} ${names.join(", ")} cover${names.length === 1 ? "s" : ""} it, `
      + `but the \`when\` of each was false for this call, so none applies, and a call no policy applies to is denied`;
  if (policies.length === 0)
    return `${entity}#${action} is forbidden: no policy of ${entity} covers it, and an action no policy covers is denied. `
      + `To let every caller run it, add to the entity's \`policies\`:\n  policy :open actions=[&${action}] authorize-if=() => true`;
  return `${entity}#${action} is forbidden by ${names.length === 1 ? "policy" : "policies"} ${names.join(", ")}`;
}

/**
 * An adapter's report that a policy guard denied a one-statement write (ADR-0046, option B): one result per check of the
 * guard (`WriteGuard.checks`), in its order, `null` for unknown. The generated action turns it into a `ForbiddenError`
 * (`Authorizer.statement`); a caller never sees it. Exported because adapters, which live in other packages, make it
 * (through `guardDenialOf`).
 */
export class PolicyGuardDenial extends Error {
  readonly results: readonly (boolean | null)[];
  constructor(results: readonly (boolean | null)[], options?: { cause?: unknown }) {
    super("A policy guard denied the write", options);
    this.name = "PolicyGuardDenial";
    this.results = Object.freeze([...results]);
  }
}

/** How deep `guardDenialOf` follows an error's `cause`s. */
const GUARD_CAUSE_DEPTH = 8;

/** A guard's results that are not one per check: the data adapter decoded its own guard wrongly. Internal to the runtime. */
export function guardCountMismatch(results: number, checks: number, cause: unknown): FrameworkError {
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return new FrameworkError("mesh_adapter_contract", `A policy guard reported ${count(results, "result")} for ${count(checks, "check")}: the data adapter decoded its own guard wrongly`, { cause });
}

/**
 * Read a policy guard's marker from a failed statement: `mesh:forbidden:<nonce>:<results>:<key>`, one letter per check
 * (`t` true, `f` false, `n` unknown). Walks `error` and its `cause`s (8 deep) and reads only the errors `raised`
 * accepts, which is the dialect's own raise error (SQLite's bad JSON path, Postgres SQLSTATE 22P02), never a wrapper
 * whose message echoes bound parameters; the nonce is drawn by the adapter after the input is fixed, so no input value
 * can forge a denial. Undefined when no accepted message carries this statement's marker; a marker whose results are
 * not one per check is a `FrameworkError`.
 */
export function guardDenialOf(error: unknown, expected: { readonly checks: number; readonly nonce: string; readonly raised: (error: unknown) => string | undefined }): PolicyGuardDenial | undefined {
  if (!/^[A-Za-z0-9]{8,}$/.test(expected.nonce)) throw new FrameworkError("mesh_adapter_contract", "A policy guard's nonce must be at least 8 letters and digits");
  const marker = new RegExp(`mesh:forbidden:${expected.nonce}:([tfn]*):`);
  let current: unknown = error;
  for (let depth = 0; depth < GUARD_CAUSE_DEPTH && current !== null && current !== undefined; depth++) {
    const message = expected.raised(current);
    const found = message === undefined ? null : marker.exec(message);
    if (found) {
      const letters = found[1]!;
      if (letters.length !== expected.checks)
        throw guardCountMismatch(letters.length, expected.checks, error);
      return new PolicyGuardDenial([...letters].map((letter) => (letter === "t" ? true : letter === "f" ? false : null)), { cause: error });
    }
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : undefined;
  }
  return undefined;
}

function describeKey(key: unknown): string {
  try { return JSON.stringify(key) ?? String(key); }
  catch { return "[unserializable key]"; }
}

/** The requested entity row does not exist or is not visible to the caller. */
export class NotFoundError extends MeshError {
  readonly code = "mesh_record_not_found";

  constructor(
    /** FQN of the entity whose row was requested, e.g. `work.Task`. */
    readonly entity: string,
    /** The requested key, whether scalar or composite. */
    readonly key: unknown,
    options?: MeshErrorOptions,
  ) {
    super(`Entity ${entity} not found for ${describeKey(key)}`, options);
  }
}

/** Why a database call was given up; each is transient (spec, Actions, "Run-time errors and `retryable`"). */
export type DatabaseBusyReason = "locked" | "lock-timeout" | "serialization" | "deadlock" | "connection";

/** What `DatabaseBusyError` takes beside the database and the wait. */
export interface DatabaseBusyOptions extends MeshErrorOptions {
  /** Default `"locked"`, which is every case data-sqlite raises. */
  reason?: DatabaseBusyReason;
  /** The SQLSTATE the server gave, when it gave one. */
  sqlstate?: string;
  /**
   * For `reason: "connection"` only: `"commit"` when the connection was lost during COMMIT, so whether the transaction
   * committed is unknown (`retryable` then defaults to `false`); `"connect"` when no connection could be opened because
   * the server did not answer (the message names the cause).
   */
  during?: "commit" | "connect";
}

function busyMessage(file: string, waitedMs: number, options: DatabaseBusyOptions | undefined): string {
  const state = options?.sqlstate === undefined ? "" : ` (SQLSTATE ${options.sqlstate})`;
  switch (options?.reason ?? "locked") {
    case "locked":
      return waitedMs > 0
        ? `The database file ${JSON.stringify(file)} stayed locked by another connection for ${waitedMs} ms, so the call gave up`
        : `The database file ${JSON.stringify(file)} is locked by another connection, and this statement is not retried`;
    case "lock-timeout":
      return `The database ${file} kept a row or table locked by another transaction for ${waitedMs} ms, so the call gave up${state}`;
    case "serialization":
      return `The database ${file} could not serialize this transaction with a concurrent one, so it was rolled back; the same call may succeed if repeated${state}`;
    case "deadlock":
      return `The database ${file} found this transaction in a deadlock with another one and rolled it back; the same call may succeed if repeated${state}`;
    case "connection": {
      if (options?.during === "commit")
        return `The connection to the database ${file} was lost during COMMIT, so whether the transaction committed is unknown; check before repeating the call`;
      if (options?.during === "connect") {
        const cause = options.cause instanceof Error ? options.cause.message : String(options.cause);
        return `Could not connect to the database ${file}: ${cause}; the same call may succeed once the server answers`;
      }
      return `The connection to the database ${file} was lost, so the transaction was rolled back`;
    }
  }
}

/**
 * A database call was given up for a reason that may be gone on the next try (`mesh_database_busy`): a transaction that
 * waited out its retries for another connection's lock, a statement that met a lock and is not retried (both
 * `reason: "locked"`, the cases data-sqlite raises), or, on a server dialect, a lock wait that timed out, a
 * serialization failure, a deadlock or a lost connection, each with its `reason` and the server's `sqlstate`.
 */
export class DatabaseBusyError extends MeshError {
  /** A lock that was held may be free on the next try. */
  static override readonly retryableByDefault: boolean = true;
  readonly code = "mesh_database_busy";
  /** The database the layer names (`layer.database`): a SQLite file's path, or a server URL without credentials. */
  readonly file: string;
  /** How long the call waited, in milliseconds; 0 for a statement that is not retried. */
  readonly waitedMs: number;
  /** Why the call was given up; `"locked"` unless the adapter says otherwise. */
  readonly reason: DatabaseBusyReason;
  /** The server's SQLSTATE, or null (SQLite, or a connection that broke without one). */
  readonly sqlstate: string | null;

  constructor(file: string, waitedMs: number, options?: DatabaseBusyOptions) {
    const lostAtCommit = options?.reason === "connection" && options.during === "commit";
    super(busyMessage(file, waitedMs, options), lostAtCommit && options.retryable === undefined ? { ...options, retryable: false } : options);
    this.file = file;
    this.waitedMs = waitedMs;
    this.reason = options?.reason ?? "locked";
    this.sqlstate = options?.sqlstate ?? null;
  }
}

/**
 * A read of the outbox from behind its deleted-through position (`mesh_outbox_deleted`): the rows between the cursor and
 * the oldest kept one were deleted once delivered, so reading on would skip them silently. The remedy is to reload current
 * state and read from the newest position; an application that reads history sets `events.keep` to `"all"`. Under a
 * per-event `events.keep`, also a read that takes an event with rows deleted above the cursor (a hole): `eventName`
 * names it, and `oldestKept` is one above its highest deleted position.
 */
export class EventsDeletedError extends MeshError {
  readonly code = "mesh_outbox_deleted";
  /** The cursor the read was given. */
  readonly after: number;
  /** The oldest position still kept: one above the deleted-through position, or above the event's highest deleted row. */
  readonly oldestKept: number;
  /** The event whose rows above the cursor were deleted while older rows were kept (a per-event `events.keep`); else undefined. */
  declare readonly eventName?: string;

  constructor(after: number, oldestKept: number, options?: MeshErrorOptions & { readonly eventName?: string }) {
    super(
      options?.eventName === undefined
        ? `Cannot read the outbox after position ${after}: the rows up to position ${oldestKept - 1} were deleted, so the oldest kept position is ${oldestKept}. `
          + "Reload current state and read from the newest position, or set events.keep to \"all\" to keep every row"
        : `The read from position ${after} takes the event ${options.eventName}, whose rows above it were deleted through position ${oldestKept - 1} (events.keep sets that event apart). `
          + `Read with names that leave it out, or from position ${oldestKept - 1}`,
      options,
    );
    this.after = after;
    this.oldestKept = oldestKept;
    if (options?.eventName !== undefined) this.eventName = options.eventName;
  }
}

/**
 * A read of the outbox from above the highest position it ever assigned (`mesh_outbox_cursor_ahead`): the cursor was kept outside
 * the database, which has since gone back (a restored backup), so it names rows this outbox never had.
 */
export class CursorAheadError extends MeshError {
  readonly code = "mesh_outbox_cursor_ahead";
  /** The cursor the read was given. */
  readonly after: number;
  /** The highest position the outbox ever assigned. */
  readonly highest: number;

  constructor(after: number, highest: number, options?: MeshErrorOptions) {
    super(
      `Cannot read the outbox after position ${after}: the highest position it ever assigned is ${highest}. `
        + "A cursor above it was kept outside the database, which has gone back (a restored backup), so the cursor is void: read from a position the outbox has",
      options,
    );
    this.after = after;
    this.highest = highest;
  }
}

/**
 * An outbox row whose stored name matches no declared event (`mesh_outbox_undeclared_event`): its declaration moved or was
 * renamed. The read stops at it rather than skip it; the remedy, until the rename map exists, is to move the declaration
 * back until its rows are delivered.
 */
export class EventUndeclaredError extends MeshError {
  readonly code = "mesh_outbox_undeclared_event";
  /** The stored name, e.g. `billing.InvoicePaid`. */
  readonly eventName: string;
  /** The row's position. */
  readonly position: number;

  /**
   * `declaredBy`, in delivery from several processes: a live process whose build declares the event (`pid 4242 on host
   * api-1`), named for a subscription that ends at the row, since that process can open it.
   */
  constructor(eventName: string, position: number, options?: MeshErrorOptions & { readonly declaredBy?: string }) {
    super(
      `The outbox row at position ${position} names the event ${eventName}, which the project no longer declares (it moved or was renamed). `
        + "The read stops here rather than skip it: move the declaration back until its rows are delivered"
        + (options?.declaredBy === undefined ? "" : `; a process whose build declares ${eventName} (${options.declaredBy}) can open this subscription`),
      options,
    );
    this.eventName = eventName;
    this.position = position;
  }
}

/** A time of day for a message, `12:04:18` (UTC). */
function clockTime(date: Date): string {
  return Number.isNaN(date.getTime()) ? "an unknown time" : date.toISOString().slice(11, 19);
}

/**
 * The events configuration is wrong in a way only the start can see (`mesh_config_events`, start time): the events module
 * exports `handlers` while no `events.bus` is configured. The build reports the same code for what it can see.
 */
export class EventsConfigError extends MeshError {
  readonly code = "mesh_config_events";
}

/**
 * A handler option or default the configured bus cannot honour, or a `renamedFrom` that names a handler the module still
 * registers or that two handlers name (`mesh_handler_option`, start time). Checked by `connect()`, `startDelivery()` and
 * the first `deliver()` before anything is claimed.
 */
export class HandlerOptionError extends MeshError {
  readonly code = "mesh_handler_option";
  /** The handler the problem is about. */
  readonly handler: string;

  constructor(handler: string, message: string, options?: MeshErrorOptions) {
    super(message, options);
    this.handler = handler;
  }
}

/** Who holds a deliverer claim, as `mesh_delivery_taken` reports it. */
export interface ClaimHolder {
  /** The database the claim is on, as the data layer names it (`app.db`). */
  readonly database: string;
  readonly pid: number | null;
  readonly host: string | null;
  readonly startedAt: Date | null;
  /** How long ago the holder last renewed the claim, in milliseconds, by the database's clock. */
  readonly renewedAgoMs: number;
  /** When the claim lapses if it is not renewed. */
  readonly lapsesAt: Date;
  /** True when the holder is another binding, or another round, of this process. */
  readonly thisProcess: boolean;
  /**
   * True when the claim is the nil claim of delivery from several processes: the database is delivered by processes
   * whose bus declares `multi-process`, and no single process holds it (`pid` and `host` are null then).
   */
  readonly multiProcess: boolean;
}

/**
 * The deliverer claim is held by another process or binding, or a `deliver()` overlapped a round
 * (`mesh_delivery_taken`). Retryable: the claim lapses at `lapsesAt` if its holder has died.
 */
export class DelivererTakenError extends MeshError {
  static override readonly retryableByDefault: boolean = true;
  readonly code = "mesh_delivery_taken";
  /** When the holder's claim lapses unless it is renewed. */
  readonly lapsesAt: Date;
  readonly holder: ClaimHolder;

  constructor(holder: ClaimHolder, options?: MeshErrorOptions) {
    const who = holder.thisProcess
      ? `Another binding or round of this process delivers this database's events: ${holder.database} is claimed by this process (pid ${holder.pid ?? "unknown"}, renewed ${Math.round(holder.renewedAgoMs / 1000)} s ago). One binding per process per database delivers at a time.`
      : holder.multiProcess
        ? `Another process delivers this database's events: ${holder.database} is delivered from several processes (multi-process; renewed ${Math.round(holder.renewedAgoMs / 1000)} s ago). One process delivers per database unless the bus declares multi-process.`
        : `Another process delivers this database's events: ${holder.database} is claimed by pid ${holder.pid ?? "unknown"} on host ${holder.host ?? "unknown"} `
          + `(started ${holder.startedAt ? clockTime(holder.startedAt) : "at an unknown time"}, renewed ${Math.round(holder.renewedAgoMs / 1000)} s ago). One process delivers per database.`;
    const fix = holder.thisProcess
      ? "\n  fix: Stop the other delivery first (`await delivery.stop()`, `disconnect()`, or await the running `deliver()`), or bind this one without delivering."
      : holder.multiProcess
        ? "\n  fix: Configure the same bus as those processes, such as localBus({ processes: \"many\" }), or stop them first."
        : `\n  fix: Stop that process first, or connect this one without delivering: \`await connect({ deliver: false })\`. If that process has died, its claim lapses at ${clockTime(holder.lapsesAt)}.`;
    super(who + fix, options);
    this.lapsesAt = holder.lapsesAt;
    this.holder = Object.freeze({ ...holder });
  }
}

/**
 * The deliverer claim was lost (`mesh_delivery_lost`): another process took it over, a renewal updated no row, or a
 * blocked renewal waited past the lapse. The instance stops: its handlers stop, its subscriptions end with this error,
 * and a pending `deliver()` rejects with it. Nothing is handled twice and nothing is deleted after it.
 */
export class DelivererLostError extends MeshError {
  readonly code = "mesh_delivery_lost";
  /** The database the claim was on. */
  readonly database: string;

  constructor(database: string, reason: string, options?: MeshErrorOptions) {
    super(`This process lost the claim to deliver ${database}'s events: ${reason}. Its handlers and subscriptions stopped; the process now holding the claim delivers, and nothing was handled twice or deleted after the loss`, options);
    this.database = database;
  }
}

/**
 * This process no longer holds the handler's lease (`mesh_handler_lost`), in delivery from several processes: another
 * process took the handler over (`reason` `"taken"`), or this process yielded it at a row of an event another build of the
 * handler lists and this build does not (`"pending"`), so a process whose build lists it takes the handler over. The call
 * recorded nothing. A bus ends that handler in this instance until it is back in `core.handlers`: never a failure, never
 * reported, no retry. Not retryable: the same call fails the same way until the lease comes back.
 */
export class HandlerLostError extends MeshError {
  readonly code = "mesh_handler_lost";
  /** The handler's name. */
  readonly handler: string;
  readonly reason: "taken" | "pending";
  /** The position of the row the call was for (0 for a `position` call). */
  readonly position: number;

  constructor(handler: string, reason: "taken" | "pending", position: number, detail: string, options?: MeshErrorOptions) {
    super(detail, options);
    this.handler = handler;
    this.reason = reason;
    this.position = position;
  }
}

/**
 * A subscription's queue passed `maxQueue` (`mesh_subscription_overflow`): the subscription ends rather than skip a row.
 * Retryable: its row stays, and a reopen under its name resumes from the acknowledged position.
 */
export class SubscriptionOverflowError extends MeshError {
  static override readonly retryableByDefault: boolean = true;
  readonly code = "mesh_subscription_overflow";
  readonly subscription: string;
  readonly maxQueue: number;

  constructor(subscription: string, maxQueue: number, options?: MeshErrorOptions) {
    super(`The subscription ${JSON.stringify(subscription)} ended: its queue passed ${maxQueue} rows waiting for the callback. Its row is kept: open it again under the same name to resume from its acknowledged position`, options);
    this.subscription = subscription;
    this.maxQueue = maxQueue;
  }
}

/** One handler that stopped in a `deliver()` round: its name, the event it stopped at, and its last error. */
export interface StoppedHandler {
  readonly handler: string;
  readonly position: number;
  /** The event's FQN as stored. */
  readonly event: string;
  readonly cause: unknown;
}

/**
 * `deliver()` when handlers stopped in the round (`mesh_handler_stopped`). Not retryable: it reports what already
 * stopped; the next round retries each stopped handler. The outbox keeps every row from each position on until the
 * handler resumes.
 */
export class HandlerStoppedError extends MeshError {
  readonly code = "mesh_handler_stopped";
  readonly stopped: readonly StoppedHandler[];

  constructor(stopped: readonly StoppedHandler[], options?: MeshErrorOptions) {
    const lines = stopped.map(({ handler, position, event, cause }) =>
      `  ${handler} stopped at position ${position} (${event}): ${cause instanceof Error ? cause.message : String(cause)}`);
    super(`${stopped.length === 1 ? "A handler" : `${stopped.length} handlers`} stopped in this delivery round; the outbox keeps every row from each position on until the handler resumes:\n${lines.join("\n")}`, options);
    this.stopped = Object.freeze(stopped.map((entry) => Object.freeze({ ...entry })));
  }
}
