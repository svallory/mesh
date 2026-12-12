// `mesh check` (bead mesh-k34s): tsc over the project, an error in generated code that came from a `.mesh.mx` function
// reported at the `.mesh.mx` line and column. The fixture (`fixtures/typecheck/domain/tasks/task.mesh.mx`) has a
// type error on the second line of a `run` body, and one where an authored `&title` is passed to `Math.round`. The
// bodies fixture (`fixtures/typecheck-bodies/domain/shop/`, bead mesh-htzr) has one in each other kind of authored code:
// a `listen` and a `process` handler body (`order.handlers.ts`), a service operation's `run` body and a service policy
// (`checkout.service.ts`).
import { afterAll, describe, expect, test } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mesh, project, removeProjects } from "./project.ts";
import { tscDiagnostics } from "../src/check.ts";

const fixture = join(import.meta.dir, "fixtures/typecheck/domain");
const bodiesFixture = join(import.meta.dir, "fixtures/typecheck-bodies/domain");

// The bodies fixture declares an event, and an event needs a bus; the generated code reads only its type.
const BUS_CONFIG = `const adapter: string = "@meshfw/data-sqlite";
const { sqlite } = (await import(adapter)) as { sqlite(options: { file: string }): { readonly name: string } };
const testing: string = "@meshfw/runtime/testing";
const { testBus } = (await import(testing)) as { testBus(): import("@meshfw/runtime").EventBus };
export default { domain: "domain", output: ".mesh", data: sqlite({ file: ":memory:" }), events: { bus: testBus() } };
`;

/** A built project whose tsconfig.json is the one `mesh build` writes. */
async function built(files: Record<string, string> = {}, domain = fixture, config?: string): Promise<string> {
  const root = await project({ prefix: "mesh-typecheck-", name: "typecheck", domain, files, ...(config ? { config } : {}) });
  await rm(join(root, "tsconfig.json"));
  expect((await mesh(root, "build")).code).toBe(0);
  return root;
}

const lines = (stderr: string) => stderr.trimEnd().split("\n");

afterAll(removeProjects);

describe("mesh check", () => {
  test("reports a type error in an authored action body at its .mesh.mx line and column", async () => {
    const root = await built();
    const result = await mesh(root, "check");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    const reported = lines(result.stderr);
    // `const count: string = words.length` is line 14 of the entity file; tsc reports the error at `count`, column 17.
    expect(reported[0]).toMatch(/^domain\/tasks\/task\.mesh\.mx:14:17 error mesh_cli_typecheck TS2322: Type 'number' is not assignable to type 'string'\. \(in \.mesh\/domain\/tasks\/task\.expressions\.ts:\d+:\d+\)$/);
    // `Math.round(&title)`: the argument tsc points at is `$self.title` in the generated file, `&title` (column 34) here.
    expect(reported[1]).toMatch(/^domain\/tasks\/task\.mesh\.mx:20:34 error mesh_cli_typecheck TS2345: Argument of type 'string' is not assignable to parameter of type 'number'\. \(in \.mesh\/domain\/tasks\/task\.expressions\.ts:\d+:\d+\)$/);
    expect(reported.slice(2)).toEqual(["2 errors, 0 warnings"]);
    // The generated position the message names is where tsc put it: the same text, in the generated file.
    const at = /\(in (.+):(\d+):(\d+)\)$/.exec(reported[0]!)!;
    const generated = (await readFile(join(root, at[1]!), "utf8")).split("\n")[Number(at[2]) - 1]!;
    expect(generated.slice(Number(at[3]) - 1)).toStartWith("count: string = words.length");
  }, 60_000);

  test("reports a type error in handler bodies, a service operation and a service policy at their .mesh.mx positions", async () => {
    const root = await built({}, bodiesFixture, BUS_CONFIG);
    const result = await mesh(root, "check");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    const reported = lines(result.stderr);
    // Each error is at the column of the authored name or argument tsc points at, and names the generated file and
    // position, which holds the same authored text.
    const expected: { at: string; message: string; generated: string; text: string }[] = [
      // `const label: number = "closed"` in operation :close's run body.
      { at: "checkout.mesh.mx:9:13", message: "TS2322: Type 'string' is not assignable to type 'number'.", generated: "checkout.service.ts", text: "label: number" },
      // `Math.round(input.missing)` in policy :everyone's authorize-if.
      { at: "checkout.mesh.mx:15:46", message: "TS2345: Argument of type 'undefined' is not assignable to parameter of type 'number'.", generated: "checkout.service.ts", text: "input.missing" },
      // `const total: string = event.payload.total` in the listen handler :notify.
      { at: "order.mesh.mx:21:13", message: "TS2322: Type 'number' is not assignable to type 'string'.", generated: "order.handlers.ts", text: "total: string" },
      // `const id: number = event.payload.orderId` in the process handler :audit.
      { at: "order.mesh.mx:25:13", message: "TS2322: Type 'string' is not assignable to type 'number'.", generated: "order.handlers.ts", text: "id: number" },
    ];
    expect(reported.slice(4)).toEqual(["4 errors, 0 warnings"]);
    const errors = reported.slice(0, 4);
    for (const { at, message, generated, text } of expected) {
      const line = errors.find((error) => error.startsWith(`domain/shop/${at} `));
      expect(line).toBeDefined();
      const parts = /^\S+ error mesh_cli_typecheck (.+) \(in (\.mesh\/domain\/shop\/[^:]+):(\d+):(\d+)\)$/.exec(line!)!;
      expect([parts[1], parts[2]]).toEqual([message, `.mesh/domain/shop/${generated}`]);
      const source = (await readFile(join(root, parts[2]!), "utf8")).split("\n")[Number(parts[3]) - 1]!;
      expect(source.slice(Number(parts[4]) - 1)).toStartWith(text);
    }
  }, 60_000);

  test("an error in application code keeps the position tsc gives it", async () => {
    const root = await built({ "app.ts": 'export const answer: number = "42";\n' });
    const result = await mesh(root, "check");
    expect(result.code).toBe(1);
    expect(lines(result.stderr)).toContain("app.ts:1:14 error mesh_cli_typecheck TS2322: Type 'string' is not assignable to type 'number'.");
  }, 60_000);

  test("a project that type-checks passes", async () => {
    const root = await built();
    const entity = join(root, "domain/tasks/task.mesh.mx");
    const source = await readFile(entity, "utf8");
    await writeFile(entity, source.replace("const count: string", "const count: number").replace("Math.round(&title)", "Math.round(&size)"));
    expect((await mesh(root, "build")).code).toBe(0);
    expect(await mesh(root, "check")).toEqual({ code: 0, stdout: "", stderr: "0 errors, 0 warnings\n" });
  }, 60_000);

  test("a stale generated tree is refused before tsc runs", async () => {
    const root = await built();
    const entity = join(root, "domain/tasks/task.mesh.mx");
    await writeFile(entity, (await readFile(entity, "utf8")).replace("integer :size default=0", "integer :size default=1"));
    const result = await mesh(root, "check");
    expect(result.code).toBe(1);
    expect(result.stderr).toStartWith("the generated tree is out of date: run mesh build first\n");
  }, 60_000);

  test("a project without a tsconfig.json is told to run mesh build", async () => {
    const root = await built();
    await rm(join(root, "tsconfig.json"));
    const result = await mesh(root, "check");
    expect(result.code).toBe(1);
    expect(lines(result.stderr)).toEqual([
      "tsconfig.json:1:1 error mesh_cli_typecheck the project has no tsconfig.json for tsc to check",
      "  fix: run mesh build, which writes one",
      "1 error, 0 warnings",
    ]);
  }, 60_000);
});

