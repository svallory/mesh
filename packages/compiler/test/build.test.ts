import { describe, expect, test } from "bun:test";
import { ATTRIBUTE_TYPES, findNonJsonValue } from "@meshfw/model";
import { buildModel } from "../src/front-end/build.ts";
import { postDocument, postFile, postSource } from "../../model/test/sample.ts";
import { fixture, fixtureDir } from "./helpers.ts";
import { build, keyed, project, todo } from "./v4.ts";

/** Drop `tree`, `plain` and a function computed field's inferred `nullable`, recursively. */
function withoutTrees<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutTrees) as T;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(record)
      .filter(([k]) => k !== "tree" && k !== "plain" && k !== "needs" && k !== "helper" && !(k === "nullable" && "body" in record))
      .map(([k, v]) => [k, withoutTrees(v)])) as T;
  }
  return value;
}

test("all currently parseable v4 constructs are represented", () => {
  const result = buildModel(project());
  expect(result.diagnostics).toEqual([]);
  const entity = result.document!.entities[0]!;
  expect(findNonJsonValue(result.document)).toBeNull();
  expect(JSON.parse(JSON.stringify(result.document))).toStrictEqual(
    result.document,
  );
  expect(new Set(entity.attributes.map((a) => a.type))).toEqual(
    new Set(ATTRIBUTE_TYPES.map((t) => t.name)),
  );
  expect(entity.module).toBe("todo");
  expect(entity.table).toBe("todos");
  expect(entity.imports[0]).toMatchObject({
    identifiers: ["List"],
    from: "./list.mesh.mx",
  });
  expect(entity.relationships.map((r) => r.keyColumn)).toEqual([
    "listId",
    undefined,
    undefined,
  ]);
  expect(entity.computed[0]).toMatchObject({
    type: "string",
    body: { source: "({ self }) { return self.title }", params: ["self"] },
  });
  expect(entity.computed.slice(1).map((c) => c.rollup?.fn)).toEqual([
    "count",
    "max",
  ]);
  expect(entity.actions[0]!.input.map((f) => f.kind)).toEqual([
    "member",
    "member",
    "member",
    "argument",
  ]);
  expect(entity.actions[1]!.do[0]).toMatchObject({
    kind: "set",
    assignments: [
      { member: { name: "done" }, value: true },
      { member: { name: "status" }, value: { value: "sent" } },
    ],
  });
  expect(entity.always[0]!.do[0]).toMatchObject({
    kind: "run",
    fn: { params: ["self", "actor"] },
  });
  expect(entity.policies[0]!.authorizeIf).toHaveLength(2);
  expect(entity.policies[0]!.forbidIf).toHaveLength(1);
});
// An `always` block scoped to a read never applies to it (a read runs neither `validate` nor `do`): the reference that
// names the read is the error. The `types=[:read]` half is a contract hook, in `contracts.test.ts`.
describe("always actions= cannot name a read", () => {
  const BODY = '      validate\n        check :ok that=() => true code="x" message="m"\n';
  const always = (line: string, body = BODY, auto = " auto=[:read]") =>
    build(`${keyed}    integer :n\n  actions${auto}\n    update :change\n    read :all\n${line}\n${body}`).diagnostics.map((d) => [d.position.line, d.position.column, d.severity, d.code, d.message, d.hint]);
  const refused = (column: number, name: string) =>
    [8, column, "error", "mesh_option_value", `\`actions=\` names read :${name} of todo.Todo, and a read runs neither \`validate\` nor \`do\`, so an always block never applies to it`, `Remove \`&${name}\` from \`actions=\``];
  test("a declared read and the auto read, each at its own reference", () => {
    expect(always("    always actions=[&all]")).toEqual([refused(20, "all")]);
    expect(always("    always actions=[&read]")).toEqual([refused(20, "read")]);
    expect(always("    always actions=[&all, &read]")).toEqual([refused(20, "all"), refused(26, "read")]);
  });
  test("beside a write, only the read's reference is reported", () => {
    expect(always("    always actions=[&change, &all]")).toEqual([refused(29, "all")]);
  });
  test("with no validate and no do too, and with a do alone", () => {
    expect(always("    always actions=[&all]", "")).toEqual([refused(20, "all")]);
    expect(always("    always actions=[&all]", "      do\n        run (ctx) { return ctx }\n")).toEqual([refused(20, "all")]);
  });
  test("the legal neighbours stay legal: a write, a block with no scope beside a read, and a policy scoped to the read", () => {
    expect(always("    always actions=[&change]")).toEqual([]);
    expect(always("    always")).toEqual([]);
    expect(build(`${keyed}  actions auto=[:read]\n    read :all\n  policies\n    policy :readers actions=[&all, &read] authorize-if=({ actor }) => !!actor\n`).diagnostics).toEqual([]);
  });
  test("&read with no auto read and no action of that name is still mesh_reference_unknown_action", () => {
    expect(always("    always actions=[&read]", BODY, "").map((d) => d[3])).toEqual(["mesh_reference_unknown_action"]);
  });
});
test("reference fixture is the hand-built model's authored file", () =>
  expect(fixture("post.mesh.mx").source).toBe(postSource));
