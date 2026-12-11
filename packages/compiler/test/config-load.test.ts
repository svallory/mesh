// What `loadConfig` says when mesh.config.ts cannot be loaded, and the `events` key's checks (spec, Events and commands,
// "Configuration and the events module"). A config that loads `#mesh` while it loads is refused with `MESH_CONFIG_LOAD`
// in all three forms it takes: no output folder yet, an output folder without the module the config names, and a stale
// output folder that loads without an error. The last is found by listing `require.cache` before and after the import,
// which relies on Bun listing ES modules there; the first test pins that.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { loadConfig, loadProject } from "../src/index.ts";
import { keyed } from "./v4.ts";

const data = { kind: "data-adapter", name: "sqlite", build: "@meshfw/data-sqlite/build", capabilities: { adapter: "sqlite", capabilities: [] }, options: { file: "app.db" } } as const;
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const IMPORTS = { "#mesh": "./.mesh/index.ts", "#mesh/domain": "./.mesh/domain/index.ts", "#mesh/domain/*": "./.mesh/domain/*/index.ts" };
const FIX = "Import it inside the function that uses it: `const { tables } = await import(\"#mesh\")`. A type-only import (`import type`) is fine.";
const message = (specifier: string) =>
  `mesh.config.ts imports \`${specifier}\` (directly or through a file it imports). \`#mesh\` is the code Mesh generates from this config, so the build cannot load it first.`;

/** A project with one entity, a package.json mapping `#mesh`, the given files and a config made of `head` and the default export. */
async function project(head: string, files: Record<string, string> = {}, config = `{ domain: "src/domain", output: ".mesh", data: ${JSON.stringify(data)} }`) {
  const root = await mkdtemp(resolve(tmpdir(), "mesh-config-load-"));
  roots.push(root);
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ name: "config-load", type: "module", imports: IMPORTS }),
    "src/domain/todo.mesh.mx": keyed,
    ...files,
    "mesh.config.ts": `${head}\nexport default ${config};\n`,
  };
  for (const [path, source] of Object.entries(all)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), source);
  }
  return root;
}
const GENERATED = {
  ".mesh/index.ts": "export const tables = { stale: true };\n",
  ".mesh/domain/index.ts": "export const domain = 1;\n",
  ".mesh/domain/billing/index.ts": "export const Invoice = { stale: true };\n",
};
const brief = (result: Awaited<ReturnType<typeof loadConfig>>) =>
  result.diagnostics.map(({ code, message, hint, position }) => ({ code, message, fix: hint, line: position?.line, column: position?.column }));

describe("Bun lists the ES modules import() loads in require.cache", () => {
  test("a module loaded by import(), and the module it imports, are keys of require.cache after the import and not before", async () => {
    const root = await project("");
    await writeFile(resolve(root, "leaf.ts"), "export const leaf = 1;\n");
    await writeFile(resolve(root, "entry.ts"), "import { leaf } from \"./leaf.ts\";\nexport const entry = leaf + 1;\n");
    const before = new Set(Object.keys(require.cache));
    expect(before.has(resolve(root, "entry.ts"))).toBe(false);
    const loaded = await import(resolve(root, "entry.ts"));
    expect(loaded.entry).toBe(2);
    const added = Object.keys(require.cache).filter((key) => !before.has(key));
    expect(added).toContain(resolve(root, "entry.ts"));
    expect(added).toContain(resolve(root, "leaf.ts"));
  });
});

