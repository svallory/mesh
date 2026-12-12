// Ruling D75 (bead mesh-1lzs): a generated file's base name lowers the leading run of capitals of the class name it comes
// from, keeping the run's last capital when a lowercase letter follows it (`URL` is `url`, `HTTPRequest` is `httpRequest`,
// `Task` is `task`). One function, `lowerLeadingCapitals` (`model/casing.ts`; ruling D79 keeps it as the default of the `files` casing target), names every file generated from an entity, event, command, concept or
// service, so each file, each barrel and each relative import between generated files agree: the tree type-checks.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildModel } from "../src/front-end/build.ts";
import { EmitError, generateFiles, writeGeneratedFiles } from "../src/typescript/emit.ts";
import { lowerLeadingCapitals } from "../src/model/casing.ts";
import { closeTypeServer } from "./type-server.ts";
import { checkTypes, configOf } from "./generated.ts";
import { buildDialect, conceptProject } from "./helpers.ts";

const disposers: (() => void | Promise<void>)[] = [];
beforeAll(() => buildDialect(), 60_000);
afterAll(async () => {
  for (const dispose of disposers) await dispose();
  await closeTypeServer();
});

describe("lowerLeadingCapitals", () => {
  test.each([
    // One leading capital: only the first letter changes, as in every earlier build.
    ["Task", "task"],
    ["InvoiceLine", "invoiceLine"],
    ["RegExp", "regExp"],
    ["A", "a"],
    ["Ab", "ab"],
    // A run of capitals alone, or before a digit: the whole run is lowered.
    ["URL", "url"],
    ["AB", "ab"],
    ["V2Task", "v2Task"],
    ["HTTP2Server", "http2Server"],
    ["A1", "a1"],
    ["Todo2", "todo2"],
    // A run before a lowercase letter keeps its last capital: it starts the next word.
    ["HTTPRequest", "httpRequest"],
    ["HTTPLog", "httpLog"],
    ["URLList", "urlList"],
    ["ABc", "aBc"],
    ["AInvoiceNoted", "aInvoiceNoted"],
    // Only the leading run: capitals later in the name stay.
    ["SendURL", "sendURL"],
    ["HttpLOG", "httpLOG"],
    // A name that starts with no capital is unchanged.
    ["task", "task"],
    ["", ""],
  ])("%s is %s", (name, file) => {
    expect(lowerLeadingCapitals(name)).toBe(file);
  });
});

