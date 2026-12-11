// What is generated from a service (`notes/architecture/services-design.md`, PR 3, sections 5.1 step 5, 7 and 8; ruling
// D42): `<service>.service.ts` (the value, its bodies and policies) and `<service>.inputs.ts` (each operation's input
// type and schema) beside the module's entity files, the module barrel's exports and the name claims, a service-only
// folder's barrel, and the generated tree type-checked with the uses a caller may and may not make of it. How an
// operation runs is `packages/runtime/test/service.test.ts` (hand-written values) and, generated and run against SQLite,
// `packages/data-sqlite/test/services.test.ts`.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Glob } from "bun";
import { buildModel } from "../src/front-end/build.ts";
import { EmitError, generateFiles, writeGeneratedFiles } from "../src/typescript/emit.ts";
import { freeGlobals } from "./free-globals.ts";
import { closeTypeServer } from "./type-server.ts";
import { checkTypes, configOf } from "./generated.ts";

type Files = Record<string, string>;
const FIXTURE = resolve(import.meta.dir, "fixtures/services");
const GOLDEN = resolve(import.meta.dir, "fixtures/services-golden");
/** The fixture's Mesh files, by project-relative path. */
const fixtureFiles = async (): Promise<Files> => {
  const files: Files = {};
  for await (const file of new Glob("src/domain/**/*.mesh.mx").scan({ cwd: FIXTURE })) files[file] = await readFile(join(FIXTURE, file), "utf8");
  return files;
};
const documentOf = (root: string, files: Files) => {
  const built = buildModel({ root, domainRoot: "src/domain", files: Object.entries(files).map(([file, source]) => ({ file, source })) });
  expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return built.document!;
};
const generate = async (files: Files, root = FIXTURE) => generateFiles({ document: documentOf(root, files), config: configOf(root, ".mesh") });
const rejection = (promise: Promise<unknown>) => promise.then(() => { throw new Error("expected a rejection"); }, (error: unknown) => error);
const disposers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const dispose of disposers) await dispose();
  await closeTypeServer();
});

const OPEN = "  policies\n    policy :everyone\n      authorize-if=() => true\n";
const TASK = `entity :Task table="tasks"\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n    update :close\n${OPEN}`;
const RUN = `entity :Run table="runs"\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n${OPEN}`;
/** A service of two entities, `name` and the operations' lines given. */
const service = (name: string, operations: string) => `import { Task } from "./task.mesh.mx"\nimport { Run } from "./run.mesh.mx"\n\nservice :${name}\n${operations}${OPEN}`;
const operation = (name: string) => `  operation :${name}\n    uses entity=Task actions=[:read]\n    uses entity=Run actions=[:read]\n    run() {\n      return 1\n    }\n`;
const small = (files: Files) => ({ "src/domain/work/task.mesh.mx": TASK, "src/domain/work/run.mesh.mx": RUN, ...files });

