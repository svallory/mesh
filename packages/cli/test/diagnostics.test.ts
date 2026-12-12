import { expect, test } from "bun:test";
import { CLI_CODES, diagnostic, printDiagnostics, sortDiagnostics } from "../src/diagnostics.ts";

test("diagnostics sort by file, line, column, then message without mutating the input", () => {
  const at = (file: string, line: number, column: number, message: string) => ({
    ...diagnostic("mesh_cli_generated_stale", file, message), position: { file, line, column, offset: 0 },
  });
  const input = [at("z.mx", 1, 0, "a"), at("a.mx", 2, 1, "a"), at("a.mx", 1, 2, "a"),
    at("a.mx", 1, 0, "z"), at("a.mx", 1, 0, "a")];
  expect(sortDiagnostics(input)).toEqual([input[4]!, input[3]!, input[2]!, input[1]!, input[0]!]);
  expect(input[0]!.position.file).toBe("z.mx");
  const output: string[] = [];
  printDiagnostics(input, (text) => { output.push(text); });
  expect(output.join("")).toBe("a.mx:1:1 error mesh_cli_generated_stale a\na.mx:1:1 error mesh_cli_generated_stale z\na.mx:1:3 error mesh_cli_generated_stale a\na.mx:2:2 error mesh_cli_generated_stale a\nz.mx:1:1 error mesh_cli_generated_stale a\n5 errors, 0 warnings\n");
});

test("summary counts both severities after all diagnostics", () => {
  const output: string[] = [];
  printDiagnostics([diagnostic("mesh_cli_generated_stale", "a.mx", "bad"), { ...diagnostic("mesh_cli_generated_extra", "b.mx", "notice"), severity: "warning" }],
    (text) => { output.push(text); });
  expect(output.join("")).toBe("a.mx:1:1 error mesh_cli_generated_stale bad\nb.mx:1:1 warning mesh_cli_generated_extra notice\n1 error, 1 warning\n");
});

test("each line prints its own code: a Mesh error, a Mesh warning and an MX code, in the unchanged sort order", () => {
  const at = (file: string, line: number, column: number, code: string, severity: "error" | "warning", message: string) => ({
    severity, code, message, position: { file, line, column, offset: 0 }, hint: null,
  });
  const output: string[] = [];
  printDiagnostics([
    at("b.mesh.mx", 2, 8, "mesh_tag_unknown", "error", "`<x>` is not a known tag"),
    at("a.mesh.mx", 22, 8, "mesh_reference_unknown_member", "error", "&titel is not a member of todo.Todo. Did you mean &title?"),
    at("a.mesh.mx", 3, 0, "mesh_expression_plain", "warning", "this expression runs as plain TypeScript"),
  ], (text) => { output.push(text); });
  expect(output.join("")).toBe([
    "a.mesh.mx:3:1 warning mesh_expression_plain this expression runs as plain TypeScript",
    "a.mesh.mx:22:9 error mesh_reference_unknown_member &titel is not a member of todo.Todo. Did you mean &title?",
    "b.mesh.mx:2:9 error mesh_tag_unknown `<x>` is not a known tag",
    "2 errors, 1 warning", ""].join("\n"));
});

test("a diagnostic that arrives without a code prints without one, and invents none", () => {
  const output: string[] = [];
  const { code: _code, ...noCode } = diagnostic("mesh_cli_build_threw", "a.mx", "odd");
  printDiagnostics([noCode as never], (text) => { output.push(text); });
  expect(output.join("")).toBe("a.mx:1:1 error odd\n1 error, 0 warnings\n");
});

test("every CLI code is mesh_cli_<what>, lowercase words joined by _, and each says what it means", () => {
  const codes = Object.entries(CLI_CODES);
  expect(codes.length).toBeGreaterThan(10);
  for (const [code, meaning] of codes) {
    expect(code).toMatch(/^mesh_cli(_[a-z0-9]+)+$/);
    expect(meaning.trim()).not.toBe("");
  }
  // The one generic code these replaced (ruling D76: no catch-all code) is gone.
  expect(Object.hasOwn(CLI_CODES, "mesh_cli_failed")).toBe(false);
  expect(diagnostic("mesh_cli_unknown_action", "mesh.config.ts", "x").code).toBe("mesh_cli_unknown_action");
});
