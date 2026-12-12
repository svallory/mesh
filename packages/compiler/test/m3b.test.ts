import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { closeTypeServer } from "./type-server.ts";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildModel } from "../src/front-end/build.ts";
import { loadConfig, loadProject } from "../src/index.ts";
import { generateFiles, writeGeneratedFiles } from "../src/typescript/emit.ts";
import { actionsView } from "../src/typescript/views/actions.ts";
import { typesView } from "../src/typescript/views/types.ts";
import { validatorsView } from "../src/typescript/views/validators.ts";
import { checkTypes, configOf } from "./generated.ts";
import { build, keyed } from "./v4.ts";

afterAll(closeTypeServer);

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const withJson = (line: string, actions = "") => keyed + `    ${line}\n` + actions;
const codes = (source: string) => build(source).diagnostics.map((d) => d.code);

describe("json in an entity file (ADR-0069)", () => {
  test.each([
    ["json :data", undefined],
    ["json :data default={}", {}],
    ["json :data default=[]", []],
    ["json :data default=[1, \"two\", null, { three: [3] }]", [1, "two", null, { three: [3] }]],
    ["json :data default={ list: [{ a: 1 }], flag: true, none: null }", { list: [{ a: 1 }], flag: true, none: null }],
    ["json :data default=\"text\"", "text"],
    ["json :data default=0", 0],
    ["json :data default=false", false],
    ["json :data default=null", null],
    ["json :data default={ value: \"looks like an atom\" }", { value: "looks like an atom" }],
  ] as [string, unknown][])("%s builds", (line, expected) => {
    const result = build(withJson(line));
    expect(result.diagnostics).toEqual([]);
    const attribute = result.document!.entities[0]!.attributes.find((a) => a.name === "data")!;
    expect(attribute.type).toBe("json");
    expect(attribute.nullable).toBe(true);
    if (expected === undefined) expect(attribute.default).toBeUndefined();
    else expect(attribute.default).toEqual(expected as never);
  });

  test.each([
    ["unique", "json :data unique"],
    ["min", "json :data min=1"],
    ["max", "json :data max=1"],
    ["match", "json :data match=/x/"],
    ["values", "json :data values=[:a]"],
    ["primary-key", "json :data primary-key"],
    ["on", "json :data on=:create"],
  ])("%s is a build error on json", (_option, line) => {
    const result = build(withJson(line));
    expect(result.document).toBeNull();
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  test.each([
    ["an atom", "json :data default=:draft"],
    ["an atom inside a list", "json :data default=[:draft]"],
    ["an atom inside an object", "json :data default={ a: :draft }"],
  ])("a default of %s is mesh_model_default", (_name, line) => {
    expect(codes(withJson(line))).toEqual(["mesh_model_default"]);
  });

  test("a json attribute cannot be sorted by, in a read's sort", () => {
    const source = withJson("json :data", "  actions\n    read :ordered\n      sort\n        asc &data\n");
    const result = build(source);
    expect(result.document).toBeNull();
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: "mesh_action_sort_type", message: expect.stringContaining("&data is :json") })]);
  });

  test("a json attribute cannot be used in a declared filter, in either spelling", () => {
    for (const filter of ["    read :byData filter=() => &data === 1\n", "    read :byData\n      filter=() => &data?.size > 1\n"]) {
      const result = build(withJson("json :data", "  actions\n" + filter));
      expect(result.document).toBeNull();
      expect(result.diagnostics).toEqual([expect.objectContaining({ code: "mesh_action_filter_type", message: expect.stringContaining("&data is :json, which a filter cannot use") })]);
    }
    expect(build(withJson("json :data\n    string :name", "  actions\n    read :byName filter=() => &name === \"a\"\n")).diagnostics).toEqual([]);
  });

  test("a json attribute is not a rollup operand", () => {
    const list = "import { Todo } from \"./todo.mesh.mx\"\nentity :List\n  attributes\n    uuid :id primary-key\n    json :data\n  relationships\n    belongs-to :todo entity=Todo\n  actions auto=[:read]\n";
    const source = `import { List } from "./list.mesh.mx"\nentity :Todo\n  attributes\n    uuid :id primary-key\n  relationships\n    has-many :lists entity=List\n  computed\n    max :biggest of=&lists.data\n  actions auto=[:read]\n`;
    const result = buildModel({ root: "/project", files: [{ file: "todo/todo.mesh.mx", source }, { file: "todo/list.mesh.mx", source: list }] });
    expect(result.diagnostics.map((d) => d.code)).toEqual(["mesh_relationship_rollup_type"]);
  });

  test("json is a type of an argument and of a set value that is an array, but a set value cannot hold an atom", () => {
    const argument = withJson("json :data", "  actions\n    update :change\n      input\n        json :patch\n        &data\n");
    expect(build(argument).diagnostics).toEqual([]);
    const set = (value: string) => withJson("json :data", `  actions\n    update :change\n      do\n        set\n          &data=${value}\n`);
    expect(build(set("[1, 2]")).diagnostics).toEqual([]);
    expect(build(set("{ a: 1 }")).diagnostics).toEqual([]);
    expect(codes(set("[:a]"))).toEqual(["mesh_model_set_value"]);
  });
});