/** The default test config with `typescript` set to `field`. */
const configWith = (field: string) => `const adapter: string = "@meshfw/data-sqlite";
const { sqlite } = (await import(adapter)) as { sqlite(options: { file: string }): { readonly name: string } };
export default { domain: "domain", output: ".mesh", data: sqlite({ file: ":memory:" }), typescript: ${field} };
`;

/** The fixture's entity with both type errors fixed. */
async function fixTypeErrors(root: string) {
  const entity = join(root, "domain/tasks/task.mesh.mx");
  const source = await readFile(entity, "utf8");
  await writeFile(entity, source.replace("const count: string", "const count: number").replace("Math.round(&title)", "Math.round(&size)"));
}

const MAPPED = [
  /^domain\/tasks\/task\.mesh\.mx:14:17 error mesh_cli_typecheck TS2322: /,
  /^domain\/tasks\/task\.mesh\.mx:20:34 error mesh_cli_typecheck TS2345: /,
];

describe("mesh build --typecheck and typescript.typecheck (bead mesh-62hx)", () => {
  test("--typecheck writes the tree, then fails with the mapped type errors", async () => {
    const root = await project({ prefix: "mesh-typecheck-", name: "typecheck", domain: fixture });
    await rm(join(root, "tsconfig.json"));
    const result = await mesh(root, "build", "--typecheck");
    expect(result.code).toBe(1);
    const reported = lines(result.stderr);
    expect(reported[0]).toMatch(MAPPED[0]!);
    expect(reported[1]).toMatch(MAPPED[1]!);
    expect(reported.slice(2)).toEqual(["2 errors, 0 warnings"]);
    // The tree and the tsconfig.json tsc needed were written before the check: the build's own output stands.
    expect(await Bun.file(join(root, ".mesh/domain/tasks/task.expressions.ts")).exists()).toBe(true);
    expect(await Bun.file(join(root, "tsconfig.json")).exists()).toBe(true);
    expect((await mesh(root, "build", "--check")).code).toBe(0);
  }, 60_000);

  test("without the flag or the key, mesh build does not run tsc", async () => {
    const root = await project({ prefix: "mesh-typecheck-", name: "typecheck", domain: fixture });
    await rm(join(root, "tsconfig.json"));
    expect((await mesh(root, "build")).code).toBe(0);
  }, 60_000);

  test("typescript.typecheck makes every mesh build check, and a project that type-checks builds", async () => {
    const root = await project({ prefix: "mesh-typecheck-", name: "typecheck", domain: fixture, config: configWith("{ typecheck: true }") });
    await rm(join(root, "tsconfig.json"));
    const failed = await mesh(root, "build");
    expect(failed.code).toBe(1);
    expect(lines(failed.stderr).slice(0, 2).map((line, i) => MAPPED[i]!.test(line))).toEqual([true, true]);
    await fixTypeErrors(root);
    expect(await mesh(root, "build")).toEqual({ code: 0, stdout: "", stderr: "0 errors, 0 warnings\n" });
  }, 60_000);

  test("--check --typecheck checks the committed tree, then type-checks it, writing nothing", async () => {
    const root = await built();
    const result = await mesh(root, "build", "--check", "--typecheck");
    expect(result.code).toBe(1);
    expect(lines(result.stderr).slice(0, 2).map((line, i) => MAPPED[i]!.test(line))).toEqual([true, true]);
    // A stale tree stops at the guard: tsc would read files the origins do not describe.
    const entity = join(root, "domain/tasks/task.mesh.mx");
    await writeFile(entity, (await readFile(entity, "utf8")).replace("integer :size default=0", "integer :size default=1"));
    const stale = await mesh(root, "build", "--check", "--typecheck");
    expect(stale.code).toBe(1);
    expect(stale.stderr).toContain("mesh_cli_generated_stale");
    expect(stale.stderr).not.toContain("mesh_cli_typecheck");
  }, 60_000);

  test("--typecheck is only valid for mesh build", async () => {
    const root = await built();
    for (const args of [["check", "--typecheck"], ["inspect", "--typecheck"]])
      expect(await mesh(root, ...args)).toEqual({ code: 2, stdout: "", stderr: "--typecheck is only valid for mesh build\n" });
  }, 60_000);
});

