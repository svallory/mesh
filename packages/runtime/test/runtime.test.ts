import { describe, expect, test } from "bun:test";
import * as runtime from "@meshfw/runtime";
import { castInput, DatabaseBusyError, MESH_ERROR_CODES, ForbiddenError, FrameworkError, InvalidInputError, MeshError, NotFoundError, parseInput } from "@meshfw/runtime";
import type { DataLayer, Issue, PolicyCheck, StandardSchemaV1 } from "@meshfw/runtime";
import { issueOf } from "../src/input.ts";

const cause = new Error("original");
const issue = (path: (string | number)[], message: string): Issue => ({ path, message, label: null, code: null, source: null, details: null });
test.each([
  [new FrameworkError("mesh_config_invalid_option", "misconfigured", { cause }), "FrameworkError", "mesh_config_invalid_option", "misconfigured"],
  [new InvalidInputError([issue(["items", 0, "name"], "required"), issue([], "bad input")], { cause }), "InvalidInputError", "mesh_input_invalid", "items.0.name: required\n(input): bad input"],
  [new NotFoundError("work.Task", { tenant: "one", id: 2 }, { cause }), "NotFoundError", "mesh_record_not_found", 'Entity work.Task not found for {"tenant":"one","id":2}'],
  [new ForbiddenError({ entity: "blog.Post", action: "publish", policies: ["owner"], breakdown: [] }, { cause }), "ForbiddenError", "mesh_access_forbidden", "blog.Post#publish is forbidden by policy :owner"],
  [new DatabaseBusyError("/data/app.db", 5000, { cause }), "DatabaseBusyError", "mesh_database_busy", 'The database file "/data/app.db" stayed locked by another connection for 5000 ms, so the call gave up'],
] as const)("errors preserve name, code, message, cause and inheritance: %s", (error, name, code, message) => {
  expect(error.name).toBe(name);
  expect(error.code).toBe(code);
  expect(error.message).toBe(message);
  expect(error.cause).toBe(cause);
  expect(error).toBeInstanceOf(MeshError);
  expect(error).toBeInstanceOf(Error);
  expect(error).toBeInstanceOf(runtime[name]);
});

test("DatabaseBusyError carries the file and the wait, and words a statement that is not retried", () => {
  const waited = new DatabaseBusyError("a.db", 5001);
  expect(waited.file).toBe("a.db");
  expect(waited.waitedMs).toBe(5001);
  expect(new DatabaseBusyError("a.db", 0).message).toBe('The database file "a.db" is locked by another connection, and this statement is not retried');
});

test("DatabaseBusyError defaults to reason locked with no SQLSTATE, so data-sqlite's errors and messages are unchanged", () => {
  for (const error of [new DatabaseBusyError("a.db", 5001), new DatabaseBusyError("a.db", 0), new DatabaseBusyError("a.db", 10, { reason: "locked", cause })]) {
    expect(error.reason).toBe("locked");
    expect(error.sqlstate).toBeNull();
    expect(error.code).toBe("mesh_database_busy");
    expect(error.retryable).toBe(true);
  }
  expect(new DatabaseBusyError("a.db", 10, { reason: "locked" }).message).toBe('The database file "a.db" stayed locked by another connection for 10 ms, so the call gave up');
});

const pg = "postgres://db.internal:5432/app";
test.each([
  [{ reason: "lock-timeout", sqlstate: "55P03" }, 5000, true, `The database ${pg} kept a row or table locked by another transaction for 5000 ms, so the call gave up (SQLSTATE 55P03)`],
  [{ reason: "serialization", sqlstate: "40001" }, 0, true, `The database ${pg} could not serialize this transaction with a concurrent one, so it was rolled back; the same call may succeed if repeated (SQLSTATE 40001)`],
  [{ reason: "deadlock", sqlstate: "40P01" }, 0, true, `The database ${pg} found this transaction in a deadlock with another one and rolled it back; the same call may succeed if repeated (SQLSTATE 40P01)`],
  [{ reason: "connection", sqlstate: "57P01" }, 0, true, `The connection to the database ${pg} was lost, so the transaction was rolled back`],
  [{ reason: "connection", during: "commit" }, 0, false, `The connection to the database ${pg} was lost during COMMIT, so whether the transaction committed is unknown; check before repeating the call`],
  [{ reason: "connection", during: "connect", cause: new Error("connection refused") }, 0, true, `Could not connect to the database ${pg}: connection refused; the same call may succeed once the server answers`],
] as const)("DatabaseBusyError words reason %o", (options, waitedMs, retryable, message) => {
  const error = new DatabaseBusyError(pg, waitedMs, options);
  expect(error.message).toBe(message);
  expect(error.reason).toBe(options.reason);
  expect(error.sqlstate).toBe("sqlstate" in options ? options.sqlstate : null);
  expect(error.retryable).toBe(retryable);
  expect(error.code).toBe("mesh_database_busy");
  expect(error.file).toBe(pg);
  expect(error.waitedMs).toBe(waitedMs);
});

