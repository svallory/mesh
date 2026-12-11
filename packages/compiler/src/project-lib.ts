/**
 * The JavaScript library a Mesh project compiles against, and which globals of the generated tables
 * (`library-values.ts`, `typescript/library-types.ts`) it holds (bead mesh-g46u).
 *
 * The tables list every global the TypeScript library declares up to `esnext`. A project's `tsconfig.json` loads only
 * the files up to `PROJECT_LIB`, so a body that reads a newer global (`Float16Array`, `Temporal`) would build, then fail
 * `tsc` in `$globals.ts`. The build reports such a name instead (`MESH_EXPR_FREE_VARIABLE`).
 *
 * `PROJECT_LIB` is the `lib` of `tsconfig.base.json` at the repository's root, which every example extends. Mesh writes
 * no `tsconfig.json` of its own yet, so this is the one place the edition is named in code; `test/project-lib.test.ts`
 * fails while the two differ.
 */

/** The `lib` a Mesh project's `tsconfig.json` names (`"lib": ["ES2023"]`). */
export const PROJECT_LIB = "ES2023";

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

const PROJECT_EDITION = Number(PROJECT_LIB.slice(2));

/** Whether a project that compiles against `PROJECT_LIB` loads `file` (a table's tag: `lib.es2015.collection.d.ts`). */
export const inProjectLib = (file: string): boolean => libEdition(file) <= PROJECT_EDITION;

/**
 * What the build says of a global the project's `lib` does not load (`Temporal`, `Float16Array`), read as a value or
 * named as a type: the message and the fix of its `MESH_EXPR_FREE_VARIABLE`.
 */
export function newerGlobal(name: string, file: string, as: "value" | "type"): { message: string; fix: string } {
  return {
    message: `\`${name}\` is a JavaScript global newer than the project's library: TypeScript declares it in \`${file}\`, and a Mesh project compiles against ${PROJECT_LIB}`,
    fix: as === "value"
      ? `use a global of ${PROJECT_LIB} or earlier, or import an implementation of \`${name}\` from a helper module`
      : `use a type of ${PROJECT_LIB} or earlier, or import a type named \`${name}\` from a helper module`,
  };
}