/** Generate the files of one project and type-check them with the strictest flags. */
async function generated(sources: Record<string, string>) {
  const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-m3b-"));
  roots.push(root);
  const built = buildModel({ root, files: Object.entries(sources).map(([file, source]) => ({ file, source })) });
  expect(built.diagnostics).toEqual([]);
  const config = configOf(root);
  const files = await generateFiles({ document: built.document!, config });
  await writeGeneratedFiles(files, config);
  await writeFile(resolve(root, "generated/schema.ts"), "export const tables = { notes: {}, items: {}, rules: {} };\n");
  return { root, files, document: built.document!, config };
}

describe("json in the generated code", () => {
  const note = `entity :Note table="notes"
  attributes
    uuid :id primary-key
    json :payload default={}
    json :extra
    string :title
  actions auto=[:read]
    create :create
      input
        &title
        &payload
        &extra
    update :change
      input
        &payload
        &extra
`;

  test("the types say unknown, the filter and sort leave the json attributes out", async () => {
    const { document } = await generated({ "m/note.mesh.mx": note });
    const entity = document.entities[0]!;
    const view = typesView({ document, config: configOf("/p") }, entity);
    expect(view.record.members.map((m) => `${m.key}: ${m.type}`)).toEqual(["id: string", "payload: unknown", "extra: unknown", "title: string"]);
    expect(view.query!.filterMembers.map((m) => m.key)).toEqual(["id", "title"]);
    expect(view.query!.sortKeys).toEqual(['"id"', '"-id"', '"title"', '"-title"']);
    const create = view.inputs.find((i) => i.name === "CreateNoteInput")!;
    expect(create.members.map((m) => `${m.key}${m.optional ? "?" : ""}: ${m.type}`)).toEqual(["title: string", "payload?: unknown | undefined", "extra?: unknown | undefined"]);
  });

  test("the generated files type-check under the strictest flags", async () => {
    const { root, files } = await generated({ "m/note.mesh.mx": note });
    expect(await checkTypes(root, [...files.filter((f) => f.path.endsWith(".ts") && !f.path.endsWith("index.ts") && !f.path.endsWith("binding.ts")).map((f) => f.path), "generated/schema.ts"])).toEqual({ code: 0, output: "" });
  }, 30_000);

  test("the validator accepts any JSON value and null, and nothing else", async () => {
    const { root } = await generated({ "m/note.mesh.mx": note });
    const { createNoteInputSchema, changeNoteInputSchema } = await import(resolve(root, "generated/domain/m/note.validators.ts"));
    const ok = (payload: unknown, extra: unknown = undefined) => createNoteInputSchema.safeParse({ title: "t", payload, ...(extra === undefined ? {} : { extra }) }).success;
    for (const value of [{}, [], "s", 0, 1.5, true, false, { a: [1, { b: null }] }, [null, [[]]], "", null, -0, 1e21]) expect(ok(value)).toBe(true);
    for (const value of [() => 1, new Date(), new Map(), Symbol("s"), 1n, Number.NaN, Number.POSITIVE_INFINITY, { a: undefined }, { a: () => 1 }, new (class X {})()])
      expect(ok(value)).toBe(false);
    expect(createNoteInputSchema.safeParse({ title: "t" }).success).toBe(true);
    expect(ok({}, null)).toBe(true);
    expect(ok({}, [1])).toBe(true);
    expect(createNoteInputSchema.safeParse({ title: "t", payload: {}, extra: undefined }).success).toBe(true);
    expect(changeNoteInputSchema.safeParse({ id: "00000000-0000-4000-8000-000000000000", extra: null }).success).toBe(true);
    expect(changeNoteInputSchema.safeParse({ id: "00000000-0000-4000-8000-000000000000", payload: null }).success).toBe(true);
  });

  test("a create writes the default of a json attribute as data, even when it looks like an atom", async () => {
    const source = note.replace("json :payload default={}", 'json :payload default={ value: "x" }');
    const { document } = await generated({ "m/note.mesh.mx": source });
    const view = actionsView({ document, config: configOf("/p") }, document.entities[0]!);
    expect(view.methods.find((m) => m.name === "create")!.statements.join("\n")).toContain('payload: $Object.hasOwn(parsed, "payload") && parsed.payload !== undefined ? parsed.payload : {"value":"x"}');
  });
});

