import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { closeTypeServer } from "./type-server.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ModelDocument } from "@meshfw/model";
import { FrameworkError, InvalidInputError, NotFoundError } from "@meshfw/runtime";
import { buildModel } from "../src/front-end/build.ts";
import { generateFiles, writeGeneratedFiles } from "../src/typescript/emit.ts";
import { bindingView } from "../src/typescript/views/binding.ts";
import { indexView } from "../src/typescript/views/index.ts";
import { moduleViews } from "../src/typescript/views/module.ts";
import { checkTypes, configOf } from "./generated.ts";

afterAll(closeTypeServer);

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const note = `entity :Note table="notes"
  attributes
    uuid :id primary-key
    string :text
  actions auto=[:read, :destroy]
    create :create
      input
        &text
    update :edit
      input
        &text
  policies
    policy :open
      authorize-if=() => true
`;
const tag = "entity :Tag\n  attributes\n    uuid :id primary-key\n";

function documentOf(files: Record<string, string> = { "notes/note.mesh.mx": note, "tag.mesh.mx": tag }): ModelDocument {
  const built = buildModel({ root: "/project", files: Object.entries(files).map(([file, source]) => ({ file, source })) });
  expect(built.diagnostics).toEqual([]);
  return built.document!;
}

describe("binding, module and index views", () => {
  test("the binding view names the config and the root barrel, which `bind` walks; it lists no entity or action", () => {
    expect(bindingView({ document: documentOf(), config: configOf("/project", ".mesh") }))
      .toEqual({ configFromLiteral: '"../mesh.config"', domainFromLiteral: '"./domain/index"', events: false, replay: false, subscribe: false, multiProcess: false, rawSql: false, deadLetters: false, handlerModules: [], handlersLiteral: "[]" });
  });

  test("the config import is relative to a nested output folder", () => {
    expect(bindingView({ document: documentOf(), config: configOf("/project", "src/generated") }).configFromLiteral).toBe('"../../mesh.config"');
  });

  test("one barrel per folder, the domain root first: each entity's value and types, and a namespace per subfolder", () => {
    const views = moduleViews({ document: documentOf(), config: configOf("/project", ".mesh") });
    expect(views.map(({ path }) => path)).toEqual(["domain/index.ts", "domain/notes/index.ts"]);
    const [root, notes] = views.map(({ view }) => view);
    expect(root).toEqual({
      module: "", specifier: "#mesh/domain", description: "the domain root",
      entities: [{ name: "Tag", values: ["Tag"], actionsFromLiteral: '"./tag.actions"', types: [], hasTypes: false, typesFromLiteral: '"./tag.types"' }],
      declarations: [], concepts: [], services: [], namespaces: [{ name: "notes", fromLiteral: '"./notes/index"' }] });
    expect(notes).toEqual({
      module: "notes", specifier: "#mesh/domain/notes", description: 'module "notes"',
      entities: [{ name: "Note", values: ["Note"], actionsFromLiteral: '"./note.actions"', hasTypes: true, typesFromLiteral: '"./note.types"',
        types: ["CreateNoteInput", "EditNoteInput", "ReadNoteInput", "DestroyNoteInput", "NoteFilter", "NoteSort"] }],
      declarations: [], concepts: [], services: [], namespaces: [] });
  });

  test("the index view names every module's specifier and nothing of an entity", () => {
    expect(indexView({ document: documentOf(), config: configOf("/project", ".mesh") })).toEqual({ modules: ["#mesh/domain", "#mesh/domain/notes"], events: null, commands: null, rawSql: false });
  });

  test("an action whose handle in `actions` spells a table handle (`noteTable`) builds: #mesh re-exports no table handle, only `tables`", async () => {
    // Before the module indexes, `#mesh` re-exported `noteTable` from the schema and this was mesh_emit_name.
    const table = "entity :Table\n  attributes\n    uuid :id primary-key\n  actions\n    read :note\n";
    const files = await generateFiles({ document: documentOf({ "a/note.mesh.mx": note, "b/table.mesh.mx": table }), config: configOf("/project", ".mesh") });
    expect(files.find((file) => file.path === ".mesh/domain/b/index.ts")!.contents).toContain('export { Table } from "./table.actions";');
    expect(files.find((file) => file.path === ".mesh/domain/b/table.actions.ts")!.contents).toContain("  note(input: NoteTableInput, ...context: $ContextArgument): $Promise<Table[]> {");
    expect(files.find((file) => file.path === ".mesh/index.ts")!.contents).not.toContain("noteTable");
  });
});

