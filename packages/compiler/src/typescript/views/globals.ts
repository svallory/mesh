import { dirname, relative } from "node:path";

/**
 * The JavaScript globals generated code uses, each reached through `<output>/$globals.ts` under a `$` name. No name an
 * entity file declares or imports can be one: the build refuses a `$` at the start of every import binding (a helper or an
 * entity's alias), and an entity's type name keeps only letters, digits and leading underscores. So an entity named
 * `Promise`, `Date`, `Pick` or `Set`, or an alias or helper so named, hides nothing the generated code reads:
 * Mesh imposes no rule on a name because of the code it generates. `Record` is not among them: generated code writes
 * an index signature instead, since the actions file already imports its entity's record type as `$Record`.
 *
 * The list also holds every global an authored plain function may read (a service operation's `run` body, an entity's
 * plain step): the printed function binds each one it reads to its alias (`const Set = $Set;`, `type Set<T> = $Set<T>;`,
 * `bindingsOf`), so the authored text keeps the global's own name and the file still reads no global by it (ruling D68).
 * `value` says `$globals.ts` exports the value, `type` the type (over `params`), or null when it exports none.
 */
export const GLOBAL_ALIASES = Object.freeze([
  { global: "Array", value: true, type: "Array<T>", params: "<T>" },
  { global: "Boolean", value: true, type: "Boolean", params: "" },
  { global: "Date", value: true, type: "Date", params: "" },
  { global: "Error", value: true, type: "Error", params: "" },
  { global: "Infinity", value: true, type: null, params: "" },
  { global: "JSON", value: true, type: "JSON", params: "" },
  { global: "Map", value: true, type: "Map<K, V>", params: "<K, V>" },
  { global: "Math", value: true, type: "Math", params: "" },
  { global: "NaN", value: true, type: null, params: "" },
  { global: "Number", value: true, type: "Number", params: "" },
  { global: "Object", value: true, type: "Object", params: "" },
  { global: "Omit", value: false, type: "Omit<T, K>", params: "<T, K extends keyof any>" },
  { global: "Partial", value: false, type: "Partial<T>", params: "<T>" },
  { global: "Pick", value: false, type: "Pick<T, K>", params: "<T, K extends keyof T>" },
  { global: "Promise", value: true, type: "Promise<T>", params: "<T>" },
  { global: "RegExp", value: true, type: "RegExp", params: "" },
  { global: "Set", value: true, type: "Set<T>", params: "<T>" },
  { global: "String", value: true, type: "String", params: "" },
  { global: "Symbol", value: true, type: "Symbol", params: "" },
  { global: "console", value: true, type: null, params: "" },
  { global: "isFinite", value: true, type: null, params: "" },
  { global: "isNaN", value: true, type: null, params: "" },
  { global: "parseFloat", value: true, type: null, params: "" },
  { global: "parseInt", value: true, type: null, params: "" },
] as const);

export type GlobalName = (typeof GLOBAL_ALIASES)[number]["global"];

/** How generated code names a global: `$Date`, `$Promise`. */
export const globalAlias = (name: GlobalName): string => `$${name}`;

/**
 * The globals Mesh's own code names only as types although `$globals.ts` exports their value too: a file imports
 * one of them as a value only when a printed function binds its value (`values` of `globalsImport`).
 */
const READ_AS_TYPES: ReadonlySet<string> = new Set(["Promise"]);

const ALIAS_OF: ReadonlyMap<string, (typeof GLOBAL_ALIASES)[number]> = new Map(GLOBAL_ALIASES.map((entry) => [entry.global, entry]));
/** Whether a name is one of `GLOBAL_ALIASES`. */
export const isGlobalName = (name: string): name is GlobalName => ALIAS_OF.has(name);
/** The globals whose type `$globals.ts` exports, which a printed function binds when it names one in a type. */
export const TYPED_GLOBALS: readonly GlobalName[] = GLOBAL_ALIASES.filter((entry) => entry.type !== null).map((entry) => entry.global);

/**
 * The statements that bind, inside a printed function, the globals its authored text reads: `const Set = $Set;` for a
 * value (`values`, `PlainReason.globals`) and `type Set<T> = $Set<T>;` for a type (`types`, which `typeNames` finds).
 */
export function bindingsOf(values: readonly string[], types: readonly string[]): string {
  const valueLines = values.filter(isGlobalName).map((name) => `const ${name} = ${globalAlias(name)}; `);
  const typeLines = types.filter(isGlobalName).flatMap((name) => {
    const entry = ALIAS_OF.get(name)!;
    if (entry.type === null) return [];
    return [`type ${name}${entry.params} = ${globalAlias(name)}${entry.type.slice(name.length)}; `];
  });
  return valueLines.join("") + typeLines.join("");
}

