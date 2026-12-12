import type { DiagnosticEnd, DiagnosticFix } from "@meshfw/model";

/**
 * The fixes Mesh adds to a diagnostic MX reports about a Mesh file (D64). MX stays dialect-neutral: it carries a code, a
 * start and an end, and Mesh, which knows its own syntax, writes the edit from them and the file's text. A hook's
 * `ctx.report` cannot carry fixes yet (MX request mesh-1iza), so a hook's mechanical repair is written here too, keyed by
 * its code. Every function reads only the code, the range and the text at the range, never the message: MX words its
 * messages and Mesh rewords them (D55), so a fix keyed on their text would vanish when either changes (mesh-z9am). Every
 * function gives no fix unless the text at the range is the shape its code is about.
 */
export interface MxFixInput {
  readonly code: string;
  /** Start of the range, a UTF-16 offset in `source`. */
  readonly offset: number;
  readonly end?: DiagnosticEnd;
  /** The text of the file the offsets index. */
  readonly source: string;
}

/**
 * The fixes, and the end of the range when MX gives none and Mesh finds it: MX places the string-name check
 * (`mesh_option_value`) and a hook's `ctx.report` (`mesh_name_invalid`) at a start only, and the range is then the option the fix
 * replaces.
 */
export function mxDiagnosticFixes(d: MxFixInput): { fixes: DiagnosticFix[]; end?: number } {
  if (d.code === "mesh_name_invalid" || d.code === "mesh_option_value") {
    const fixes = stringNameFix(d);
    const end = d.end ? undefined : fixes[0]?.edits[0]?.end;
    return end === undefined ? { fixes } : { fixes, end };
  }
  return { fixes: fixesOf(d) };
}

function fixesOf(d: MxFixInput): DiagnosticFix[] {
  switch (d.code) {
    case "mesh_syntax_unspaced_name":
      return unspacedNameFix(d);
    case "mesh_option_duplicate":
      return duplicateOptionFix(d);
    default:
      return [];
  }
}

/**
 * `uuid:id` to `uuid :id`: the range is the tag name as written (`explainUnknownTag` in `dialect.ts` reports at the
 * name's span), and the kind is what comes before its first colon. A name with no kind (`<:x/>`) gets no fix: its kind
 * is the parent's default tag, which the range does not show (no Mesh contract sets `defaultTag` today; MX request in
 * mesh-5eia).
 */
function unspacedNameFix({ offset, end, source }: MxFixInput): DiagnosticFix[] {
  if (!end || end.offset <= offset) return [];
  const written = source.slice(offset, end.offset);
  const colon = written.indexOf(":");
  if (colon <= 0 || /\s/.test(written)) return [];
  const spaced = `${written.slice(0, colon)} ${written.slice(colon)}`;
  return [{ title: `Write \`${spaced}\``, edits: [{ offset, end: end.offset, newText: spaced }] }];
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
 * line, around its start, from the text alone. Mesh's hook (`mesh_name_invalid`) reports at the option; MX's own check of the
 * option's kind (`mesh_option_value`) reports at its value, so for that code the start must be the value's opening quote
 * and any end its closing one: a value written as a string where Mesh declares every `name` an atom (`contracts.ts`,
 * `concept-file.ts`; `member`'s string `name` is never refused for being a string).
 */
function stringNameFix({ code, offset, end, source }: MxFixInput): DiagnosticFix[] {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  const newline = source.indexOf("\n", offset);
  const line = source.slice(lineStart, newline === -1 ? source.length : newline);
  for (const match of line.matchAll(NAME_STRING)) {
    const from = lineStart + match.index;
    const to = from + match[0].length;
    if (offset < from || offset >= to) continue;
    if (code === "mesh_option_value" && (offset !== from + "name=".length || (end && end.offset !== to))) return [];
    const name = match[1] ?? match[2]!;
    if (!ATOM_NAME.test(name)) return [];
    return [{ title: `Write \`:${name}\``, edits: [{ offset: from, end: to, newText: `:${name}` }] }];
  }
  return [];
}