test("DatabaseBusyError: an explicit retryable wins over the reason's default, both ways", () => {
  expect(new DatabaseBusyError(pg, 0, { reason: "serialization", retryable: false }).retryable).toBe(false);
  expect(new DatabaseBusyError(pg, 0, { reason: "connection", during: "commit", retryable: true }).retryable).toBe(true);
  // A cause that is not an Error is still named in the could-not-connect message.
  expect(new DatabaseBusyError(pg, 0, { reason: "connection", during: "connect", cause: "ECONNREFUSED" }).message).toContain(": ECONNREFUSED;");
});

test.each([
  ["FrameworkError", (options?: runtime.MeshErrorOptions) => new FrameworkError("mesh_config_invalid_option", "misconfigured", options), false],
  ["InvalidInputError", (options?: runtime.MeshErrorOptions) => new InvalidInputError([issue([], "bad")], options), false],
  ["NotFoundError", (options?: runtime.MeshErrorOptions) => new NotFoundError("work.Task", 1, options), false],
  ["ForbiddenError", (options?: runtime.MeshErrorOptions) => new ForbiddenError({ entity: "a.B", action: "c", policies: [], breakdown: [] }, options), false],
  ["DatabaseBusyError", (options?: runtime.MeshErrorOptions) => new DatabaseBusyError("a.db", 5000, options), true],
] as const)("%s: retryable defaults by class and is settable on each error", (_name, make, byDefault) => {
  expect(make().retryable).toBe(byDefault);
  expect(make({ cause }).retryable).toBe(byDefault);
  expect(make({ retryable: !byDefault }).retryable).toBe(!byDefault);
  expect(make({ retryable: byDefault, cause }).cause).toBe(cause);
});

test("a subclass outside Mesh inherits the default of its parent, and may set its own", () => {
  class Mine extends FrameworkError {}
  class Flaky extends FrameworkError { static override readonly retryableByDefault = true; }
  class Busy extends DatabaseBusyError {}
  expect(new Mine("mesh_internal_invariant", "x").retryable).toBe(false);
  expect(new Flaky("mesh_internal_invariant", "x").retryable).toBe(true);
  expect(new Flaky("mesh_internal_invariant", "x", { retryable: false }).retryable).toBe(false);
  expect(new Busy("a.db", 1).retryable).toBe(true);
});

test("an error's category is its code's category in MESH_ERROR_CODES", () => {
  expect(new DatabaseBusyError("a.db", 0).category).toBe("database");
  expect(new FrameworkError("mesh_query_invalid", "bad filter").category).toBe("query");
  expect(new FrameworkError("mesh_transaction_ended", "ended").category).toBe("transaction");
  expect(new NotFoundError("work.Task", 1).category).toBe(MESH_ERROR_CODES[new NotFoundError("work.Task", 1).code]);
});

test("every code in MESH_ERROR_CODES is mesh_<category>_<what>, and its second word is its category", () => {
  const entries = Object.entries(MESH_ERROR_CODES);
  expect(entries.length).toBeGreaterThan(0);
  expect(Object.isFrozen(MESH_ERROR_CODES)).toBe(true);
  for (const [code, category] of entries) {
    expect(code).toMatch(/^mesh_[a-z]+(_[a-z]+)+$/);
    expect(code.split("_")[1]).toBe(category);
  }
});

test("InvalidInputError copies and freezes its issues array and preserves declared source", () => {
  const source = { file: "src/domain/blog/post.mesh.mx", line: 14, column: 7 };
  const issues: Issue[] = [{ ...issue(["title"], "required"), label: "titlePresent", code: "required", source }];
  const error = new InvalidInputError(issues);
  expect(error.issues).not.toBe(issues);
  expect(Object.isFrozen(error.issues)).toBe(true);
  issues.push(issue([], "later"));
  expect(error.issues).toEqual([{ ...issue(["title"], "required"), label: "titlePresent", code: "required", source }]);
  expect(() => (error.issues as Issue[]).push(issues[0]!)).toThrow(TypeError);
  expect(error.cause).toBeUndefined();
});