describe("a config that loads #mesh while it loads is MESH_CONFIG_LOAD, at 1:1, with the import moved inside a function as its fix", () => {
  test("no output folder yet: the specifier does not resolve", async () => {
    const result = await loadConfig(await project("import { tables } from \"#mesh\";\nvoid tables;"));
    expect(result.config).toBeNull();
    expect(brief(result)).toEqual([{ code: "MESH_CONFIG_LOAD", message: message("#mesh"), fix: FIX, line: 1, column: 0 }]);
  });

  test("an output folder without the module the config names, as when an entity file has only just added it", async () => {
    const root = await project("import { Invoice } from \"#mesh/domain/billing\";\nvoid Invoice;", { ".mesh/index.ts": GENERATED[".mesh/index.ts"] });
    const result = await loadConfig(root);
    expect(result.config).toBeNull();
    expect(brief(result)).toEqual([{ code: "MESH_CONFIG_LOAD", message: message("#mesh/domain/billing"), fix: FIX, line: 1, column: 0 }]);
  });

  test("through a file the config imports, the specifier that file names", async () => {
    const root = await project("import { seam } from \"./src/seams.ts\";\nvoid seam;", { "src/seams.ts": "import { tables } from \"#mesh\";\nexport const seam = () => tables;\n" });
    expect(brief(await loadConfig(root))).toEqual([{ code: "MESH_CONFIG_LOAD", message: message("#mesh"), fix: FIX, line: 1, column: 0 }]);
  });

  test("a stale output folder that loads without an error: the generated module the config loaded, named by its specifier", async () => {
    const root = await project("import { tables } from \"#mesh\";\nvoid tables;", GENERATED);
    const result = await loadConfig(root);
    expect(result.config).toBeNull();
    expect(brief(result)).toEqual([{ code: "MESH_CONFIG_LOAD", message: message("#mesh"), fix: FIX, line: 1, column: 0 }]);
  });

  test("a stale module of a domain folder, loaded through a file the config imports, is named #mesh/domain/<folder>", async () => {
    const root = await project("import { seam } from \"./src/seams.ts\";\nvoid seam;", {
      ...GENERATED,
      "src/seams.ts": "import { Invoice } from \"#mesh/domain/billing\";\nexport const seam = () => Invoice;\n",
    });
    expect(brief(await loadConfig(root))).toEqual([{ code: "MESH_CONFIG_LOAD", message: message("#mesh/domain/billing"), fix: FIX, line: 1, column: 0 }]);
  });

  test("a stale module under a nested output folder", async () => {
    const root = await project("import { tables } from \"./src/generated/index.ts\";\nvoid tables;", { "src/generated/index.ts": "export const tables = {};\n" },
      `{ domain: "src/domain", output: "src/generated", data: ${JSON.stringify(data)} }`);
    expect(brief(await loadConfig(root))).toEqual([{ code: "MESH_CONFIG_LOAD", message: message("#mesh"), fix: FIX, line: 1, column: 0 }]);
  });

  test("an import inside a function and a type-only import load nothing generated, so the config loads", async () => {
    const root = await project([
      "import type { tables as Tables } from \"#mesh\";",
      "export const seam = async (): Promise<typeof Tables> => (await import(\"#mesh\")).tables;",
    ].join("\n"), GENERATED);
    const result = await loadConfig(root);
    expect(result.diagnostics).toEqual([]);
    expect(result.config).not.toBeNull();
  });

  test("a generated module the process loaded before the build is not reported again (the check sees only what the config's import adds)", async () => {
    const root = await project("import { tables } from \"#mesh\";\nvoid tables;", GENERATED);
    await import(resolve(root, ".mesh/index.ts"));
    expect((await loadConfig(root)).diagnostics).toEqual([]);
  });

  test("any other load error keeps its own text, with a fix that points at the file that threw", async () => {
    const root = await project("throw new TypeError(\"broken seam\");");
    expect(brief(await loadConfig(root))).toEqual([{
      code: "MESH_CONFIG_LOAD", message: "Cannot load mesh.config.ts: TypeError: broken seam",
      fix: "Fix the error in mesh.config.ts, or in the file it imports that threw it", line: 1, column: 0,
    }]);
  });

  test("a missing package that is not #mesh is reported as the load error it is", async () => {
    const result = await loadConfig(await project("import { x } from \"no-such-package-mesh-test\";\nvoid x;"));
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ code: "MESH_CONFIG_LOAD", hint: "Fix the error in mesh.config.ts, or in the file it imports that threw it" });
    expect(result.diagnostics[0]!.message).toStartWith("Cannot load mesh.config.ts: ");
    expect(result.diagnostics[0]!.message).toContain("no-such-package-mesh-test");
  });
});

