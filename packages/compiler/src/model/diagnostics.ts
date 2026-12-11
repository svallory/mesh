import type { Diagnostic, DiagnosticEnd, DiagnosticFix, SourcePosition } from "@meshfw/model";

/** UTF-16 position conversion only; never interprets entity syntax. */
export function positionAt(
  source: string,
  file: string,
  offset: number,
): SourcePosition {
  const before = source.slice(0, offset);
  return {
    file,
    line: before.split("\n").length,
    column: offset - (before.lastIndexOf("\n") + 1),
    offset,
  };
}
/**
 * The UTF-16 offset of a 1-based line and a 0-based column, counted as MX counts them (MX's `offsetOf` is not exported):
 * a line starts after a `\n` only, and a line or a column past the end clamps to the text's length. The inverse of
 * `positionAt`, for a diagnostic MX positions in another file, which arrives with `offset: -1`.
 */
export function offsetAt(source: string, line: number, column: number): number {
  if (line < 1) return source.length;
  let start = 0;
  for (let at = 1; at < line; at++) {
    const newline = source.indexOf("\n", start);
    if (newline === -1) return source.length;
    start = newline + 1;
  }
  return Math.min(start + column, source.length);
}
/** An error diagnostic. `more` carries its end and its fixes, when the check knows them. */
export function error(
  code: string,
  message: string,
  position: SourcePosition,
  hint: string | null = null,
  more: Fixes = {},
): Diagnostic {
  return { severity: "error", code, message, position, hint, ...more };
}

/** The end and the fixes a check gives a diagnostic, each only when known (`error`, `fail`). */
export interface Fixes {
  end?: DiagnosticEnd;
  fixes?: readonly DiagnosticFix[];
}

/**
 * The end of a range that starts at `position` and holds `text`, as written. The text may not hold a line break: a
 * name, an atom or a reference never does.
 */
export function endAfter(position: SourcePosition, text: string): DiagnosticEnd {
  return { line: position.line, column: position.column + text.length, offset: position.offset + text.length };
}

/**
 * A misspelt name (`written`, at `position`) and the names it may mean: the range of the name and one fix per
 * candidate, each replacing the whole written text. `written` is the text as it sits in the source, sigil included
 * (`:titel`, `&titel`, `Ivnoice`), and so is each candidate (`:title`). No candidate gives the end alone.
 */
export function didYouMean(
  position: SourcePosition,
  written: string,
  candidates: readonly (string | undefined)[],
  /** Where the diagnostic starts, when not at the name (a line whose name is the misspelt word): the range ends after the name all the same. */
  start: SourcePosition = position,
): Fixes {
  const end = endAfter(position, written);
  // A name read from another file than the diagnostic's (a shipped mixin's line, positioned at the `use` line) gives no edit.
  if (position.file !== start.file || end.offset < start.offset) return {};
  const fixes = [...new Set(candidates.filter((c): c is string => c !== undefined && c !== written))]
    .map((candidate) => ({ title: `Replace with \`${candidate}\``, edits: [{ offset: position.offset, end: end.offset, newText: candidate }] }));
  return fixes.length ? { end, fixes } : { end };
}
