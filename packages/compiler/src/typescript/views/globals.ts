import { dirname, relative } from "node:path";
import { LIBRARY_VALUES } from "../../library-values.ts";
import type { ProjectLib } from "../../project-lib.ts";
import { emitError, type EmitError } from "../emit-error.ts";
import { LIBRARY_TYPES } from "../library-types.ts";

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
 * `value` says `$globals.ts` exports the value, `type` the type (over `params`), or null when it exports none. Any other
 * type of the TypeScript library an authored function names (`Record`, `ReadonlyArray`) is bound the same way, to an
 * alias `$globals.ts` exports only when a function needs it (`LIBRARY_ONLY`, `libraryAlias`), and so is any other global
 * value the project's type files declare (`WeakMap`, `TextEncoder`, `URL`; `LIBRARY_VALUES`, bead mesh-6d59).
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
const TYPED_ALIASES: readonly GlobalName[] = GLOBAL_ALIASES.filter((entry) => entry.type !== null).map((entry) => entry.global);

/**
 * The types of the TypeScript library (`library-types.ts`, generated from its ECMAScript files) that are not among
 * `GLOBAL_ALIASES`: `Record`, `ReadonlyArray`, `Iterable`, `Awaited`. Mesh's own code names none of them, but an authored
 * plain function may (ruling D70, bead mesh-3sqv): the function binds each one it names to `$lib$<name>`, and
 * `$globals.ts` exports the alias only when some function of the project binds it (`globalsView`), so the file of a
 * project whose authored code names none is unchanged.
 *
 * Which of them the project's `lib` loads is the views' question (`typedGlobals`, `newerTypes`): what reaches
 * `bindingsOf`, `boundGlobals` and `globalsView` has passed it, and a type the project's `lib` loads names only types
 * it loads too (`test/project-lib.test.ts`), so those three need no `lib`.
 */
function isLibraryType(name: string): boolean {
  return LIBRARY_TYPES.has(name) && !isGlobalName(name);
}
const LIBRARY_ONLY: readonly string[] = [...LIBRARY_TYPES.keys()].filter(isLibraryType);
const NEWER_OF = new Map<ProjectLib, ReadonlyMap<string, string>>();
const TYPED_OF = new Map<ProjectLib, readonly string[]>();
/**
 * The types of the TypeScript library newer than the project's `lib` (`Float16Array` under ES2024, `Disposable` under
 * ES2025), by name, with the file that declares them. An authored function that names one fails the build
 * (`newerTypeError`) instead of `tsc`.
 */
export function newerTypes(lib: ProjectLib): ReadonlyMap<string, string> {
  let newer = NEWER_OF.get(lib);
  if (!newer) NEWER_OF.set(lib, newer = new Map([...LIBRARY_TYPES].filter(([, entry]) => !lib.includes(entry.lib)).map(([name, entry]) => [name, entry.lib])));
  return newer;
}
/**
 * The error for the first of `types` (what `typeNames` found a printed function names as a type) that is newer than the
 * project's `lib`, among `candidates` (`newerTypes(lib)` less what the file names so), or undefined.
 */
export function newerTypeError(types: ReadonlySet<string>, candidates: readonly string[], position: Parameters<typeof emitError>[2], lib: ProjectLib): EmitError | undefined {
  const name = candidates.find((candidate) => types.has(candidate));
  if (name === undefined) return undefined;
  const { message, fix } = lib.newerGlobal(name, newerTypes(lib).get(name)!, "type");
  return emitError("mesh_expression_free_variable", message, position, fix);
}
/**
 * The global values of the project's type files (`library-values.ts`, generated from the TypeScript library's
 * ECMAScript files and from `bun-types`) that are not among `GLOBAL_ALIASES`: `WeakMap`, `TextEncoder`, `URL`,
 * `queueMicrotask`. Mesh's own code reads none of them; an authored plain function that reads one binds it to
 * `$lib$<name>` (`const WeakMap = $lib$WeakMap;`), which `$globals.ts` exports only when some function binds it. A class
 * such as `WeakMap` is a library type too, and its type alias has the same `$lib$` name: one import brings both.
 * `structuredClone` is bound to `cloneValue` instead (`PlainReason.structuredClone`), so the front end never lists it.
 * The front end lists only those the project's `lib` loads.
 */
const isLibraryValue = (name: string): boolean => LIBRARY_VALUES.has(name) && !isGlobalName(name);
/** How generated code names a library type or value outside `GLOBAL_ALIASES`: `$lib$Record`, `$lib$WeakMap`. */
export const libraryAlias = (name: string): string => `$lib$${name}`;

/**
 * The global types a printed function binds when its authored text names one in a type: those `$globals.ts` always
 * exports (`GLOBAL_ALIASES`) and every other type of the TypeScript library the project's `lib` loads (`LIBRARY_ONLY`).
 */
export function typedGlobals(lib: ProjectLib): readonly string[] {
  let typed = TYPED_OF.get(lib);
  if (!typed) TYPED_OF.set(lib, typed = [...TYPED_ALIASES, ...LIBRARY_ONLY.filter((name) => lib.includes(LIBRARY_TYPES.get(name)!.lib))]);
  return typed;
}

/** The library types `names` bind, with the ones their parameters name (`ArrayBufferLike` for `Uint8Array`), sorted. */
function libraryClosure(names: Iterable<string>): string[] {
  const all = new Set<string>();
  const add = (name: string): void => {
    if (all.has(name) || !isLibraryType(name)) return;
    all.add(name);
    for (const dep of LIBRARY_TYPES.get(name)!.deps) add(dep);
  };
  for (const name of names) add(name);
  return [...all].sort();
}

