import type { DiagnosticEnd, DiagnosticFix } from "@meshfw/model";

/**
 * The fixes Mesh adds to a diagnostic MX reports about a Mesh file (D64). MX stays dialect-neutral: it carries a code, a
 * start and an end, and Mesh, which knows its own syntax, writes the edit from them and the file's text. A hook's
 * `ctx.report` cannot carry fixes yet (MX request mesh-1iza), so a hook's mechanical repair is written here too, keyed by
 * its code. Every function gives no fix unless the text at the range is the one the message is about.
 */
export interface MxFixInput {
  readonly code: string;
  readonly message: string;
  /** Start of the range, a UTF-16 offset in `source`. */
  readonly offset: number;
  readonly end?: DiagnosticEnd;
  /** The text of the file the offsets index. */
  readonly source: string;
}

/**
 * The fixes, and the end of the range when MX gives none and Mesh finds it: a hook's `ctx.report` places a diagnostic at
 * a start only (`name="title"`), and the range is then the option the fix replaces.
 */
export function mxDiagnosticFixes(d: MxFixInput): { fixes: DiagnosticFix[]; end?: number } {
  if (d.code === "MESH_NAME" || (d.code === "MESH_OPTION_VALUE" && /option `name` must be atom, got string/.test(d.message))) {
    const fixes = stringNameFix(d);
    const end = d.end ? undefined : fixes[0]?.edits[0]?.end;
    return end === undefined ? { fixes } : { fixes, end };
  }
  return { fixes: fixesOf(d) };
}

function fixesOf(d: MxFixInput): DiagnosticFix[] {
  switch (d.code) {
    case "MESH_UNSPACED_NAME":
      return unspacedNameFix(d);
    case "MESH_DUPLICATE_OPTION":
      return duplicateOptionFix(d);
    default:
      return [];
  }
}

// The dialect's message (`unspacedMessage` in `dialect.ts`): the name as written, then the spaced spelling. The
// message with no tag to offer (`kind :x`) has no mechanical repair.
const UNSPACED = /^`([^`]+)` writes the name against the tag; Mesh writes a name after a space: `([^`]+)`$/;

/** `uuid:id` to `uuid :id`, and `<:x/>` under a parent whose default tag is `setter` to `setter :x`. */
function unspacedNameFix({ message, offset, end, source }: MxFixInput): DiagnosticFix[] {
  const match = UNSPACED.exec(message);
  if (!match || !end || source.slice(offset, end.offset) !== match[1]) return [];
  return [{ title: `Write \`${match[2]}\``, edits: [{ offset, end: end.offset, newText: match[2]! }] }];
}

/**
 * The earlier of two options (the range MX reports, at the one it drops), removed with the blanks before it, so the line
 * keeps the meaning MX gives it: the later option (`string :a :b` becomes `string :b`; `min=1 min=2` becomes `min=2`).
 * It reads only the range, never the message, which Mesh rewords (D55).
 */
function duplicateOptionFix({ offset, end, source }: MxFixInput): DiagnosticFix[] {
  if (!end || end.offset <= offset) return [];
  let start = offset;
  while (start > 0 && (source[start - 1] === " " || source[start - 1] === "\t")) start--;
  if (start === offset) return [];
  const written = source.slice(offset, end.offset);
  if (/[\r\n]/.test(written)) return [];
  return [{ title: `Remove \`${written}\`, keeping the later one`, edits: [{ offset: start, end: end.offset, newText: "" }] }];
}

/** A name Mesh can write as an atom: `:title`, `:first-name`, `:Todo`. */
const ATOM_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const NAME_STRING = /(?<![\w-])name=(?:"([^"\r\n]*)"|'([^'\r\n]*)')/g;

/**
 * `name="title"` to `:title`, where a declaration's name is an atom. The `name=` option is found on the diagnostic's
 * line, around its start: MX places the error at the option, its key or its value depending on the check.
 */
function stringNameFix({ offset, source }: MxFixInput): DiagnosticFix[] {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  const newline = source.indexOf("\n", offset);
  const line = source.slice(lineStart, newline === -1 ? source.length : newline);
  for (const match of line.matchAll(NAME_STRING)) {
    const from = lineStart + match.index;
    const to = from + match[0].length;
    if (offset < from || offset >= to) continue;
    const name = match[1] ?? match[2]!;
    if (!ATOM_NAME.test(name)) return [];
    return [{ title: `Write \`:${name}\``, edits: [{ offset: from, end: to, newText: `:${name}` }] }];
  }
  return [];
}