describe("the events key", () => {
  const withEvents = (events: string) => project("", {}, `{ domain: "src/domain", output: ".mesh", data: ${JSON.stringify(data)}, events: ${events} }`);
  const codes = async (events: string) => brief(await loadConfig(await withEvents(events))).map(({ code, message, fix }) => ({ code, message, fix }));

  test("load and keep, each optional, are kept on the resolved config", async () => {
    const all = await loadConfig(await withEvents("{ load: () => import(\"./src/events.ts\"), keep: \"all\" }"));
    expect(all.diagnostics).toEqual([]);
    expect(all.config!.events!.keep).toBe("all");
    expect(typeof all.config!.events!.load).toBe("function");
    const empty = await loadConfig(await withEvents("{}"));
    expect(empty.diagnostics).toEqual([]);
    expect(empty.config!.events).toEqual({});
    expect((await loadConfig(await withEvents("{ keep: \"until-delivered\" }"))).config!.events).toEqual({ keep: "until-delivered" });
    const none = await loadConfig(await project(""));
    expect(none.config).not.toBeNull();
    expect(Object.hasOwn(none.config!, "events")).toBe(false);
  });

  test("not an object", async () => {
    for (const value of ["null", "\"all\"", "[]", "() => ({})"]) {
      expect(await codes(value), value).toEqual([{ code: "MESH_EVENTS_CONFIG", message: "Configuration field `events` must be an object", fix: "Set events: { bus, load, keep, requires, renamed }; bus is needed once an event is declared" }]);
    }
  });

  test("a keep that is not one of its values", async () => {
    const fix = "Set keep: \"until-delivered\" (the default: a row is deleted once delivered), keep: \"all\" (every row is kept), keep: { days: 30 } (a delivered row is kept 30 days) or keep: { default: \"until-delivered\", events: { \"audit.Viewed\": \"all\" } } (a rule per event)";
    const message = (shown: string) => `\`events.keep\` must be "until-delivered", "all", { days } or { default, events }, and is ${shown}`;
    expect(await codes("{ keep: \"forever\" }")).toEqual([{ code: "MESH_EVENTS_CONFIG", message: message("\"forever\""), fix }]);
    expect(await codes("{ keep: undefined }")).toEqual([{ code: "MESH_EVENTS_CONFIG", message: message("undefined"), fix }]);
    expect(await codes("{ keep: 30 }")).toEqual([{ code: "MESH_EVENTS_CONFIG", message: message("30"), fix }]);
    expect(await codes("{ keep: { hours: 1 } }")).toEqual([{ code: "MESH_EVENTS_CONFIG", message: message("{\"hours\":1}"), fix }]);
  });

  test("a keep period is kept on the resolved config; days must be a whole number from 1 to 100000, with no other field", async () => {
    const loaded = await loadConfig(await withEvents("{ keep: { days: 1 } }"));
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.config!.events!.keep).toEqual({ days: 1 });
    expect((await loadConfig(await withEvents("{ keep: { days: 30 } }"))).diagnostics).toEqual([]);
    expect((await loadConfig(await withEvents("{ keep: { days: 100_000 } }"))).diagnostics).toEqual([]);
    const days = (shown: string) => [{ code: "MESH_EVENTS_CONFIG", message: `\`events.keep.days\` must be a whole number of days, from 1 to 100000, and is ${shown}`, fix: "Set days to a whole number, such as 30" }];
    for (const [value, shown] of [["0", "0"], ["0.5", "0.5"], ["-3", "-3"], ["\"30\"", "\"30\""], ["null", "null"], ["undefined", "undefined"], ["100_001", "100001"]] as [string, string][])
      expect(await codes(`{ keep: { days: ${value} } }`), value).toEqual(days(shown));
    expect(await codes("{ keep: { days: 30, hours: 2 } }")).toEqual([{ code: "MESH_EVENTS_CONFIG", message: "`events.keep` { days } takes no other field, and has \"hours\"", fix: "Remove the field, as in keep: { days: 30 }" }]);
  });

  test("a keep period on a bus that delivers from several processes is refused at the keep key; the strings are not", async () => {
    const multi = bus('["ordered-delivery", "multi-process"]');
    expect(await codes(`{ bus: ${multi}, keep: "all" }`)).toEqual([]);
    expect(await codes(`{ bus: ${bus('["ordered-delivery"]')}, keep: { days: 7 } }`)).toEqual([]);
    const root = await project("", {}, `{\n  domain: "src/domain",\n  output: ".mesh",\n  data: ${JSON.stringify(data)},\n  events: {\n    bus: ${multi},\n    keep: { days: 7 },\n  },\n}`);
    const source = await readFile(resolve(root, "mesh.config.ts"), "utf8");
    const line = source.split("\n").findIndex((text) => text.trimStart().startsWith("keep:")) + 1;
    expect(brief(await loadConfig(root))).toEqual([{
      code: "MESH_EVENTS_CONFIG", line, column: 4,
      message: "`events.keep` is { days: 7 }, and the bus fake delivers from several processes (multi-process), whose recorded keep is \"until-delivered\" or \"all\": a process without the period would delete the rows this one keeps",
      fix: "Set keep: \"until-delivered\" or keep: \"all\", or deliver from one process",
    }]);
  });

  test("a per-event keep is kept on the resolved config; its default and each rule are checked as a single rule, and it takes no other field", async () => {
    const loaded = await loadConfig(await withEvents("{ keep: { default: \"until-delivered\", events: { \"audit.Viewed\": \"all\", Paid: { days: 30 } } } }"));
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.config!.events!.keep).toEqual({ default: "until-delivered", events: { "audit.Viewed": "all", Paid: { days: 30 } } });
    // legal neighbours: an empty events, a period default, an "all" default
    for (const keep of ["{ default: \"all\", events: {} }", "{ default: { days: 7 }, events: { X: \"until-delivered\" } }", "{ default: \"all\", events: { X: \"all\" } }"])
      expect(await codes(`{ keep: ${keep} }`), keep).toEqual([]);
    const problem = (message: string, fix: string) => [{ code: "MESH_EVENTS_CONFIG", message, fix }];
    expect(await codes("{ keep: { default: \"all\", events: {}, other: 1 } }")).toEqual(problem("`events.keep` { default, events } takes no other field, and has \"other\"", "Remove the field, as in keep: { default: \"until-delivered\", events: { \"audit.Viewed\": \"all\" } }"));
    expect(await codes("{ keep: { events: {} } }")).toEqual(problem("`events.keep` { default, events } needs both fields, and has no default", "Set both, as in keep: { default: \"until-delivered\", events: { \"audit.Viewed\": \"all\" } }"));
    expect(await codes("{ keep: { default: \"all\" } }")).toEqual(problem("`events.keep` { default, events } needs both fields, and has no events", "Set both, as in keep: { default: \"until-delivered\", events: { \"audit.Viewed\": \"all\" } }"));
    expect(await codes("{ keep: { default: \"forever\", events: {} } }")).toEqual(problem("`events.keep.default` must be \"until-delivered\", \"all\" or { days }, and is \"forever\"", "Set default to \"until-delivered\", \"all\" or { days: 30 }"));
    // the per-event form does not nest
    expect(await codes("{ keep: { default: { default: \"all\", events: {} }, events: {} } }")).toEqual(problem("`events.keep.default` must be \"until-delivered\", \"all\" or { days }, and is {\"default\":\"all\",\"events\":{}}", "Set default to \"until-delivered\", \"all\" or { days: 30 }"));
    expect(await codes("{ keep: { default: { days: 0 }, events: {} } }")).toEqual(problem("`events.keep.default.days` must be a whole number of days, from 1 to 100000, and is 0", "Set days to a whole number, such as 30"));
    for (const [value, shown] of [["[]", "[]"], ["\"all\"", "\"all\""], ["null", "null"]] as [string, string][])
      expect(await codes(`{ keep: { default: "all", events: ${value} } }`), value).toEqual(problem(`\`events.keep.events\` must be an object from an event's FQN to its rule, such as { "audit.Viewed": "all" }, and is ${shown}`, "Set events: { \"<event FQN>\": \"all\" }"));
    expect(await codes("{ keep: { default: \"all\", events: { \"audit.Viewed\": \"never\" } } }")).toEqual(problem("`events.keep.events[\"audit.Viewed\"]` must be \"until-delivered\", \"all\" or { days }, and is \"never\"", "Set the event's rule to \"until-delivered\", \"all\" or { days: 30 }"));
    expect(await codes("{ keep: { default: \"all\", events: { \"audit.Viewed\": { days: 1.5 } } } }")).toEqual(problem("`events.keep.events[\"audit.Viewed\"].days` must be a whole number of days, from 1 to 100000, and is 1.5", "Set days to a whole number, such as 30"));
    expect(await codes("{ keep: { default: \"all\", events: { \"\": \"all\" } } }")).toEqual(problem("`events.keep.events` has an empty key: each key names a declared event", "Write the event's FQN as the key"));
  });

  test("a per-event keep on a bus that delivers from several processes is refused at the keep key", async () => {
    const multi = bus('["ordered-delivery", "multi-process"]');
    expect(await codes(`{ bus: ${bus('["ordered-delivery"]')}, keep: { default: "all", events: {} } }`)).toEqual([]);
    expect(await codes(`{ bus: ${multi}, keep: { default: "all", events: {} } }`)).toEqual([{
      code: "MESH_EVENTS_CONFIG",
      message: "`events.keep` sets a rule per event ({ default, events }), and the bus fake delivers from several processes (multi-process), whose recorded keep is \"until-delivered\" or \"all\": a process without the rule would delete the rows this one keeps",
      fix: "Set keep: \"until-delivered\" or keep: \"all\", or deliver from one process",
    }]);
  });

  test("a load that is not a function", async () => {
    for (const value of ["\"./src/events.ts\"", "{}", "null"]) {
      expect(await codes(`{ load: ${value} }`), value).toEqual([{ code: "MESH_EVENTS_CONFIG", message: "`events.load` must be a function that imports the events module", fix: "Set load: () => import(\"./src/events.ts\")" }]);
    }
  });

  const bus = (capabilities: string) => `{ manifest: { adapter: "fake", capabilities: ${capabilities} }, create() { return {}; } }`;

  test("a bus and requires are kept on the resolved config", async () => {
    const loaded = await loadConfig(await withEvents(`{ bus: ${bus('["ordered-delivery", "replay"]')}, requires: ["replay", "gapless-positions"] }`));
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.config!.events!.bus!.manifest).toEqual({ adapter: "fake", capabilities: ["ordered-delivery", "replay"] });
    expect(loaded.config!.events!.requires).toEqual(["replay", "gapless-positions"]);
  });

  test("a bus that is not an event-bus descriptor", async () => {
    const fix = "Set bus: localBus() (from @meshfw/bus-local), or another event-bus adapter's descriptor";
    const cases: [string, string][] = [
      ["{}", "it has no create function: an event-bus descriptor has { manifest, create(core, options) }"],
      ["\"local\"", "it must be an event-bus descriptor, such as localBus()"],
      ["{ create() {} }", "it has no manifest: an event-bus descriptor declares { adapter, capabilities }"],
      [bus('["ordered-delivery", "prune"]'), "its manifest lists the unknown capability \"prune\"; the closed set is ordered-delivery, replay, subscribe, dead-letters, multi-process"],
      [bus('["replay", "replay"]'), "its manifest lists the capability \"replay\" twice"],
      [`{ manifest: { adapter: "", capabilities: [] }, create() {} }`, "its manifest's adapter must be a non-empty string"],
    ];
    for (const [value, problem] of cases)
      expect(await codes(`{ bus: ${value} }`), value).toEqual([{ code: "MESH_EVENTS_CONFIG", message: `\`events.bus\` is not a valid event bus: ${problem}`, fix }]);
  });

  test("renamed: an object of former FQNs to event names is kept, with the position of its key; {} is legal", async () => {
    const root = await withEvents("{ keep: \"all\",\n  renamed: { \"billing.InvoicePaid\": \"InvoicePaid\" } }");
    const loaded = await loadConfig(root);
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.config!.events!.renamed).toEqual({ "billing.InvoicePaid": "InvoicePaid" });
    const position = loaded.config!.positions!.renamed!;
    expect(position.file).toBe("mesh.config.ts");
    expect((await readFile(resolve(root, "mesh.config.ts"), "utf8")).slice(position.offset)).toStartWith("renamed: {");
    const empty = await loadConfig(await withEvents("{ renamed: {} }"));
    expect([empty.diagnostics, empty.config!.events]).toEqual([[], { renamed: {} }]);
    expect(Object.hasOwn((await loadConfig(await withEvents("{}"))).config!, "positions")).toBe(false);
  });

  test("a renamed that names no declared event is refused by the build at the renamed key, not at the file start", async () => {
    const root = await project("", { "src/domain/billing/invoice-paid.mesh.mx": "event :InvoicePaid\n  uuid :invoiceId\n" },
      `{\n  domain: "src/domain",\n  output: ".mesh",\n  data: ${JSON.stringify(data)},\n  events: {\n    bus: ${bus('["ordered-delivery"]')},\n    renamed: { "a.B": "Nope" },\n  },\n}`);
    const loaded = await loadConfig(root);
    expect(loaded.diagnostics).toEqual([]);
    const built = await loadProject(loaded.config!);
    const source = await readFile(resolve(root, "mesh.config.ts"), "utf8");
    const line = source.split("\n").findIndex((text) => text.trimStart().startsWith("renamed:")) + 1;
    expect(built.document).toBeNull();
    // Columns count from 0 (positionAt): the key sits after four spaces.
    expect(built.diagnostics.map(({ code, message, position }) => ({ code, message, file: position?.file, line: position?.line, column: position?.column }))).toEqual([{
      code: "MESH_EVENTS_CONFIG", file: "mesh.config.ts", line, column: 4,
      message: "`events.renamed` maps \"a.B\" to \"Nope\", which is no declared event; the project declares billing.InvoicePaid",
    }]);
    expect(source.slice(built.diagnostics[0]!.position!.offset)).toStartWith("renamed: {");
  });

  test("a per-event keep that names no declared event is refused by the build at the keep key; one that names it builds", async () => {
    const make = (events: string) => project("", { "src/domain/billing/invoice-paid.mesh.mx": "event :InvoicePaid\n  uuid :invoiceId\n" },
      `{\n  domain: "src/domain",\n  output: ".mesh",\n  data: ${JSON.stringify(data)},\n  events: {\n    bus: ${bus('["ordered-delivery"]')},\n    keep: { default: "until-delivered", events: ${events} },\n  },\n}`);
    const good = await loadConfig(await make("{ InvoicePaid: \"all\" }"));
    expect(good.diagnostics).toEqual([]);
    expect((await loadProject(good.config!)).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const root = await make("{ \"billing.InvoicePayed\": \"all\" }");
    const loaded = await loadConfig(root);
    expect(loaded.diagnostics).toEqual([]);
    const built = await loadProject(loaded.config!);
    const source = await readFile(resolve(root, "mesh.config.ts"), "utf8");
    const line = source.split("\n").findIndex((text) => text.trimStart().startsWith("keep:")) + 1;
    expect(built.document).toBeNull();
    expect(built.diagnostics.map(({ code, message, position }) => ({ code, message, file: position?.file, line: position?.line, column: position?.column }))).toEqual([{
      code: "MESH_EVENTS_CONFIG", file: "mesh.config.ts", line, column: 4,
      message: "`events.keep.events` names \"billing.InvoicePayed\", which is no declared event; the project declares billing.InvoicePaid",
    }]);
  });

  test("renamed of the wrong shape: not an object, a value that is no name, an empty key; every problem is reported", async () => {
    const shape = { code: "MESH_EVENTS_CONFIG", message: "`events.renamed` must be an object from a former event FQN to the event it now is, such as { \"billing.InvoicePaid\": \"finance.InvoicePaid\" }", fix: "Set renamed: { \"<former FQN>\": \"<declared event>\" }" };
    for (const value of ["\"billing.InvoicePaid\"", "[]", "null", "new Map()"]) expect(await codes(`{ renamed: ${value} }`), value).toEqual([shape]);
    expect(await codes("{ renamed: { \"billing.InvoicePaid\": 3, \"billing.InvoiceVoided\": \"\", \"\": \"finance.InvoicePaid\", \"ok.Fine\": \"Fine\" } }")).toEqual([
      { code: "MESH_EVENTS_CONFIG", message: "`events.renamed` maps \"billing.InvoicePaid\" to a number: each value names a declared event", fix: "Write the event's FQN as a string" },
      { code: "MESH_EVENTS_CONFIG", message: "`events.renamed` maps \"billing.InvoiceVoided\" to an empty string: each value names a declared event", fix: "Write the event's FQN as a string" },
      { code: "MESH_EVENTS_CONFIG", message: "`events.renamed` has an empty key: each key is a former event FQN, written in full", fix: "Write the former FQN as the key" },
    ]);
  });

  test("requires that is not a list of capability names, and any other field is unknown; every problem is reported", async () => {
    expect(await codes("{ requires: \"replay\" }")).toEqual([{ code: "MESH_EVENTS_CONFIG", message: "`events.requires` must be an array of capability names", fix: expect.stringContaining("Set requires:") }]);
    expect(await codes("{ requires: [\"replay\", \"prune\", \"replay\", 3], retain: 3, keep: \"no\" }")).toEqual([
      { code: "MESH_EVENTS_CONFIG", message: "`events.requires` lists \"prune\", which is no capability: the bus's are ordered-delivery, replay, subscribe, dead-letters, multi-process, and the data adapter's aggregates, integer-key-fill, joins, upserts, atomic-expressions, gapless-positions, conditions, raw-sql, policy-guards", fix: "Remove it, or correct the name" },
      { code: "MESH_EVENTS_CONFIG", message: "`events.requires` lists \"replay\" twice", fix: "Remove the second one" },
      { code: "MESH_EVENTS_CONFIG", message: expect.stringContaining("`events.requires` lists 3, which is no capability"), fix: "Remove it, or correct the name" },
      { code: "MESH_EVENTS_CONFIG", message: "Unknown field \"retain\" in configuration field `events`; its fields are bus, load, keep, requires and renamed", fix: "Remove the unknown field" },
      { code: "MESH_EVENTS_CONFIG", message: "`events.keep` must be \"until-delivered\", \"all\", { days } or { default, events }, and is \"no\"", fix: expect.any(String) },
    ]);
  });
});
