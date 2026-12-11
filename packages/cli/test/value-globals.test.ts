// End to end: an authored body may read any global value the project's type files declare, not only those
// `GLOBAL_ALIASES` lists (bead mesh-6d59, after rulings D68 and D70). The fixture (`fixtures/value-globals/domain/web`)
// holds an entity named `URL`. Page imports it: its computed fields read `TextEncoder` and `WeakMap`, and its create's
// `run` step reads both and calls `URL.add`, the entity. Link does not import it, so its computed `host` reads the global
// `URL`. Each global a body reads is bound inside the function to `$lib$<name>`, which `$globals.ts` exports only
// because some function binds it. The project is built by the real `mesh` command on the SQLite adapter, type-checked by
// tsc under the strictest flags, held to the free-globals guard, and run on SQLite in memory.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { freeGlobals } from "../../compiler/test/free-globals.ts";
import { closeTypeServer } from "../../compiler/test/type-server.ts";
import { mesh, project, removeProjects, repo } from "./project.ts";

const fixture = join(import.meta.dir, "fixtures/value-globals/domain");

/** The project's `context.ts`: `context` and `actor` are typed by it. */
const CONTEXT = `import "@meshfw/runtime";

declare module "@meshfw/runtime" {
  interface ActionContext {
    actor: { id: string };
  }
}
`;
/** The program the TypeScript checker resolves the generated tree's names in (`freeGlobals`). */
const TSCONFIG = {
  compilerOptions: { noEmit: true, strict: true, module: "esnext", moduleResolution: "bundler", target: "es2022", skipLibCheck: true, allowImportingTsExtensions: true, types: ["bun"] },
  include: [".mesh/**/*.ts", "mesh.config.ts", "context.ts"],
};

let root: string;
beforeAll(async () => {
  root = await project({ prefix: "value-globals-", name: "value-globals", domain: fixture, files: { "context.ts": CONTEXT, "tsconfig.json": `${JSON.stringify(TSCONFIG, null, 2)}\n` } });
  expect(await mesh(root, "build")).toEqual({ code: 0, stdout: "", stderr: "0 errors, 0 warnings\n" });
}, 30_000);
afterAll(removeProjects);
afterAll(closeTypeServer);

const generated = async (path: string) => (await readFile(join(root, ".mesh", path), "utf8")).replace(/\s+/g, " ");
const tree = async () => (await readdir(join(root, ".mesh"), { recursive: true })).filter((name) => name.endsWith(".ts"));

describe("global values outside GLOBAL_ALIASES in authored bodies, beside an entity named URL", () => {
  test("each function binds the globals it reads; the import of URL and the entity keep their meaning", async () => {
    const page = await generated("domain/web/page.expressions.ts");
    expect(page).toContain("const TextEncoder = $lib$TextEncoder;");
    expect(page).toContain("const WeakMap = $lib$WeakMap;");
    // In Page's file `URL` is the imported entity, never the global.
    expect(page).toContain("const URL: $web$URL$ReadOnly = $web$URL$value;");
    expect(page).not.toContain("$lib$URL");
    expect(page).toMatch(/import \{[^}]*\$lib\$TextEncoder,[^}]*\$lib\$WeakMap,?[^}]*\} from "\.\.\/\.\.\/\$globals";/);
    // Link does not import the entity, so there `URL` is the global.
    const link = await generated("domain/web/link.expressions.ts");
    expect(link).toContain("const URL = $lib$URL;");
    expect(link).toMatch(/import \{[^}]*\$lib\$URL[^}]*\} from "\.\.\/\.\.\/\$globals";/);
    // `$globals.ts` exports each one some function binds, as a value; `Uint8Array` (named in a type) as a type.
    const globals = await generated("$globals.ts");
    for (const alias of ["export const $lib$TextEncoder = TextEncoder;", "export const $lib$WeakMap = WeakMap;", "export const $lib$URL = URL;"])
      expect(globals).toContain(alias);
    expect(globals).toContain("export type $lib$Uint8Array<");
    expect(globals.match(/\$lib\$\w+/g)!.filter((name, i, all) => all.indexOf(name) === i).sort())
      .toEqual(["$lib$ArrayBufferLike", "$lib$TextEncoder", "$lib$URL", "$lib$Uint8Array", "$lib$WeakMap"]);
  });

  test("tsc type-checks the generated tree under the strictest flags", async () => {
    const files = (await tree()).map((name) => join(".mesh", name));
    const child = Bun.spawnSync([
      join(repo, "node_modules/.bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--noUncheckedIndexedAccess",
      "--module", "esnext", "--moduleResolution", "bundler", "--target", "es2022", "--skipLibCheck", "--noUnusedLocals", "--noUnusedParameters",
      "--exactOptionalPropertyTypes", "--verbatimModuleSyntax", "--isolatedModules", "--allowImportingTsExtensions", "--types", "bun",
      "mesh.config.ts", "context.ts", ...files,
    ], { cwd: root });
    expect(child.stdout.toString() + child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
  }, 30_000);

  test("the generated tree reaches globals only through $globals.ts", async () => {
    const files = (await tree()).map((name) => join(root, ".mesh", name));
    expect(await freeGlobals(join(root, "tsconfig.json"), files)).toEqual([]);
  }, 60_000);

  test("on SQLite the bodies run: TextEncoder and WeakMap compute, URL.add writes the entity, Link reads the global URL", async () => {
    const app = await import(join(root, ".mesh/index.ts"));
    const domain = await import(join(root, ".mesh/domain/index.ts"));
    const { sqlite, createSchema } = await import(Bun.resolveSync("@meshfw/data-sqlite", root));
    const layer = sqlite({ file: ":memory:" });
    await createSchema(layer, app.tables);
    const binding = app.bind(layer);
    const anyone = { actor: { id: "someone" } };
    const { Page, URL: Url, Link } = domain.web;
    try {
      await binding.run(async () => {
        // "café" is five bytes in UTF-8, four characters: the length is TextEncoder's.
        const page = await Page.write({ text: "café au lait au café" }, anyone);
        const [read] = await Page.read({ load: ["bytes", "repeated"] }, anyone);
        expect(read).toMatchObject({ id: page.id, bytes: 22, repeated: 2 });
        // The run step encoded the text, kept its length in a WeakMap and created a URL row through the entity.
        expect((await Url.read({}, anyone)).map((url: { href: string }) => url.href)).toEqual([`page:${page.id}#22`]);
        await Link.add({ href: "https://mesh.saulo.tech/docs?x=1" }, anyone);
        const [link] = await Link.read({ load: ["host"] }, anyone);
        expect(link.host).toBe("mesh.saulo.tech");
      });
    } finally {
      await layer.close();
    }
  }, 30_000);
});
