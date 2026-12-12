// The casing targets (rulings D79, D80; bead mesh-5zyz; `model/naming.ts`). Each project below sets non-default styles
// in `casing`, is built and generated, and the generated tree is type-checked: a name a file declares and the name
// another file imports it by must agree, so a target that one call site missed fails tsc. The defaults are covered by
// every other test of this package and by both examples' `mesh build --check`, which compare the output byte for byte;
// the last test here also checks that an explicit empty `casing` changes nothing.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { CasingConfig } from "@meshfw/runtime";
import { buildModel } from "../src/front-end/build.ts";
import { EmitError, generateFiles, writeGeneratedFiles, type GeneratedFile } from "../src/typescript/emit.ts";
import { closeTypeServer } from "./type-server.ts";
import { checkTypes, configOf } from "./generated.ts";
import { buildDialect, conceptProject } from "./helpers.ts";

const disposers: (() => void | Promise<void>)[] = [];
beforeAll(() => buildDialect(), 60_000);
afterAll(async () => {
  for (const dispose of disposers) await dispose();
  await closeTypeServer();
});

const D = "src/domain/";
const OPEN = "  policies\n    policy :everyone\n      authorize-if=() => true\n";

/**
 * One of each kind of declaration, with acronyms in the names, in the folder `webTools` (so `folders` has a name to
 * change): an entity with a concept member, a `lock`, a relationship and a computed field (so it has a load function); an
 * event, a command another entity answers with an unnamed action, a service and a `handlers` section.
 */
const FILES: Record<string, string> = {
  [`${D}concepts/HTTPStatus.mesh.mx`]: "concept :HTTPStatus\n  integer :code\n",
  [`${D}webTools/url.mesh.mx`]: `import { HTTPRequest } from "./http-request.mesh.mx"

entity :URL
  attributes
    uuid :id primary-key
    string :href
    integer :version default=0
    HTTPStatus :status nullable
  relationships
    has-many :requests entity=HTTPRequest
  computed
    integer :hrefLength() { return &href.length }
  actions auto=[:read]
    create :add
      input
        &href
        &status
    update :move
      input
        &href
      do
        lock &version
${OPEN}`,
  [`${D}webTools/http-failed.mesh.mx`]: "event :HTTPFailed\n  uuid :requestId\n",
  [`${D}webTools/send-url.mesh.mx`]: "command :SendURL\n  uuid :id\n  string :note\n",
  [`${D}webTools/http-request.mesh.mx`]: `import { URL } from "./url.mesh.mx"
import { HTTPFailed } from "./http-failed.mesh.mx"
import { SendURL } from "./send-url.mesh.mx"

entity :HTTPRequest
  attributes
    uuid :id primary-key
    string :note default=""
  relationships
    belongs-to :url entity=URL nullable
  actions auto=[:read]
    create :open
      do
        publish=({ self }) => new HTTPFailed({ requestId: self.id })
    update on=SendURL
      input
        &note
${OPEN}  handlers
    listen :log [on=HTTPFailed] async ({ event }) {
      void event.payload.requestId
    }
`,
  [`${D}webTools/url-check.mesh.mx`]: [
    'import { URL } from "./url.mesh.mx"',
    "",
    "service :URLCheck",
    "  operation :count",
    "    uses entity=URL actions=[:read]",
    "    input",
    "      string :prefix",
    "    run({ input, context }) {",
    "      const rows = await URL.read({}, context)",
    "      return rows.filter((row) => row.href.startsWith(input.prefix)).length",
    "    }",
    OPEN,
  ].join("\n"),
};

function documentOf(files: Record<string, string>, casing?: CasingConfig) {
  const made = conceptProject(files);
  disposers.push(made.dispose);
  const built = buildModel({ ...made.project, ...(casing ? { casing } : {}) });
  expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return built.document!;
}