test(
  "full reference builds to hand-built model",
  () => {
    const dependencies = ["customer", "invoice-line", "payment"].map(
      (name) => ({
        file: `src/domain/billing/${name}.mesh.mx`,
        source: fixture(`src/domain/billing/${name}.mesh.mx`).source,
      }),
    );
    const buildWith = (source: string) => buildModel({
      root: fixtureDir,
      domainRoot: "src/domain",
      files: [{ file: postFile, source }, ...dependencies],
    });
    // The read policy `:staffOrOwnerReads` reads the record (`&customer.userId`), so it is folded into the query and
    // must run as SQL (M10); the fixture's Customer has no `userId`, so the function is plain and has no SQL form.
    // This pins a gap, not the M10 behaviour: an unknown member in a policy should be mesh_reference_unknown_member (and the
    // fixture should name a member Customer has). When that is fixed, this assertion changes with it.
    const refused = buildWith(postSource);
    expect(refused.diagnostics.map((d) => d.code)).toEqual(["mesh_expression_plain", "mesh_expression_not_sql"]);
    expect(refused.diagnostics[1]!.message).toContain("policy :staffOrOwnerReads authorize-if must run as SQL");
    expect(refused.diagnostics[1]!.message).toContain("&userId is not a member of billing.Customer");
    // Scoped to the updates (and renamed so that every offset stays put), the same policy builds; the rest of the model
    // is the hand-built one.
    const scoped = "policy :ownerStaffEdits types=[:update]";
    const result = buildWith(postSource.replace("policy :staffOrOwnerReads types=[:read]", scoped));
    // `label` concatenates strings and calls a helper with the record: plain code, so the build warns (M4). With no
    // policy left on its read, an Invoice is loaded by no caller, which each relationship that reaches it says (R2-N2).
    expect(result.diagnostics.map((d) => d.code)).toEqual(["mesh_policy_load_uncovered", "mesh_expression_plain", "mesh_policy_load_uncovered"]);
    const expected = postDocument.entities[0]!;
    // The hand-built model predates M4: compare it without the trees (expressions.test.ts covers those).
    expect(
      withoutTrees(result.document!.entities.find((entity) => entity.name === "Invoice")),
    ).toStrictEqual({ ...expected, policies: expected.policies.map((policy) => (policy.name === "staffOrOwnerReads" ? { ...policy, name: "ownerStaffEdits", types: ["update"] } : policy)) });
  },
);
test("empty and multiple entities fail positioned", () => {
  expect(build("").diagnostics[0]).toMatchObject({
    code: "mesh_name_duplicate_entity",
    position: { line: 1, column: 0 },
  });
  expect(build(keyed + keyed).diagnostics[0]).toMatchObject({
    code: "mesh_name_duplicate_entity",
    position: { line: 4, column: 0 },
  });
});
test("identity is module/path scoped, not a global entity-name index", () => {
  const files = [
    { file: "a/one.mesh.mx", source: keyed },
    { file: "b/two.mesh.mx", source: keyed },
  ];
  expect(buildModel({ root: "/project", files }).diagnostics).toEqual([]);
  files[1]!.file = "a/two.mesh.mx";
  expect(buildModel({ root: "/project", files }).diagnostics[0]?.code).toBe(
    "mesh_name_duplicate_entity",
  );
});
test.each([
  [keyed.replace("uuid :id primary-key", "string :title"), "mesh_model_primary_key"],
  [keyed + "    uuid :other primary-key\n", "mesh_model_primary_key"],
  [keyed + "    enum :status\n", "mesh_option_enum_values"],
  [keyed + "    string :title\n    integer :title\n", "mesh_name_duplicate_member"],
  [keyed + "    string :__proto__\n", "mesh_name_attribute"],
  [
    keyed +
      "  actions\n    create :create\n      input\n        &id\n        uuid :id\n",
    "mesh_name_duplicate_input",
  ],
  [
    keyed +
      "  actions\n    create :create\n      input\n        &id nullable\n",
    "mesh_parse_invalid_character",
  ],
  [
    keyed + "  actions\n    create :create\n      input\n        &id=true\n",
    "mesh_option_unknown",
  ],
  [
    keyed + "  actions\n    read :read\n      input\n        &id\n",
    "mesh_action_read_input_member",
  ],
  [
    keyed + "  relationships\n    belongs-to :list entity=Lost\n",
    "mesh_reference_unknown_entity",
  ],
  [keyed + "    integer :n default=1.5\n", "mesh_model_default"],
  [keyed + "    boolean :ok min=0\n", "mesh_option_unknown"],
  [keyed + "    string :title on=:create\n", "mesh_option_unknown"],
  [keyed + "  actions auto=[:read]\n    read :read\n", "mesh_name_duplicate_member"],
])("rejects invalid model %s", (source, code) => {
  const result = build(source);
  expect(result.document).toBeNull();
  expect(result.diagnostics.map((d) => d.code)).toContain(code);
  for (const d of result.diagnostics) {
    expect(d.position.line).toBeGreaterThan(0);
    expect(d.position.offset).toBeGreaterThanOrEqual(0);
  }
});
test("unknown member has exactly the documented suggestion", () => {
  const source =
    keyed +
    "    string :title\n  actions\n    create :create\n      input\n        &titel\n";
  expect(build(source).diagnostics[0]).toMatchObject({
    code: "mesh_reference_unknown_member",
    message: "&titel is not a member of todo.Todo. Did you mean &title?",
    position: { line: 8, column: 8, offset: source.indexOf("&titel") },
  });
});
test("unknown entity suggests nearest entity import", () => {
  const result = buildModel(project(todo.replace("entity=List", "entity=Lst")));
  expect(result.diagnostics[0]).toMatchObject({
    code: "mesh_reference_unknown_entity",
    message: "Lst is not an imported entity. Did you mean List?",
  });
});
test("missing imports fail and file-relative virtual imports succeed", () => {
  expect(build(todo).diagnostics.map((d) => d.code)).toContain(
    "mesh_reference_unknown_import",
  );
  expect(buildModel(project()).diagnostics).toEqual([]);
});
test("errors collect across independent files", () => {
  const result = buildModel({
    root: "/project",
    files: ["a", "b"].map((name) => ({
      file: `${name}/todo.mesh.mx`,
      source:
        keyed +
        "  actions\n    create :create\n      input\n        &missing\n",
    })),
  });
  expect(result.diagnostics.map((d) => d.code)).toEqual([
    "mesh_reference_unknown_member",
    "mesh_reference_unknown_member",
  ]);
});
test("required by default, default table and module inferred", () => {
  expect(build(keyed).document!.entities[0]).toMatchObject({
    name: "Todo",
    table: "todo",
    module: "todo",
    auto: [],
    imports: [],
    attributes: [{ nullable: false }],
  });
});
