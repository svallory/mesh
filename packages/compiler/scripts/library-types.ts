// Writes `src/typescript/library-types.ts` and `src/library-values.ts`. The first holds every type the TypeScript library declares at the top level of its
// ECMAScript files (`lib.es5.d.ts` to `lib.esnext.*.d.ts`, and the decorator files), and every type the files of
// `bun-types` declare globally (`TextEncoder`, `URLSearchParams`, `Headers`; bead mesh-fmat), with its type parameters. An
// authored plain function that names one (`Record<string, number>`, `ReadonlyArray<T>`) binds it to an alias in
// `$globals.ts`, which needs the parameters to restate (ruling D70, bead mesh-3sqv). The table is generated, not
// written by hand, so it follows the installed TypeScript: run `bun scripts/library-types.ts` from packages/compiler
// after upgrading it; `test/library-types.test.ts` fails while the table is stale.
//
// The DOM, web worker and script host files are left out: a Mesh body runs on Bun, not in a browser, and their names
// would make the table ten times larger.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parsers } from "prettier/plugins/typescript";
import { libEdition } from "../src/project-lib.ts";

type Node = { type: string; range: [number, number]; [key: string]: any };

/** One library type: its type parameters as declared, and as an alias in a printed function restates them. */
export interface LibraryTypeEntry {
  name: string;
  /**
   * The oldest file that declares it (`lib.es5.d.ts`, `lib.es2025.float16.d.ts`, `bun-types/globals.d.ts`), so the build can tell a type
   * newer than the project's `lib` (`project-lib.ts`, bead mesh-g46u).
   */
  lib: string;
  /** The parameters as the library declares them (`<K extends keyof any, T>`), or the empty string. */
  params: string;
  /** `params` with every library type they name read through its alias (`<T extends $lib$ArrayBufferLike = $lib$ArrayBuffer>`). */
  bound: string;
  /** The parameters' names as arguments (`<K, T>`), or the empty string. */
  args: string;
  /** The library types `params` name, which a file that binds this one imports too. */
  deps: string[];
}

/** The directory of the installed TypeScript library files (the platform package of TypeScript 7). */
export function libraryDirectory(): string {
  const require = createRequire(import.meta.url);
  const typescript = dirname(require.resolve("typescript/package.json"));
  const platform = `@typescript/typescript-${process.platform}-${process.arch}`;
  const requireFromTypescript = createRequire(join(typescript, "package.json"));
  return join(dirname(requireFromTypescript.resolve(`${platform}/package.json`)), "lib");
}

/** The ECMAScript library files: no DOM, web worker or script host, and none of the bundles that only reference others. */
export const isEcmaScriptLib = (file: string): boolean => /^lib\.(es5|es20\d\d\.\w[\w.]*|esnext\.\w[\w.]*|decorators(\.legacy)?)\.d\.ts$/.test(file) && !/\.full\.d\.ts$/.test(file);

const SKIP = new Set(["loc", "range", "parent", "tokens", "comments"]);
const children = (n: Node): unknown[] => Object.entries(n).flatMap(([key, child]) => (SKIP.has(key) ? [] : [child]));

/** One type parameter as some declaration writes it: its node and the text of that declaration's file. */
interface Parameter { node: Node; text: string }

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set(["TSInterfaceDeclaration", "TSTypeAliasDeclaration", "ClassDeclaration", "TSEnumDeclaration"]);

/**
 * The global type declarations of a parsed declaration file. A script's top-level statements are global; a module's
 * (one that imports or exports) are its own, so only what its `declare global` blocks hold counts, as for a script.
 */
function globalTypeDeclarations(program: Node): Node[] {
  const statements = program.body as Node[];
  const isModule = statements.some((s) => s.type.startsWith("Import") || s.type.startsWith("Export"));
  const found: Node[] = [];
  const visit = (list: readonly Node[], global: boolean): void => {
    for (const s of list) {
      const d = s.type === "ExportNamedDeclaration" && s.declaration ? s.declaration : s;
      if (global && TYPE_DECLARATIONS.has(d.type) && d.id) found.push(d);
      else if (d.type === "TSModuleDeclaration" && d.kind === "global") visit(d.body?.body ?? [], true);
    }
  };
  visit(statements, !isModule);
  return found;
}

