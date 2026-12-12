import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { type WildcardChildEntry } from "@mxlang/core";
import contracts, { ATTRIBUTE_TYPES, REFERENCE_HEAD } from "../src/front-end/contracts.ts";
import { buildModel } from "../src/front-end/build.ts";
import { coverageProject } from "./coverage-examples.ts";
import { fixture, fixtureDir, parse, parseFixture } from "./helpers.ts";
import { build, keyed, todo } from "./v4.ts";

describe("v4 contracts", () => {
  test("one closed contract per v4 tag; the field parents alone list no children", () => {
    // A field parent admits a concept use, whose name no contract can list (ruling D36, OD3): `fieldParent` drops `children`.
    const fieldParents = ["attributes", "event", "command", "concept"];
    for (const [name, contract] of Object.entries(contracts)) {
      expect(contract.attributes).toBeDefined();
      if (fieldParents.includes(name)) expect(contract.children, name).toBeUndefined();
      else expect(contract.children, name).toBeDefined();
      expect(contract.attributeTags).toEqual({});
      expect(contract.transform).toBeUndefined();
      expect(contract.finalize).toBeUndefined();
    }
  });
  test("the package manifest has no mx key: the dialect carries the contracts", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(manifest.mx).toBeUndefined();
  });
  test("full currently supported vocabulary parses with contracts", () =>
    expect(parse(todo).diagnostics).toEqual([]));
  test.each(["attributes", "relationships", "computed", "actions", "policies"])(
    "optional %s section may be empty",
    (section) =>
      expect(parse(`entity :Todo\n  ${section}\n`).diagnostics).toEqual([]),
  );
  test.each(ATTRIBUTE_TYPES)(
    "%s is accepted as stored field, argument and computed function",
    (kind) => {
      const values = kind === "enum" ? " values=[:draft, :sent]" : "";
      expect(
        parse(
          keyed +
            `    ${kind} :field${values}\n  computed\n    ${kind} :derived() { return 1 }\n  actions\n    create :custom\n      input\n        ${kind} :argument${values}\n`,
        ).diagnostics,
      ).toEqual([]);
    },
  );
  test.each(["if", "for", "let", "const", "define"])(
    "rejects structural <%s>",
    (tag) => {
      const sources: Record<string, string> = {
        if: "<if(true)>\n</if>",
        for: "<for of=[1]|x|>\n</for>",
        let: "<let/x=1/>",
        const: "<const/x=1/>",
        define: "<define/foo>\n</define>",
      };
      const result = parse(sources[tag]!);
      expect(result.ir).toBeUndefined();
      expect(result.diagnostics.length).toBeGreaterThan(0);
    },
  );
  test.each([
    'record="Todo"',
    'entity :Todo module="todo"',
    'entity "Todo"',
    'entity name="Todo"',
  ])("rejects old root spelling %s", (source) =>
    expect(parse(`${source}\n`).diagnostics.length).toBeGreaterThan(0),
  );
  test.each([
    "  actions\n    create :create accept=[]\n",
    "  actions\n    create :create\n      arguments\n",
    "  actions\n    create :create\n      validate require=[]\n",
    "  relationships\n    belongs-to=:List :list\n",
    "  relationships\n    has-many :list entity=List nullable\n",
    '  actions auto=["read"]\n',
    "  actions auto=:read\n",
    "  actions auto=[:read, :read]\n",
    "  actions\n    always types=[:upsert]\n",
    "  actions\n    read :read\n      sort\n        asc :id\n",
    "  actions\n    create :create\n      input\n        :id\n",
    '  actions\n    create :create\n      validate\n        check :ok that=() => true code=:bad message="bad"\n',
    "  policies\n    policy :owner actions=[:read]\n",
  ])("rejects old options or invalid shapes %s", (suffix) =>
    expect(parse(keyed + suffix).diagnostics.length).toBeGreaterThan(0),
  );
  // A function option given anything but a function as written (`errors.md`, mesh_option_expression), on three tags.
  test.each([
    ["  actions\n    read :read filter=someFunction\n", [5, 15, "`read`: filter must be a function as written"]],
    ['  actions\n    create :create\n      validate\n        check :ok that=foo code="bad" message="bad"\n', [7, 18, "`check`: that must be a function as written"]],
    ["  policies\n    policy :p types=[:read] authorize-if=nope\n", [5, 28, "`policy`: authorize-if must be a function as written"]],
  ] as const)("a function option that is no function is mesh_option_expression: %j", (suffix, [line, column, message]) => {
    const { diagnostics } = buildModel({ root: "/p", files: [{ file: "todo/todo.mesh.mx", source: keyed + suffix }] });
    expect(diagnostics.map((d) => [d.code, d.position.line, d.position.column, d.message])).toEqual([["mesh_option_expression", line, column, message]]);
  });
  test("the legal neighbours stay legal: each of those options written as a function", () => {
    for (const suffix of [
      "  actions\n    read :read filter=(() => true)\n",
      '  actions\n    create :create\n      validate\n        check :ok that=(() => true) code="bad" message="bad"\n',
      "  actions auto=[:read]\n  policies\n    policy :p actions=[&read] authorize-if=(() => true)\n",
    ])
      expect(buildModel({ root: "/p", files: [{ file: "todo/todo.mesh.mx", source: keyed + suffix }] }).diagnostics, suffix).toEqual([]);
  });
  test("a single atom in a list slot is refused with the list spelling (MX alpha.33: list slots are arrays of `mesh:Atom`)", () => {
    const result = parse(`${keyed}  actions auto=:read\n`);
    expect(result.diagnostics.map((d) => [d.code, d.message])).toEqual([
      ["mesh_option_value", "`actions`: option `auto` must be array, got atom; write it as a list: `[:read]`"],
    ]);
  });
  // old-relationship's message and position, read from the fixture file: value-row.test.ts ("a claimed default value ends
  // at a terminating attribute row"); its code and position: the matrix below.
  test("every negative fixture fails with a positioned diagnostic", () => {
    const files = readdirSync(`${fixtureDir}negative`).filter((f) =>
      f.endsWith(".mesh.mx"),
    );
    const expected: Record<string, readonly [string, number, number]> = {
      "primary-keys": ["mesh_model_primary_key", 1, 0],
      let: ["mesh_tag_not_in_entity_file", 1, 0],
      "unknown-root": ["mesh_tag_unknown", 1, 0],
      "primary-key-boolean": ["mesh_option_unknown", 3, 16],
      "duplicate-member": ["mesh_name_duplicate_member", 4, 4],
      "enum-values": ["mesh_option_enum_values", 4, 4],
      "member-options": ["mesh_parse_invalid_character", 7, 12],
      "unknown-member": ["mesh_reference_unknown_member", 7, 8],
      "old-arguments": ["mesh_tag_unknown", 6, 6],
      "unknown-option": ["mesh_option_unknown", 1, 13],
      "member-assignment": ["mesh_option_unknown", 7, 8],
      "member-assign-expression": ["mesh_expression_member_assign", 6, 33],
      "duplicate-set": ["mesh_name_duplicate_set", 10, 10],
      "check-that": ["mesh_option_missing", 7, 8],
      "atom-sort": ["mesh_option_unknown", 7, 12],
      "has-many-nullable": ["mesh_option_unknown", 5, 32],
      "old-accept": ["mesh_option_unknown", 5, 19],
      "unknown-entity": ["mesh_reference_unknown_entity", 5, 28],
      const: ["mesh_tag_structural_construct", 1, 0],
      "old-module": ["mesh_option_unknown", 1, 13],
      "old-relationship": ["mesh_option_unknown", 5, 14],
      "atom-input": ["mesh_syntax_unspaced_name", 7, 8],
      "read-input-member": ["mesh_action_read_input_member", 7, 8],
      "unknown-import": ["mesh_reference_unknown_import", 1, 0],
      "duplicate-input": ["mesh_name_duplicate_input", 8, 8],
      if: ["mesh_tag_structural_construct", 1, 0],
      "check-code-atom": ["mesh_option_value", 7, 39],
      for: ["mesh_parse_missing_end_tag", 1, 0],
    };
    expect(files.map((name) => name.replace(".mesh.mx", "")).sort()).toEqual(
      Object.keys(expected).sort(),
    );
    for (const file of files) {
      const source = fixture(`negative/${file}`).source;
      const result = build(source);
      expect(result.document, file).toBeNull();
      expect(result.diagnostics.length, file).toBeGreaterThan(0);
      const first = result.diagnostics[0]!;
      expect(
        [first.code, first.position.line, first.position.column],
        file,
      ).toEqual([...expected[file.replace(".mesh.mx", "")]!]);
      for (const d of result.diagnostics) {
        expect(d.code).toMatch(/^(mesh|MX)_/);
        expect(d.position.line).toBeGreaterThan(0);
        expect(d.position.offset).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

const members = [
  [
    "asc member",
    keyed + "  actions\n    read :custom\n      sort\n        asc &id\n",
  ],
  [
    "desc member",
    keyed + "  actions\n    read :custom\n      sort\n        desc &id\n",
  ],
  ["on:load", keyed + "  actions on:load=&custom\n    read :custom\n"],
  [
    "load",
    keyed +
      "  computed\n    integer :n() { return 1 }\n  actions\n    update :custom\n      do\n        load=[&n]\n",
  ],
  [
    "always actions",
    keyed + "  actions\n    always actions=[&custom]\n    update :custom\n",
  ],
  [
    "policy actions",
    keyed +
      "  actions\n    read :custom\n  policies\n    policy :owner actions=[&custom]\n      authorize-if=() => true\n",
  ],
  [
    "expression member",
    keyed + "  actions\n    read :custom filter=() => &id !== null\n",
  ],
] as const;
for (const [name, source] of members)
  test(
    `${name} parses and builds`,
    () => {
      expect(parse(source).diagnostics).toEqual([]);
      expect(build(source).diagnostics).toEqual([]);
    },
  );
test(
  "unknown expression member suggests nearest",
  () => {
    expect(
      build(
        keyed +
          "    string :title\n  actions\n    read :custom filter=() => &titel !== null\n",
      ).diagnostics[0],
    ).toMatchObject({
      code: "mesh_reference_unknown_member",
      message: "&titel is not a member of todo.Todo. Did you mean &title?",
    });
  },
);
test(
  "on:load must name a read",
  () => {
    expect(
      build(
        keyed + "  actions on:load=&custom\n    update :custom\n",
      ).diagnostics.map((d) => d.code),
    ).toContain("mesh_action_on_load");
  },
);
// A read writes nothing, so it has no step to run and no write for a check to guard: its contract leaves `validate` and
// `do` out of its children, and MX refuses either at its own line, whatever it holds.
describe("a read takes no validate and no do", () => {
  const CHECK = '        check :ok that=() => true code="x" message="m"\n';
  const RUN = "        run (ctx) { return ctx }\n";
  const read = (body: string) =>
    build(`${keyed}    integer :n\n  actions\n    read :open\n${body}`).diagnostics.map((d) => [d.position.line, d.position.column, d.severity, d.code, d.message, d.hint]);
  const refused = (child: string, line = 7) =>
    [line, 6, "error", "mesh_tag_not_allowed", `\`read\`: \`${child}\` is not allowed here; allowed children: \`input\`, \`filter\`, \`sort\``, null];
  test.each([
    ["a validate with a check", `      validate\n${CHECK}`, "validate"],
    ["an empty validate", "      validate\n", "validate"],
    ["a do with a step", `      do\n${RUN}`, "do"],
    ["an empty do", "      do\n", "do"],
    ["a do under the read's own input and filter", `      do\n${RUN}      input\n        integer :m\n      filter=({ self, input }) => self.n > input.m\n`, "do"],
  ])("%s is mesh_tag_not_allowed at its own line", (_, body, child) => {
    expect(read(body)).toEqual([refused(child)]);
  });
  test("a read with both is refused at the one written first: MX stops at the first child a tag does not take", () => {
    expect(read(`      validate\n${CHECK}      do\n${RUN}`)).toEqual([refused("validate")]);
    expect(read(`      do\n${RUN}      validate\n${CHECK}`)).toEqual([refused("do")]);
  });
  test("the legal neighbours stay legal: a read's input, filter and sort; validate and do on the three writes and in an always block beside a read", () => {
    expect(read("      input\n        integer :m\n      filter=({ self, input }) => self.n > input.m\n      sort\n        asc &n\n")).toEqual([]);
    // A check's name is a member of the entity, counted once (SYN-08): each block names its own.
    const body = (name: string) => `      validate\n${CHECK.replace(":ok", `:${name}`)}      do\n${RUN}`;
    expect(build(`${keyed}    integer :n\n  actions auto=[:read]\n    read :open\n    create :add\n${body("addOk")}    update :change\n${body("changeOk")}    destroy :remove\n${body("removeOk")}    always\n${body("alwaysOk")}`).diagnostics).toEqual([]);
  });
});
// An `always` block holds `validate` and `do`, and a read runs neither: a block scoped to a read never applies to it. The
// `types=` half is a contract hook (the model keeps no position for a `types` item); the `actions=` half needs the
// entity's actions and is in `build.test.ts`.
describe("always types= cannot list :read", () => {
  const BODY = '      validate\n        check :ok that=() => true code="x" message="m"\n';
  const always = (line: string, body = BODY) =>
    build(`${keyed}    integer :n\n  actions auto=[:read]\n    update :change\n    read :all\n${line}\n${body}`).diagnostics.map((d) => [d.position.line, d.position.column, d.severity, d.code, d.message, d.hint]);
  const refused = (column: number) =>
    [8, column, "error", "mesh_option_value", "`always`: `types=` lists `:read`, and a read runs neither `validate` nor `do`, so an always block never applies to it; remove `:read`", null];
  test("at the :read atom, alone or among the other types, wherever it is in the list", () => {
    expect(always("    always types=[:read]")).toEqual([refused(18)]);
    expect(always("    always types=[:read, :update]")).toEqual([refused(18)]);
    expect(always("    always types=[:create, :read, :destroy]")).toEqual([refused(27)]);
    expect(always("    always types=[\n      :update,\n      :read\n    ]").map((d) => [d[0], d[1], d[3]])).toEqual([[10, 6, "mesh_option_value"]]);
  });
  test("with no validate and no do too: the rule is about the scope, not about what the block holds", () => {
    expect(always("    always types=[:read]", "")).toEqual([refused(18)]);
  });
  test("the legal neighbours stay legal: the three write types, a block with no scope beside a read, and a policy's types=[:read]", () => {
    expect(always("    always types=[:create, :update, :destroy]")).toEqual([]);
    expect(always("    always")).toEqual([]);
    expect(build(`${keyed}  actions auto=[:read]\n  policies\n    policy :readers types=[:read] authorize-if=({ actor }) => !!actor\n`).diagnostics).toEqual([]);
  });
});
test(
  "reference fixture parses",
  () => expect(parseFixture("post.mesh.mx").diagnostics).toEqual([]),
);

describe("vocabulary-mapping section 3 Contract coverage", () => {
  const page = readFileSync(
    new URL(
      "../../../apps/docs/docs/architecture/roadmap/vocabulary-mapping.md",
      import.meta.url,
    ),
    "utf8",
  );
  const section = page.slice(
    page.indexOf("## 3. Contract coverage"),
    page.indexOf("## 4. Deviations"),
  );
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) =>
      line
        .split("|")
        .map((cell) => cell.trim())
        .slice(1, -1),
    );
  for (const row of rows) {
    const cell = row[2]!.replaceAll("`", "");
    const [tag, option] = cell.split(".");
    const example = row[1]!.replace(/^`|`$/g, "");
    const check = () => {
      const project = coverageProject(tag!, option, example);
      for (const file of [...project.files, ...("surfaces" in project ? project.surfaces?.files ?? [] : [])]) expect(parse(file.source).diagnostics).toEqual([]);
      // The docs sample for `run` calls `audit`, a helper it does not import: a free variable, by design (M4). The one for
      // `policy.actions` covers named actions only, so the relationship the project adds to it loads nothing (R2-N2).
      expect(buildModel(project).diagnostics.filter((d) => !(d.code === "mesh_expression_free_variable" && example.includes("audit(")) && !(d.code === "mesh_policy_load_uncovered" && cell === "policy.actions") && !(d.code === "mesh_command_unanswered" && (tag === "command" || tag === "commands")) && !(d.code === "mesh_model_json_nullable" && cell === "json.nullable") && !(d.code === "mesh_action_not_implemented" && /^(sum|avg|min)\b/.test(example)))).toEqual([]);
    };
    test(`${cell} example parses and builds`, check);
  }
  test("one row per tag and option, no untested or stale contract cells", () => {
    const expected = Object.entries(contracts)
      .flatMap(([tag, contract]) => {
        const wildcard = contract.children?.["*"] as WildcardChildEntry | undefined;
        // The lowered `member` line has no named-tag row: list its options
        // beyond the lowered `name`, or the bare line.
        const options = Object.keys(wildcard?.attributes ?? {}).filter((option) => option !== "name");
        // A listing line's head is a reference, whatever its name: its row is `<section>.reference`.
        const head = wildcard?.pattern === REFERENCE_HEAD ? "reference" : wildcard?.pattern;
        const inline = !wildcard ? [] : options.length
          ? options.map((option) => `${tag}.${head}.${option}`)
          : [`${tag}.${head}`];
        return [tag, ...Object.keys(contract.attributes ?? {}).map((option) => `${tag}.${option}`), ...inline];
      })
      .sort();
    expect(rows.map((r) => r[2]!.replaceAll("`", "")).sort()).toEqual(expected);
    for (const row of rows) {
      expect(row).toHaveLength(4);
      expect(row[1]!.length).toBeGreaterThan(2);
      expect(row[3]).toBe("on main");
    }
  });
});