describe("typescript.sourceMaps (bead mesh-nvhy)", () => {
  test("mesh build writes a .ts.map beside each file of authored code, the guard checks it, and mesh check still maps", async () => {
    const root = await project({ prefix: "mesh-typecheck-", name: "typecheck", domain: fixture, config: configWith("{ sourceMaps: true }") });
    await rm(join(root, "tsconfig.json"));
    expect((await mesh(root, "build")).code).toBe(0);
    const generated = join(root, ".mesh/domain/tasks/task.expressions.ts");
    expect(await readFile(generated, "utf8")).toEndWith("\n//# sourceMappingURL=task.expressions.ts.map\n");
    const map = JSON.parse(await readFile(`${generated}.map`, "utf8"));
    expect(map).toMatchObject({ version: 3, file: "task.expressions.ts", sources: ["../../../domain/tasks/task.mesh.mx"] });
    // No map beside a file that holds no authored code.
    expect(await Bun.file(join(root, ".mesh/domain/tasks/task.types.ts.map")).exists()).toBe(false);
    expect((await mesh(root, "build", "--check")).code).toBe(0);
    const reported = lines((await mesh(root, "check")).stderr);
    expect(reported[0]).toMatch(MAPPED[0]!);
    expect(reported[1]).toMatch(MAPPED[1]!);
    // A map edited by hand is stale, as any generated file is.
    await writeFile(`${generated}.map`, "{}\n");
    expect((await mesh(root, "build", "--check")).stderr).toContain(".mesh/domain/tasks/task.expressions.ts.map:1:1 error mesh_cli_generated_stale");
    // Turned off, the build stops writing maps and the guard names the ones left behind, as for any stray file.
    await writeFile(join(root, "mesh.config.ts"), configWith("{ sourceMaps: false }"));
    const off = await mesh(root, "build");
    expect(off.code).toBe(1);
    expect(off.stderr).toContain(".mesh/domain/tasks/task.expressions.ts.map:1:1 error mesh_cli_generated_extra");
    expect(await readFile(generated, "utf8")).not.toContain("sourceMappingURL");
  }, 60_000);
});

describe("tsc's output", () => {
  test("joins a message's continuation lines and reports a line without a position at tsconfig.json", () => {
    const output = [
      "src/a.ts(3,5): error TS2322: Type '{ x: string; }' is not assignable to type 'T'.",
      "  Types of property 'x' are incompatible.",
      "error TS5083: Cannot read file 'base.json'.",
    ].join("\n");
    expect(tscDiagnostics(output, []).map((d) => [d.position.file, d.position.line, d.position.column, d.message])).toEqual([
      ["src/a.ts", 3, 4, "TS2322: Type '{ x: string; }' is not assignable to type 'T'. Types of property 'x' are incompatible."],
      ["tsconfig.json", 1, 0, "TS5083: Cannot read file 'base.json'."],
    ]);
  });
});