test("InvalidInputError rejects an empty issue array with FrameworkError", () => {
  try {
    new InvalidInputError([], { cause });
    throw new Error("expected construction to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(FrameworkError);
    expect((error as FrameworkError).message).toBe("InvalidInputError requires at least one issue");
    expect((error as FrameworkError).cause).toBe(cause);
  }
});

test("NotFoundError exposes entity and composite key", () => {
  const error = new NotFoundError("work.Task", { tenant: "a", id: 3 });
  expect(error.entity).toBe("work.Task");
  expect(error.key).toEqual({ tenant: "a", id: 3 });
});

test("ForbiddenError copies and freezes its policy breakdown, and names the entity, the action and the failed policies", () => {
  const checks: PolicyCheck[] = [
    { policy: "owner", kind: "authorize-if", check: "({ actor }) => &ownerId === actor.id", result: false, decisive: true },
    { policy: "notPaid", kind: "forbid-if", check: "() => &paid", result: null, decisive: true },
  ];
  const error = new ForbiddenError({ entity: "Invoice", action: "pay", policies: ["owner", "notPaid"], breakdown: checks });
  expect(error.message).toBe("Invoice#pay is forbidden by policies :owner, :notPaid");
  expect([error.entity, error.action, error.policies]).toEqual(["Invoice", "pay", ["owner", "notPaid"]]);
  expect(error.breakdown).toEqual(checks);
  expect(error.breakdown).not.toBe(checks);
  expect(Object.isFrozen(error.breakdown)).toBe(true);
  expect(Object.isFrozen(error.breakdown[0])).toBe(true);
  expect(Object.isFrozen(error.policies)).toBe(true);
  checks.pop();
  expect(error.breakdown).toHaveLength(2);
  expect(() => (error.breakdown as PolicyCheck[]).pop()).toThrow(TypeError);
  // Plain data: it survives a JSON round trip unchanged.
  expect(JSON.parse(JSON.stringify(error.breakdown))).toEqual(error.breakdown);
});

test("ForbiddenError for an action no policy covers shows an open policy to copy", () => {
  const error = new ForbiddenError({ entity: "work.Post", action: "archive", policies: [], breakdown: [] });
  expect(error.message).toBe("work.Post#archive is forbidden: no policy of work.Post covers it, and an action no policy covers is denied. "
    + "To let every caller run it, add to the entity's `policies`:\n  policy :open actions=[&archive] authorize-if=() => true");
});

test.each(["id", 42, null, undefined, 1n, Symbol("key")])("NotFoundError accepts an unknown scalar key %s", (key) => {
  const error = new NotFoundError("Todo", key);
  expect(error.key).toBe(key);
  expect(error.message).toStartWith("Entity Todo not found for ");
});

function schema<T>(validate: StandardSchemaV1.Props<unknown, T>["validate"]): StandardSchemaV1<unknown, T> {
  return { "~standard": { version: 1, vendor: "test", validate } };
}

test("parseInput returns transformed synchronous output and passes input unchanged", async () => {
  const input = { count: "2" };
  const output = { count: 2 };
  const validator = schema((value) => {
    expect(value).toBe(input);
    return { value: output };
  });
  expect(await parseInput(validator, input)).toBe(output);
});

test("parseInput awaits asynchronous validation", async () => {
  expect(await parseInput(schema(async () => ({ value: 42 })), "42")).toBe(42);
});

test("parseInput preserves numeric raw and wrapped keys and sets absent rule metadata to null", async () => {
  const validator = schema(() => ({ issues: [{ message: "wrong", path: ["items", 0, { key: "name" }, Symbol.for("field"), { key: 2 }] }] }));
  try {
    await parseInput(validator, {});
    throw new Error("expected failure");
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidInputError);
    expect((error as InvalidInputError).issues).toEqual([issue(["items", 0, "name", "Symbol(field)", 2], "wrong")]);
  }
});

test("parseInput maps missing and empty paths to input issues for async failures", async () => {
  const validator = schema(async () => ({ issues: [{ message: "required" }, { message: "wrong", path: [] }] }));
  await expect(parseInput(validator, null)).rejects.toThrow("(input): required\n(input): wrong");
});

