// Bead mesh-mchb, rulings D76/D80: every code Mesh emits starts with `mesh_`, so an author's code (`code=` on a check, or
// on an attribute, argument or field line) may not: it would collide with Mesh's catalogue. The rule is in the wrapper
// every contract's `analyze` goes through (`front-end/contracts.ts`), so it holds for every line that takes a `code=`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { buildModel } from "../src/front-end/build.ts";
import { buildDialect, conceptProject } from "./helpers.ts";

const disposers: (() => void)[] = [];
beforeAll(() => buildDialect(), 60_000);
afterAll(() => disposers.forEach((dispose) => dispose()));

type File = { file: string; source: string };
const built = (...files: File[]) =>
  buildModel({ root: "/project", files }).diagnostics.map((d) => [d.code, d.position.file, d.position.line, d.position.column]);
const reserved = (...files: File[]) => built(...files).filter(([code]) => code === "mesh_option_reserved_code");
const messages = (...files: File[]) =>
  buildModel({ root: "/project", files }).diagnostics.filter((d) => d.code === "mesh_option_reserved_code").map((d) => d.message);

const keyed = "entity :Todo\n  attributes\n    uuid :id primary-key\n";
const todo = (source: string): File => ({ file: "todo.mesh.mx", source });
const attribute = (code: string) => todo(`${keyed}    string :title min=1 code=${JSON.stringify(code)}\n`);
const inlineCheck = (code: string) =>
  todo(`${keyed}    string :title\n  actions\n    update :rename\n      validate\n        check :named code=${JSON.stringify(code)} message="Named" that=() => true\n`);

describe("an author's code that starts with mesh_ is mesh_option_reserved_code at the value", () => {
  test("on an attribute line", () => {
    expect(built(attribute("mesh_title"))).toEqual([["mesh_option_reserved_code", "todo.mesh.mx", 4, 24]]);
  });

  test("on an attribute line with no rule, the reserved code is reported", () => {
    expect(reserved(todo(`${keyed}    string :title code="mesh_title"\n`))).toEqual([["mesh_option_reserved_code", "todo.mesh.mx", 4, 18]]);
  });

  test("on an argument line of an action's input", () => {
    const source = `${keyed}    string :title\n  actions\n    create :create\n      input\n        &title\n        string :note max=9 code="mesh_note"\n`;
    expect(reserved(todo(source))).toEqual([["mesh_option_reserved_code", "todo.mesh.mx", 9, 27]]);
  });

  test("on an inline check", () => {
    expect(built(inlineCheck("mesh_named"))).toEqual([["mesh_option_reserved_code", "todo.mesh.mx", 8, 21]]);
  });

  test("on a named check under checks", () => {
    const source = `${keyed}    string :title\n  checks\n    check :named code="mesh_named" message="Named" that=() => true\n  actions\n    update :rename\n      validate\n        check &named\n`;
    expect(reserved(todo(source))).toEqual([["mesh_option_reserved_code", "todo.mesh.mx", 6, 17]]);
  });

  test("on a field of an event file and of a command file", () => {
    expect(reserved({ file: "paid.mesh.mx", source: 'event :Paid\n  integer :amount min=0 code="mesh_amount"\n' })).toEqual([
      ["mesh_option_reserved_code", "paid.mesh.mx", 2, 24],
    ]);
    expect(reserved({ file: "pay.mesh.mx", source: 'command :Pay\n  integer :amount min=0 code="mesh_amount"\n' })).toEqual([
      ["mesh_option_reserved_code", "pay.mesh.mx", 2, 24],
    ]);
  });

  test("on a field of a concept file, which MX lowers through the built dialect", () => {
    const made = conceptProject({
      "src/domain/concepts/Money.mesh.mx": 'concept :Money\n  integer :amount min=0 code="mesh_amount"\n',
      "src/domain/invoice.mesh.mx": "entity :Invoice\n  attributes\n    uuid :id primary-key\n    Money :total\n",
    });
    disposers.push(made.dispose);
    const said = buildModel(made.project).diagnostics.map((d) => `${d.position.file}:${d.position.line} ${d.code} ${d.message}`);
    expect(said).toEqual([
      "src/domain/concepts/Money.mesh.mx:2 mesh_option_reserved_code `integer`: code \"mesh_amount\" starts with `mesh_`, which is reserved for Mesh's own codes: choose a code of your own, such as \"amount\"",
      "src/domain/invoice.mesh.mx:4 mesh_project_tag_file_error `<Money>`'s definition has errors (concepts/Money.mesh.mx:2:25)",
    ]);
  }, 60_000);

  test.each([["MESH_TITLE"], ["Mesh_title"], ["mesh_"], ["mesh_option_value"]])("in any letter case, and the prefix alone: %s", (code) => {
    expect(built(attribute(code))).toEqual([["mesh_option_reserved_code", "todo.mesh.mx", 4, 24]]);
    expect(built(inlineCheck(code))).toEqual([["mesh_option_reserved_code", "todo.mesh.mx", 8, 21]]);
  });

  test("the message names the code and offers it without the prefix", () => {
    expect(messages(attribute("mesh_title"))).toEqual([
      "`string`: code \"mesh_title\" starts with `mesh_`, which is reserved for Mesh's own codes: choose a code of your own, such as \"title\"",
    ]);
    expect(messages(inlineCheck("mesh_"))).toEqual([
      "`check`: code \"mesh_\" starts with `mesh_`, which is reserved for Mesh's own codes: choose a code of your own, such as \"rule_failed\"",
    ]);
  });
});

describe("a code that does not start with mesh_ builds", () => {
  test.each([["title_required"], ["expected-version"], ["attempt.running"], ["meshy"], ["mesh"], ["my_mesh_code"], ["mesh-title"], ["42"]])("%s", (code) => {
    expect(built(attribute(code))).toEqual([]);
    expect(built(inlineCheck(code))).toEqual([]);
  });
});
