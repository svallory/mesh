import { randomBytes } from "node:crypto";
import type { SourcePosition } from "@meshfw/model";

/**
 * Where generated code came from (bead mesh-k34s; design `notes/architecture/tsc-error-mapping-design.md` in the space).
 *
 * A printed function knows, range by range, which offset of its authored text it came from (`CodeMap`). Jig and
 * Prettier then move it: Jig prints it somewhere in a file, Prettier re-wraps it. Neither gives a source map, so:
 *
 * 1. while a generator's views are made, `withOrigins` is open and `markOrigin` puts a sentinel in front of the code it
 *    is given: two private-use characters around a nonce made per scope and an id. A template prints the code verbatim;
 * 2. `takeOrigins` removes the sentinels from the rendered text and says where each was, so the formatter gets exactly
 *    the text it would get without them;
 * 3. `mapFormatted` aligns the rendered text with the formatted one, ignoring whitespace, and gives every formatted
 *    character inside a marked code its source position, as runs (`OriginRun`) that `originAt` looks up.
 *
 * Nothing searches the authored text: an author's string cannot spell the nonce.
 */

/** One range of printed code: `[from, to)` came from the authored text at `source`, char for char when `exact`. */
export interface CodeSegment {
  readonly from: number;
  readonly to: number;
  /** An offset in the authored text (`Expression.source`). */
  readonly source: number;
  /** Each character maps to the next source offset; otherwise the whole range maps to `source`. */
  readonly exact: boolean;
}

/** Where one printed code came from: the authored text, where it starts, and its segments in code order. */
export interface CodeMap {
  /** The authored text (`Expression.source`). */
  readonly text: string;
  /** Where `text` starts in its entity file. */
  readonly position: SourcePosition;
  /** Sorted by `from`; a code offset no segment covers maps to the start of `text`. */
  readonly segments: readonly CodeSegment[];
}

/** A run of formatted characters that map to consecutive source positions on one line (or all to one, unless `exact`). */
export interface OriginRun {
  /** Offset in the formatted file. */
  readonly at: number;
  readonly length: number;
  /** The source position of the first character. */
  readonly position: SourcePosition;
  readonly exact: boolean;
}

/** The ranges of a formatted file whose code came from authored text, and their runs. */
export interface FileOrigins {
  /** Sorted by `at`. */
  readonly runs: readonly OriginRun[];
  /** One per marked code: the formatted range `[from, to)` it covers. */
  readonly spans: readonly { readonly from: number; readonly to: number }[];
}

interface Scope {
  readonly nonce: string;
  readonly maps: CodeMap[];
}
let current: Scope | undefined;

/**
 * Runs `fn` (synchronous, as `withNaming`'s) with an origin scope open, and returns its result and the scope that
 * `takeOrigins` reads the sentinels with.
 */
export function withOrigins<T>(fn: () => T): { result: T; scope: OriginScope } {
  const previous = current;
  const scope: Scope = { nonce: randomBytes(6).toString("hex"), maps: [] };
  current = scope;
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error("withOrigins runs synchronous functions only");
    return { result, scope };
  } finally {
    current = previous;
  }
}
export type OriginScope = Scope;

const OPEN = "";
const CLOSE = "";

/** `code` with a sentinel in front when an origin scope is open, else `code` itself. */
export function markOrigin(code: string, map: CodeMap): string {
  if (!current) return code;
  current.maps.push(map);
  return `${OPEN}${current.nonce}:${current.maps.length - 1}${CLOSE}${code}`;
}

/** A marked code in rendered text, after the sentinels were removed: it starts at `at` and is `map`'s code. */
export interface Anchor {
  readonly at: number;
  readonly length: number;
  readonly map: CodeMap;
}

/**
 * The rendered text without its sentinels, and where each marked code starts in it. A code's length is taken from its
 * map's last segment, so a template that changed the code loses at most that entry's mapping.
 */
export function takeOrigins(rendered: string, scope: OriginScope | undefined): { text: string; anchors: Anchor[] } {
  if (!scope || scope.maps.length === 0) return { text: rendered, anchors: [] };
  const pattern = new RegExp(`${OPEN}${scope.nonce}:(\\d+)${CLOSE}`, "g");
  const anchors: Anchor[] = [];
  let text = "";
  let last = 0;
  for (const match of rendered.matchAll(pattern)) {
    text += rendered.slice(last, match.index);
    last = match.index! + match[0].length;
    const map = scope.maps[Number(match[1])]!;
    const length = map.segments.length ? map.segments[map.segments.length - 1]!.to : 0;
    anchors.push({ at: text.length, length, map });
  }
  text += rendered.slice(last);
  return { text, anchors };
}

/** The source position of `offset` in `map`'s authored text. */
function sourcePosition(map: CodeMap, offset: number): SourcePosition {
  const before = map.text.slice(0, offset);
  const newline = before.lastIndexOf("\n");
  const lines = newline === -1 ? 0 : before.split("\n").length - 1;
  return {
    file: map.position.file,
    line: map.position.line + lines,
    column: newline === -1 ? map.position.column + offset : offset - newline - 1,
    offset: map.position.offset + offset,
  };
}

/** The authored offset printed code offset `at` came from, and whether neighbours advance with it. */
function sourceOffset(map: CodeMap, at: number): { offset: number; exact: boolean } {
  for (const segment of map.segments)
    if (at >= segment.from && at < segment.to)
      return segment.exact ? { offset: segment.source + at - segment.from, exact: true } : { offset: segment.source, exact: false };
  return { offset: 0, exact: false };
}

