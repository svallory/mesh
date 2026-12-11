// The globals tables list everything the TypeScript library declares up to esnext, while a Mesh project compiles against
// `PROJECT_LIB` (bead mesh-g46u). A body that names a newer global fails the Mesh build with MESH_EXPR_FREE_VARIABLE
// instead of building and then failing `tsc` in `$globals.ts`.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { libraryDirectory, isEcmaScriptLib } from "../scripts/library-types.ts";
import { buildModel } from "../src/front-end/build.ts";
import { LIBRARY_VALUES } from "../src/library-values.ts";
import { inProjectLib, libEdition, PROJECT_LIB } from "../src/project-lib.ts";
import { EmitError, generateFiles } from "../src/typescript/emit.ts";
import { LIBRARY_TYPES } from "../src/typescript/library-types.ts";
import { NEWER_TYPES } from "../src/typescript/views/globals.ts";
import { configOf } from "./generated.ts";
import { closeTypeServer } from "./type-server.ts";

afterAll(closeTypeServer);

describe("the project's lib", () => {
  test("is the lib of tsconfig.base.json, which the examples extend", () => {
    const base = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../tsconfig.base.json"), "utf8"));
    expect(base.compilerOptions.lib.map((lib: string) => lib.toLowerCase())).toEqual([PROJECT_LIB.toLowerCase()]);
  });

  test("holds exactly the library files that lib.<PROJECT_LIB>.d.ts loads", () => {
    const dir = libraryDirectory();
    const loaded = new Set<string>();
    const load = (lib: string) => {
      const file = `lib.${lib}.d.ts`;
      if (loaded.has(file)) return;
      loaded.add(file);
      for (const match of readFileSync(join(dir, file), "utf8").matchAll(/\/\/\/ <reference lib="([^"]+)" \/>/g)) load(match[1]!);
    };
    load(PROJECT_LIB.toLowerCase());
    const files = readdirSync(dir).filter(isEcmaScriptLib);
    expect(files.filter(inProjectLib).sort()).toEqual(files.filter((file) => loaded.has(file)).sort());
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
    expect(NEWER_TYPES.get("Float16Array")).toBe("lib.es2025.float16.d.ts");
    expect(NEWER_TYPES.has("Uint8Array")).toBe(false);
    // Every type the project's lib loads names only types it loads too, so `$globals.ts` can export them.
    for (const entry of LIBRARY_TYPES.values()) if (inProjectLib(entry.lib)) for (const dep of entry.deps) expect(inProjectLib(LIBRARY_TYPES.get(dep)!.lib)).toBe(true);
  });
});

const OPEN = "  policies\n    policy :everyone\n      authorize-if=() => true\n";
const TASK = `entity :Task table="tasks"\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n${OPEN}`;
/** A service whose one operation runs `body` (lines indented under `run`). */
const service = (body: string, imports = "") => ({
  "src/domain/work/task.mesh.mx": TASK,
  "src/domain/work/clock.mesh.mx": `${imports}import { Task } from "./task.mesh.mx"\n\nservice :Clock\n  operation :tick\n    uses entity=Task actions=[:read]\n    run() {\n${body}\n    }\n${OPEN}`,
});
const build = (files: Record<string, string>, root = "/project") =>
  buildModel({ root, domainRoot: "src/domain", files: Object.entries(files).map(([file, source]) => ({ file, source })) });
const errors = (files: Record<string, string>, root?: string) => build(files, root).diagnostics.filter((d) => d.severity === "error");

describe("a global newer than the project's lib", () => {
  test("read as a value is MESH_EXPR_FREE_VARIABLE naming its lib file", () => {
    const [error, ...rest] = errors(service("      return Temporal.Now.instant().epochMilliseconds"));
    expect(rest).toEqual([]);
    expect(error).toMatchObject({
      code: "MESH_EXPR_FREE_VARIABLE",
      message: `\`Temporal\` is a JavaScript global newer than the project's library: TypeScript declares it in \`lib.esnext.temporal.d.ts\`, and a Mesh project compiles against ${PROJECT_LIB}`,
      hint: `use a global of ${PROJECT_LIB} or earlier, or import an implementation of \`Temporal\` from a helper module`,
    });
    expect(error!.position.line).toBe(7);
  });

  test("read as a value in an entity's function is refused the same way; one of the project's lib is not", () => {
    const entity = (body: string) => `entity :Task table="tasks"\n  attributes\n    uuid :id primary-key\n    integer :size\n  actions auto=[:read]\n    update :grow\n      do\n        set\n          &size=() => ${body}\n${OPEN}`;
    expect(errors({ "src/domain/work/task.mesh.mx": entity("new Float16Array(2).length") }).map((d) => d.code)).toEqual(["MESH_EXPR_FREE_VARIABLE"]);
    expect(errors({ "src/domain/work/task.mesh.mx": entity("new Uint8Array(2).length") })).toEqual([]);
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

  test("named as a type fails the emit with MESH_EXPR_FREE_VARIABLE naming its lib file", async () => {
    const files = service("      const halves: Float16Array | null = null\n      return halves");
    const built = build(files);
    expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const error = await generateFiles({ document: built.document!, config: configOf("/project", ".mesh") }).then(() => undefined, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(EmitError);
    expect((error as EmitError).diagnostic).toMatchObject({
      code: "MESH_EXPR_FREE_VARIABLE",
      message: `\`Float16Array\` is a JavaScript global newer than the project's library: TypeScript declares it in \`lib.es2025.float16.d.ts\`, and a Mesh project compiles against ${PROJECT_LIB}`,
      hint: `use a type of ${PROJECT_LIB} or earlier, or import a type named \`Float16Array\` from a helper module`,
    });
  });

  test("a type of the project's lib, or a local type under a newer one's name, builds and binds as before", async () => {
    for (const body of ["      const bytes: Uint8Array | null = null\n      return bytes", "      type Float16Array = number[]\n      const halves: Float16Array = []\n      return halves"]) {
      const built = build(service(body));
      expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      const files = await generateFiles({ document: built.document!, config: configOf("/project", ".mesh") });
      const clock = files.find((file) => file.path.endsWith("clock.service.ts"))!.contents;
      expect(clock).not.toContain("$lib$Float16Array");
      if (body.includes("Uint8Array")) expect(clock).toContain("$lib$Uint8Array");
    }
  });
});
