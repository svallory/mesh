// The globals tables list everything the TypeScript library declares up to esnext, while a Mesh project compiles against
// its `typescript.target` (beads mesh-g46u, mesh-yh69; rulings D78, D80), tsc's own default when mesh.config.ts sets none.
// A body that names a newer global fails the Mesh build with mesh_expression_free_variable instead of building and then failing
// `tsc` in `$globals.ts`.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { libraryDirectory, isEcmaScriptLib } from "../scripts/library-types.ts";
import { buildModel } from "../src/front-end/build.ts";
import { LIBRARY_VALUES } from "../src/library-values.ts";
import { DEFAULT_TARGET, ES_TARGETS, esTarget, libEdition, projectLib, type EsTarget } from "../src/project-lib.ts";
import { EmitError, generateFiles } from "../src/typescript/emit.ts";
import { LIBRARY_TYPES } from "../src/typescript/library-types.ts";
import { newerTypes } from "../src/typescript/views/globals.ts";
import { configOf } from "./generated.ts";
import { closeTypeServer } from "./type-server.ts";

afterAll(closeTypeServer);

const repo = resolve(import.meta.dir, "../../..");

describe("the project's lib", () => {
  test("the default is the target the installed tsc uses when a tsconfig sets none", () => {
    // `tsc --all` lists every option with its default; under `--target` it prints `default: es2025` for TypeScript 7.0.
    const all = Bun.spawnSync([join(repo, "node_modules/.bin/tsc"), "--all"]).stdout.toString();
    const target = /^--target\b[\s\S]*?^default: (\S+)$/m.exec(all)?.[1];
    expect(target).toBeDefined();
    expect(esTarget(target)).toBe(DEFAULT_TARGET);
  });

  test("the default is what tsconfig.base.json, which the examples extend, names", () => {
    const base = JSON.parse(readFileSync(resolve(repo, "tsconfig.base.json"), "utf8"));
    expect(base.compilerOptions.lib.map((lib: string) => lib.toLowerCase())).toEqual([DEFAULT_TARGET.toLowerCase()]);
    expect(base.compilerOptions.target.toLowerCase()).toBe(DEFAULT_TARGET.toLowerCase());
  });

  test("a target is read in any case and spelled as Mesh spells it; anything else names none", () => {
    expect(esTarget("es2024")).toBe("ES2024");
    expect(esTarget("ESNEXT")).toBe("ESNext");
    expect(esTarget("ES2025")).toBe("ES2025");
    for (const value of ["ES2021", "ES5", "es6", "latest", "", 2025, null, undefined]) expect(esTarget(value)).toBeUndefined();
  });

  for (const target of ES_TARGETS) test(`under ${target}, holds exactly the library files that lib.${target.toLowerCase()}.d.ts loads`, () => {
    const dir = libraryDirectory();
    const loaded = new Set<string>();
    const load = (lib: string) => {
      const file = `lib.${lib}.d.ts`;
      if (loaded.has(file)) return;
      loaded.add(file);
      for (const match of readFileSync(join(dir, file), "utf8").matchAll(/\/\/\/ <reference lib="([^"]+)" \/>/g)) load(match[1]!);
    };
    load(target.toLowerCase());
    const lib = projectLib(target);
    const files = readdirSync(dir).filter(isEcmaScriptLib);
    expect(files.filter(lib.includes).sort()).toEqual(files.filter((file) => loaded.has(file)).sort());
    // Every type the project's lib loads names only types it loads too, so `$globals.ts` can export them.
    for (const entry of LIBRARY_TYPES.values()) if (lib.includes(entry.lib)) for (const dep of entry.deps) expect(lib.includes(LIBRARY_TYPES.get(dep)!.lib)).toBe(true);
  });

  test("tags each global with the oldest file that declares it, and a Bun global loads under every lib", () => {
    expect(libEdition("lib.es5.d.ts")).toBe(2009);
    expect(libEdition("lib.decorators.legacy.d.ts")).toBe(2009);
    expect(libEdition("lib.es2025.float16.d.ts")).toBe(2025);
    expect(libEdition("lib.esnext.temporal.d.ts")).toBe(Infinity);
    expect(libEdition("bun-types/globals.d.ts")).toBe(0);
    expect(() => libEdition("lib.dom.d.ts")).toThrow();
    // `Intl` is declared in lib.es5.d.ts and extended by later files.
    expect(LIBRARY_VALUES.get("Intl")).toBe("lib.es5.d.ts");
    expect(LIBRARY_VALUES.get("Temporal")).toBe("lib.esnext.temporal.d.ts");
    expect(LIBRARY_TYPES.get("Uint8Array")?.lib).toBe("lib.es5.d.ts");
    expect(LIBRARY_TYPES.get("Float16Array")?.lib).toBe("lib.es2025.float16.d.ts");
    expect(newerTypes(projectLib("ES2024")).get("Float16Array")).toBe("lib.es2025.float16.d.ts");
    expect(newerTypes(projectLib("ES2025")).has("Float16Array")).toBe(false);
    expect(newerTypes(projectLib("ES2025")).get("Disposable")).toBe("lib.esnext.disposable.d.ts");
    expect(newerTypes(projectLib("ESNext")).size).toBe(0);
    expect(newerTypes(projectLib("ES2022")).has("Uint8Array")).toBe(false);
  });
});