/** Generates the project with `casing`, writes it with a stand-in `schema.ts` and type-checks the tree. */
async function generatedAndChecked(files: Record<string, string>, casing: CasingConfig): Promise<{ files: GeneratedFile[]; contents: (path: string) => string; document: ReturnType<typeof documentOf> }> {
  const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-casing-"));
  disposers.push(() => rm(root, { recursive: true, force: true }));
  const document = documentOf(files, casing);
  const config = { ...configOf(root, ".mesh"), casing };
  const generated = await generateFiles({ document, config });
  await writeGeneratedFiles(generated, config);
  // The adapter's schema stands in: the actions file reaches each table by its stored name.
  await writeFile(resolve(root, ".mesh/schema.ts"), `export const tables = { ${document.entities.map((entity) => `${JSON.stringify(entity.table)}: {}`).join(", ")} };\n`);
  await writeFile(resolve(root, "mesh.config.ts"), 'export default { data: { kind: "data-adapter", name: "memory", build: "./none", options: {} } };\n');
  const checked = await checkTypes(root, [...generated.filter((file) => file.path.endsWith(".ts")).map((file) => resolve(root, file.path)), resolve(root, ".mesh/schema.ts"), resolve(root, "mesh.config.ts")]);
  expect(checked).toEqual({ code: 0, output: "" });
  return { files: generated, document, contents: (path) => generated.find((file) => file.path === path)!.contents };
}

