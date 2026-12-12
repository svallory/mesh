import { basename, dirname, posix } from "node:path";
import type { GeneratedFile } from "./emit.ts";
import type { FileOrigins } from "./origins.ts";

/**
 * Standard source maps (version 3) for generated files that print authored code (bead mesh-nvhy), written from the
 * same runs `mesh check` reads (`GeneratedFile.origins`, `origins.ts`). Each such file gets a sidecar `<file>.map` and
 * a last line `//# sourceMappingURL=<file>.map`; every other file is left as it is.
 *
 * What a consumer gets is what `originAt` gives, at the start of every token: an exact run (characters that map one to
 * one) has a segment at each token start inside it, so a lookup at an identifier or a punctuation mark lands on its own
 * authored column; an inexact run (Mesh's wrapper, a translated expression) has one segment, the function's start. A
 * character the formatter added maps, as `originAt` has it, to the segment before it, and the end of each marked code
 * closes the mapping with a segment that has no source, so the generated code around it maps to nothing.
 *
 * Off unless the project sets `typescript.sourceMaps` (decided in the PR for mesh-nvhy): Bun does not follow an input
 * source map, so stack traces stay on the generated file, and `tsc` does not read them either.
 */

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** One signed number as a base64 VLQ, the source map encoding. */
function vlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = "";
  do {
    let digit = rest & 31;
    rest >>>= 5;
    if (rest > 0) digit |= 32;
    out += BASE64[digit];
  } while (rest > 0);
  return out;
}

const isWord = (char: string) => /[\p{L}\p{N}_$]/u.test(char);

/** A mapping at a formatted offset: to a source line and column, or to nothing (`source` undefined). */
interface Point {
  readonly at: number;
  readonly source?: { readonly file: string; readonly line: number; readonly column: number };
}

/** The mapping points of `origins` in `contents`, sorted by offset, one per offset. */
function pointsOf(contents: string, origins: FileOrigins): Point[] {
  const points = new Map<number, Point>();
  for (const run of origins.runs) {
    const { file, line, column } = run.position;
    if (!run.exact) { points.set(run.at, { at: run.at, source: { file, line, column } }); continue; }
    for (let step = 0; step < run.length; step++) {
      const char = contents[run.at + step]!;
      if (step === 0 || !isWord(char) || !isWord(contents[run.at + step - 1]!))
        points.set(run.at + step, { at: run.at + step, source: { file, line, column: column + step } });
    }
  }
  // A span's end closes its mapping, unless a mapped character starts right there.
  for (const span of origins.spans) if (!points.has(span.to)) points.set(span.to, { at: span.to });
  return [...points.values()].sort((a, b) => a.at - b.at);
}

/**
 * The version 3 source map of `file` (which must carry origins), as JSON. `sources` are relative to the map's folder,
 * which is the generated file's folder; positions are 0-based lines and UTF-16 columns, as the format has them.
 */
export function sourceMapOf(file: GeneratedFile & { readonly origins: FileOrigins }): string {
  const points = pointsOf(file.contents, file.origins);
  const folder = dirname(file.path);
  const sources: string[] = [];
  const indexOf = new Map<string, number>();
  const lines: string[][] = [];
  let line = 0, lineStart = 0;
  // The previous values each field is relative to: the column per line, the others across the whole map.
  let column = 0, sourceIndex = 0, sourceLine = 0, sourceColumn = 0;
  for (const point of points) {
    while (true) {
      const next = file.contents.indexOf("\n", lineStart);
      if (next === -1 || next >= point.at) break;
      line++; lineStart = next + 1; column = 0;
    }
    const generated = point.at - lineStart;
    let segment = vlq(generated - column);
    column = generated;
    if (point.source) {
      let index = indexOf.get(point.source.file);
      if (index === undefined) {
        index = sources.length;
        indexOf.set(point.source.file, index);
        sources.push(posix.relative(folder, point.source.file));
      }
      segment += vlq(index - sourceIndex) + vlq(point.source.line - 1 - sourceLine) + vlq(point.source.column - sourceColumn);
      sourceIndex = index; sourceLine = point.source.line - 1; sourceColumn = point.source.column;
    }
    (lines[line] ??= []).push(segment);
  }
  const mappings = Array.from({ length: lines.length }, (_, i) => (lines[i] ?? []).join(",")).join(";");
  return JSON.stringify({ version: 3, file: basename(file.path), sources, names: [], mappings });
}

/** The comment that points a generated file at its map. */
export const sourceMappingComment = (path: string): string => `//# sourceMappingURL=${basename(path)}.map\n`;

/**
 * `files` with a source map beside each one that has origins: the file gains the `sourceMappingURL` comment as its last
 * line (after its formatted text, so its origins still hold), and `<path>.map` holds the map. Sorted as given; the maps
 * are inserted after their files.
 */
export function withSourceMaps(files: readonly GeneratedFile[]): GeneratedFile[] {
  const paths = new Set(files.map((file) => file.path));
  const out: GeneratedFile[] = [];
  for (const file of files) {
    if (!file.origins || file.origins.runs.length === 0) { out.push(file); continue; }
    const mapPath = `${file.path}.map`;
    if (paths.has(mapPath)) throw new Error(`Cannot write the source map of "${file.path}": another emitter writes "${mapPath}"`);
    out.push({ ...file, contents: file.contents + sourceMappingComment(file.path) });
    out.push({ path: mapPath, contents: `${sourceMapOf(file as GeneratedFile & { origins: FileOrigins })}\n` });
  }
  return out;
}