/** A config whose `data` is a Map-backed layer counting its closes, or a descriptor without a run-time half. */
const memoryConfig = `const rows = new Map();
export const closes = { count: 0 };
export const events = [];
export const failClose = { next: false };
const ops = {
  async insert(_table, row) { const stored = { ...row, id: row.id ?? crypto.randomUUID() }; rows.set(stored.id, stored); return { ...stored }; },
  async select() { return [...rows.values()]; },
  async selectByKey(_table, key) { return rows.get(key.id); },
  async selectByKeyForUpdate(_table, key) { return rows.get(key.id); },
  async updateByKey(_table, key, changes) {
    const row = rows.get(key.id);
    if (!row) return undefined;
    rows.set(key.id, { ...row, ...changes });
    return rows.get(key.id);
  },
  async deleteByKey(_table, key) { return rows.delete(key.id); },
};
export default { data: { kind: "data-adapter", name: "memory", build: "./none", capabilities: { adapter: "memory", capabilities: [] }, options: {},
  transaction: async (run) => { const result = await run(ops); events.push("commit"); return result; },
  refuseIfFailed: () => false,
  close: async () => {
    if (failClose.next) { failClose.next = false; throw new Error("close failed"); }
    closes.count++; events.push("close");
  } } };
`;
const descriptorConfig = `export default { data: { kind: "data-adapter", name: "remote", build: "./none", capabilities: { adapter: "remote", capabilities: [] }, options: {} } };\n`;

async function generated(config = memoryConfig) {
  const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-index-"));
  roots.push(root);
  const files = await generateFiles({ document: documentOf(), config: configOf(root, ".mesh") });
  await writeGeneratedFiles(files, configOf(root, ".mesh"));
  await writeFile(resolve(root, ".mesh/schema.ts"),
    "export const tables = { notes: {}, tag: {} };\n");
  await writeFile(resolve(root, "mesh.config.ts"), config);
  return { root, files };
}

/** `configOf` with the data adapter's manifest listing `capabilities`. */
const declaring = (root: string, capabilities: readonly string[]) => {
  const config = configOf(root, ".mesh");
  return { ...config, data: { ...config.data, capabilities: { adapter: "sqlite", capabilities } } } as typeof config;
};

describe("query, exported when the data adapter declares raw-sql", () => {
  test("the binding and index views set rawSql from the data adapter's manifest, events or not", () => {
    for (const [capabilities, rawSql] of [[["raw-sql"], true], [["aggregates", "raw-sql"], true], [["aggregates"], false], [[], false]] as const) {
      const config = declaring("/project", capabilities);
      expect(bindingView({ document: documentOf(), config }).rawSql).toBe(rawSql);
      expect(indexView({ document: documentOf(), config }).rawSql).toBe(rawSql);
    }
  });

  test("without it neither file names query; with it binding.ts exports it and index.ts re-exports it with its types", async () => {
    const without = await generateFiles({ document: documentOf(), config: configOf("/project", ".mesh") });
    const text = (files: typeof without, path: string) => files.find((file) => file.path === path)!.contents;
    expect(text(without, ".mesh/binding.ts")).not.toMatch(/query|RawQuery/);
    expect(text(without, ".mesh/index.ts")).not.toMatch(/query|Raw/);
    const withIt = await generateFiles({ document: documentOf(), config: declaring("/project", ["raw-sql"]) });
    expect(text(withIt, ".mesh/binding.ts")).toContain("export const query: $RawQuery = $makeQuery($frame, () => $defaultBinding);");
    expect(text(withIt, ".mesh/binding.ts")).toContain("`bind`, the default binding, `transaction` and `query`");
    expect(text(withIt, ".mesh/index.ts")).toContain('export { query } from "./binding";\nexport type { RawQuery, RawRow, RawValue } from "@meshfw/runtime";');
    // nothing else changes: the two trees differ in these two files only
    const changed = withIt.filter((file) => file.contents !== without.find((other) => other.path === file.path)?.contents).map((file) => file.path);
    expect(changed).toEqual([".mesh/binding.ts", ".mesh/index.ts"]);
  });

  test("the generated query type-checks strictly and, on a layer without a query operation, rejects naming raw-sql", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-index-raw-"));
    roots.push(root);
    const config = declaring(root, ["raw-sql"]);
    const files = await generateFiles({ document: documentOf(), config });
    await writeGeneratedFiles(files, config);
    await writeFile(resolve(root, ".mesh/schema.ts"), "export const tables = { notes: {}, tag: {} };\n");
    await writeFile(resolve(root, "mesh.config.ts"), descriptorConfig);
    await writeFile(resolve(root, "use.ts"), [
      'import { query, type RawRow, type RawValue } from "./.mesh/index";',
      "export async function use(value: RawValue): Promise<readonly RawRow[]> {",
      "  return query`select ${value} as v`;",
      "}",
      "",
    ].join("\n"));
    expect(await checkTypes(root, [...files.filter((f) => f.path.endsWith(".ts")).map((f) => f.path), ".mesh/schema.ts", "mesh.config.ts", "use.ts"]))
      .toEqual({ code: 0, output: "" });
    await writeFile(resolve(root, "mesh.config.ts"), memoryConfig);
    const mesh = await import(resolve(root, ".mesh/index.ts"));
    expect(() => mesh.query`select 1`).toThrow(new FrameworkError("mesh_usage_not_connected", "query was called while not connected: call connect() first, or call it inside run() of bind(db) with a data layer of your own"));
    await mesh.connect();
    await expect(mesh.query`select 1`).rejects.toThrow(new FrameworkError("mesh_adapter_capability", "query needs the raw-sql capability, and the data layer's transaction has no query operation: use a data adapter that declares raw-sql"));
    await mesh.disconnect();
  }, 30_000);
});