// A validator Mesh generated marks a broken line rule's issue with `meshRule: { code, source }` (`$ruled` in the
// validators template); `issueOf` keeps that code and position and gives every other issue none.
describe("issueOf", () => {
  const source = { file: "src/domain/todo/todo.mesh.mx", line: 4, column: 5 };
  test("keeps the code and source of a well-formed meshRule, with label and details null", () => {
    expect(issueOf({ message: "must be at least 1 character", path: ["title"], meshRule: { code: "too_short", source } } as StandardSchemaV1.Issue)).toEqual({
      message: "must be at least 1 character", path: ["title"], label: null, code: "too_short", source, details: null,
    });
  });
  test("copies the source, so the issue never shares the validator's object", () => {
    const rule = { code: "too_short", source: { ...source } };
    const mapped = issueOf({ message: "m", path: ["title"], meshRule: rule } as StandardSchemaV1.Issue);
    expect(mapped.source).toEqual(source);
    expect(mapped.source).not.toBe(rule.source);
  });
  test("appends the suffix to the message", () => {
    expect(issueOf({ message: "must be at least 0", path: ["amount"], meshRule: { code: "too_small", source } } as StandardSchemaV1.Issue, " (event billing.InvoicePaid)")).toMatchObject({
      message: "must be at least 0 (event billing.InvoicePaid)", code: "too_small", source,
    });
  });
  test("an issue with no meshRule maps to null code and source, as before", () => {
    expect(issueOf({ message: "Invalid input", path: ["title"] })).toEqual(issue(["title"], "Invalid input"));
  });
  test.each([
    ["missing code", { source }],
    ["empty code", { code: "", source }],
    ["code not a string", { code: 1, source }],
    ["missing source", { code: "too_short" }],
    ["source null", { code: "too_short", source: null }],
    ["line a string", { code: "too_short", source: { ...source, line: "4" } }],
    ["column missing", { code: "too_short", source: { file: source.file, line: 4 } }],
    ["file not a string", { code: "too_short", source: { ...source, file: 1 } }],
    ["extra nesting", { rule: { code: "too_short", source } }],
    ["a string", "too_short"],
    ["null", null],
  ])("a malformed meshRule (%s) is ignored", (_name, meshRule) => {
    expect(issueOf({ message: "m", path: ["title"], meshRule } as unknown as StandardSchemaV1.Issue)).toEqual(issue(["title"], "m"));
  });
  test("parseInput carries the code and source of each marked issue, and leaves the others uncoded", async () => {
    const validator = schema(() => ({ issues: [
      { message: "must be at least 1 character", path: ["title"], meshRule: { code: "too_short", source } },
      { message: "Invalid input: expected string", path: ["slug"] },
    ] as StandardSchemaV1.Issue[] }));
    try {
      await parseInput(validator, {});
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidInputError);
      expect((error as InvalidInputError).issues).toEqual([
        { message: "must be at least 1 character", path: ["title"], label: null, code: "too_short", source, details: null },
        issue(["slug"], "Invalid input: expected string"),
      ]);
      expect((error as InvalidInputError).code).toBe("mesh_input_invalid");
    }
  });
});

test.each([false, true])("parseInput propagates validator exceptions unchanged (async=%s)", async (async) => {
  const validator = schema(async ? () => Promise.reject(cause) : () => { throw cause; });
  await expect(parseInput(validator, {})).rejects.toBe(cause);
});