/**
 * The statements that bind, inside a printed function, the globals its authored text reads: `const Set = $Set;` for a
 * value (`values`, `PlainReason.globals`) and `type Set<T> = $Set<T>;` for a type (`types`, which `typeNames` finds).
 */
export function bindingsOf(values: readonly string[], types: readonly string[]): string {
  const valueLines = values.flatMap((name) =>
    isGlobalName(name) ? [`const ${name} = ${globalAlias(name)}; `] : isLibraryValue(name) ? [`const ${name} = ${libraryAlias(name)}; `] : []);
  const typeLines = types.flatMap((name) => {
    if (isLibraryType(name)) {
      const library = LIBRARY_TYPES.get(name)!;
      return [`type ${name}${library.bound} = ${libraryAlias(name)}${library.args}; `];
    }
    if (!isGlobalName(name)) return [];
    const entry = ALIAS_OF.get(name)!;
    if (entry.type === null) return [];
    return [`type ${name}${entry.params} = ${globalAlias(name)}${entry.type.slice(name.length)}; `];
  });
  return valueLines.join("") + typeLines.join("");
}

/**
 * The globals a file's printed functions bind (`bindingsOf`): `fixed` for `globalsImport`, those read as values, the
 * library types outside `GLOBAL_ALIASES` (`library`, with the ones their parameters name) and the library values outside
 * it (`libraryValues`), for `globalsImport` too.
 */
export function boundGlobals(functions: readonly { readonly values: readonly string[]; readonly types: readonly string[] }[]): { fixed: GlobalName[]; values: Set<string>; library: string[]; libraryValues: string[] } {
  const read = functions.flatMap((f) => f.values);
  const values = new Set(read.filter(isGlobalName));
  const types = functions.flatMap((f) => f.types).filter((name) => isGlobalName(name) && ALIAS_OF.get(name)!.type !== null);
  return {
    fixed: [...new Set([...values, ...types])] as GlobalName[],
    values,
    library: libraryClosure(functions.flatMap((f) => f.types)),
    libraryValues: [...new Set(read.filter(isLibraryValue))].sort(),
  };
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

/**
 * `library` is the library types outside `GLOBAL_ALIASES` that some printed function of the project binds (each file's
 * `GlobalsImport.libraryTypes`); each is exported after the fixed aliases as a type, `export type $lib$Record<K extends
 * keyof any, T> = Record<K, T>;`. `libraryValues` is the library values so bound (`GlobalsImport.libraryValues`), each
 * exported as a value, `export const $lib$WeakMap = WeakMap;`, beside its type alias when it is a library type too.
 */
export function globalsView(library: Iterable<string> = [], libraryValues: Iterable<string> = []): GlobalsView {
  const types = libraryClosure(library);
  const values = new Set([...libraryValues].filter(isLibraryValue));
  return {
    aliases: [
      ...GLOBAL_ALIASES.map((entry) => ({
        name: globalAlias(entry.global),
        value: entry.value ? entry.global : null,
        type: entry.type,
        params: entry.params,
      })),
      ...[...new Set([...types, ...values])].sort().map((name) => {
        const entry = types.includes(name) ? LIBRARY_TYPES.get(name)! : undefined;
        return { name: libraryAlias(name), value: values.has(name) ? name : null, type: entry ? `${name}${entry.args}` : null, params: entry?.params ?? "" };
      }),
    ],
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
  /** The library types outside `GLOBAL_ALIASES` the file imports (`Record` for `$lib$Record`), which `$globals.ts` must export. */
  readonly libraryTypes: readonly string[];
  /** The library values outside `GLOBAL_ALIASES` the file imports (`WeakMap` for `$lib$WeakMap`), which `$globals.ts` must export. */
  readonly libraryValues: readonly string[];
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
export function globalsImport(file: string, view: unknown, fixed: readonly GlobalName[] = [], types = false, values: ReadonlySet<string> = new Set(), library: readonly string[] = [], libraryValues: readonly string[] = []): GlobalsImport | null {
  const used = new Set<string>(fixed);
  for (const text of stringsOf(view, [])) for (const match of withoutStrings(text).matchAll(ALIAS)) used.add(match[1]!);
  const entries = GLOBAL_ALIASES.filter((entry) => used.has(entry.global));
  if (entries.length === 0 && library.length === 0 && libraryValues.length === 0) return null;
  const asValue = (entry: (typeof GLOBAL_ALIASES)[number]) => entry.value && (!READ_AS_TYPES.has(entry.global) || values.has(entry.global));
  const typeOnly = types || (libraryValues.length === 0 && entries.every((entry) => !asValue(entry)));
  // A library value's import brings its type alias too (`$lib$WeakMap` is both), so the name is imported once.
  const readAsValue = new Set(libraryValues);
  let path = relative(dirname(file), "$globals").replace(/\\/g, "/");
  if (!path.startsWith(".")) path = `./${path}`;
  return {
    typeOnly,
    keyword: typeOnly ? "import type" : "import",
    names: [
      ...entries.map((entry) => `${typeOnly || asValue(entry) ? "" : "type "}${globalAlias(entry.global)}`),
      ...[...new Set([...library, ...libraryValues])].sort().map((name) => `${typeOnly || readAsValue.has(name) ? "" : "type "}${libraryAlias(name)}`),
    ].join(", "),
    fromLiteral: JSON.stringify(path),
    libraryTypes: library,
    libraryValues,
  };
}
