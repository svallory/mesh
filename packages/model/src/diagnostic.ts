import type { SourcePosition } from "./position.ts";

export type DiagnosticSeverity = "error" | "warning";

/**
 * Where a diagnostic's range ends, in the same file as its `position`. Exclusive: the first character after the range.
 * The shape of MX's `IrDiagnosticEnd`: `line` 1-based, `column` 0-based, `offset` in UTF-16 code units.
 */
export interface DiagnosticEnd {
  line: number;
  column: number;
  offset: number;
}

/**
 * One text replacement of a {@link DiagnosticFix}: the UTF-16 code units from `offset` up to, and excluding, `end`
 * become `newText`. An insertion has `offset === end`. The shape of MX's `IrDiagnosticEdit`.
 */
export interface DiagnosticEdit {
  offset: number;
  end: number;
  newText: string;
}

/**
 * A change that resolves a diagnostic, for a tool or an agent to apply. Every offset indexes the diagnostic's own file
 * (`position.file`); the edits of one fix never overlap, so applying all of them, each against the original text,
 * yields the fixed source. The shape of MX's `IrDiagnosticFix`.
 */
export interface DiagnosticFix {
  /** What applying the fix does, in a few words: "Replace with `:title`". */
  title: string;
  edits: readonly DiagnosticEdit[];
}

/**
 * One build error or warning, Mesh's own or MX's as Mesh reports it. Names the file and the line, and, when known,
 * a hint in words and the edits that fix it.
 */
export interface Diagnostic {
  severity: DiagnosticSeverity;
  /** Stable identifier, for example `mesh_name_duplicate_entity`. Never reworded once shipped. */
  code: string;
  message: string;
  /** Where the range starts. `position.file` is the file every offset of `end` and `fixes` is measured in. */
  position: SourcePosition;
  /** Where the range ends (exclusive), when known. Absent for a diagnostic about a whole file or with no known end. */
  end?: DiagnosticEnd;
  /**
   * What the author should do, in words, when there is a single obvious answer. Advice, not an edit: `fixes` holds the
   * edits. Printed as the `fix:` line under the diagnostic.
   */
  hint: string | null;
  /**
   * The changes that resolve the diagnostic, one per alternative (one per "did you mean" candidate), only where the
   * repair is mechanical. Absent on most diagnostics.
   */
  fixes?: readonly DiagnosticFix[];
}

/**
 * `file:line:column severity CODE message`, with an indented `fix:` line carrying the hint when there is one. `end` and
 * `fixes` are not printed: they are for tools. The stored
 * column is 0-based; the printed one is 1-based, as MX's own formatters print it and as
 * editors and terminals open `file:line:column`.
 */
export function formatDiagnostic(d: Diagnostic): string {
  const { file, line, column } = d.position;
  // Executable config errors may contain line breaks. Keep message and hint each on one line.
  const oneLine = (text: string) => text.replace(/[\r\n\u2028\u2029]/g, (char) =>
    char === "\r" ? "\\r" : char === "\n" ? "\\n" : char === "\u2028" ? "\\u2028" : "\\u2029");
  // `code` is typed as required, but a value from outside the model may lack it: print the line without one then.
  const code = d.code ? `${oneLine(d.code)} ` : "";
  const head = `${oneLine(file)}:${line}:${column + 1} ${d.severity} ${code}${oneLine(d.message)}`;
  return d.hint === null ? head : `${head}\n  fix: ${oneLine(d.hint)}`;
}