const D = "src/domain/";
const OPEN = "  policies\n    policy :everyone\n      authorize-if=() => true\n";
const plain = (name: string) => `entity :${name}\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n    create :open\n${OPEN}`;
/** One of each kind of declaration named with an acronym, with imports between them across files. */
const FILES = {
  [`${D}concepts/HTTPStatus.mesh.mx`]: "concept :HTTPStatus\n  integer :code\n",
  [`${D}web/url.mesh.mx`]: `entity :URL
  attributes
    uuid :id primary-key
    string :href
    HTTPStatus :status nullable
  actions auto=[:read]
    create :add
      input
        &href
        &status
${OPEN}`,
  [`${D}web/http-failed.mesh.mx`]: "event :HTTPFailed\n  uuid :requestId\n",
  [`${D}web/send-url.mesh.mx`]: "command :SendURL\n  uuid :id\n  string :note\n",
  [`${D}web/http-request.mesh.mx`]: `import { URL } from "./url.mesh.mx"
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
  [`${D}web/a.mesh.mx`]: plain("A"),
  [`${D}web/v2-task.mesh.mx`]: plain("V2Task"),
  // Written `URL_list`: Mesh drops the `_` and capitalises the letter after it, so the name is `URLList`.
  [`${D}web/url-list.mesh.mx`]: plain("URL_list"),
  [`${D}web/url-check.mesh.mx`]: [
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

function documentOf(files: Record<string, string>) {
  const made = conceptProject(files);
  disposers.push(made.dispose);
  const built = buildModel(made.project);
  expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return built.document!;
}

describe("the generated tree", () => {
  test("every file of an acronym-named declaration lowers the leading capital run; the barrel and the imports follow, and it type-checks", async () => {
    const root = await mkdtemp(resolve(import.meta.dir, "../.scratch-mesh-file-names-"));
    disposers.push(() => rm(root, { recursive: true, force: true }));
    const config = configOf(root, ".mesh");
    const document = documentOf(FILES);
    expect(document.entities.map((entity) => entity.name).sort()).toEqual(["A", "HTTPRequest", "URL", "URLList", "V2Task"]);
    const files = await generateFiles({ document, config });
    const paths = files.map((file) => file.path);
    const web = paths.filter((path) => path.startsWith(".mesh/domain/web/")).map((path) => path.slice(".mesh/domain/web/".length)).sort();
    expect(web).toEqual([
      "a.actions.ts", "a.expressions.ts", "a.types.ts", "a.validators.ts",
      "httpFailed.event.ts",
      "httpRequest.actions.ts", "httpRequest.expressions.ts", "httpRequest.handlers.ts", "httpRequest.types.ts", "httpRequest.validators.ts",
      "index.ts",
      "sendURL.command.ts",
      "url.actions.ts", "url.expressions.ts", "url.types.ts", "url.validators.ts",
      "urlCheck.inputs.ts", "urlCheck.service.ts",
      "urlList.actions.ts", "urlList.expressions.ts", "urlList.types.ts", "urlList.validators.ts",
      "v2Task.actions.ts", "v2Task.expressions.ts", "v2Task.types.ts", "v2Task.validators.ts",
    ]);
    expect(paths).toContain(".mesh/domain/httpStatus.concept.ts");
    // No generated path keeps the old spelling: a lowered first letter before a capital run.
    expect(paths.filter((path) => /\/[a-z][A-Z]{2}/.test(path))).toEqual([]);

    const contents = (path: string) => files.find((file) => file.path === path)!.contents;
    const barrel = contents(".mesh/domain/web/index.ts");
    for (const specifier of ["./url.actions", "./url.types", "./httpRequest.actions", "./httpFailed.event", "./sendURL.command", "./urlCheck.service", "./urlCheck.inputs", "./urlList.actions", "./v2Task.actions", "./a.actions"])
      expect(barrel).toContain(`"${specifier}"`);
    expect(contents(".mesh/domain/index.ts")).toContain('"./httpStatus.concept"');
    expect(contents(".mesh/domain/web/httpRequest.types.ts")).toContain('"./url.types"');
    expect(contents(".mesh/domain/web/url.types.ts")).toContain('"../httpStatus.concept"');
    expect(contents(".mesh/binding.ts")).toContain('"./domain/web/httpRequest.handlers"');
    expect(contents(".mesh/load.ts")).toContain("/domain/web/url.expressions");
    expect(files.map((file) => file.contents).join("\n")).not.toMatch(/\b(uRL|hTTP|uRLList|v2task)\b/);

    await writeGeneratedFiles(files, config);
    await writeFile(resolve(root, ".mesh/schema.ts"), "export const tables = { url: {}, http_request: {}, a: {}, v2_task: {}, url_list: {} };\n");
    await writeFile(resolve(root, "mesh.config.ts"), 'export default { data: { kind: "data-adapter", name: "memory", build: "./none", options: {} } };\n');
    const checked = await checkTypes(root, [...files.filter((file) => file.path.endsWith(".ts")).map((file) => resolve(root, file.path)), resolve(root, ".mesh/schema.ts"), resolve(root, "mesh.config.ts")]);
    expect(checked).toEqual({ code: 0, output: "" });
  }, 60_000);

  test("two entities whose names give one file name are still mesh_emit_path: URL and Url are both url", async () => {
    const document = documentOf({ [`${D}web/url.mesh.mx`]: plain("URL"), [`${D}web/url2.mesh.mx`]: plain("Url") });
    const error = await generateFiles({ document, config: configOf("/project", ".mesh") }).then(() => undefined, (cause: unknown) => cause);
    expect(error).toBeInstanceOf(EmitError);
    expect((error as EmitError).diagnostic).toMatchObject({ code: "mesh_emit_path", message: expect.stringContaining("/domain/web/url.") });
  });
});
