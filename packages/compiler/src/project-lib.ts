import type { EsTarget } from "@meshfw/runtime";
export type { EsTarget } from "@meshfw/runtime";

/**
 * The JavaScript library a Mesh project compiles against, and which globals of the generated tables
 * (`library-values.ts`, `typescript/library-types.ts`) it holds (beads mesh-g46u, mesh-yh69; rulings D78, D80).
 *
 * The tables list every global the TypeScript library declares up to `esnext`. A project's `tsconfig.json` loads only
 * the files up to its target, so a body that reads a newer global (`Temporal` under ES2025) would build, then fail `tsc`
 * in `$globals.ts`. The build reports such a name instead (`mesh_expression_free_variable`).
 *
 * The target is the project's `typescript.target` in `mesh.config.ts`, `DEFAULT_TARGET` when it sets none. `mesh build`
 * writes a `tsconfig.json` with the same target and `lib` when the project has none (`project-tsconfig.ts`).
 */

/**
 * The targets a project may set, oldest first. ES2022 is the oldest because the code Mesh generates calls
 * `Object.hasOwn`, which TypeScript declares in `lib.es2022.object.d.ts`.
 */
export const ES_TARGETS = ["ES2022", "ES2023", "ES2024", "ES2025", "ESNext"] as const satisfies readonly EsTarget[];

/**
 * The target `tsc` uses when a `tsconfig.json` sets none, for the TypeScript this repository installs (7.0.2): `tsc --all`
 * prints `default: es2025` under `--target`, and a project without `target` or `lib` loads `lib.es2025.full.d.ts`.
 * `test/project-lib.test.ts` asks the installed `tsc` and fails when the two differ.
 */
export const DEFAULT_TARGET: EsTarget = "ES2025";

/** The target `value` names, in any case (`es2024`, `esnext`), as Mesh spells it; undefined when it names none. */
export function esTarget(value: unknown): EsTarget | undefined {
  if (typeof value !== "string") return undefined;
  return ES_TARGETS.find((target) => target.toLowerCase() === value.toLowerCase());
}

/**
 * The edition of the ECMAScript standard a file of the TypeScript library belongs to, as a year: `lib.es2024.collection.d.ts`
 * is 2024, `lib.es5.d.ts` and the decorator files (which `lib.es5.d.ts` loads) are 2009, `lib.esnext.*` is `Infinity`.
 * A file of `bun-types` (`bun-types/globals.d.ts`) is 0: `"types": ["bun"]` loads it whatever the `lib`.
 */
export function libEdition(file: string): number {
  if (file.startsWith("bun-types/")) return 0;
  if (/^lib\.(es5|decorators(\.legacy)?)\.d\.ts$/.test(file)) return 2009;
  if (/^lib\.esnext\./.test(file)) return Infinity;
  const year = /^lib\.es(20\d\d)\./.exec(file);
  if (year) return Number(year[1]);
  throw new Error(`libEdition: ${file} is no ECMAScript file of the TypeScript library nor a file of bun-types`);
}

/** The edition of a target, as `libEdition` counts them: ES2025 is 2025, ESNext is `Infinity`. */
const editionOf = (target: EsTarget): number => (target === "ESNext" ? Infinity : Number(target.slice(2)));

/** The target that loads a library file first: `lib.es2025.float16.d.ts` is ES2025, `lib.esnext.temporal.d.ts` ESNext. */
const targetOf = (file: string): string => {
  const edition = libEdition(file);
  return edition === Infinity ? "ESNext" : `ES${edition}`;
};

/** What a project's target says of the library: which files it loads, and what the build says of a newer global. */
export interface ProjectLib {
  readonly target: EsTarget;
  /** Whether the project loads `file` (a table's tag: `lib.es2015.collection.d.ts`). */
  includes(file: string): boolean;
  /**
   * What the build says of a global the project's `lib` does not load (`Temporal`, `Float16Array`), read as a value or
   * named as a type: the message and the fix of its `mesh_expression_free_variable`.
   */
  newerGlobal(name: string, file: string, as: "value" | "type"): { message: string; fix: string };
}

const LIBS = new Map<EsTarget, ProjectLib>();

/** The library of a project whose target is `target` (`DEFAULT_TARGET` when undefined); one object per target. */
export function projectLib(target: EsTarget = DEFAULT_TARGET): ProjectLib {
  const known = LIBS.get(target);
  if (known) return known;
  const edition = editionOf(target);
  const lib: ProjectLib = {
    target,
    includes: (file) => libEdition(file) <= edition,
    newerGlobal: (name, file, as) => ({
      message: `\`${name}\` is a JavaScript global newer than the project's library: TypeScript declares it in \`${file}\`, and this project compiles against ${target}`,
      fix: `${as === "value" ? `use a global of ${target} or earlier` : `use a type of ${target} or earlier`}, set \`typescript: { target: "${targetOf(file)}" }\` in mesh.config.ts, or import ${as === "value" ? "an implementation of" : "a type named"} \`${name}\` from a helper module`,
    }),
  };
  LIBS.set(target, lib);
  return lib;
}