// a member input may be named like a member of Object.prototype. The validator must not read the inherited
// method for a key the caller left out; the action gets ordinary objects, as the caller writes them.
test("castInput hands the validator plain objects without a prototype, and the action ordinary ones", async () => {
  const layer = { refuseIfFailed: () => false } as unknown as DataLayer;
  const at = new Date(0);
  const input = { label: "x", filter: { and: [{ toString: { eq: "t" } }] }, data: JSON.parse('{"__proto__": 1, "deep": {"n": 2}}'), at, tags: ["a"] };
  const seen: unknown[] = [];
  const validator = schema((value) => {
    const copy = value as Record<string, unknown>;
    const filter = copy.filter as { and: Record<string, unknown>[] };
    const data = copy.data as Record<string, unknown>;
    // What the validator sees, read while it runs: no plain object in it inherits anything.
    seen.push(Object.getPrototypeOf(copy), copy.toString, Object.getPrototypeOf(filter), Object.getPrototypeOf(filter.and[0]),
      filter.and[0]!.constructor, Object.getPrototypeOf(data), Object.getPrototypeOf(data.deep), copy.at);
    // Unlike Zod, which rebuilds every object it hands back with the ordinary prototype, this validator hands `data` back as
    // the copy it was given: the case `ordinary` is the safety net for.
    return { value: { ...copy, filter: { and: filter.and.map((item) => ({ ...item })) } } };
  });
  const parsed = (await castInput(layer, validator, input)) as Record<string, unknown>;
  expect(seen).toEqual([null, undefined, null, null, undefined, null, null, at]);
  // The action's input is ordinary: what TypeScript allows on an object works on it.
  expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
  expect(parsed instanceof Object).toBe(true);
  expect(parsed.hasOwnProperty("label")).toBe(true);
  expect(String(parsed)).toBe("[object Object]");
  // So a member named like a member of Object.prototype that the caller left out reads the inherited one (the accepted cost);
  // generated code tells a given member by `Object.hasOwn` (lead, ENT-18).
  expect(parsed.toString).toBe(Object.prototype.toString);
  expect(Object.hasOwn(parsed, "toString")).toBe(false);
  expect(Object.getPrototypeOf(parsed.filter)).toBe(Object.prototype);
  expect(Object.getPrototypeOf((parsed.filter as { and: object[] }).and[0])).toBe(Object.prototype);
  // What the validator handed back of its copy is ordinary again at every depth; `ordinary` changes prototypes, never keys.
  // (A generated `json` validator, `jsonValue`, keeps a `__proto__` key too: packages/data-sqlite/test/json-proto.test.ts.)
  const data = parsed.data as Record<string, unknown>;
  expect(Object.getPrototypeOf(data)).toBe(Object.prototype);
  expect(Object.keys(data)).toEqual(["__proto__", "deep"]);
  expect(Object.getOwnPropertyDescriptor(data, "__proto__")?.value).toBe(1);
  expect(Object.getPrototypeOf(data.deep)).toBe(Object.prototype);
  expect(data).not.toBe(input.data);
  expect(parsed.at).toBe(at);
  expect(parsed.tags).toEqual(["a"]);
  // The caller's input is not touched.
  expect(Object.getPrototypeOf(input)).toBe(Object.prototype);
  expect(Object.getPrototypeOf(input.filter)).toBe(Object.prototype);
});

test("castInput gives back a cyclic value the validator kept, with its cycle and ordinary prototypes", async () => {
  const layer = { refuseIfFailed: () => false } as unknown as DataLayer;
  const loop: Record<string, unknown> = { n: 1 };
  loop.self = loop;
  const parsed = (await castInput(layer, schema((value) => ({ value })), { data: loop })) as { data: Record<string, unknown> };
  expect(parsed.data).not.toBe(loop);
  expect(parsed.data.self).toBe(parsed.data);
  expect(Object.getPrototypeOf(parsed.data)).toBe(Object.prototype);
});

test("parseInput rejects malformed failure with no issues rather than accepting input", async () => {
  await expect(parseInput(schema(() => ({ issues: [] })), {})).rejects.toBeInstanceOf(FrameworkError);
});

for (const asynchronous of [false, true]) {
  test.each([
    ["empty object", {}], ["null", null], ["undefined", undefined],
    ["number", 1], ["boolean", false], ["string", "bad"], ["array", []],
    ["function", () => ({ value: 1 })], ["undefined issues without value", { issues: undefined }],
    ["non-array issues", { issues: "bad" }],
  ] as const)(`parseInput rejects malformed Standard Schema result (%s, async=${asynchronous})`, async (_label, malformed) => {
    // Simulate an untyped or broken validator, which can violate the TS contract at run time.
    const result = malformed as StandardSchemaV1.Result<unknown>;
    const validator = schema(asynchronous ? async () => result : () => result);
    const parsed = parseInput(validator, {});
    await expect(parsed).rejects.toBeInstanceOf(FrameworkError);
    await expect(parsed).rejects.toThrow("Malformed Standard Schema result:");
  });
}

test("parseInput allows undefined output and main entry excludes conformance helper", async () => {
  expect(await parseInput(schema(() => ({ value: undefined })), {})).toBeUndefined();
  expect("dataLayerConformance" in runtime).toBe(false);
});
