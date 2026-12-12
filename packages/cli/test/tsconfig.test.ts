// The tsconfig.json `mesh build` writes (rulings D78, D80; bead mesh-yh69). A project without one gets one at its root,
// with the target `typescript.target` names in mesh.config.ts (tsc's own default, ES2025, when it names none) as its
// `target` and `lib`, Bun's types and strict mode; the build says so on stdout. An existing file is never replaced, and
// `mesh build --check` writes none. The fixture (`fixtures/tsconfig/domain/halves/half.mesh.mx`) reads `Float16Array`,
// a global of ES2025, in a plain function: the default target builds it and tsc checks the project under the tsconfig
// the build wrote; ES2024 refuses it.
import { afterAll, describe, expect, test } from "bun:test";
import { lstat, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mesh, project, removeProjects, repo } from "./project.ts";

const fixture = join(import.meta.dir, "fixtures/tsconfig/domain");

/** The SQLite adapter in memory, as `project.ts` writes it, plus `extra` (the `typescript` key). */
const config = (extra = "") => `const adapter: string = "@meshfw/data-sqlite";
const { sqlite } = (await import(adapter)) as { sqlite(options: { file: string }): { readonly name: string } };
export default { domain: "domain", output: ".mesh", data: sqlite({ file: ":memory:" })${extra} };
`;

/** A project without a tsconfig.json: `project` writes one, which is removed. */
async function bare(extra?: string): Promise<string> {
  const root = await project({ prefix: "mesh-tsconfig-", name: "tsconfig", domain: fixture, config: config(extra) });
  await rm(join(root, "tsconfig.json"));
  return root;
}
const tsconfigOf = async (root: string) => JSON.parse(await readFile(join(root, "tsconfig.json"), "utf8"));
const exists = (path: string) => lstat(path).then(() => true, () => false);

afterAll(removeProjects);

describe("mesh build and the project's tsconfig.json", () => {
  test("a project without one gets one with tsc's default target, and tsc checks the project under it", async () => {
    const root = await bare();
    expect(await mesh(root, "build")).toEqual({ code: 0, stdout: "wrote tsconfig.json (target ES2025)\n", stderr: "0 errors, 0 warnings\n" });
    expect(await tsconfigOf(root)).toEqual({
      compilerOptions: {
        target: "ES2025", lib: ["ES2025"], module: "ESNext", moduleResolution: "bundler", types: ["bun"], strict: true,
        noUncheckedIndexedAccess: true, noImplicitOverride: true, verbatimModuleSyntax: true, allowImportingTsExtensions: true,
        isolatedModules: true, skipLibCheck: true, noEmit: true,
      },
      include: ["**/*.ts", ".mesh/**/*.ts"],
    });
    // The body reads Float16Array, bound to its alias; tsc, run on the tsconfig the build wrote, loads it.
    expect(await readFile(join(root, ".mesh/domain/halves/half.expressions.ts"), "utf8")).toContain("const Float16Array = $lib$Float16Array;");
    const child = Bun.spawnSync([join(repo, "node_modules/.bin/tsc"), "-p", "tsconfig.json"], { cwd: root });
    expect(child.stdout.toString() + child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
    // A second build finds the file and leaves it, saying nothing.
    const written = await readFile(join(root, "tsconfig.json"), "utf8");
    expect(await mesh(root, "build")).toEqual({ code: 0, stdout: "", stderr: "0 errors, 0 warnings\n" });
    expect(await readFile(join(root, "tsconfig.json"), "utf8")).toBe(written);
  }, 60_000);

  test("the configured target is the written target and lib", async () => {
    const root = await bare(', typescript: { target: "esnext" }');
    expect(await mesh(root, "build")).toEqual({ code: 0, stdout: "wrote tsconfig.json (target ESNext)\n", stderr: "0 errors, 0 warnings\n" });
    const { compilerOptions } = await tsconfigOf(root);
    expect([compilerOptions.target, compilerOptions.lib]).toEqual(["ESNext", ["ESNext"]]);
  }, 30_000);

  test("an existing tsconfig.json is left as it is, whatever it holds", async () => {
    for (const text of ["{}\n", "not json at all\n", '{ "compilerOptions": { "lib": ["ES2022"] } }\n']) {
      const root = await bare();
      await writeFile(join(root, "tsconfig.json"), text);
      expect(await mesh(root, "build")).toEqual({ code: 0, stdout: "", stderr: "0 errors, 0 warnings\n" });
      expect(await readFile(join(root, "tsconfig.json"), "utf8")).toBe(text);
    }
  }, 60_000);

  test("a link named tsconfig.json, even a dangling one, is not replaced or followed", async () => {
    const root = await bare();
    await symlink(join(root, "elsewhere.json"), join(root, "tsconfig.json"));
    expect(await mesh(root, "build")).toEqual({ code: 0, stdout: "", stderr: "0 errors, 0 warnings\n" });
    expect((await lstat(join(root, "tsconfig.json"))).isSymbolicLink()).toBe(true);
    expect(await exists(join(root, "elsewhere.json"))).toBe(false);
  }, 30_000);

  test("mesh build --check writes none, and a failed build writes none", async () => {
    const root = await bare();
    expect((await mesh(root, "build", "--check")).stdout).toBe("");
    expect(await exists(join(root, "tsconfig.json"))).toBe(false);
    // ES2024 has no Float16Array: the build fails before it writes anything of the project's.
    const older = await bare(', typescript: { target: "ES2024" }');
    const failed = await mesh(older, "build");
    expect(failed.code).toBe(1);
    expect(failed.stdout).toBe("");
    expect(failed.stderr).toContain("mesh_expression_free_variable");
    expect(failed.stderr).toContain("this project compiles against ES2024");
    expect(await exists(join(older, "tsconfig.json"))).toBe(false);
  }, 30_000);
});