describe("the key of a create", () => {
  const items = (key: string) => `entity :Item table="items"
  attributes
    ${key}
    string :name
  actions auto=[:read]
    create :create
      input
        &name
`;

  test.each([["uuid :id primary-key", "id"], ["string :code primary-key", "code"]])("%s is filled when the instance is built", async (key, name) => {
    const { document } = await generated({ "m/item.mesh.mx": items(key) });
    const statements = actionsView({ document, config: configOf("/p") }, document.entities[0]!).methods.find((m) => m.name === "create")!.statements;
    // A UUIDv7, the value the data layer would give, made before the checks so `self.${name}` is known to them and to the steps.
    expect(statements.slice(2)).toEqual(["const $changes: $Record = {", `${name}: $uuidv7(),`, "name: parsed.name,", "};", "// data layer", "const $stored = await tx.insert(tables.items, $changes);", "$noteWrite(tx);", "// seam: afterWrite runs here, inside the transaction, before the steps marked after=:write; application code, so what it calls resolves with plain values", 'await frame.plain(() => $recordWrite(tx, options.seams, { entity: "m.Item", action: "create" }, null, $stored, parsed, context));', "return $stored as Item;"]);
  });

  test("integer :seq primary-key is left to the data layer, and is null on the instance until the write", async () => {
    const plain = await generated({ "m/item.mesh.mx": items("integer :seq primary-key") });
    const statements = actionsView({ document: plain.document, config: configOf("/p") }, plain.document.entities[0]!).methods.find((m) => m.name === "create")!.statements;
    // The written key stays out of the row to insert: the data layer gives it, and an adapter never sees it as null.
    expect(statements.slice(2)).toEqual(['const $changes: $Omit<$Record, "seq"> = {', "name: parsed.name,", "};", "// data layer", "const $stored = await tx.insert(tables.items, $changes);", "$noteWrite(tx);", "// seam: afterWrite runs here, inside the transaction, before the steps marked after=:write; application code, so what it calls resolves with plain values", 'await frame.plain(() => $recordWrite(tx, options.seams, { entity: "m.Item", action: "create" }, null, $stored, parsed, context));', "return $stored as Item;"]);
    // The instance a check sees holds the key as null until the write; the row to insert leaves it out.
    const checked = await generated({ "m/item.mesh.mx": items("integer :seq primary-key").replace("        &name\n", "        &name\n      validate\n        check :named that=({ input }) => input.name !== \"\" code=\"named\" message=\"a name\"\n") });
    const lines = actionsView({ document: checked.document, config: configOf("/p") }, checked.document.entities[0]!).methods.find((m) => m.name === "create")!.statements;
    expect(lines).toContain('const $changes: $Omit<$Record, "name" | "seq"> & { name: $Record["name"] | null } = {');
    expect(lines).toContain('const $record: $Omit<$Record, "name" | "seq"> & { name: $Record["name"] | null; seq: $Record["seq"] | null } = { ...$changes, seq: null };');
    expect(lines.join("\n")).not.toContain("uuidv7");
  });

  test("no generated file writes a random id", async () => {
    const { files } = await generated({ "m/item.mesh.mx": items("uuid :id primary-key") });
    for (const file of files) expect(file.contents).not.toMatch(/randomUUID|uuidv4/i);
  });

  test("an integer key is a number in the record, the key input and the filter", async () => {
    const { document, root, files } = await generated({ "m/item.mesh.mx": items("integer :seq primary-key").replace("create :create", "create :create").replace("  actions auto=[:read]", "  actions auto=[:read, :destroy]") });
    const types = typesView({ document, config: configOf("/p") }, document.entities[0]!);
    expect(types.record.members[0]).toMatchObject({ key: "seq", type: "number" });
    expect(types.inputs.find((i) => i.name === "DestroyItemInput")!.members).toEqual([{ name: "seq", optional: false, key: "seq", type: "number" }]);
    expect(types.query!.filterMembers[0]).toMatchObject({ key: "seq", type: "$Comparison<number> | undefined" });
    expect(await checkTypes(root, [...files.filter((f) => f.path.endsWith(".ts") && !f.path.endsWith("index.ts") && !f.path.endsWith("binding.ts")).map((f) => f.path), "generated/schema.ts"])).toEqual({ code: 0, output: "" });
  }, 30_000);

  test.each([["uuid :id primary-key", "id"], ["integer :seq primary-key", "seq"]])("a client cannot send the key of %s", (key, name) => {
    const source = items(key).replace("        &name\n", `        &name\n        &${name}\n`);
    expect(codes(source)).toEqual(["mesh_action_input_managed"]);
  });
});