const OPEN = "  policies\n    policy :everyone\n      authorize-if=() => true\n";
const TASK = `entity :Task table="tasks"\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n${OPEN}`;
/** A service whose one operation runs `body` (lines indented under `run`). */
const service = (body: string, imports = "") => ({
  "src/domain/work/task.mesh.mx": TASK,
  "src/domain/work/clock.mesh.mx": `${imports}import { Task } from "./task.mesh.mx"\n\nservice :Clock\n  operation :tick\n    uses entity=Task actions=[:read]\n    run() {\n${body}\n    }\n${OPEN}`,
});
const build = (files: Record<string, string>, root = "/project", target?: EsTarget) =>
  buildModel({ root, domainRoot: "src/domain", files: Object.entries(files).map(([file, source]) => ({ file, source })), ...(target ? { target } : {}) });
const errors = (files: Record<string, string>, root?: string, target?: EsTarget) => build(files, root, target).diagnostics.filter((d) => d.severity === "error");
/** The generated files of `files` built and emitted under `target` (the default when left out). */
const emit = (files: Record<string, string>, target?: EsTarget) => {
  const built = build(files, "/project", target);
  expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return generateFiles({ document: built.document!, config: { ...configOf("/project", ".mesh"), ...(target ? { target } : {}) } });
};
const entity = (body: string) => `entity :Task table="tasks"\n  attributes\n    uuid :id primary-key\n    integer :size\n  actions auto=[:read]\n    update :grow\n      do\n        set\n          &size=() => ${body}\n${OPEN}`;

describe("a global newer than the project's lib", () => {
  test("read as a value is mesh_expression_free_variable naming its lib file and the target that loads it", () => {
    const [error, ...rest] = errors(service("      return Temporal.Now.instant().epochMilliseconds"));
    expect(rest).toEqual([]);
    expect(error).toMatchObject({
      code: "mesh_expression_free_variable",
      message: "`Temporal` is a JavaScript global newer than the project's library: TypeScript declares it in `lib.esnext.temporal.d.ts`, and this project compiles against ES2025",
      hint: 'use a global of ES2025 or earlier, set `typescript: { target: "ESNext" }` in mesh.config.ts, or import an implementation of `Temporal` from a helper module',
    });
    expect(error!.position.line).toBe(7);
  });

  test("read as a value in an entity's function is refused the same way; one of the project's lib is not", () => {
    const float16 = { "src/domain/work/task.mesh.mx": entity("new Float16Array(2).length") };
    expect(errors(float16, undefined, "ES2024").map((d) => d.code)).toEqual(["mesh_expression_free_variable"]);
    expect(errors(float16, undefined, "ES2024")[0]!.message).toContain("this project compiles against ES2024");
    expect(errors({ "src/domain/work/task.mesh.mx": entity("new Uint8Array(2).length") }, undefined, "ES2022")).toEqual([]);
  });

  test("a project whose target is ES2025, the default, reads Float16Array; one on ESNext reads Temporal", async () => {
    const float16 = { "src/domain/work/task.mesh.mx": entity("new Float16Array(2).length") };
    expect(errors(float16)).toEqual([]);
    expect(errors(float16, undefined, "ES2025")).toEqual([]);
    expect(errors(service("      return Temporal.Now.instant().epochMilliseconds"), undefined, "ESNext")).toEqual([]);
    // The plain function binds it to its alias, which `$globals.ts` exports.
    const files = await emit(service("      const halves: Float16Array = new Float16Array(2)\n      return halves.length"), "ES2025");
    const clock = files.find((file) => file.path.endsWith("clock.service.ts"))!.contents;
    expect(clock).toContain("const Float16Array = $lib$Float16Array;");
    expect(clock).toContain("type Float16Array");
    const globals = files.find((file) => file.path.endsWith("$globals.ts"))!.contents;
    expect(globals).toContain("export const $lib$Float16Array = Float16Array;");
  });

  test("a local or an import under its name hides it", () => {
    expect(errors(service("      const Temporal = { now: 1 }\n      return Temporal.now"))).toEqual([]);
    // A helper is resolved on disk, so this project has one.
    const root = mkdtempSync(join(tmpdir(), "mesh-project-lib-"));
    try {
      writeFileSync(join(root, "temporal.ts"), "export const Temporal = { now: 1 };\n");
      expect(errors(service("      return Temporal.now", 'import { Temporal } from "../../../temporal.ts"\n'), root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("named as a type fails the emit with mesh_expression_free_variable naming its lib file", async () => {
    const error = await emit(service("      const halves: Float16Array | null = null\n      return halves"), "ES2024").then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(EmitError);
    expect((error as EmitError).diagnostic).toMatchObject({
      code: "mesh_expression_free_variable",
      message: "`Float16Array` is a JavaScript global newer than the project's library: TypeScript declares it in `lib.es2025.float16.d.ts`, and this project compiles against ES2024",
      hint: 'use a type of ES2024 or earlier, set `typescript: { target: "ES2025" }` in mesh.config.ts, or import a type named `Float16Array` from a helper module',
    });
  });

  test("a type of the project's lib, or a local type under a newer one's name, builds and binds as before", async () => {
    for (const body of ["      const bytes: Uint8Array | null = null\n      return bytes", "      type Float16Array = number[]\n      const halves: Float16Array = []\n      return halves"]) {
      const files = await emit(service(body), "ES2024");
      const clock = files.find((file) => file.path.endsWith("clock.service.ts"))!.contents;
      expect(clock).not.toContain("$lib$Float16Array");
      if (body.includes("Uint8Array")) expect(clock).toContain("$lib$Uint8Array");
    }
  });
});