/**
 * Every global type declaration of the files, by name: the ECMAScript files of the TypeScript library in `libDir`, then
 * the files of `bun-types` in `bunDir` that its `index.d.ts` loads (`bunTypeFiles`; `TextEncoder`, `Headers`,
 * `ReadableStream`, bead mesh-fmat). Merged declarations of an interface must agree on their parameters' names and
 * constraints, but only one of them gives a parameter its default (`Uint8Array<TArrayBuffer extends ArrayBufferLike =
 * ArrayBufferLike>` in `lib.es5.d.ts`, without the default elsewhere), so each parameter is taken from a declaration
 * that gives it a default when one does. Bun's augmentations of a library interface declare no parameter
 * (`interface Uint8Array { toBase64(...) }`), and TypeScript merges them with the library's: such a declaration adds
 * nothing to the parameters.
 *
 * Each entry's `lib` is the file a project loads it from under the oldest `lib` (`libEdition`, as for the values): a
 * type only `bun-types` declares is tagged with its file, which `"types": ["bun"]` loads whatever the `lib`, and so is a
 * library type newer than `lib.es5.d.ts` that `bun-types` declares too (`ErrorOptions`); one that `lib.es5.d.ts`
 * declares keeps that tag (`Uint8Array`, `Error`).
 */
export function libraryTypes(libDir: string, bunDir: string): LibraryTypeEntry[] {
  const declared = new Map<string, Parameter[]>();
  const oldest = new Map<string, string>();
  const read = (path: string, label: string): void => {
    const text = readFileSync(path, "utf8");
    const program = parsers.typescript.parse(text, {} as never) as Node;
    for (const statement of globalTypeDeclarations(program)) {
      const name: string = statement.id.name;
      const first = oldest.get(name);
      if (first === undefined || (libEdition(label) < libEdition(first) && !(label.startsWith("bun-types/") && libEdition(first) <= libEdition("lib.es5.d.ts"))))
        oldest.set(name, label);
      const params: Parameter[] = (statement.typeParameters?.params ?? []).map((node: Node) => ({ node, text }));
      const known = declared.get(name);
      if (!known) { declared.set(name, params); continue; }
      if (params.length === 0 && label.startsWith("bun-types/")) continue;
      if (known.length !== params.length) throw new Error(`The declarations of ${name} differ in their number of type parameters`);
      params.forEach((p, i) => { if (p.node.default && !known[i]!.node.default) known[i] = p; });
    }
  };
  for (const file of readdirSync(libDir).filter(isEcmaScriptLib).sort()) read(join(libDir, file), file);
  for (const file of bunTypeFiles(bunDir)) read(join(bunDir, file), `bun-types/${file}`);
  const names = new Set(declared.keys());
  const nameOf = (p: Node): string => (typeof p.name === "string" ? p.name : p.name.name);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const entries: LibraryTypeEntry[] = [];
  for (const [name, params] of [...declared].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const lib = oldest.get(name)!;
    if (params.length === 0) { entries.push({ name, lib, params: "", bound: "", args: "", deps: [] }); continue; }
    const own = new Set(params.map((p) => nameOf(p.node)));
    const deps = new Set<string>();
    const original: string[] = [];
    const bound: string[] = [];
    for (const { node, text } of params) {
      const edits: { from: number; to: number; name: string }[] = [];
      const walk = (value: unknown): void => {
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value)) { value.forEach(walk); return; }
        const n = value as Node;
        // A parameter that reads a value (`typeof x`) or a namespace member cannot be restated by alias; none does today.
        if (n.type === "TSTypeQuery" || n.type === "TSQualifiedName") throw new Error(`A type parameter of ${name} reads ${text.slice(...n.range)}`);
        if (n.type === "TSTypeReference" && n.typeName.type === "Identifier" && !own.has(n.typeName.name)) {
          if (!names.has(n.typeName.name)) throw new Error(`A type parameter of ${name} names ${n.typeName.name}, which is no library type`);
          edits.push({ from: n.typeName.range[0], to: n.typeName.range[1], name: n.typeName.name });
        }
        for (const child of children(n)) walk(child);
      };
      walk(node);
      const [start, end] = node.range;
      let restated = text.slice(start, end);
      for (const edit of [...edits].sort((a, b) => b.from - a.from)) restated = restated.slice(0, edit.from - start) + `$lib$${edit.name}` + restated.slice(edit.to - start);
      original.push(flat(text.slice(start, end)));
      bound.push(flat(restated));
      for (const edit of edits) deps.add(edit.name);
    }
    entries.push({ name, lib, params: `<${original.join(", ")}>`, bound: `<${bound.join(", ")}>`, args: `<${[...own].join(", ")}>`, deps: [...deps].sort() });
  }
  return entries;
}

