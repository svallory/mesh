// The bracket form `run [after=:write] ({ self }) { ... }` (ADR-0068) lowers to one `value` attribute, the method, and
// raises no warning (MX alpha.17, #500). Before, MX lowered it to two and warned; Mesh filtered that warning by message
// text. A real duplicate is an error with the stable code `MESH_DUPLICATE_OPTION` (D55): MX warns, and
// `parseEntitySource` raises it to an error. Match the code, never the message.
import { lowerSource } from "@mxlang/core";
import { expect, test } from "bun:test";
import { duplicateOptionMessage, parseEntitySource } from "../src/front-end/build.ts";
import { SYNTAX_DIALECT } from "./syntax-dialect.ts";
import { tags } from "../src/front-end/tree.ts";

const entity = (step: string) =>
  `entity :Todo\n  attributes\n    uuid :id primary-key\n    string :title\n  actions\n    update :rename\n      do\n        ${step}\n`;

test("run [after=:write] (...) { ... } lowers to one value and no warning", () => {
  const { ir, diagnostics } = parseEntitySource(entity("run [after=:write] ({ self }) { console.log(self.title) }"), "/v/todo.mesh.mx");
  expect(diagnostics).toEqual([]);
  const find = (nodes: ReturnType<typeof tags>): ReturnType<typeof tags>[number] | undefined => {
    for (const tag of nodes) {
      if (tag.name === "run") return tag;
      const inner = find(tags(tag.children as never));
      if (inner) return inner;
    }
    return undefined;
  };
  const run = find(tags(ir!.body))!;
  expect(run.attrs.filter((a) => a.kind !== "spread" && a.name === "value")).toHaveLength(1);
  expect(run.attrs.filter((a) => a.kind !== "spread" && a.name === "after")).toHaveLength(1);
});

test("MX alone reports a real duplicate option as a warning with the code MESH_DUPLICATE_OPTION", () => {
  const { diagnostics } = lowerSource("<x a=1 a=2/>", "/v/x.mesh.mx", { dialect: SYNTAX_DIALECT });
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatchObject({ severity: "warning", code: "MESH_DUPLICATE_OPTION" });
});

// D55: every duplicate option is an error in a Mesh file, a second spaced name included.
test.each([
  ["a repeated option", "    string :title max=5 max=6\n", 4, 18, "option `max` is given twice (again at 4:25); keep one"],
  ["a second spaced name", "    string :title :other\n", 4, 11, "option `name` is given twice (again at 4:19); keep one"],
  ["a repeated option on a step line", null, 8, 13, "option `after` is given twice (again at 8:27); keep one"],
])("%s is the error MESH_DUPLICATE_OPTION, in Mesh's words", (_label, line, at, column, message) => {
  const source = line === null
    ? entity("run [after=:write after=:write] ({ self }) { console.log(self.title) }")
    : `entity :Todo\n  attributes\n    uuid :id primary-key\n${line}`;
  const { diagnostics } = parseEntitySource(source, "/v/todo.mesh.mx");
  expect(diagnostics.map((d) => [d.line, d.column, d.severity, d.code, d.message])).toEqual([[at, column, "error", "MESH_DUPLICATE_OPTION", message]]);
});

test("an option given three times is one error at each dropped one, each naming the last", () => {
  const { diagnostics } = parseEntitySource("entity :Todo\n  attributes\n    uuid :id primary-key\n    string :title max=5 max=6 max=7\n", "/v/todo.mesh.mx");
  expect(diagnostics.map((d) => [d.column, d.severity, d.message])).toEqual([
    [18, "error", "option `max` is given twice (again at 4:31); keep one"],
    [24, "error", "option `max` is given twice (again at 4:31); keep one"],
  ]);
});

test.each([
  ["a plain option", "duplicate option `max`: the later one at 4:25 wins, so this one is dropped", "option `max` is given twice (again at 4:25); keep one"],
  ["a sugar", "duplicate option `:title` (`name`): the later one (`:other` (`name`)) at 4:19 wins, so this one is dropped", "option `name` is given twice (again at 4:19); keep one"],
  ["a value set by a sugar", "duplicate option `value` (set by `=`): the later one at 2:9 wins, so this one is dropped", "option `value` is given twice (again at 2:9); keep one"],
  ["a text MX may change", "something else", "an option is given twice on this line; keep one"],
])("duplicateOptionMessage: %s", (_label, mx, mesh) => {
  expect(duplicateOptionMessage(mx)).toBe(mesh);
});
