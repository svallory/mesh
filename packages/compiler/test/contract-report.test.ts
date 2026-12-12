// Every contract error of a file is reported, not only the first (bead mesh-contract-fail-stops-pass). Mesh's `analyze`
// hooks (`src/front-end/contracts.ts`) report through MX's `ctx.report` (MX 0.1.0-alpha.38, `@unstable`), which does not
// end the hook, and MX runs every tag's hook even when an earlier one reported. Before, each check was `ctx.fail`, which
// throws: the first bad call ended its tag's loop, and no later tag's hook ran, so a file showed one contract error.
import { describe, expect, test } from "bun:test";
import { build } from "./v4.ts";

const head = 'import { List } from "./list.mesh.mx"\nentity :Todo\n  attributes\n    uuid :id primary-key\n';
const codes = (body: string) => build(head + body).diagnostics.map((d) => [d.code, d.position.line, d.position.column]);

describe("two bad calls of one tag each report", () => {
  test.each([
    [
      "two belongs-to lines with a bad entity=",
      "  relationships\n    belongs-to :a entity=getList()\n    belongs-to :b entity=(List)\n",
      [["mesh_option_entity_reference", 6, 18], ["mesh_option_entity_reference", 7, 25]],
    ],
    [
      "two checks with a message that is neither text nor a function",
      '  actions\n    create :c\n      validate\n        check :a that=() => true code="a" message=1\n        check :b that=() => true code="b" message=2\n',
      [["mesh_option_value", 8, 42], ["mesh_option_value", 9, 42]],
    ],
    [
      "two enum lines with a bad values=, one from the checks every tag shares",
      "    enum :e values=[]\n    enum :f values=x\n",
      [["mesh_option_atom_list", 5, 12], ["mesh_option_atom_list", 6, 12]],
    ],
  ])("%s", (_label, body, expected) => {
    expect(codes(body)).toEqual(expected);
  });

  test("two bad options of one line each report", () => {
    expect(codes("  relationships\n    has-many :a entity=getList() through=(List)\n")).toEqual([
      ["mesh_option_entity_reference", 6, 16],
      ["mesh_option_entity_reference", 6, 41],
    ]);
  });
});

describe("bad calls on two tags each report", () => {
  test.each([
    [
      "a string with a bad match= and a belongs-to with a bad entity=",
      "    string :t match=x\n  relationships\n    belongs-to :a entity=getList()\n",
      [["mesh_model_attribute_rule", 5, 14], ["mesh_option_entity_reference", 7, 18]],
    ],
    [
      "two actions with a bad on= and a belongs-to with a bad entity=",
      "  actions\n    create :c on=f()\n    update :u on=(List)\n  relationships\n    belongs-to :a entity=getList()\n",
      [["mesh_reference_unknown_command", 6, 14], ["mesh_reference_unknown_command", 7, 17], ["mesh_option_entity_reference", 9, 18]],
    ],
    [
      "two bad string lines and two bad belongs-to lines",
      "    string :s match=x\n    string :t match=y\n  relationships\n    belongs-to :a entity=getList()\n    belongs-to :b entity=(List)\n",
      [["mesh_model_attribute_rule", 5, 14], ["mesh_model_attribute_rule", 6, 14], ["mesh_option_entity_reference", 8, 18], ["mesh_option_entity_reference", 9, 25]],
    ],
  ])("%s", (_label, body, expected) => {
    expect(codes(body)).toEqual(expected);
  });
});

// These hooks went from a throw to an explicit `continue`, `else if` or `break` when `ctx.fail` became `ctx.report`.
describe("hooks whose control flow changed each report every bad line", () => {
  test.each([
    [
      "handles: a call, an empty list and a wrapped reference on three handler lines",
      "  handlers\n    listen :a [on=getEvent()] ({ event }) {}\n    listen :b [on=[]] ({ event }) {}\n    process :c [on=(List)] ({ event }) {}\n",
      [["mesh_reference_unknown_event", 6, 15], ["mesh_reference_unknown_event", 7, 15], ["mesh_reference_unknown_event", 8, 19]],
    ],
    [
      "references: an empty actions= and an actions= that is no list on two policies",
      "  policies\n    policy :p actions=[]\n      authorize-if=() => true\n    policy :q actions=x\n      authorize-if=() => true\n",
      [["mesh_option_member_reference", 6, 14], ["mesh_option_member_reference", 8, 14]],
    ],
    [
      "rollups: a string of= on one line, a bad of= and a two-parameter filter= on the next",
      '  computed\n    count :n of="lines"\n    count :m of=1 filter=(a, b) => true\n',
      [["mesh_relationship_rollup_path_string", 6, 13], ["mesh_relationship_rollup_path", 7, 13], ["mesh_option_expression", 7, 29]],
    ],
  ])("%s", (_label, body, expected) => {
    expect(codes(body)).toEqual(expected);
  });
});

describe("still one error per option", () => {
  test("values= that is no list is mesh_option_atom_list alone, not also the enum hook's mesh_option_enum_values", () => {
    expect(codes("    enum :e values=x\n")).toEqual([["mesh_option_atom_list", 5, 12]]);
  });

  test("the tag's own hook still checks the options the shared checks did not report", () => {
    // Line 6 has a value= that is no function (shared check) and a match= that is no regular expression (string's hook).
    expect(codes("  computed\n    string :b value=x match=y\n    string :a match=x\n")).toEqual([
      ["mesh_option_expression", 6, 14],
      ["mesh_model_attribute_rule", 6, 22],
      ["mesh_model_attribute_rule", 7, 14],
    ]);
  });

  test("a name the shared checks reported is not reported again as missing", () => {
    expect(codes('  actions\n    create name="x" on=f()\n    read name="y"\n')).toEqual([
      ["mesh_name_invalid", 6, 11],
      ["mesh_reference_unknown_command", 6, 20],
      ["mesh_name_invalid", 7, 9],
    ]);
  });

  test("a call with tag parameters is not handed to its tag's hook", () => {
    expect(codes("    string|x| :t match=y\n")).toEqual([["mesh_syntax_invalid", 5, 4]]);
  });
});
