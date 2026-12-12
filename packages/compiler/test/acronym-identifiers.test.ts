// Bead mesh-zoxd: ruling D75's rule for file names (lower the leading run of capitals, keeping the run's last capital when a
// lowercase letter follows it) is also the rule for every identifier Mesh derives from a class name, through one function,
// `lowerLeadingCapitals`: the inverse a missing `belongs-to` is suggested under (relationships, has-many through, aggregate parts),
// the `belongs-to` the ladder picks because it is named after the entity, the action an unnamed `on=` names after its
// command, the namespace a member-access hint suggests, and the validator of a generated type. Before, each lowered only the
// first letter, so an entity `URL` gave `uRL` and a command `URLImport` gave the action `uRLImport`.
import { describe, expect, test } from "bun:test";
import type { Diagnostic, Entity } from "@meshfw/model";
import { buildModel } from "../src/front-end/build.ts";
import { lowerLeadingCapitals } from "../src/model/casing.ts";
import { schemaName } from "../src/typescript/views/inputs.ts";

const build = (files: Record<string, string>) =>
  buildModel({ root: "/project", files: Object.entries(files).map(([file, source]) => ({ file, source })) });
const messages = (result: ReturnType<typeof buildModel>) => result.diagnostics.map((d: Diagnostic) => [d.code, d.message, d.hint]);
const entityOf = (result: ReturnType<typeof buildModel>, name: string): Entity => result.document!.entities.find((entity) => entity.name === name)!;
const bare = (name: string, imports = "", relationships = "") =>
  `${imports}entity :${name}\n  attributes\n    uuid :id primary-key\n${relationships ? `  relationships\n${relationships}` : ""}  actions auto=[:read]\n`;

describe("lowerLeadingCapitals", () => {
  test.each([
    ["Task", "task"],
    ["URL", "url"],
    ["HTTPRequest", "httpRequest"],
    ["URLImport", "urlImport"],
    ["SendURL", "sendURL"],
    ["V2Task", "v2Task"],
    ["task", "task"],
    ["", ""],
  ])("%s is %s", (name, camel) => {
    expect(lowerLeadingCapitals(name)).toBe(camel);
  });
});

describe("the inverse suggested for a missing belongs-to", () => {
  test.each([
    ["URL", "url"],
    ["HTTPRequest", "httpRequest"],
    ["URLImport", "urlImport"],
    ["Task", "task"],
  ])("a has-many of %s names the belongs-to :%s", (name, back) => {
    const owner = bare(name, 'import { Visit } from "./visit.mesh.mx"\n', "    has-many :visits entity=Visit\n");
    const result = build({ "web/owner.mesh.mx": owner, "web/visit.mesh.mx": bare("Visit") });
    expect(messages(result)).toEqual([[
      "mesh_relationship_no_inverse",
      `has-many :visits of web.${name} needs a belongs-to back, and web.Visit has none to web.${name}: add \`belongs-to :${back} entity=${name}\` to web.Visit`,
      `Add \`belongs-to :${back} entity=${name}\` to web.Visit`,
    ]]);
  });

  test("of several belongs-to back, the one named after URL is :url, not :uRL", () => {
    const owner = bare("URL", 'import { Visit } from "./visit.mesh.mx"\n', "    has-many :visits entity=Visit\n");
    const visit = bare("Visit", 'import { URL } from "./url.mesh.mx"\n', "    belongs-to :referrer entity=URL nullable\n    belongs-to :url entity=URL\n");
    const result = build({ "web/url.mesh.mx": owner, "web/visit.mesh.mx": visit });
    expect(result.diagnostics).toEqual([]);
    expect(entityOf(result, "URL").relationships[0]).toMatchObject({ name: "visits", inverse: "url" });
  });

  test("the old spelling :uRL is no longer the one named after URL: with two candidates the author must choose", () => {
    const owner = bare("URL", 'import { Visit } from "./visit.mesh.mx"\n', "    has-many :visits entity=Visit\n");
    const visit = bare("Visit", 'import { URL } from "./url.mesh.mx"\n', "    belongs-to :referrer entity=URL nullable\n    belongs-to :uRL entity=URL\n");
    const result = build({ "web/url.mesh.mx": owner, "web/visit.mesh.mx": visit });
    expect(result.diagnostics.map((d) => d.code)).toEqual(["mesh_relationship_inverse_required"]);
  });

  test("a has-many through a link with no belongs-to to the far entity HTTPRequest suggests :httpRequest", () => {
    const owner = bare("URL", 'import { HTTPRequest } from "./http-request.mesh.mx"\nimport { Hit } from "./hit.mesh.mx"\n', "    has-many :requests entity=HTTPRequest through=Hit\n");
    const hit = bare("Hit", 'import { URL } from "./url.mesh.mx"\n', "    belongs-to :url entity=URL\n");
    const result = build({ "web/url.mesh.mx": owner, "web/hit.mesh.mx": hit, "web/http-request.mesh.mx": bare("HTTPRequest") });
    expect(messages(result)).toEqual([[
      "mesh_relationship_no_inverse",
      "has-many :requests of web.URL goes through web.Hit, which has no belongs-to to web.HTTPRequest: add `belongs-to :httpRequest entity=HTTPRequest` to web.Hit",
      "Add `belongs-to :httpRequest entity=HTTPRequest` to web.Hit",
    ]]);
  });

  test("an aggregate part with no belongs-to to its root URL suggests :url", () => {
    const aggregate = 'import { URL } from "./url.mesh.mx"\nimport { Visit } from "./visit.mesh.mx"\naggregate :URLAggregate\n  root entity=URL\n  entities\n    Visit\n';
    const result = build({ "web/url.mesh.mx": bare("URL"), "web/visit.mesh.mx": bare("Visit"), "web/url-aggregate.mesh.mx": aggregate });
    expect(messages(result).filter(([code]) => code === "mesh_aggregate_part")).toEqual([[
      "mesh_aggregate_part",
      "web.Visit has no belongs-to to web.URL, the root of web.URLAggregate",
      "add `belongs-to :url entity=URL` to web.Visit",
    ]]);
  });
});