const isSpace = (char: string) => /\s/.test(char);
const same = (a: string, b: string) => a === b || ((a === "'" || a === '"') && (b === "'" || b === '"'));

/** The most differences the alignment looks for before it gives up on a file. */
const MAX_DIFFERENCES = 2000;

/**
 * Myers' diff of `a` and `b` (the non-whitespace characters of the rendered and formatted texts): for each index of `b`
 * that matches one of `a`, that index; -1 elsewhere. `undefined` when more than `MAX_DIFFERENCES` edits separate them.
 */
function align(a: string[], b: string[]): Int32Array | undefined {
  const n = a.length, m = b.length, max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= Math.min(max, MAX_DIFFERENCES); d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && same(a[x]!, b[y]!)) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    if (found !== -1) break;
  }
  if (found === -1) return undefined;
  const matched = new Int32Array(m).fill(-1);
  let x = n, y = m;
  for (let d = found; d >= 0; d--) {
    const saved = trace[d]!;
    const at = (k: number) => saved[k + d + 1]!;
    const k = x - y;
    const previous = d === 0 ? k : k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const startX = d === 0 ? 0 : at(previous);
    const startY = startX - previous;
    // The edit moves one step from the start (down when it came from k + 1, right from k - 1); the snake follows it.
    const midX = d === 0 ? 0 : previous === k + 1 ? startX : startX + 1;
    const midY = d === 0 ? 0 : previous === k + 1 ? startY + 1 : startY;
    while (x > midX && y > midY) { x--; y--; matched[y] = x; }
    x = startX; y = startY;
  }
  return matched;
}

/**
 * The origins of `formatted`, the formatter's output for `rendered` (the text `takeOrigins` returned), given its anchors.
 * Empty when there is no anchor, or when the two differ too much to align.
 */
export function mapFormatted(rendered: string, formatted: string, anchors: readonly Anchor[]): FileOrigins | undefined {
  if (anchors.length === 0) return undefined;
  const a: string[] = [], aAt: number[] = [];
  for (let i = 0; i < rendered.length; i++) if (!isSpace(rendered[i]!)) { a.push(rendered[i]!); aAt.push(i); }
  const b: string[] = [], bAt: number[] = [];
  for (let i = 0; i < formatted.length; i++) if (!isSpace(formatted[i]!)) { b.push(formatted[i]!); bAt.push(i); }
  const matched = align(a, b);
  if (!matched) return undefined;
  const sorted = [...anchors].sort((x, y) => x.at - y.at);
  const anchorOf = (at: number): Anchor | undefined => {
    let low = 0, high = sorted.length - 1, found: Anchor | undefined;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (sorted[middle]!.at <= at) { found = sorted[middle]; low = middle + 1; } else high = middle - 1;
    }
    return found && at < found.at + found.length ? found : undefined;
  };
  const runs: OriginRun[] = [];
  const spans = new Map<Anchor, { from: number; to: number }>();
  let open: { at: number; length: number; anchor: Anchor; source: number; exact: boolean } | undefined;
  const close = () => {
    if (!open) return;
    runs.push({ at: open.at, length: open.length, position: sourcePosition(open.anchor.map, open.source), exact: open.exact });
    open = undefined;
  };
  for (let j = 0; j < b.length; j++) {
    const i = matched[j]!;
    const anchor = i === -1 ? undefined : anchorOf(aAt[i]!);
    if (!anchor) { close(); continue; }
    const at = bAt[j]!;
    const span = spans.get(anchor);
    if (span) span.to = at + 1; else spans.set(anchor, { from: at, to: at + 1 });
    const { offset, exact } = sourceOffset(anchor.map, aAt[i]! - anchor.at);
    const extends_ = open && open.anchor === anchor && open.at + open.length === at && open.exact === exact &&
      (exact ? open.source + open.length === offset && !open.anchor.map.text.slice(open.source, offset).includes("\n") : open.source === offset);
    if (extends_) { open!.length++; continue; }
    close();
    open = { at, length: 1, anchor, source: offset, exact };
  }
  close();
  return { runs, spans: [...spans.values()].sort((x, y) => x.from - y.from) };
}

/**
 * The source position of offset `at` of a formatted file: the run that holds it, else, inside a marked code's span, the
 * nearest mapped character before it (a parenthesis the formatter added has no origin of its own). `undefined` outside
 * every span.
 */
export function originAt(origins: FileOrigins | undefined, at: number): SourcePosition | undefined {
  if (!origins || !origins.spans.some((span) => at >= span.from && at < span.to)) return undefined;
  let low = 0, high = origins.runs.length - 1, run: OriginRun | undefined;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (origins.runs[middle]!.at <= at) { run = origins.runs[middle]; low = middle + 1; } else high = middle - 1;
  }
  if (!run) return undefined;
  // A run holds only non-whitespace characters, consecutive in the formatted text, so the step is within the run.
  const step = Math.min(at - run.at, run.length - 1);
  if (!run.exact || step === 0) return run.position;
  return { ...run.position, column: run.position.column + step, offset: run.position.offset + step };
}

/** The offset of 1-based `line` and `column` (UTF-16 units, as tsc counts them) in `text`. */
export function offsetOf(text: string, line: number, column: number): number {
  let at = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf("\n", at);
    if (next === -1) return text.length;
    at = next + 1;
  }
  return at + column - 1;
}