/**
 * The directory of the installed Bun types (`bun-types`, which the project's `"types": ["bun"]` loads through
 * `@types/bun`).
 */
export function bunTypesDirectory(): string {
  const require = createRequire(import.meta.url);
  const types = dirname(require.resolve("@types/bun/package.json"));
  return dirname(createRequire(join(types, "package.json")).resolve("bun-types/package.json"));
}

/**
 * The files of `bun-types` that its `index.d.ts` loads (`/// <reference path>`): what a project with `"types": ["bun"]`
 * sees. `test-globals.d.ts` (`describe`, `expect`) is not among them. The `/// <reference types="node" />` is not
 * followed: Node's own globals (`process`, `Buffer`) are left out (bead mesh-6d59).
 */
export function bunTypeFiles(dir: string): string[] {
  const index = readFileSync(join(dir, "index.d.ts"), "utf8");
  return [...index.matchAll(/^\/\/\/ <reference path="\.\/([\w.-]+\.d\.ts)" \/>$/gm)].map((match) => match[1]!);
}

/**
 * The globals a function cannot bind under their own name. `eval`: strict code (every module) cannot declare it. The
 * CommonJS names Bun declares (`require`, `module`, `exports`): each is a binding of one module, so read through
 * `$globals.ts` it would be that file's, not the function's; a body imports what it needs instead.
 */
const UNBOUND: ReadonlySet<string> = new Set(["eval", "require", "module", "exports"]);

/** Whether a namespace declares a value (a variable, a function, a class, an enum or such a namespace), not only types. */
function instantiated(n: Node): boolean {
  const body: Node[] = n.body?.type === "TSModuleBlock" ? n.body.body : n.body?.type === "TSModuleDeclaration" ? [n.body] : [];
  return body.some((s) => {
    const d = s.type === "ExportNamedDeclaration" && s.declaration ? s.declaration : s;
    return ["VariableDeclaration", "TSDeclareFunction", "FunctionDeclaration", "ClassDeclaration"].includes(d.type)
      || (d.type === "TSEnumDeclaration" && !d.const) || (d.type === "TSModuleDeclaration" && instantiated(d));
  });
}

/** The names of the global values `statements` declare: variables, functions, classes, value namespaces, `import X = ...`. */
function valueNames(statements: readonly Node[]): string[] {
  const names: string[] = [];
  for (const s of statements) {
    const d = s.type === "ExportNamedDeclaration" && s.declaration ? s.declaration : s;
    if (d.type === "VariableDeclaration") for (const v of d.declarations as Node[]) { if (v.id.type === "Identifier") names.push(v.id.name); }
    else if ((d.type === "TSDeclareFunction" || d.type === "FunctionDeclaration" || d.type === "ClassDeclaration") && d.id) names.push(d.id.name);
    else if (d.type === "TSEnumDeclaration" && !d.const) names.push(d.id.name);
    else if (d.type === "TSImportEqualsDeclaration" && d.importKind !== "type") names.push(d.id.name);
    else if (d.type === "TSModuleDeclaration" && d.kind === "global") names.push(...valueNames(d.body?.body ?? []));
    else if (d.type === "TSModuleDeclaration" && d.id?.type === "Identifier" && instantiated(d)) names.push(d.id.name);
  }
  return names;
}

/**
 * Every global value the project's type files declare, by name, with the file that declares it, the one a project loads
 * under the oldest `lib` when several do (`libEdition`: a file of `bun-types` loads under every `lib`, so it wins over a
 * library file newer than `lib.es5.d.ts`; between two of one edition, the first in name order): the ECMAScript
 * files of the TypeScript library (`lib.es5.d.ts`: `WeakMap`, `Reflect`, `Intl`), then Bun's (`bun-types/globals.d.ts`:
 * `TextEncoder`, `URL`, `queueMicrotask`, `fetch`; `bun-types/bun.ns.d.ts`: `Bun`), less `UNBOUND`. An authored
 * plain function that reads one binds it to its alias, `const WeakMap = $lib$WeakMap;` (bead mesh-6d59).
 */