describe("the action an unnamed on= names after its command", () => {
  const command = (name: string) => `command :${name}\n  uuid :id\n  string :href\n`;
  const site = (name: string, on = name, imports = `import { ${name} } from "./command.mesh.mx"\n`) =>
    `${imports}entity :Site\n  attributes\n    uuid :id primary-key\n    string :href\n  actions auto=[:read]\n    update on=${on}\n      input\n        &href\n`;

  test.each([
    ["URLImport", "urlImport"],
    ["HTTPRequest", "httpRequest"],
    ["URL", "url"],
    ["PayInvoice", "payInvoice"],
  ])("update on=%s is the action %s", (name, action) => {
    const result = build({ "web/command.mesh.mx": command(name), "web/site.mesh.mx": site(name) });
    expect(result.diagnostics).toEqual([]);
    expect(entityOf(result, "Site").actions[0]).toMatchObject({ name: action, command: { fqn: `web.${name}` } });
  });

  test("through an alias or a namespace import, the name still comes from the command's class: urlImport", () => {
    const aliased = build({ "web/command.mesh.mx": command("URLImport"), "web/site.mesh.mx": site("URLImport", "Load", 'import { URLImport as Load } from "./command.mesh.mx"\n') });
    expect(aliased.diagnostics).toEqual([]);
    expect(entityOf(aliased, "Site").actions[0]!.name).toBe("urlImport");
    const namespaced = build({ "web/command.mesh.mx": command("URLImport"), "web/site.mesh.mx": site("URLImport", "cmd.URLImport", 'import * as cmd from "./command.mesh.mx"\n') });
    expect(namespaced.diagnostics).toEqual([]);
    expect(entityOf(namespaced, "Site").actions[0]!.name).toBe("urlImport");
  });
});

describe("the namespace a member-access hint suggests", () => {
  test("URL.URL suggests `import * as url`, not `uRL`", () => {
    const visit = bare("Visit", 'import { URL } from "./url.mesh.mx"\n', "    belongs-to :url entity=URL.URL\n");
    const result = build({ "web/url.mesh.mx": bare("URL"), "web/visit.mesh.mx": visit });
    expect(messages(result)).toEqual([[
      "mesh_reference_unknown_entity",
      'URL.URL is not an imported entity: URL is imported by name, as the entity itself; a member access reads a namespace import (`import * as url from "./url.mesh.mx"`)',
      "write `URL`",
    ]]);
  });
});

describe("a generated validator's name", () => {
  test.each([
    ["URLFilter", "urlFilterSchema"],
    ["HTTPRequestSort", "httpRequestSortSchema"],
    ["CreateURLImportInput", "createURLImportInputSchema"],
    ["UserFilter", "userFilterSchema"],
    ["_1stItemInput", "_1stItemInputSchema"],
    ["_URLInput", "_urlInputSchema"],
  ])("%s is validated by %s", (type, schema) => {
    expect(schemaName(type)).toBe(schema);
  });
});