describe("a read's input", () => {
  const entity = `entity :Item table="items"
  attributes
    uuid :id primary-key
    string :name
    integer :count nullable
  actions auto=[:read]
    read :byOwner
      input
        uuid :ownerId
`;

  test("keeps its own arguments beside filter, sort, limit and offset", async () => {
    const { document } = await generated({ "m/item.mesh.mx": entity });
    const view = typesView({ document, config: configOf("/p") }, document.entities[0]!);
    expect(view.inputs.find((i) => i.name === "ByOwnerItemInput")!.members.map((m) => m.key)).toEqual(["ownerId", "filter", "sort", "limit", "offset"]);
    expect(view.inputs.find((i) => i.name === "ReadItemInput")!.members.map((m) => m.key)).toEqual(["filter", "sort", "limit", "offset"]);
    const schema = validatorsView({ document, config: configOf("/p") }, document.entities[0]!);
    expect(schema.query!.filterFields.map((f) => f.key)).toEqual(["id", "name", "count"]);
    expect(schema.query!.filterFields[0]!.schema).toBe("comparison(z.uuid()).optional()");
  });

  test.each(["filter", "sort", "limit", "offset"])("an argument called %s is refused: the read takes it from the caller", async (name) => {
    const source = entity.replace("uuid :ownerId", `string :${name}`);
    const built = buildModel({ root: "/p", files: [{ file: "m/item.mesh.mx", source }] });
    expect(built.diagnostics).toEqual([]);
    await expect(generateFiles({ document: built.document!, config: configOf("/p") })).rejects.toMatchObject({
      diagnostic: { code: "mesh_name_duplicate_input", message: expect.stringContaining(`Input ${name} conflicts`) },
    });
  });

  test("an attribute called and or or cannot be filtered, and the rest can", async () => {
    const source = entity.replace("    string :name\n", "    string :and\n    string :or\n    string :name\n");
    const { document, root, files } = await generated({ "m/item.mesh.mx": source });
    const view = typesView({ document, config: configOf("/p") }, document.entities[0]!);
    expect(view.query!.filterMembers.map((m) => m.key)).toEqual(["id", "name", "count"]);
    expect(view.query!.sortKeys).toContain('"and"');
    expect(await checkTypes(root, [...files.filter((f) => f.path.endsWith(".ts") && !f.path.endsWith("index.ts") && !f.path.endsWith("binding.ts")).map((f) => f.path), "generated/schema.ts"])).toEqual({ code: 0, output: "" });
  }, 30_000);

  test("an entity without a read has no query types", async () => {
    const source = "entity :Item table=\"items\"\n  attributes\n    uuid :id primary-key\n  actions auto=[:destroy]\n";
    const { document } = await generated({ "m/item.mesh.mx": source });
    expect(typesView({ document, config: configOf("/p") }, document.entities[0]!).query).toBeNull();
  });
});