export function libraryValues(libDir: string, bunDir: string): [string, string][] {
  const found = new Map<string, string>();
  const add = (path: string, label: string): void => {
    const program = parsers.typescript.parse(readFileSync(path, "utf8"), {} as never) as Node;
    for (const name of valueNames(program.body as Node[])) {
      if (UNBOUND.has(name)) continue;
      const known = found.get(name);
      if (known === undefined || libEdition(label) < libEdition(known)) found.set(name, label);
    }
  };
  for (const file of readdirSync(libDir).filter(isEcmaScriptLib).sort()) add(join(libDir, file), file);
  for (const file of bunTypeFiles(bunDir)) add(join(bunDir, file), `bun-types/${file}`);
  return [...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The text of `src/library-values.ts` for `values`. */
export function libraryValuesModule(values: readonly [string, string][]): string {
  return [
    "// Generated by `bun scripts/library-types.ts` from the installed TypeScript library and Bun types: do not edit by hand.",
    "",
    "/**",
    " * Every global value the ECMAScript files of the TypeScript library and the files of `bun-types` declare, by name,",
    " * with the file that declares it (`scripts/library-types.ts`). An authored plain function may read any of them.",
    " */",
    "export const LIBRARY_VALUES: ReadonlyMap<string, string> = new Map<string, string>([",
    ...values.map(([name, file]) => `  [${JSON.stringify(name)}, ${JSON.stringify(file)}],`),
    "]);",
    "",
  ].join("\n");
}

/** The text of `src/typescript/library-types.ts` for `entries`. */
export function libraryTypesModule(entries: readonly LibraryTypeEntry[]): string {
  const lines = entries.map((e) => `  [${JSON.stringify(e.name)}, { lib: ${JSON.stringify(e.lib)}, params: ${JSON.stringify(e.params)}, bound: ${JSON.stringify(e.bound)}, args: ${JSON.stringify(e.args)}, deps: ${JSON.stringify(e.deps)} }],`);
  return [
    "// Generated by `bun scripts/library-types.ts` from the installed TypeScript library and Bun types: do not edit by hand.",
    "",
    "/** A global type the TypeScript library or `bun-types` declares, with its type parameters (`scripts/library-types.ts`). */",
    "export interface LibraryType {",
    "  /**",
    "   * The oldest file that declares it (`lib.es5.d.ts`, `bun-types/globals.d.ts`): a project whose `lib` does not load it",
    "   * cannot name it; a project with `\"types\": [\"bun\"]` loads every file of `bun-types`.",
    "   */",
    "  readonly lib: string;",
    "  /** The parameters as declared (`<K extends keyof any, T>`), or the empty string. */",
    "  readonly params: string;",
    "  /** `params` with each library type they name read through its alias in `$globals.ts` (`$lib$ArrayBuffer`). */",
    "  readonly bound: string;",
    "  /** The parameters' names as arguments (`<K, T>`), or the empty string. */",
    "  readonly args: string;",
    "  /** The library types `params` name. */",
    "  readonly deps: readonly string[];",
    "}",
    "",
    "/** Every global type the ECMAScript files of the TypeScript library and the files of `bun-types` declare, by name. */",
    "export const LIBRARY_TYPES: ReadonlyMap<string, LibraryType> = new Map<string, LibraryType>([",
    ...lines,
    "]);",
    "",
  ].join("\n");
}

if (import.meta.main) {
  const target = join(import.meta.dir, "../src/typescript/library-types.ts");
  await Bun.write(target, libraryTypesModule(libraryTypes(libraryDirectory(), bunTypesDirectory())));
  console.log(`wrote ${target}`);
  const values = join(import.meta.dir, "../src/library-values.ts");
  await Bun.write(values, libraryValuesModule(libraryValues(libraryDirectory(), bunTypesDirectory())));
  console.log(`wrote ${values}`);
}