describe("casing targets in a generated tree that type-checks", () => {
  test("kebab-case files and folders, snake_case types and actions, PascalCase functions, SCREAMING_SNAKE_CASE schemas, kebab-case tables, snake_case lock inputs", async () => {
    const casing: CasingConfig = {
      files: "kebab-case", folders: "kebab-case", types: "snake_case", functions: "PascalCase", schemas: "SCREAMING_SNAKE_CASE",
      tables: "kebab-case", actions: "snake_case", lockInputs: "snake_case",
    };
    const { files, contents, document } = await generatedAndChecked(FILES, casing);

    // files and folders: every file of every kind, kebab-case, in the kebab-case folder.
    const web = files.map((file) => file.path).filter((path) => path.startsWith(".mesh/domain/web-tools/")).map((path) => path.slice(".mesh/domain/web-tools/".length)).sort();
    expect(web).toEqual([
      "http-failed.event.ts",
      "http-request.actions.ts", "http-request.expressions.ts", "http-request.handlers.ts", "http-request.types.ts", "http-request.validators.ts",
      "index.ts",
      "send-url.command.ts",
      "url-check.inputs.ts", "url-check.service.ts",
      "url.actions.ts", "url.expressions.ts", "url.types.ts", "url.validators.ts",
    ]);
    expect(files.map((file) => file.path)).toContain(".mesh/domain/http-status.concept.ts");
    expect(contents(".mesh/domain/index.ts")).toContain('"./web-tools/index"');
    // The barrel's namespace keeps the written folder's name: it is an identifier, not a folder.
    expect(contents(".mesh/domain/index.ts")).toContain("export * as webTools from");
    expect(contents(".mesh/binding.ts")).toContain('"./domain/web-tools/http-request.handlers"');

    // tables: the default table, from the class name.
    expect(document.entities.map((entity) => entity.table).sort()).toEqual(["http-request", "url"]);
    expect(contents(".mesh/domain/web-tools/url.actions.ts")).toContain("tables.url,");
    expect(contents(".mesh/domain/web-tools/http-request.actions.ts")).toContain('tables["http-request"]');

    // actions: the action `update on=SendURL` gets.
    const request = document.entities.find((entity) => entity.name === "HTTPRequest")!;
    expect(request.actions.map((action) => action.name)).toContain("send_url");

    // types, schemas, functions: the barrel exports them under their styles; the record types keep their class names.
    const barrel = contents(".mesh/domain/web-tools/index.ts");
    for (const name of ["add_url_input", "move_url_input", "url_filter", "url_sort", "url_loadable", "url_with", "open_http_request_input", "send_url_http_request_input", "count_url_check_input",
      "LoadURLFields", "URL", "HTTPRequest", "URLCheck"])
      expect(barrel).toMatch(new RegExp(`\\b${name}\\b`));
    for (const name of ["ADD_URL_INPUT_SCHEMA", "MOVE_URL_INPUT_SCHEMA", "URL_FILTER_SCHEMA", "URL_SORT_SCHEMA", "add_url_input_shape"])
      expect(contents(".mesh/domain/web-tools/url.validators.ts")).toMatch(new RegExp(`\\b${name}\\b`));
    expect(contents(".mesh/domain/web-tools/url.actions.ts")).toMatch(/\bBindURL\b/);
    expect(contents(".mesh/domain/web-tools/url.actions.ts")).toMatch(/\bBindURLReads\b/);
    expect(contents(".mesh/domain/web-tools/url-check.inputs.ts")).toContain("COUNT_URL_CHECK_INPUT_SCHEMA");
    expect(contents(".mesh/domain/web-tools/url-check.inputs.ts")).toContain("count_url_check_input_shape");
    expect(contents(".mesh/domain/http-status.concept.ts")).toContain("HTTP_STATUS_SCHEMA");

    // lockInputs: the derived input of `lock &version`.
    expect(contents(".mesh/domain/web-tools/url.types.ts")).toContain("expected_version");
    expect(contents(".mesh/domain/web-tools/url.validators.ts")).toContain("expected_version");

    // No default spelling of a renamed kind is left anywhere.
    const all = files.map((file) => file.contents).join("\n");
    expect(all).not.toMatch(/\b(AddURLInput|URLFilter|addURLInputSchema|urlFilterSchema|loadURLFields|bindURL|expectedVersion|sendURL)\b/);
    expect(all).not.toMatch(/\.\/webTools\/|domain\/webTools"/);
  }, 90_000);

  test("snake_case classes: entities, events, commands and services, their FQNs and the names files import them by", async () => {
    const casing: CasingConfig = { classes: "snake_case", foreignKeys: "snake_case", inverses: "snake_case", files: "camelCase", folders: "snake_case" };
    // Under snake_case classes an entity file imports the class names: `url`, `http_failed`, `send_url`.
    const files = Object.fromEntries(Object.entries(FILES).map(([path, text]) => [path, text
      .replace(/import \{ (URL|HTTPRequest|HTTPFailed|SendURL) \}/g, (_all, name: string) => `import { ${{ URL: "url", HTTPRequest: "http_request", HTTPFailed: "http_failed", SendURL: "send_url" }[name]} }`)
      .replace(/entity=(URL|HTTPRequest)\b/g, (_all, name: string) => `entity=${name === "URL" ? "url" : "http_request"}`)
      .replace("new HTTPFailed(", "new http_failed(").replace("on=SendURL", "on=send_url").replace("[on=HTTPFailed]", "[on=http_failed]")
      .replace("await URL.read(", "await url.read(")]));
    const { contents, document } = await generatedAndChecked(files, casing);
    expect(document.entities.map((entity) => entity.fqn).sort()).toEqual(["webTools.http_request", "webTools.url"]);
    expect(document.services!.map((service) => service.fqn)).toEqual(["webTools.url_check"]);
    expect(document.events!.map((event) => event.fqn)).toEqual(["webTools.http_failed"]);
    // The default table is the class name's snake_case, which it already is.
    expect(document.entities.map((entity) => entity.table).sort()).toEqual(["http_request", "url"]);
    // foreignKeys and the inverse the has-many picks.
    const request = document.entities.find((entity) => entity.name === "http_request")!;
    expect(request.relationships.find((relation) => relation.name === "url")!.keyColumn).toBe("url_id");
    const barrel = contents(".mesh/domain/web_tools/index.ts");
    // A derived type or function is built from the PascalCase parts of the class name, so `url` gives `UrlFilter`.
    for (const name of ["url", "http_request", "url_check", "http_failed", "send_url", "loadUrlFields", "AddUrlInput", "HttpRequestFilter"]) expect(barrel).toMatch(new RegExp(`\\b${name}\\b`));
    expect(contents(".mesh/domain/web_tools/httpFailed.event.ts")).toMatch(/class http_failed\b/);
    expect(contents(".mesh/index.ts")).toContain('"webTools.send_url"');
  }, 90_000);

  test("an explicit empty casing generates what no casing generates", async () => {
    const without = await generateFiles({ document: documentOf(FILES), config: configOf("/project", ".mesh") });
    const empty = await generateFiles({ document: documentOf(FILES, {}), config: { ...configOf("/project", ".mesh"), casing: {} } });
    expect(empty).toEqual(without);
  }, 60_000);
});

test("two names a style merges are refused as they would be by hand: URLList and UrlList in kebab-case files are one path", async () => {
  const plain = (name: string) => `entity :${name}\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n${OPEN}`;
  const casing: CasingConfig = { files: "kebab-case" };
  const document = documentOf({ [`${D}a/x.mesh.mx`]: plain("URLList"), [`${D}a/y.mesh.mx`]: plain("UrlList") }, casing);
  const error = await generateFiles({ document, config: { ...configOf("/project", ".mesh"), casing } }).then(() => undefined, (cause: unknown) => cause);
  expect(error).toBeInstanceOf(EmitError);
  expect((error as EmitError).diagnostic).toMatchObject({ code: "mesh_emit_path", message: expect.stringContaining("/domain/a/url-list.") });
});