describe("the data adapter's capabilities", () => {
  async function project(adapter: string, entity = "integer :seq primary-key") {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-cap-"));
    roots.push(root);
    await mkdir(resolve(root, "src/domain"), { recursive: true });
    await writeFile(resolve(root, "src/domain/item.mesh.mx"), `entity :Item\n  attributes\n    ${entity}\n    string :name\n`);
    await writeFile(resolve(root, "mesh.config.ts"), `export default { domain: "src/domain", output: ".mesh", data: { kind: "data-adapter", name: "fake", build: "./none", ${adapter} options: {} } };\n`);
    return root;
  }
  const manifest = (...names: string[]) => `capabilities: { adapter: "fake", capabilities: ${JSON.stringify(names)} },`;

  test("an integer key needs integer-key-fill: the build fails without it, positioned at the key", async () => {
    const loaded = await loadConfig(await project(manifest("aggregates")));
    expect(loaded.diagnostics).toEqual([]);
    const built = await loadProject(loaded.config!);
    expect(built.document).toBeNull();
    expect(built.diagnostics).toEqual([expect.objectContaining({
      code: "mesh_config_capability", severity: "error",
      message: 'Entity Item has the integer primary key :seq, which the data layer fills, and the data adapter "fake" does not declare the integer-key-fill capability',
      position: expect.objectContaining({ line: 3 }),
      hint: "Use a data adapter that declares integer-key-fill, or make :seq a uuid",
    })]);
  });

  test("the build passes when the adapter declares it, and for a uuid key without it", async () => {
    for (const [adapter, key] of [[manifest("integer-key-fill"), "integer :seq primary-key"], [manifest(), "uuid :id primary-key"], [manifest("aggregates", "integer-key-fill"), "string :code primary-key"]] as const) {
      const loaded = await loadConfig(await project(adapter, key));
      const built = await loadProject(loaded.config!);
      expect(built.diagnostics).toEqual([]);
      expect(built.document).not.toBeNull();
    }
  });

  describe("rollups call the data layer's aggregates", () => {
    /** With `linked`, List also lists Todo through a link entity, Link (one more relationship line). */
    async function rollupProject(adapter: string, computed: string, linked = false) {
      const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-cap-"));
      roots.push(root);
      await mkdir(resolve(root, "src/domain"), { recursive: true });
      const through = linked ? "    has-many :linked entity=Todo through=Link\n" : "";
      const imports = linked ? 'import { Link } from "./link.mesh.mx"\n' : "";
      await writeFile(resolve(root, "src/domain/list.mesh.mx"), `import { Todo } from "./todo.mesh.mx"\n${imports}entity :List\n  attributes\n    uuid :id primary-key\n  relationships\n    has-many :todos entity=Todo\n    belongs-to :pinned entity=Todo nullable\n${through}  computed\n    ${computed}\n  actions auto=[:read]\n`);
      if (linked) await writeFile(resolve(root, "src/domain/link.mesh.mx"), `import { List } from "./list.mesh.mx"\nimport { Todo } from "./todo.mesh.mx"\nentity :Link\n  attributes\n    uuid :id primary-key\n  relationships\n    belongs-to :list entity=List\n    belongs-to :todo entity=Todo\n  actions auto=[:read]\n`);
      await writeFile(resolve(root, "src/domain/todo.mesh.mx"), `import { List } from "./list.mesh.mx"\nentity :Todo\n  attributes\n    uuid :id primary-key\n    integer :rank\n  relationships\n    belongs-to :list entity=List\n  actions auto=[:read]\n`);
      await writeFile(resolve(root, "mesh.config.ts"), `export default { domain: "src/domain", output: ".mesh", data: { kind: "data-adapter", name: "fake", build: "./none", ${adapter} options: {} } };\n`);
      return root;
    }
    // count and max over one has-many keep their per-row operations; every other rollup, a count or max over a
    // belongs-to among them, calls the batched `rollup`.
    test.each([
      ['count :todoCount of=&todos', "count", "count"], ['max :topRank of=&todos.rank', "max", "max"],
      ['sum :rankSum of=&todos.rank', "sum", "rollup"], ['avg :rankAvg of=&todos.rank', "avg", "rollup"], ['min :lowRank of=&todos.rank', "min", "rollup"],
      ['max :pinnedRank of=&pinned.rank', "max", "rollup"], ['count :pinnedCount of=&pinned', "count", "rollup"],
    ])("%s fails without aggregates, at the rollup", async (computed, fn, operation) => {
      const loaded = await loadConfig(await rollupProject(manifest("integer-key-fill"), computed));
      const built = await loadProject(loaded.config!);
      expect(built.document).toBeNull();
      expect(built.diagnostics).toEqual([expect.objectContaining({
        code: "mesh_config_capability", severity: "error",
        message: `Entity List has the ${fn} rollup :${computed.split(" ")[1]!.slice(1)}, which calls the data layer's ${operation}, and the data adapter "fake" does not declare the aggregates capability`,
        position: expect.objectContaining({ line: 9 }),
        hint: "Use a data adapter that declares aggregates, or remove the rollup",
      })]);
    });
    // Over several relationships, or through a link entity, a rollup runs as a join; over one it reads one table.
    test.each([
      ["count :back of=&todos.list", "crosses 2 relationships"],
      ["count :pinnedList of=&pinned.list", "crosses 2 relationships"],
      ["sum :ranks of=&pinned.list.todos.rank", "crosses 3 relationships"],
      ["count :viaLinks of=&linked", "goes through a link entity"],
    ])("%s needs joins, at the rollup", async (computed, crosses) => {
      const loaded = await loadConfig(await rollupProject(manifest("aggregates"), computed, true));
      const built = await loadProject(loaded.config!);
      expect(built.document).toBeNull();
      const name = computed.split(" ")[1]!.slice(1);
      expect(built.diagnostics).toEqual([{
        code: "mesh_config_capability", severity: "error",
        message: `Entity List has the ${computed.split(" ")[0]} rollup :${name}, whose path &${computed.split("of=&")[1]} ${crosses}, which needs a join, and the data adapter "fake" does not declare the joins capability`,
        position: expect.objectContaining({ line: 11 }),
        hint: "Use a data adapter that declares joins, or compute the value in a computed field's body from the loaded relationships",
      }]);
      const joined = await loadProject((await loadConfig(await rollupProject(manifest("aggregates", "joins"), computed, true))).config!);
      expect(joined.diagnostics).toEqual([]);
    });
    test("a rollup over one relationship needs no joins, a belongs-to included", async () => {
      for (const computed of ["sum :rankSum of=&todos.rank", "max :pinnedRank of=&pinned.rank", "count :todoCount of=&todos"]) {
        const built = await loadProject((await loadConfig(await rollupProject(manifest("aggregates"), computed, true))).config!);
        expect(built.diagnostics).toEqual([]);
      }
    });
    test("with aggregates it builds; a model with no rollup needs nothing", async () => {
      const ok = await loadProject((await loadConfig(await rollupProject(manifest("aggregates"), 'count :todoCount of=&todos'))).config!);
      expect(ok.diagnostics).toEqual([]);
      expect(ok.document).not.toBeNull();
      const plain = await loadProject((await loadConfig(await rollupProject(manifest(), 'boolean :empty() { return &todos.length === 0 }'))).config!);
      expect(plain.diagnostics).toEqual([]);
    });
  });

  test("an adapter with no manifest, or an invalid one, fails the configuration", async () => {
    const missing = await loadConfig(await project(""));
    expect(missing.config).toBeNull();
    expect(missing.diagnostics).toEqual([expect.objectContaining({ code: "mesh_config_invalid", message: expect.stringContaining('The data adapter "fake" declares no capabilities') })]);
    const unknown = await loadConfig(await project(manifest("teleport")));
    expect(unknown.config).toBeNull();
    expect(unknown.diagnostics[0]!.message).toContain('unknown capability "teleport"');
    const duplicate = await loadConfig(await project(manifest("joins", "joins")));
    expect(duplicate.diagnostics[0]!.message).toContain('capability "joins" is listed twice');
    const wrongShape = await loadConfig(await project("capabilities: [],"));
    expect(wrongShape.config).toBeNull();
    expect(wrongShape.diagnostics[0]!.message).toContain("adapter must be a non-empty string");
  });
});