describe("the generated index", () => {
  test("typechecks with strict unused-name and exact-optional flags", async () => {
    const { root, files } = await generated(descriptorConfig);
    expect(await checkTypes(root, [...files.filter((f) => f.path.endsWith(".ts")).map((f) => f.path), ".mesh/schema.ts", "mesh.config.ts"]))
      .toEqual({ code: 0, output: "" });
  }, 30_000);

  test("connect, call, duplicate connect, disconnect, calls after it, no-op disconnect, reconnect", async () => {
    const { root } = await generated();
    const mesh = await import(resolve(root, ".mesh/index.ts"));
    const notes = await import(resolve(root, ".mesh/domain/notes/index.ts"));
    const { closes } = await import(resolve(root, "mesh.config.ts"));
    await expect(notes.Note.create({ text: "a" })).rejects.toThrow(
      new FrameworkError("mesh_usage_not_connected", "notes.Note#create was called while not connected: call connect() first, or call it inside run() of bind(db) with a data layer of your own"));
    await mesh.disconnect();
    expect(closes.count).toBe(0);
    await mesh.connect();
    await expect(mesh.connect()).rejects.toThrow("connect() was called while connected; call disconnect() first");
    const created = await notes.Note.create({ text: "a" });
    expect((await notes.Note.edit({ id: created.id, text: "b" })).text).toBe("b");
    expect(await notes.Note.read({})).toHaveLength(1);
    await mesh.disconnect();
    expect(closes.count).toBe(1);
    await expect(notes.Note.read({})).rejects.toBeInstanceOf(FrameworkError);
    await mesh.disconnect();
    expect(closes.count).toBe(1);
    await mesh.connect();
    await notes.Note.destroy({ id: created.id });
    await expect(notes.Note.destroy({ id: created.id })).rejects.toBeInstanceOf(NotFoundError);
    await mesh.disconnect();
  });

  test("disconnect waits for calls already made, refuses new ones at once, then closes", async () => {
    const { root } = await generated();
    const mesh = await import(resolve(root, ".mesh/index.ts"));
    const notes = await import(resolve(root, ".mesh/domain/notes/index.ts"));
    const { events } = await import(resolve(root, "mesh.config.ts"));
    await mesh.connect();
    const pending = notes.Note.create({ text: "in flight" });
    const failing = notes.Note.create({ text: 42 }).then(() => null, (error: unknown) => error);
    const closing = mesh.disconnect();
    await expect(notes.Note.read({})).rejects.toBeInstanceOf(FrameworkError);
    await expect(mesh.connect()).resolves.toBeUndefined();
    await mesh.disconnect();
    await closing;
    expect((await pending).text).toBe("in flight");
    expect(await failing).toBeInstanceOf(InvalidInputError);
    expect(events).toEqual(["commit", "close", "close"]);
  });

  test("a disconnect whose close() rejects leaves the program connected, and can be retried", async () => {
    const { root } = await generated();
    const mesh = await import(resolve(root, ".mesh/index.ts"));
    const notes = await import(resolve(root, ".mesh/domain/notes/index.ts"));
    const { closes, failClose } = await import(resolve(root, "mesh.config.ts"));
    await mesh.connect();
    failClose.next = true;
    await expect(mesh.disconnect()).rejects.toThrow("close failed");
    expect(await notes.Note.read({})).toEqual([]);
    await expect(mesh.connect()).rejects.toThrow("connect() was called while connected; call disconnect() first");
    await mesh.disconnect();
    expect(closes.count).toBe(1);
    await expect(notes.Note.read({})).rejects.toBeInstanceOf(FrameworkError);
  });

  test("an index for a domain without actions type-checks strictly", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-index-empty-"));
    roots.push(root);
    const config = configOf(root, ".mesh");
    const files = await generateFiles({ document: documentOf({ "tag.mesh.mx": tag }), config });
    await writeGeneratedFiles(files, config);
    await writeFile(resolve(root, ".mesh/schema.ts"), "export const tables = { tag: {} };\n");
    await writeFile(resolve(root, "mesh.config.ts"), descriptorConfig);
    expect(await checkTypes(root, [...files.filter((f) => f.path.endsWith(".ts")).map((f) => f.path), ".mesh/schema.ts", "mesh.config.ts"]))
      .toEqual({ code: 0, output: "" });
    const mesh = await import(resolve(root, ".mesh/index.ts"));
    // With no action, the binding is still `run` and `transaction`, whose callback is handed nothing.
    const bound = mesh.bind({ transaction: async (run: (tx: object) => Promise<unknown>) => run({}), refuseIfFailed: () => false, close: async () => {} });
    expect(Object.keys(bound)).toEqual(["run", "transaction", "deliver", "startDelivery"]);
    expect(await bound.run(async () => "ran")).toBe("ran");
    expect(await bound.transaction(async (...args: unknown[]) => args.length)).toBe(0);
  }, 30_000);

  test("bind returns a frozen binding, `run` and `transaction`, over a caller's layer, and disconnect never closes it", async () => {
    const { root } = await generated();
    const mesh = await import(resolve(root, ".mesh/index.ts"));
    const notes = await import(resolve(root, ".mesh/domain/notes/index.ts"));
    let closed = 0;
    const rows: unknown[] = [];
    const layer = {
      transaction: (run: (tx: object) => Promise<unknown>) => run({ insert: async (_t: object, row: object) => { rows.push(row); return row; } }),
      refuseIfFailed: () => false,
      close: async () => { closed++; },
    };
    const bound = mesh.bind(layer);
    expect(Object.isFrozen(bound)).toBe(true);
    expect(Object.keys(bound)).toEqual(["run", "transaction", "deliver", "startDelivery"]);
    await bound.run(() => notes.Note.create({ text: "x" }));
    expect(rows).toHaveLength(1);
    await mesh.connect();
    await mesh.disconnect();
    expect(closed).toBe(0);
  });

  test("a configured adapter without a run-time half is a FrameworkError at connect", async () => {
    const { root } = await generated(descriptorConfig);
    const mesh = await import(resolve(root, ".mesh/index.ts"));
    const notes = await import(resolve(root, ".mesh/domain/notes/index.ts"));
    await expect(mesh.connect()).rejects.toThrow(new FrameworkError("mesh_adapter_contract",
      'The data adapter "remote" configured in mesh.config.ts has no run-time half: connect() needs a data layer with transaction(), refuseIfFailed() and close()'));
    await expect(notes.Note.read({})).rejects.toBeInstanceOf(FrameworkError);
  });
});

