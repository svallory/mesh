import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildModel } from "../src/front-end/build.ts";
import { fixture } from "./helpers.ts";
import { build, keyed, list, project } from "./v4.ts";

/** The List of `project()` refers to the Todo, so a Todo that builds has a read to be loaded with (`mesh_action_on_load`). */
const READ = "  actions auto=[:read]\n";

test("fix2: imported name must be exported by the target entity", () => {
  const result = buildModel(project(fixture("fix1/import-name-mismatch.mesh.mx").source + READ));
  expect(result.document).toBeNull();
  expect(result.diagnostics).toHaveLength(1);
  // At the imported name (`DataImportName.span`), not the statement.
  expect(result.diagnostics[0]).toMatchObject({ code: "mesh_reference_unknown_import", message: "`Usr` is not what ./list.mesh.mx declares; it declares `List`", position: { line: 1, column: 9 } });
  const alias = fixture("fix1/import-name-mismatch.mesh.mx").source.replace("{ Usr }", "{ List as Usr }") + READ;
  expect(buildModel(project(alias)).diagnostics).toEqual([]);
});

test.each(["sum", "avg", "min", "max"])("fix3: %s must cross a relationship", (fn) => {
  const result = build(keyed.replace(":Todo", ":Invoice") + `    integer :n\n  computed\n    ${fn} :x of=&n\n`);
  expect(result.document).toBeNull();
  expect(result.diagnostics[0]).toMatchObject({ code: "mesh_relationship_rollup_path", message: "`n` is an attribute of todo.Invoice, not a relationship; `of` is a path through relationships", position: { line: 6, column: 11 + fn.length } });
});

test("fix4: duplicate policy and check names use member diagnostics", () => {
  const policies = build(keyed + "  policies\n    policy :p authorize-if=() => true\n    policy :p authorize-if=() => true\n");
  expect(policies.diagnostics).toEqual([expect.objectContaining({ code: "mesh_name_duplicate_member", message: "Duplicate member :p", position: expect.objectContaining({ line: 6, column: 4 }) })]);
  const check = '        check :a that=() => true code="bad" message="bad"\n';
  const prefix = keyed + "  actions\n    update :change\n      validate\n";
  expect(build(prefix + check + check).diagnostics).toEqual([expect.objectContaining({ code: "mesh_name_duplicate_member", message: "Duplicate member :a", position: expect.objectContaining({ line: 8, column: 8 }) })]);
  // A check's name counts once per entity (SYN-08): written in two actions, it is a duplicate at the later one.
  expect(build(prefix + check + "    update :other\n      validate\n" + check).diagnostics).toEqual([expect.objectContaining({ code: "mesh_name_duplicate_member", message: "Duplicate member :a", position: expect.objectContaining({ line: 10, column: 8 }), hint: "declare the check once under `checks` and use it with `check &a` in each `validate`, or give each rule its own name" })]);
  expect(build(prefix + check + "    update :other\n      validate\n" + check.replace(":a", ":b")).diagnostics).toEqual([]);
});

test.each(["id", "insertedAt", "updatedAt"])("fix5: managed &%s is rejected by the builder", (name) => {
  const result = build(keyed + `    timestamp :insertedAt on=:create\n    timestamp :updatedAt on=:update\n  actions\n    create :create\n      input\n        &${name}\n`);
  expect(result.document).toBeNull();
  expect(result.diagnostics).toEqual([expect.objectContaining({ code: "mesh_action_input_managed", message: `&${name} is set by Mesh and cannot be an input`, position: expect.objectContaining({ line: 9, column: 8 }) })]);
});

test("fix6: member is not an authored tag", () => {
  const result = build(fixture("fix1/authored-member.mesh.mx").source);
  expect(result.document).toBeNull();
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]).toMatchObject({ code: "mesh_syntax_invalid", position: { line: 8, column: 8 } });
  expect(result.diagnostics[0]!.message).toContain("member");
});