describe("hyphens in enum values", () => {
  const rule = `entity :Rule table="rules"
  attributes
    uuid :id primary-key
    enum :kind values=[:review-accepted, :performer-is-reviewer, :plain] default=:review-accepted
  actions auto=[:read]
    create :make
      input
        &kind
    update :waive
      do
        set
          &kind=:performer-is-reviewer
`;

  test("the model holds the value as written, a default and a set included", () => {
    const result = build(rule);
    expect(result.diagnostics).toEqual([]);
    const entity = result.document!.entities[0]!;
    expect(entity.attributes[1]!.values).toEqual([{ value: "review-accepted" }, { value: "performer-is-reviewer" }, { value: "plain" }]);
    expect(entity.attributes[1]!.default).toEqual({ value: "review-accepted" });
  });

  test.each([
    ["a default that is not a value", rule.replace("default=:review-accepted", "default=:review-waived"), "mesh_model_default"],
    ["a repeated value", rule.replace(":plain]", ":review-accepted]"), "mesh_option_atom_list"],
  ])("%s is a build error", (_name, source, code) => {
    expect(codes(source)).toContain(code);
  });

  test.each([
    ["an entity", "entity :Review-Rule\n  attributes\n    uuid :id primary-key\n"],
    ["an attribute", "entity :Rule\n  attributes\n    uuid :id primary-key\n    string :first-name\n"],
    ["an action", rule + "    update :re-open\n"],
    ["a relationship", "import { Rule } from \"./rule.mesh.mx\"\nentity :Other\n  attributes\n    uuid :id primary-key\n  relationships\n    belongs-to :the-rule entity=Rule\n"],
  ])("a hyphen in the name of %s is still refused: names become identifiers", (_name, source) => {
    expect(build(source.replaceAll("\\n", "\n")).diagnostics.length).toBeGreaterThan(0);
  });

  test("the TypeScript literal type, the Zod enum and the stored value all carry the hyphen", async () => {
    const { document, root, files } = await generated({ "m/rule.mesh.mx": rule });
    const entity = document.entities[0]!;
    const view = typesView({ document, config: configOf("/p") }, entity);
    expect(view.record.members[1]!.type).toBe('"review-accepted" | "performer-is-reviewer" | "plain"');
    expect(view.query!.filterMembers[1]!.type).toBe('$Comparison<"review-accepted" | "performer-is-reviewer" | "plain"> | undefined');
    expect(await checkTypes(root, [...files.filter((f) => f.path.endsWith(".ts") && !f.path.endsWith("index.ts") && !f.path.endsWith("binding.ts")).map((f) => f.path), "generated/schema.ts"])).toEqual({ code: 0, output: "" });
    const { makeRuleInputSchema, readRuleInputSchema } = await import(resolve(root, "generated/domain/m/rule.validators.ts"));
    expect(makeRuleInputSchema.safeParse({ kind: "performer-is-reviewer" }).success).toBe(true);
    expect(makeRuleInputSchema.safeParse({}).success).toBe(true);
    for (const kind of ["performer_is_reviewer", "performer-is-reviewer ", "review accepted", "", null]) expect(makeRuleInputSchema.safeParse({ kind }).success).toBe(false);
    expect(readRuleInputSchema.safeParse({ filter: { kind: { eq: "review-accepted" } } }).success).toBe(true);
    expect(readRuleInputSchema.safeParse({ filter: { kind: { eq: "review_accepted" } } }).success).toBe(false);
    const actions = actionsView({ document, config: configOf("/p") }, entity);
    expect(actions.methods.find((m) => m.name === "waive")!.statements.join("\n")).toContain('$changes.kind = $record.kind = "performer-is-reviewer";');
    expect(actions.methods.find((m) => m.name === "make")!.statements.join("\n")).toContain('kind: $Object.hasOwn(parsed, "kind") && parsed.kind !== undefined ? parsed.kind : "review-accepted"');
  }, 30_000);
});