describe("the services generator", () => {
  test("each service gets its two files beside its module's entity files, and nothing else changes in the path list", async () => {
    const files = await fixtureFiles();
    const paths = (await generate(files)).map((file) => file.path);
    const without = Object.fromEntries(Object.entries(files).filter(([file]) => !file.endsWith("work/work.mesh.mx") && !file.includes("orchestration")));
    const before = (await generate(without)).map((file) => file.path);
    expect(paths.filter((path) => !before.includes(path))).toEqual([
      ".mesh/domain/orchestration/billing.inputs.ts",
      ".mesh/domain/orchestration/billing.service.ts",
      ".mesh/domain/orchestration/index.ts",
      ".mesh/domain/work/work.inputs.ts",
      ".mesh/domain/work/work.service.ts",
    ]);
    expect(before.filter((path) => !paths.includes(path))).toEqual([]);
  });

  test("the service file and the inputs file: golden", async () => {
    const generated = await generate(await fixtureFiles());
    for (const name of ["work.service.ts", "work.inputs.ts"]) {
      const actual = generated.find((file) => file.path === `.mesh/domain/work/${name}`)!.contents;
      const path = join(GOLDEN, `${name}.golden`);
      if (process.env.MESH_UPDATE_GOLDEN === "1") await writeFile(path, actual);
      expect(actual).toBe(await readFile(path, "utf8"));
    }
  });

  test("the service file declares nothing at module level a helper could be named: the value is exported under its name by `export { ... as }`", async () => {
    const generated = await generate(await fixtureFiles());
    const billing = generated.find((file) => file.path === ".mesh/domain/orchestration/billing.service.ts")!.contents;
    expect(billing).toContain('import { Billing, type CloseBillingInput, z } from "../../../src/domain/orchestration/notes.ts";');
    expect(billing).toContain("export { $orchestration$Billing$service as Billing };");
    expect(billing).not.toMatch(/^(declare namespace|const|let|type|function|class) [^$]/m);
    // work.service.ts, whose one module-level name is the namespace `w` (so `w.Notification` resolves in a type), is
    // pinned byte for byte by the golden above.
  });

  test("the barrel exports the value from the service file and the input types from the inputs file; a service-only folder gets a barrel and its parent a namespace", async () => {
    const generated = await generate(await fixtureFiles());
    const barrel = (path: string) => generated.find((file) => file.path === path)!.contents;
    expect(barrel(".mesh/domain/work/index.ts")).toContain('from the Mesh files of module "work"');
    expect(barrel(".mesh/domain/work/index.ts")).toContain('export { Work } from "./work.service";\nexport type {\n  HandOverWorkInput,\n  NotifyWorkInput,\n  CancelRunWorkInput,\n  FinishWorkInput,\n} from "./work.inputs";');
    expect(barrel(".mesh/domain/orchestration/index.ts")).toContain('export { Billing } from "./billing.service";\nexport type { CloseBillingInput } from "./billing.inputs";');
    expect(barrel(".mesh/domain/orchestration/index.ts")).toContain('from the Mesh files of module "orchestration"');
    expect(barrel(".mesh/domain/index.ts")).toContain('export * as orchestration from "./orchestration/index";');
    expect(barrel(".mesh/index.ts")).toContain('//   "#mesh/domain/orchestration"');
  });

  test("a project without a service: no service file, and a barrel with no services comment", async () => {
    const generated = await generate(small({}), "/project");
    expect(generated.some((file) => file.path.endsWith(".service.ts") || file.path.endsWith(".inputs.ts"))).toBe(false);
    expect(generated.find((file) => file.path === ".mesh/domain/work/index.ts")!.contents).not.toContain("services");
  });

  test("an operation that declares no input takes `{}`: an empty strict object", async () => {
    const generated = await generate(small({ "src/domain/work/work.mesh.mx": service("Work", operation("tidy")) }), "/project");
    const inputs = generated.find((file) => file.path === ".mesh/domain/work/work.inputs.ts")!.contents;
    expect(inputs).toContain("export type TidyWorkInput = {\n  [key: string]: never;\n};");
    expect(inputs).toContain("export const tidyWorkInputSchema = z.strictObject({}) satisfies z.ZodType<TidyWorkInput>;");
  });

  test("a policy of one operation reads that operation's input; one of several their shared input; an operation no policy covers gets `policies: []`", async () => {
    const source = service("Work", operation("one") + operation("two")).replace(OPEN, "  policies\n    policy :first actions=[&one]\n      authorize-if=({ input }) => input != null\n");
    const generated = await generate(small({ "src/domain/work/work.mesh.mx": source }), "/project");
    const file = generated.find((f) => f.path === ".mesh/domain/work/work.service.ts")!.contents;
    expect(file).toContain('"policy.first.authorize-if.0": ($s: $work$Work$ServiceScope<$work$Work$OneWorkInput>)');
    expect(file).not.toContain("SharedInput");
    expect(file).toMatch(/two: \{\s+schema: \$work\$Work\$twoWorkInputSchema,\s+policies: \[\],/);
  });
});

describe("names", () => {
  const thrown = async (files: Files) => {
    const error = await rejection(generate(small(files), "/project"));
    expect(error).toBeInstanceOf(EmitError);
    return (error as EmitError).diagnostic;
  };
  test("a service named like an entity of its module is MESH_EMIT_NAME from the barrel, not a path clash", async () => {
    expect(await thrown({ "src/domain/work/task-service.mesh.mx": service("Task", operation("go")).replace('import { Task } from "./task.mesh.mx"', 'import { Task as T } from "./task.mesh.mx"').replace("entity=Task", "entity=T") })).toMatchObject({
      code: "MESH_EMIT_NAME",
      message: "entity work.Task and service work.Task would both be exported as Task from #mesh/domain/work",
      position: { file: "src/domain/work/task-service.mesh.mx", line: 4, column: 0 },
    });
  });
  test("an input type spelled like an entity's input type is MESH_EMIT_NAME naming both", async () => {
    // Task's `closeRun` gives CloseRunTaskInput, and so does `close` of a service named RunTask.
    const task = TASK.replace("update :close", "update :closeRun");
    expect(await thrown({ "src/domain/work/task.mesh.mx": task, "src/domain/work/run-task.mesh.mx": service("RunTask", operation("close")) })).toMatchObject({
      code: "MESH_EMIT_NAME",
      message: "the type CloseRunTaskInput of entity work.Task and the type CloseRunTaskInput of service work.RunTask would both be exported as CloseRunTaskInput from #mesh/domain/work",
      position: { file: "src/domain/work/run-task.mesh.mx", line: 4, column: 0 },
    });
  });
  test("two operations whose input types would be spelled alike are MESH_EMIT_NAME naming both", async () => {
    expect(await thrown({ "src/domain/work/work.mesh.mx": service("Work", operation("fooBar") + operation("foo_bar")) })).toMatchObject({
      code: "MESH_EMIT_NAME",
      message: "Service work.Work would generate the type FooBarWorkInput twice: for :fooBar and for :foo_bar",
      position: { file: "src/domain/work/work.mesh.mx", line: 11, column: 2 },
      hint: "Rename one of the two operations",
    });
  });
  test("legal neighbours: one service name in two modules, and an operation named like an entity's action", async () => {
    const other = { "src/domain/other/task.mesh.mx": TASK, "src/domain/other/run.mesh.mx": RUN, "src/domain/other/work.mesh.mx": service("Work", operation("close")) };
    const generated = await generate(small({ "src/domain/work/work.mesh.mx": service("Work", operation("close")), ...other }), "/project");
    expect(generated.filter((file) => file.path.endsWith("work.service.ts")).map((file) => file.path)).toEqual([".mesh/domain/other/work.service.ts", ".mesh/domain/work/work.service.ts"]);
  });
});

describe("the generated service type-checks", () => {
  const use = [
    'import { Work, type HandOverWorkInput, type FinishWorkInput } from "./.mesh/domain/work/index";',
    'import { Billing } from "./.mesh/domain/orchestration/index";',
    'import type { Task } from "./.mesh/domain/work/index";',
    "export async function use(context: { actor: { id: string } }) {",
    "  const moved: Task = await Work.handOver({ task: \"t\", to: \"u\" }, context);",
    "  const withReason: HandOverWorkInput = { task: \"t\", to: \"u\", reason: null };",
    "  // @ts-expect-error `to` is required",
    "  await Work.handOver({ task: \"t\" }, context);",
    "  // @ts-expect-error no such field",
    "  await Work.handOver({ task: \"t\", to: \"u\", extra: 1 }, context);",
    "  const finished = await Work.finish({ task: \"t\" } satisfies FinishWorkInput, context);",
    "  const title: string = finished.done.title;",
    "  const by: string = finished.by;",
    "  const run = await Billing.close({}, context);",
    "  // @ts-expect-error the value is frozen and read-only",
    "  Work.handOver = Work.handOver;",
    "  return [moved, withReason, title, by, run];",
    "}",
    "",
  ].join("\n");

  /** The fixture written to a scratch project and generated there, with `context.ts` declaring an actor when `actor` is set. */
  const project = async (actor: boolean) => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-services-"));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const sources = await fixtureFiles();
    for (const [file, source] of Object.entries(sources)) await Bun.write(join(root, file), source);
    for (const helper of ["src/domain/work/labels.ts", "src/domain/orchestration/notes.ts"]) await Bun.write(join(root, helper), await readFile(join(FIXTURE, helper), "utf8"));
    const config = configOf(root, ".mesh");
    const files = await generateFiles({ document: documentOf(root, sources), config });
    await writeGeneratedFiles(files, config);
    await writeFile(join(root, ".mesh/schema.ts"), "export const tables: any = {};\n");
    await writeFile(join(root, "mesh.config.ts"), "export default { data: { kind: \"data-adapter\", name: \"memory\", build: \"./none\", options: {} } };\n");
    if (actor) await writeFile(join(root, "context.ts"), 'import "@meshfw/runtime";\ndeclare module "@meshfw/runtime" {\n  interface ActionContext {\n    actor: { id: string };\n  }\n}\n');
    const generated = files.filter((file) => file.path.endsWith(".ts")).map((file) => join(root, file.path));
    return { root, generated, checked: [...generated, join(root, "mesh.config.ts"), ...(actor ? [join(root, "context.ts")] : [])] };
  };

  test("with a declared actor: the method's result is the body's, the input type has the declared fields, a wrong input fails; no free global", async () => {
    const { root, generated, checked } = await project(true);
    await writeFile(join(root, "use.ts"), use);
    expect(await checkTypes(root, [...checked, join(root, "use.ts")])).toEqual({ code: 0, output: "" });
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { noEmit: true, strict: true, module: "esnext", moduleResolution: "bundler", target: "es2022", skipLibCheck: true, allowImportingTsExtensions: true, types: [] }, include: [".mesh/**/*.ts"] }));
    expect(await freeGlobals(join(root, "tsconfig.json"), generated)).toEqual([]);
  }, 60_000);

  test("without a declared actor, a body that reads `actor.id` fails tsc in the service file, as an entity's function does", async () => {
    const { root, checked } = await project(false);
    const result = await checkTypes(root, checked);
    expect(result.code).not.toBe(0);
    expect(result.output.split("\n").filter(Boolean)).toEqual([expect.stringMatching(/^\.mesh\/domain\/work\/work\.service\.ts\(\d+,\d+\): error TS18048: 'actor' is possibly 'undefined'\.$/)]);
  }, 60_000);

  // Ruling D68: a body is authored code, so it names JavaScript globals as any helper module does. The module also holds
  // entities named `Set`, `Error` and `Map`; a service that imports none of them reads the globals, bound inside each
  // function from `$globals.ts`, and one that imports the entity `Set` reads the entity under that name.
  test("a body that names globals binds each from $globals.ts, and reads the global even beside entities named Set, Error and Map", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-services-globals-"));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const named = (name: string) => `entity :${name}\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n${OPEN}`;
    const sources: Files = {
      "src/domain/shapes/task.mesh.mx": TASK,
      "src/domain/shapes/set.mesh.mx": named("Set"),
      "src/domain/shapes/error.mesh.mx": named("Error"),
      "src/domain/shapes/map.mesh.mx": named("Map"),
      "src/domain/shapes/tally.mesh.mx": [
        'import { Task } from "./task.mesh.mx"',
        "",
        "service :Tally",
        "  operation :collect",
        "    uses entity=Task actions=[:read]",
        "    input",
        "      string :words",
        "    run({ input }) {",
        '      const seen: Set<string> = new Set(input.words.split(" "))',
        "      const counts = new Map<string, number>()",
        '      for (const word of input.words.split(" ")) counts.set(word, (counts.get(word) ?? 0) + 1)',
        '      if (seen.size === 0) throw new Error("no words")',
        "      const error: Error = new Error(`${seen.size} distinct`)",
        "      const [first] = await Promise.all([Promise.resolve(Math.max(...counts.values()))])",
        "      const picked: Pick<{ max: number; min: number }, \"max\"> = { max: first }",
        "      return { distinct: [...seen].sort(), counts: Object.fromEntries(counts), max: picked.max, message: error.message, json: JSON.stringify(Array.from(seen).sort()) }",
        "    }",
        OPEN,
      ].join("\n"),
      "src/domain/shapes/bags.mesh.mx": [
        'import { Set } from "./set.mesh.mx"',
        "",
        "service :Bags",
        "  operation :count",
        "    uses entity=Set actions=[:read]",
        "    run({ context }) {",
        "      const bags: Set[] = await Set.read({}, context)",
        '      if (bags.length > 10) throw new Error("too many bags")',
        "      return bags.length",
        "    }",
        OPEN,
      ].join("\n"),
    };
    for (const [file, source] of Object.entries(sources)) await Bun.write(join(root, file), source);
    const config = configOf(root, ".mesh");
    const files = await generateFiles({ document: documentOf(root, sources), config });
    await writeGeneratedFiles(files, config);
    await writeFile(join(root, ".mesh/schema.ts"), "export const tables: any = {};\n");
    await writeFile(join(root, "mesh.config.ts"), "export default { data: { kind: \"data-adapter\", name: \"memory\", build: \"./none\", options: {} } };\n");

    const tally = files.find((file) => file.path === ".mesh/domain/shapes/tally.service.ts")!.contents;
    // Each global the body reads is bound inside its function, the values and the types it names; `Promise` is read as a
    // value here, so it is imported as one.
    const globalsImport = tally.match(/import \{([^}]*)\} from "\.\.\/\.\.\/\$globals";/)?.[1]?.split(",").map((name) => name.trim()).filter(Boolean);
    expect(globalsImport).toEqual(["$Array", "$Error", "$JSON", "$Map", "$Math", "$Object", "type $Pick", "$Promise", "$Set"]);
    for (const binding of ["const Array = $Array;", "const Error = $Error;", "const JSON = $JSON;", "const Map = $Map;", "const Math = $Math;", "const Object = $Object;", "const Promise = $Promise;", "const Set = $Set;", "type Error = $Error;", "type Set<T> = $Set<T>;", "type Pick<T, K extends keyof T> = $Pick<T, K>;"])
      expect(tally).toContain(binding);
    // No entity of the module is imported: the names are the globals'.
    expect(tally).not.toMatch(/\$shapes\$(Set|Error|Map)\$/);
    const bags = files.find((file) => file.path === ".mesh/domain/shapes/bags.service.ts")!.contents;
    // Here `Set` is the imported entity, bound to its value and record type; `Error` is still the global.
    expect(bags).toContain("const Set: typeof $shapes$Set$value = $shapes$Set$value;");
    expect(bags).toContain("type Set = $shapes$Set$Record;");
    expect(bags).toContain("const Error = $Error;");
    expect(bags).not.toMatch(/(?<![\w$])\$Set(?![\w$])/);

    await writeFile(join(root, "use.ts"), [
      'import { Bags, Tally } from "./.mesh/domain/shapes/index";',
      "export async function use() {",
      '  const { distinct, counts, max, message, json } = await Tally.collect({ words: "a b a" });',
      "  const names: string[] = distinct;",
      "  const n: number = max;",
      "  const tally: { [word: string]: number } = counts;",
      "  const bags: number = await Bags.count({});",
      "  return [names, n, tally, message.length, json.length, bags];",
      "}",
      "",
    ].join("\n"));
    const generated = files.filter((file) => file.path.endsWith(".ts")).map((file) => join(root, file.path));
    expect(await checkTypes(root, [...generated, join(root, "mesh.config.ts"), join(root, "use.ts")])).toEqual({ code: 0, output: "" });
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { noEmit: true, strict: true, module: "esnext", moduleResolution: "bundler", target: "es2022", skipLibCheck: true, allowImportingTsExtensions: true, types: [] }, include: [".mesh/**/*.ts"] }));
    expect(await freeGlobals(join(root, "tsconfig.json"), generated)).toEqual([]);
  }, 60_000);

  // Bead mesh-3sqv (D70 follow-up): an authored body may name any type of the TypeScript library, not only the ones
  // `GLOBAL_ALIASES` lists. Each one it names is bound inside the function to `$lib$<name>`, which `$globals.ts` exports
  // only because some function binds it, with the library types its parameters name (`ArrayBufferLike`). The module holds
  // an entity named `Record`: a body that does not import it reads the library's `Record`, one that does reads the entity.
  test("a body that names library types outside GLOBAL_ALIASES binds each, beside an entity named Record", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-services-library-"));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const named = (name: string) => `entity :${name}\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n${OPEN}`;
    const sources: Files = {
      "src/domain/shapes/task.mesh.mx": [
        "entity :Task table=\"tasks\"",
        "  attributes",
        "    uuid :id primary-key",
        "    string :title",
        "  actions auto=[:read]",
        "    update :close",
        "      do",
        "        run [after=:write] ({ self }) {",
        "          const words: ReadonlyArray<string> = self.title.split(\" \")",
        "          const seen: Record<string, true> = {}",
        "          for (const word of words) seen[word] = true",
        "          const it: Iterable<string> = words",
        "          return [...it].length",
        "        }",
        OPEN,
      ].join("\n"),
      "src/domain/shapes/record.mesh.mx": named("Record"),
      "src/domain/shapes/tally.mesh.mx": [
        'import { Task } from "./task.mesh.mx"',
        "",
        "service :Tally",
        "  operation :collect",
        "    uses entity=Task actions=[:read]",
        "    input",
        "      string :words",
        "    run({ input }) {",
        '      const words: ReadonlyArray<string> = input.words.split(" ")',
        "      const counts: Record<string, number> = {}",
        "      for (const word of words) counts[word] = (counts[word] ?? 0) + 1",
        "      const pairs: ReadonlyMap<string, number> = new Map(Object.entries(counts))",
        "      const bytes: Uint8Array | null = null",
        "      const later: Awaited<PromiseLike<number>> = await Promise.resolve(bytes === null ? words.length : 0)",
        "      const partial: Partial<Readonly<{ max: number }>> = { max: later }",
        "      const keys: Array<keyof typeof counts> = Object.keys(counts)",
        "      return { counts, size: pairs.size, max: partial.max ?? 0, keys }",
        "    }",
        OPEN,
      ].join("\n"),
      "src/domain/shapes/records.mesh.mx": [
        'import { Record } from "./record.mesh.mx"',
        "",
        "service :Records",
        "  operation :count",
        "    uses entity=Record actions=[:read]",
        "    run({ context }) {",
        "      const rows: ReadonlyArray<Record> = await Record.read({}, context)",
        "      return rows.length",
        "    }",
        OPEN,
      ].join("\n"),
    };
    for (const [file, source] of Object.entries(sources)) await Bun.write(join(root, file), source);
    const config = configOf(root, ".mesh");
    const files = await generateFiles({ document: documentOf(root, sources), config });
    await writeGeneratedFiles(files, config);
    await writeFile(join(root, ".mesh/schema.ts"), "export const tables: any = {};\n");
    await writeFile(join(root, "mesh.config.ts"), "export default { data: { kind: \"data-adapter\", name: \"memory\", build: \"./none\", options: {} } };\n");
    // Whitespace runs as one space: the formatter wraps a long binding.
    const contents = (path: string) => files.find((file) => file.path === path)!.contents.replace(/\s+/g, " ");

    const tally = contents(".mesh/domain/shapes/tally.service.ts");
    for (const binding of [
      "type ReadonlyArray<T> = $lib$ReadonlyArray<T>;",
      "type Record<K extends keyof any, T> = $lib$Record<K, T>;",
      "type ReadonlyMap<K, V> = $lib$ReadonlyMap<K, V>;",
      "type Uint8Array<TArrayBuffer extends $lib$ArrayBufferLike = $lib$ArrayBufferLike> = $lib$Uint8Array<TArrayBuffer>;",
      "type Awaited<T> = $lib$Awaited<T>;",
      "type PromiseLike<T> = $lib$PromiseLike<T>;",
      "type Readonly<T> = $lib$Readonly<T>;",
      // The listed globals keep their own aliases.
      "type Partial<T> = $Partial<T>;",
      "type Array<T> = $Array<T>;",
    ]) expect(tally).toContain(binding);
    expect(tally).not.toMatch(/\$shapes\$Record\$/);
    const globalsImport = tally.match(/import \{([^}]*)\} from "\.\.\/\.\.\/\$globals";/)?.[1]?.split(",").map((name) => name.trim()).filter(Boolean);
    expect(globalsImport).toEqual(expect.arrayContaining(["type $lib$ArrayBufferLike", "type $lib$Awaited", "type $lib$PromiseLike", "type $lib$Readonly", "type $lib$ReadonlyArray", "type $lib$ReadonlyMap", "type $lib$Record", "type $lib$Uint8Array"]));

    // Here `Record` is the imported entity; `ReadonlyArray` is still the library's.
    const records = contents(".mesh/domain/shapes/records.service.ts");
    expect(records).toContain("type Record = $shapes$Record$Record;");
    expect(records).toContain("type ReadonlyArray<T> = $lib$ReadonlyArray<T>;");
    expect(records).not.toContain("$lib$Record");

    // An entity's plain step binds them the same way, in its expressions file.
    const expressions = contents(".mesh/domain/shapes/task.expressions.ts");
    for (const binding of ["type ReadonlyArray<T> = $lib$ReadonlyArray<T>;", "type Record<K extends keyof any, T> = $lib$Record<K, T>;", "type Iterable<T, TReturn = any, TNext = any> = $lib$Iterable<T, TReturn, TNext>;"])
      expect(expressions).toContain(binding);

    // `$globals.ts` exports each library alias some function binds, and no other.
    const globals = contents(".mesh/$globals.ts");
    for (const alias of [
      "export type $lib$Record<K extends keyof any, T> = Record<K, T>;",
      "export type $lib$ArrayBufferLike = ArrayBufferLike;",
      "export type $lib$Uint8Array<TArrayBuffer extends ArrayBufferLike = ArrayBufferLike> = Uint8Array<TArrayBuffer>;",
      "export type $lib$Iterable<T, TReturn = any, TNext = any> = Iterable<T, TReturn, TNext>;",
    ]) expect(globals).toContain(alias);
    expect(globals.match(/\$lib\$\w+(?=[<\s=])/g)?.filter((name, i, all) => all.indexOf(name) === i).sort()).toEqual([
      "$lib$ArrayBufferLike", "$lib$Awaited", "$lib$Iterable", "$lib$PromiseLike", "$lib$Readonly", "$lib$ReadonlyArray", "$lib$ReadonlyMap", "$lib$Record", "$lib$Uint8Array",
    ]);

    await writeFile(join(root, "use.ts"), [
      'import { Records, Tally } from "./.mesh/domain/shapes/index";',
      "export async function use() {",
      '  const { counts, size, max, keys } = await Tally.collect({ words: "a b a" });',
      "  const n: number = counts.a! + size + max + keys.length;",
      "  const rows: number = await Records.count({});",
      "  return n + rows;",
      "}",
      "",
    ].join("\n"));
    const generated = files.filter((file) => file.path.endsWith(".ts")).map((file) => join(root, file.path));
    expect(await checkTypes(root, [...generated, join(root, "mesh.config.ts"), join(root, "use.ts")])).toEqual({ code: 0, output: "" });
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { noEmit: true, strict: true, module: "esnext", moduleResolution: "bundler", target: "es2022", skipLibCheck: true, allowImportingTsExtensions: true, types: [] }, include: [".mesh/**/*.ts"] }));
    expect(await freeGlobals(join(root, "tsconfig.json"), generated)).toEqual([]);
  }, 60_000);

  // Bead mesh-6d59: an authored body may read any global value the project's type files declare (`library-values.ts`:
  // the TypeScript library's ECMAScript files and `bun-types`), not only `GLOBAL_ALIASES`. Each one it reads is bound inside
  // the function to `$lib$<name>`; a class named in a type too (`WeakMap`) is bound both ways under one import. A local of
  // the body hides the global, and in a file that imports the module's entity `URL` the name is the entity.
  test("a body that reads global values outside GLOBAL_ALIASES binds each, beside an entity named URL", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-services-values-"));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const sources: Files = {
      "src/domain/web/url.mesh.mx": `entity :URL\n  attributes\n    uuid :id primary-key\n    string :href\n  actions auto=[:read]\n${OPEN}`,
      "src/domain/web/note.mesh.mx": `entity :Note\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n${OPEN}`,
      "src/domain/web/measure.mesh.mx": [
        'import { Note } from "./note.mesh.mx"',
        "",
        "service :Measure",
        "  operation :text",
        "    uses entity=Note actions=[:read]",
        "    input",
        "      string :text",
        "    run({ input }) {",
        "      const weights: WeakMap<object, number> = new WeakMap()",
        "      const key = {}",
        "      weights.set(key, new TextEncoder().encode(input.text).length)",
        "      queueMicrotask(() => {})",
        "      void Note",
        "      const TextDecoder = (bytes: number) => bytes",
        '      return { bytes: TextDecoder(weights.get(key) ?? 0), host: new URL("https://mesh.saulo.tech/x").host, id: crypto.randomUUID().length }',
        "    }",
        OPEN,
      ].join("\n"),
      "src/domain/web/links.mesh.mx": [
        'import { URL } from "./url.mesh.mx"',
        "",
        "service :Links",
        "  operation :count",
        "    uses entity=URL actions=[:read]",
        "    run({ context }) {",
        "      const rows = await URL.read({}, context)",
        "      return new TextEncoder().encode(rows.map((row) => row.href).join()).length",
        "    }",
        OPEN,
      ].join("\n"),
    };
    for (const [file, source] of Object.entries(sources)) await Bun.write(join(root, file), source);
    const config = configOf(root, ".mesh");
    const files = await generateFiles({ document: documentOf(root, sources), config });
    await writeGeneratedFiles(files, config);
    await writeFile(join(root, ".mesh/schema.ts"), "export const tables: any = {};\n");
    await writeFile(join(root, "mesh.config.ts"), "export default { data: { kind: \"data-adapter\", name: \"memory\", build: \"./none\", options: {} } };\n");
    const contents = (path: string) => files.find((file) => file.path === path)!.contents.replace(/\s+/g, " ");

    const measure = contents(".mesh/domain/web/measure.service.ts");
    for (const binding of [
      "const WeakMap = $lib$WeakMap;",
      "const TextEncoder = $lib$TextEncoder;",
      "const queueMicrotask = $lib$queueMicrotask;",
      "const URL = $lib$URL;",
      "const crypto = $lib$crypto;",
      "type WeakMap<K extends $lib$WeakKey, V> = $lib$WeakMap<K, V>;",
    ]) expect(measure).toContain(binding);
    // The body's own `TextDecoder` hides the global: nothing binds it.
    expect(measure).not.toContain("$lib$TextDecoder");
    const measureImport = measure.match(/import \{([^}]*)\} from "\.\.\/\.\.\/\$globals";/)?.[1]?.split(",").map((name) => name.trim()).filter(Boolean);
    expect(measureImport?.filter((name) => name.includes("$lib$")).sort())
      .toEqual(["$lib$TextEncoder", "$lib$URL", "$lib$WeakMap", "$lib$crypto", "$lib$queueMicrotask", "type $lib$WeakKey"]);

    // Here `URL` is the imported entity; `TextEncoder` is still the global.
    const links = contents(".mesh/domain/web/links.service.ts");
    expect(links).toContain("const TextEncoder = $lib$TextEncoder;");
    expect(links).not.toContain("$lib$URL");

    // `$globals.ts` exports each value some function binds, and `WeakMap` both as a value and as a type.
    const globals = contents(".mesh/$globals.ts");
    for (const alias of [
      "export const $lib$WeakMap = WeakMap;",
      "export type $lib$WeakMap<K extends WeakKey, V> = WeakMap<K, V>;",
      "export type $lib$WeakKey = WeakKey;",
      "export const $lib$TextEncoder = TextEncoder;",
      "export const $lib$URL = URL;",
      "export const $lib$crypto = crypto;",
      "export const $lib$queueMicrotask = queueMicrotask;",
    ]) expect(globals).toContain(alias);
    expect(globals).not.toContain("$lib$TextDecoder");

    await writeFile(join(root, "use.ts"), [
      'import { Links, Measure } from "./.mesh/domain/web/index";',
      "export async function use() {",
      '  const { bytes, host, id } = await Measure.text({ text: "café" });',
      "  const n: number = bytes + host.length + id + (await Links.count({}));",
      "  return n;",
      "}",
      "",
    ].join("\n"));
    const generated = files.filter((file) => file.path.endsWith(".ts")).map((file) => join(root, file.path));
    expect(await checkTypes(root, [...generated, join(root, "mesh.config.ts"), join(root, "use.ts")])).toEqual({ code: 0, output: "" });
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { noEmit: true, strict: true, module: "esnext", moduleResolution: "bundler", target: "es2022", skipLibCheck: true, allowImportingTsExtensions: true, types: ["bun"] }, include: [".mesh/**/*.ts"] }));
    expect(await freeGlobals(join(root, "tsconfig.json"), generated)).toEqual([]);
  }, 60_000);

  // Bead mesh-fmat: an authored body may also name, as a type, every type the files of `bun-types` declare globally
  // (`library-types.ts`: `TextEncoder`, `Headers`, `ReadableStream`), as it may read their values (bead mesh-6d59). Each
  // one it names is bound inside the function to `$lib$<name>`; a class read as a value too shares the one import. A type
  // the body declares itself hides the global, and the free-globals guard finds no global in the generated tree.
  test("a body that names Bun's global types binds each, and the generated tree names no global", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-services-bun-types-"));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const sources: Files = {
      "src/domain/web/note.mesh.mx": `entity :Note\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n${OPEN}`,
      "src/domain/web/encode.mesh.mx": [
        'import { Note } from "./note.mesh.mx"',
        "",
        "service :Encode",
        "  operation :text",
        "    uses entity=Note actions=[:read]",
        "    input",
        "      string :text",
        "    run({ input }) {",
        "      void Note",
        "      let e: TextEncoder = new TextEncoder()",
        '      const headers: Headers = new Headers({ "content-type": "text/plain" })',
        "      const stream: ReadableStream<Uint8Array> | null = null",
        "      const params: URLSearchParams | undefined = undefined",
        "      type Blob = { size: number }",
        "      const blob: Blob = { size: 1 }",
        '      return { bytes: e.encode(input.text).length, type: headers.get("content-type") ?? "", open: stream === null && params === undefined, size: blob.size }',
        "    }",
        OPEN,
      ].join("\n"),
    };
    for (const [file, source] of Object.entries(sources)) await Bun.write(join(root, file), source);
    const config = configOf(root, ".mesh");
    const files = await generateFiles({ document: documentOf(root, sources), config });
    await writeGeneratedFiles(files, config);
    await writeFile(join(root, ".mesh/schema.ts"), "export const tables: any = {};\n");
    await writeFile(join(root, "mesh.config.ts"), "export default { data: { kind: \"data-adapter\", name: \"memory\", build: \"./none\", options: {} } };\n");
    const contents = (path: string) => files.find((file) => file.path === path)!.contents.replace(/\s+/g, " ");

    const encode = contents(".mesh/domain/web/encode.service.ts");
    for (const binding of [
      "const TextEncoder = $lib$TextEncoder;",
      "const Headers = $lib$Headers;",
      "type TextEncoder = $lib$TextEncoder;",
      "type Headers = $lib$Headers;",
      "type ReadableStream<R = any> = $lib$ReadableStream<R>;",
      "type URLSearchParams = $lib$URLSearchParams;",
    ]) expect(encode).toContain(binding);
    // The body's own `Blob` hides the global type: nothing binds it.
    expect(encode).not.toContain("$lib$Blob");

    const globals = contents(".mesh/$globals.ts");
    for (const alias of [
      "export const $lib$TextEncoder = TextEncoder;",
      "export type $lib$TextEncoder = TextEncoder;",
      "export const $lib$Headers = Headers;",
      "export type $lib$Headers = Headers;",
      "export type $lib$ReadableStream<R = any> = ReadableStream<R>;",
      "export type $lib$URLSearchParams = URLSearchParams;",
    ]) expect(globals).toContain(alias);
    expect(globals).not.toContain("$lib$Blob");

    await writeFile(join(root, "use.ts"), [
      'import { Encode } from "./.mesh/domain/web/index";',
      "export async function use() {",
      '  const { bytes, type, open, size } = await Encode.text({ text: "café" });',
      "  const n: number = bytes + type.length + size + (open ? 1 : 0);",
      "  return n;",
      "}",
      "",
    ].join("\n"));
    const generated = files.filter((file) => file.path.endsWith(".ts")).map((file) => join(root, file.path));
    expect(await checkTypes(root, [...generated, join(root, "mesh.config.ts"), join(root, "use.ts")])).toEqual({ code: 0, output: "" });
    await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { noEmit: true, strict: true, module: "esnext", moduleResolution: "bundler", target: "es2022", skipLibCheck: true, allowImportingTsExtensions: true, types: ["bun"] }, include: [".mesh/**/*.ts"] }));
    expect(await freeGlobals(join(root, "tsconfig.json"), generated)).toEqual([]);
  }, 60_000);

  // Design section 8's edge cases: a service in the domain root module, and operations named like a reserved word or an
  // `Object.prototype` member. Such a key once took its contextual type from Object, so the policy kinds widened to string.
  test("a service in the domain root module with operations `toString`, `constructor` and `delete`: the root barrel exports it, and each method has its body's result", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-services-root-"));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const body = (name: string, result: string) => `  operation :${name}\n    uses entity=Task actions=[:read]\n    run() {\n      return ${result}\n    }\n`;
    const sources: Files = {
      "src/domain/task.mesh.mx": TASK,
      "src/domain/ops.mesh.mx": `import { Task } from "./task.mesh.mx"\n\nservice :Ops\n${body("toString", "1")}${body("constructor", '"made"')}${body("delete", "true")}${OPEN}`,
    };
    for (const [file, source] of Object.entries(sources)) await Bun.write(join(root, file), source);
    const config = configOf(root, ".mesh");
    const files = await generateFiles({ document: documentOf(root, sources), config });
    await writeGeneratedFiles(files, config);
    await writeFile(join(root, ".mesh/schema.ts"), "export const tables: any = {};\n");
    await writeFile(join(root, "mesh.config.ts"), "export default { data: { kind: \"data-adapter\", name: \"memory\", build: \"./none\", options: {} } };\n");
    expect(files.find((file) => file.path === ".mesh/domain/index.ts")!.contents).toContain('export { Ops } from "./ops.service";');
    await writeFile(join(root, "use.ts"), [
      'import { Ops } from "./.mesh/domain/index";',
      "export async function use() {",
      "  const n: number = await Ops.toString({});",
      "  const s: string = await Ops.constructor({});",
      "  const b: boolean = await Ops.delete({});",
      "  // @ts-expect-error the result is the body's",
      "  const wrong: string = await Ops.toString({});",
      "  return [n, s, b, wrong];",
      "}",
      "",
    ].join("\n"));
    const generated = files.filter((file) => file.path.endsWith(".ts")).map((file) => join(root, file.path));
    expect(await checkTypes(root, [...generated, join(root, "mesh.config.ts"), join(root, "use.ts")])).toEqual({ code: 0, output: "" });
  }, 60_000);
});
