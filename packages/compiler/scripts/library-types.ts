// Writes `src/typescript/library-types.ts`: every type the TypeScript library declares at the top level of its
// ECMAScript files (`lib.es5.d.ts` to `lib.esnext.*.d.ts`, and the decorator files), with its type parameters. An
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

type Node = { type: string; range: [number, number]; [key: string]: any };

/** One library type: its type parameters as declared, and as an alias in a printed function restates them. */
export interface LibraryTypeEntry {
  name: string;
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

/**
 * Every top-level type declaration of the files, by name. Merged declarations of an interface must agree on their
 * parameters' names and constraints, but only one of them gives a parameter its default (`Uint8Array<TArrayBuffer
 * extends ArrayBufferLike = ArrayBufferLike>` in `lib.es5.d.ts`, without the default elsewhere), so each parameter is
 * taken from a declaration that gives it a default when one does.
 */
export function libraryTypes(dir: string): LibraryTypeEntry[] {
  const declared = new Map<string, Parameter[]>();
  for (const file of readdirSync(dir).filter(isEcmaScriptLib).sort()) {
    const text = readFileSync(join(dir, file), "utf8");
    const program = parsers.typescript.parse(text, {} as never) as Node;
    for (const statement of program.body as Node[]) {
      if (!["TSInterfaceDeclaration", "TSTypeAliasDeclaration", "ClassDeclaration", "TSEnumDeclaration"].includes(statement.type) || !statement.id) continue;
      const name: string = statement.id.name;
      const params: Parameter[] = (statement.typeParameters?.params ?? []).map((node: Node) => ({ node, text }));
      const known = declared.get(name);
      if (!known) { declared.set(name, params); continue; }
      if (known.length !== params.length) throw new Error(`The declarations of ${name} differ in their number of type parameters`);
      params.forEach((p, i) => { if (p.node.default && !known[i]!.node.default) known[i] = p; });
    }
  }
  const names = new Set(declared.keys());
  const nameOf = (p: Node): string => (typeof p.name === "string" ? p.name : p.name.name);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const entries: LibraryTypeEntry[] = [];
  for (const [name, params] of [...declared].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (params.length === 0) { entries.push({ name, params: "", bound: "", args: "", deps: [] }); continue; }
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
    entries.push({ name, params: `<${original.join(", ")}>`, bound: `<${bound.join(", ")}>`, args: `<${[...own].join(", ")}>`, deps: [...deps].sort() });
  }
  return entries;
}

/** The text of `src/typescript/library-types.ts` for `entries`. */
export function libraryTypesModule(entries: readonly LibraryTypeEntry[]): string {
  const lines = entries.map((e) => `  [${JSON.stringify(e.name)}, { params: ${JSON.stringify(e.params)}, bound: ${JSON.stringify(e.bound)}, args: ${JSON.stringify(e.args)}, deps: ${JSON.stringify(e.deps)} }],`);
  return [
    "// Generated by `bun scripts/library-types.ts` from the installed TypeScript library: do not edit by hand.",
    "",
    "/** A type the TypeScript library declares, with its type parameters (`scripts/library-types.ts`). */",
    "export interface LibraryType {",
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
    "/** Every type the ECMAScript files of the TypeScript library declare at the top level, by name. */",
    "export const LIBRARY_TYPES: ReadonlyMap<string, LibraryType> = new Map<string, LibraryType>([",
    ...lines,
    "]);",
    "",
  ].join("\n");
}

if (import.meta.main) {
  const target = join(import.meta.dir, "../src/typescript/library-types.ts");
  await Bun.write(target, libraryTypesModule(libraryTypes(libraryDirectory())));
  console.log(`wrote ${target}`);
}