describe("entity names never break the generated files", () => {
  // Reserved words, `bind`'s parameter, and the names of Mesh's own imports.
  // `Privileged` and `ReadOnly` spell the types each actions file declares as `$Privileged` and `$ReadOnly`.
  const names = ["Class", "Default", "Function", "Layer", "DataLayer", "ContextArgument", "FrameworkError", "NotFoundError", "Tables", "Flight", "Binding", "Privileged", "ReadOnly"];
  // And actions whose handles in `actions` spell names the binding once used: `:in` on Flight is `inFlight`,
  // `:default` on Binding is `defaultBinding`.
  const extra: Record<string, string> = { Flight: "    read :in\n", Binding: "    read :default\n" };
  const files = Object.fromEntries(names.map((name) => [`${name.toLowerCase()}.mesh.mx`,
    `entity :${name}\n  attributes\n    uuid :id primary-key\n    string :label\n  actions auto=[:read, :destroy]\n    create :create\n      input\n        &label\n    update :edit\n      input\n        &label\n${extra[name] ?? ""}  policies\n    policy :open\n      authorize-if=() => true\n`]));
  // The default table name: the entity name in snake_case.
  const table = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

  test("they build, type-check strictly and run", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-index-names-"));
    roots.push(root);
    const config = configOf(root, ".mesh");
    const generatedFiles = await generateFiles({ document: documentOf(files), config });
    await writeGeneratedFiles(generatedFiles, config);
    await writeFile(resolve(root, ".mesh/schema.ts"), [
      `export const tables = { ${names.map((name) => `${table(name)}: {}`).join(", ")} };`, ""].join("\n"));
    await writeFile(resolve(root, "mesh.config.ts"), descriptorConfig);
    expect(await checkTypes(root, [...generatedFiles.filter((f) => f.path.endsWith(".ts")).map((f) => f.path), ".mesh/schema.ts", "mesh.config.ts"]))
      .toEqual({ code: 0, output: "" });
    const mesh = await import(resolve(root, ".mesh/index.ts"));
    const domain = await import(resolve(root, ".mesh/domain/index.ts"));
    expect(Object.keys(mesh).sort()).toEqual(["bind", "connect", "disconnect", "tables", "transaction"]);
    const rows: object[] = [];
    const bound = mesh.bind({ transaction: (run: (tx: object) => Promise<unknown>) => run({ insert: async (_t: object, row: object) => { rows.push(row); return row; } }), refuseIfFailed: () => false, close: async () => {} });
    for (const name of names) expect((await bound.run(() => domain[name].create({ label: name }))).label).toBe(name);
    expect(typeof domain.Flight.in).toBe("function");
    expect(typeof domain.Binding.default).toBe("function");
    expect(Object.keys(domain).sort()).toEqual([...names].sort());
    expect(rows).toHaveLength(names.length);
  }, 30_000);

  test("an action named toString or constructor builds as a method of the entity value; __proto__ is refused for every member kind", async () => {
    // The entity value has no prototype, so such an action is a plain member (packages/runtime/test/entity.test.ts shows
    // it; packages/cli/test/member-names.test.ts builds, type-checks and runs one for every name).
    const odd = "entity :Odd\n  attributes\n    uuid :id primary-key\n  actions\n    read :toString\n    read :constructor\n";
    const built = buildModel({ root: "/project", files: [{ file: "odd.mesh.mx", source: odd }] });
    expect(built.diagnostics).toEqual([]);
    const actions = (await generateFiles({ document: built.document!, config: configOf("/project") }))
      .find((file) => file.path.endsWith("odd.actions.ts"))!.contents;
    expect(actions).toContain("async toString(");
    expect(actions).toContain("async constructor(");
    const message = ":__proto__ cannot be a member name: __proto__ sets an object's prototype instead of adding a property. Choose another name.";
    // An attribute named __proto__: validators.test.ts, with its position, before any schema is emitted.
    for (const member of [
      "  attributes\n    uuid :id primary-key\n  actions\n    read :__proto__\n",
      "  attributes\n    uuid :id primary-key\n  policies\n    policy :__proto__\n      authorize-if=() => true\n",
      "  attributes\n    uuid :id primary-key\n  computed\n    string :__proto__() { return \"x\" }\n",
      "  attributes\n    uuid :id primary-key\n  relationships\n    belongs-to :__proto__ entity=Odd nullable\n  actions auto=[:read]\n",
    ]) {
      const refused = buildModel({ root: "/project", files: [{ file: "odd.mesh.mx", source: `entity :Odd\n${member}` }] });
      expect(refused.diagnostics.map((d) => [d.code, d.message])).toEqual([["mesh_name_attribute", message]]);
    }
  });

  // generated code reaches every global through `$globals.ts` (`$Promise`, `$Date`), so an entity may take the
  // name of one. That no generated file names a global itself is checked by the TypeScript checker
  // (`free-globals.test.ts`, and packages/cli/test/generated-names.test.ts, which builds, type-checks and runs such entities).
  test.each(["Promise", "Partial", "ReturnType", "Date", "Object", "Pick", "Omit", "Record", "Set", "RegExp", "Map", "Boolean"])("an entity named %s builds and is exported under its name", async (name) => {
    const generated = await generateFiles({ document: documentOf({ "x.mesh.mx": files["class.mesh.mx"]!.replace(":Class", `:${name}`) }), config: configOf("/project") });
    const actions = generated.find((file) => file.path.endsWith(".actions.ts"))!.contents;
    expect(actions).toContain(`export type ${name} = $Record;`);
    expect(actions).toMatch(/from "\.\.?\/(\.\.\/)*\$globals";/);
  });
});