test("fix10: import diagnostics distinguish duplicates, forms and relative paths", () => {
  const duplicate = buildModel(project('import { List } from "./list.mesh.mx"\nimport { List } from "./list.mesh.mx"\n' + keyed + READ));
  expect(duplicate.diagnostics.map((d) => d.code)).toEqual(["mesh_reference_duplicate_import"]);
  // Positioned at the second `List` (line 2, column 9), not at the statement.
  expect(duplicate.diagnostics[0]!.position).toMatchObject({ line: 2, column: 9 });
  const aliased = buildModel(project('import { List } from "./list.mesh.mx"\nimport { List as Other, List as List } from "./list.mesh.mx"\n' + keyed + READ));
  expect(aliased.diagnostics.map((d) => [d.code, d.position.line, d.position.column])).toEqual([["mesh_reference_duplicate_import", 2, 32]]);
  // A wrong imported name is positioned at the name, an alias is not what is wrong.
  const wrongAlias = buildModel(project('import { Usr as List } from "./list.mesh.mx"\n' + keyed + READ));
  expect(wrongAlias.diagnostics.map((d) => [d.code, d.position.line, d.position.column])).toEqual([["mesh_reference_unknown_import", 1, 9]]);
  // A default or side-effect import is neither form; a namespace import is one, and is accepted.
  for (const declaration of ['import List from "./list.mesh.mx"', 'import "./list.mesh.mx"', 'import List, * as lists from "./list.mesh.mx"']) {
    expect(buildModel(project(declaration + '\n' + keyed + READ)).diagnostics).toEqual([expect.objectContaining({ code: "mesh_reference_import_form", message: "import the entity by name or as a namespace: `import { List } from …` or `import * as billing from …`" })]);
  }
  expect(buildModel(project('import * as List from "./list.mesh.mx"\n' + keyed + READ)).diagnostics).toEqual([]);
  for (const declaration of ['import type { List } from "./list.mesh.mx"', 'import { type List } from "./list.mesh.mx"', 'import type * as lists from "./list.mesh.mx"']) {
    expect(buildModel(project(declaration + '\n' + keyed + READ)).diagnostics).toEqual([expect.objectContaining({ code: "mesh_reference_import_form", message: "import the entity by name or as a namespace, not as a type: `import { List } from …` or `import * as billing from …`", position: expect.objectContaining({ line: 1, column: 0 }) })]);
  }
  expect(buildModel(project('import List, { List as L } from "./list.mesh.mx"\n' + keyed + READ)).diagnostics).toEqual([expect.objectContaining({ code: "mesh_reference_import_form", position: expect.objectContaining({ line: 1, column: 0 }) })]);
  // MX itself refuses an import that is not one ES import declaration (decision 193).
  expect(buildModel(project('import x = require("./list.mesh.mx")\n' + keyed + READ)).diagnostics).toEqual([expect.objectContaining({ code: "mesh_template_invalid_statement", position: expect.objectContaining({ line: 1, column: 0 }) })]);
  const nonrelative = build('import { List } from "lists"\n' + keyed);
  expect(nonrelative.diagnostics).toEqual([expect.objectContaining({ code: "mesh_reference_unknown_import", message: "The import path must be relative (start with ./ or ../), or be \"meshfw\" for Mesh's own functions (`import { Mesh } from \"meshfw\"`) or \"meshfw/mixins\" for Mesh's mixins (`import { Timestamps } from \"meshfw/mixins\"`)" })]);
});

test("fix11: existing but unconfigured entity imports are rejected", () => {
  const root = mkdtempSync(join(tmpdir(), "mesh-import-"));
  try {
    mkdirSync(join(root, "todo"));
    writeFileSync(join(root, "todo/list.mesh.mx"), list);
    const configured = project('import { List } from "./list.mesh.mx"\n' + keyed + READ);
    const result = buildModel({ root, files: configured.files.slice(0, 1) });
    expect(result.document).toBeNull();
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: "mesh_reference_unknown_entity", message: "./list.mesh.mx exists but is not under the configured entity directories", position: expect.objectContaining({ line: 1, column: 0 }) })]);
    expect(buildModel({ ...configured, root }).diagnostics).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [name, codes] of [
  ["computed-missing-body", [["mesh_model_shape", 6, 4]]],
  ["set-missing-value", [["mesh_option_member_line", 9, 10]]],
  ["set-nonliteral", [["mesh_model_shape", 9, 10]]],
  ["multiple-shape-errors", [["mesh_model_shape", 6, 4], ["mesh_reference_unknown_member", 10, 8]]],
] as const) test(`fix1: positioned recovery for ${name}`, () => {
  const result = build(fixture(`fix1/${name}.mesh.mx`).source);
  expect(result.document).toBeNull();
  expect(result.diagnostics.map((d) => [d.code, d.position.line, d.position.column])).toEqual(codes.map((c) => [...c]));
});
