import { expect, test } from "bun:test";
import { buildModel } from "../src/front-end/build.ts";
import { parse } from "./helpers.ts";
import { build, keyed } from "./v4.ts";

const title = keyed + "    string :title\n";

test("diagnostics follow authored positions, not validation phase order", () => {
  const result = build(title + "  actions\n    update :change\n      input\n        &titel\n      do\n        set\n          &title=foo\n");
  expect(result.diagnostics.map((d) => [d.code, d.position.line, d.position.column])).toEqual([
    ["mesh_reference_unknown_member", 8, 8], ["mesh_model_shape", 11, 10],
  ]);
});

test("diagnostics are ordered by file before source position", () => {
  const source = keyed + "    mystery :field\n";
  const result = buildModel({ root: "/project", files: [
    { file: "z.mesh.mx", source }, { file: "a.mesh.mx", source },
  ] });
  expect(result.diagnostics.map((d) => d.position.file)).toEqual(["a.mesh.mx", "z.mesh.mx"]);
});

test.each([
  ["      input\n        member name=\"title\"\n", 8, 8],
  ["      do\n        set\n          member name=\"title\" value=\"new\"\n", 9, 10],
] as const)("authored member has one positioned error: %s", (body, line, column) => {
  const result = build(title + "  actions\n    update :change\n" + body);
  expect(result.document).toBeNull();
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ code: "mesh_syntax_invalid", message: expect.stringContaining("not a known tag"), position: expect.objectContaining({ line, column }) }),
  ]);
});

test("deduplication preserves distinct failures at the same position", () => {
  const result = build(keyed + "    string :title min=-1 max=-2\n");
  expect(result.diagnostics.map((d) => d.message)).toEqual([
    "min cannot exceed max", "String bounds must be non-negative integers",
  ]);
  expect(result.diagnostics[0]!.position).toEqual(result.diagnostics[1]!.position);
});

// MX's member-line errors (an input assignment, options after the line) are
// MX's own codes at MX's position; a `set` line without a value is the builder's
// mesh_option_member_line at the line.
test.each([
  ['      input\n        &title="new"\n', "mesh_option_unknown", 8, 8, 1],
  ["      do\n        set\n          &title=1 min=2\n", "mesh_parse_invalid_character", 9, 19, 1],
  ["      do\n        set\n          &title\n", "mesh_option_member_line", 9, 10, 0],
] as const)("invalid member-line shape: %s", (body, code, line, column, mxErrors) => {
  const source = title + "  actions\n    update :change\n" + body;
  expect(parse(source).diagnostics).toHaveLength(mxErrors);
  const result = build(source);
  expect(result.document).toBeNull();
  expect(result.diagnostics).toEqual([
    expect.objectContaining({ code, position: expect.objectContaining({ line, column }) }),
  ]);
});

test.each([
  "&title=\"new\"",
  "&title=() => \"new\"",
])("a set member line with a value builds: %s", (line) => {
  expect(build(title + `  actions\n    update :change\n      do\n        set\n          ${line}\n`).diagnostics).toEqual([]);
});

test.each([
  "boolean :flag values=[:yes]",
  "boolean :flag min=0",
  "boolean :flag max=1",
  "boolean :flag match=/yes/",
  "string :label on=:create",
])("wrong-type options are rejected by contracts: %s", (field) => {
  const source = keyed + `    ${field}\n`;
  expect(parse(source).diagnostics).toHaveLength(1);
  expect(build(source).diagnostics).toEqual([
    expect.objectContaining({ code: "mesh_option_unknown" }),
  ]);
});

test.each([
  ["(() => { &done = true; return true })", [["mesh_expression_member_assign", 6, 33]]],
  ["(() => { &done++; return true })", [["mesh_expression_member_assign", 6, 33]]],
  ["(() => { &done.x = 1; return true })", [["mesh_expression_member_assign", 6, 33]]],
  ["(() => { &done[0] = 1; return true })", [["mesh_expression_member_assign", 6, 33]]],
  // No assignment to a member. A block body is plain code, which a read's filter refuses, since it runs as SQL (`mesh_expression_not_sql`).
  ["(() => { const o = {}; o[&done] = 1; return true })", [["mesh_expression_not_sql", 6, 25]]],
  ["(() => &done === true)", []],
  ["(() => { const done = &done; return done })", [["mesh_expression_not_sql", 6, 25]]],
] as const)("mesh_expression_member_assign is positioned on the assignment: %s", (filter, expected) => {
  const source = keyed + `    boolean :done\n  actions\n    read :custom filter=${filter}\n`;
  const result = build(source);
  expect(result.diagnostics.map((d) => [d.code, d.position.line, d.position.column])).toEqual(expected.map((e) => [...e]));
  if (expected[0]?.[0] === "mesh_expression_member_assign") expect(result.diagnostics[0]!.message).toBe("`&done` cannot be assigned inside an expression; use a `set` line");
});

test.each([
  ["          &title=\"a\"\n          &title=\"b\"\n", [["mesh_name_duplicate_set", 11, 10]]],
  ["          &title=\"a\"\n          &done=true\n", []],
] as const)("mesh_name_duplicate_set is positioned on the second line: %s", (lines, expected) => {
  const source = title + "    boolean :done\n  actions\n    update :change\n      do\n        set\n" + lines;
  const result = build(source);
  expect(result.diagnostics.map((d) => [d.code, d.position.line, d.position.column])).toEqual(expected.map((e) => [...e]));
  if (expected.length) expect(result.diagnostics[0]!.message).toBe("`&title` is set twice in this action");
});

test("the same member in two separate set blocks is not a duplicate", () => {
  const source = title + "  actions\n    update :change\n      do\n        when=() => true\n          set\n            &title=\"a\"\n        set\n          &title=\"b\"\n";
  expect(build(source).diagnostics).toEqual([]);
});