/** The globals a file's printed functions bind (`bindingsOf`): `fixed` for `globalsImport`, and those read as values. */
export function boundGlobals(functions: readonly { readonly values: readonly string[]; readonly types: readonly string[] }[]): { fixed: GlobalName[]; values: Set<string> } {
  const values = new Set(functions.flatMap((f) => f.values).filter(isGlobalName));
  const types = functions.flatMap((f) => f.types).filter((name) => isGlobalName(name) && ALIAS_OF.get(name)!.type !== null);
  return { fixed: [...new Set([...values, ...types])] as GlobalName[], values };
}

/**
 * What `globals.ts.jig` renders: `<output>/$globals.ts`, one alias per global (`export const $Date = Date;` and
 * `export type $Date = Date;`). It imports nothing and declares no entity name, so each right-hand side is the global.
 * A project's own `globals.ts.jig` depends on this shape.
 */
export interface GlobalsView {
  readonly aliases: readonly GlobalAlias[];
}

/** One global under its `$` name: a value alias when `value` is set, a type alias when `type` is. */
export interface GlobalAlias {
  /** The alias, e.g. `$Promise`. */
  readonly name: string;
  /** The global value it stands for (`Date`), or null when generated code uses only the type. */
  readonly value: string | null;
  /** The type it stands for, over `params` (`Promise<T>`), or null when generated code uses only the value. */
  readonly type: string | null;
  /** The alias's type parameters as printed (`<T>`), or the empty string. */
  readonly params: string;
}

export function globalsView(): GlobalsView {
  return {
    aliases: GLOBAL_ALIASES.map((entry) => ({
      name: globalAlias(entry.global),
      value: entry.value ? entry.global : null,
      type: entry.type,
      params: entry.params,
    })),
  };
}

/** The file's import of the globals it uses: `import { $Date, type $Pick } from "../../$globals";`, or `import type` when it uses no value. */
export interface GlobalsImport {
  /** True when every name is imported as a type. */
  readonly typeOnly: boolean;
  /** `import type` when `typeOnly`, else `import`. */
  readonly keyword: "import" | "import type";
  /** The names as printed: `$Date, type $Pick`, or `$Pick, $Promise` when `typeOnly`. */
  readonly names: string;
  /** The specifier of `$globals.ts` from the importing file, a quoted string literal, e.g. `"../../$globals"`. */
  readonly fromLiteral: string;
}

/** `$Date` as a reference: not a member (`x.$Date`), not part of a longer name, not a property key (`$Date: 1`). */
const ALIAS = new RegExp(`(?<![A-Za-z0-9_$.])\\$(${GLOBAL_ALIASES.map((entry) => entry.global).join("|")})(?![A-Za-z0-9_$]|\\??:)`, "g");
/** A double-quoted string literal, as `JSON.stringify` prints one: an authored message is never a reference. */
const STRING = /"(?:[^"\\]|\\.)*"/g;
/** A printed statement without its string literals, which hold the author's text; the names left are the generator's own (an authored name cannot spell `$`). */
export const withoutStrings = (code: string): string => code.replace(STRING, '""');

/**
 * The properties of a view that a template prints inside a `//` comment: the entity file's path (`entityFile`) and what an
 * expression is and where it was written (`comment`). They hold the author's names and file names, never code, so a file
 * named `$Date` does not make a file import `$Date` it never reads.
 */
const COMMENTS: ReadonlySet<string> = new Set(["entityFile", "comment"]);

/** Every string in `value`, at any depth, except the ones a template prints as a comment: what a view prints as code. */
function stringsOf(value: unknown, into: string[]): string[] {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const item of value) stringsOf(item, into);
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) if (!COMMENTS.has(key)) stringsOf(item, into);
  return into;
}

/**
 * The import of the globals a generated file uses: those its view's strings name (outside string literals) and the ones
 * its template prints itself (`fixed`). `file` is the importing file's path below the output directory, without its
 * extension (`domain/work/task.actions`). `types` says the file names them only as types (a types file), so even `$Date`
 * is imported with `import type`. Null when it uses none.
 */
export function globalsImport(file: string, view: unknown, fixed: readonly GlobalName[] = [], types = false, values: ReadonlySet<string> = new Set()): GlobalsImport | null {
  const used = new Set<string>(fixed);
  for (const text of stringsOf(view, [])) for (const match of withoutStrings(text).matchAll(ALIAS)) used.add(match[1]!);
  const entries = GLOBAL_ALIASES.filter((entry) => used.has(entry.global));
  if (entries.length === 0) return null;
  const asValue = (entry: (typeof GLOBAL_ALIASES)[number]) => entry.value && (!READ_AS_TYPES.has(entry.global) || values.has(entry.global));
  const typeOnly = types || entries.every((entry) => !asValue(entry));
  let path = relative(dirname(file), "$globals").replace(/\\/g, "/");
  if (!path.startsWith(".")) path = `./${path}`;
  return {
    typeOnly,
    keyword: typeOnly ? "import type" : "import",
    names: entries.map((entry) => `${typeOnly || asValue(entry) ? "" : "type "}${globalAlias(entry.global)}`).join(", "),
    fromLiteral: JSON.stringify(path),
  };
}
