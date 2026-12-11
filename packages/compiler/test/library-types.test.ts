// `src/typescript/library-types.ts` is generated from the installed TypeScript library by `scripts/library-types.ts`
// (bead mesh-3sqv). It must match what the script makes now, so a TypeScript upgrade that changes a library type's
// parameters fails here until the table is written again (`bun scripts/library-types.ts` in packages/compiler).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bunTypesDirectory, libraryDirectory, libraryTypes, libraryTypesModule, libraryValues, libraryValuesModule } from "../scripts/library-types.ts";
import { LIBRARY_VALUES } from "../src/library-values.ts";
import { LIBRARY_TYPES } from "../src/typescript/library-types.ts";

describe("the library types table", () => {
  test("matches the installed TypeScript library", () => {
    const committed = readFileSync(resolve(import.meta.dir, "../src/typescript/library-types.ts"), "utf8");
    expect(libraryTypesModule(libraryTypes(libraryDirectory(), bunTypesDirectory()))).toBe(committed);
  });

  test("keeps a merged interface's default and reads its parameters' library types through their aliases", () => {
    // `lib.es5.d.ts` gives the default; the later declarations of `Uint8Array` restate the parameter without it.
    expect(LIBRARY_TYPES.get("Uint8Array")).toEqual({
      lib: "lib.es5.d.ts",
      params: "<TArrayBuffer extends ArrayBufferLike = ArrayBufferLike>",
      bound: "<TArrayBuffer extends $lib$ArrayBufferLike = $lib$ArrayBufferLike>",
      args: "<TArrayBuffer>",
      deps: ["ArrayBufferLike"],
    });
    expect(LIBRARY_TYPES.get("Record")).toEqual({ lib: "lib.es5.d.ts", params: "<K extends keyof any, T>", bound: "<K extends keyof any, T>", args: "<K, T>", deps: [] });
    expect(LIBRARY_TYPES.get("PropertyKey")).toEqual({ lib: "lib.es5.d.ts", params: "", bound: "", args: "", deps: [] });
    // Every dependency is itself in the table, so `$globals.ts` can export it.
    for (const entry of LIBRARY_TYPES.values()) for (const dep of entry.deps) expect(LIBRARY_TYPES.has(dep)).toBe(true);
    // No DOM type: a body runs on Bun.
    expect(LIBRARY_TYPES.has("HTMLElement")).toBe(false);
  });

  // Bead mesh-fmat: the types `bun-types` declares globally are in the table too, as its values are in the values table.
  test("holds the types bun-types declares globally, tagged with their file", () => {
    expect(LIBRARY_TYPES.get("TextEncoder")).toEqual({ lib: "bun-types/globals.d.ts", params: "", bound: "", args: "", deps: [] });
    expect(LIBRARY_TYPES.get("ReadableStream")).toEqual({ lib: "bun-types/globals.d.ts", params: "<R = any>", bound: "<R = any>", args: "<R>", deps: [] });
    for (const name of ["Headers", "Request", "Response", "URLSearchParams", "Blob", "AbortSignal"]) expect(LIBRARY_TYPES.get(name)?.lib).toBe("bun-types/globals.d.ts");
    expect(LIBRARY_TYPES.get("HTMLRewriter")?.lib).toBe("bun-types/html-rewriter.d.ts");
    // Bun's augmentation of a library interface adds no parameter and keeps the library's tag.
    expect(LIBRARY_TYPES.get("Error")?.lib).toBe("lib.es5.d.ts");
    // A library type newer than ES5 that bun-types declares too is loaded whatever the `lib`.
    expect(LIBRARY_TYPES.get("ErrorOptions")?.lib).toBe("bun-types/globals.d.ts");
    // A module's own declarations are not global: only its `declare global` blocks count, in bun-types
    // (`overrides.d.ts`) as in the TypeScript library (`lib.es2025.iterator.d.ts`).
    expect(LIBRARY_TYPES.has("BunConsumerConvenienceMethods")).toBe(false);
    expect(LIBRARY_TYPES.has("IteratorObjectConstructor")).toBe(false);
    expect(LIBRARY_TYPES.get("IteratorConstructor")?.lib).toBe("lib.es2025.iterator.d.ts");
    // Node's own types and Bun's test types are not loaded through the files bun-types' index references.
    for (const name of ["Buffer", "NodeJS", "Matchers"]) expect(LIBRARY_TYPES.has(name)).toBe(false);
  });
});

// `src/library-values.ts`, the global values an authored body may read (bead mesh-6d59), comes from the same script, from
// the TypeScript library's ECMAScript files and the files `bun-types` loads.
describe("the library values table", () => {
  test("matches the installed TypeScript library and Bun types", () => {
    const committed = readFileSync(resolve(import.meta.dir, "../src/library-values.ts"), "utf8");
    expect(libraryValuesModule(libraryValues(libraryDirectory(), bunTypesDirectory()))).toBe(committed);
  });

  test("holds the ECMAScript globals and Bun's, and leaves out what a function cannot bind", () => {
    expect(LIBRARY_VALUES.get("WeakMap")).toBe("lib.es2015.collection.d.ts");
    expect(LIBRARY_VALUES.get("Reflect")).toBe("lib.es2015.reflect.d.ts");
    expect(LIBRARY_VALUES.has("Intl")).toBe(true);
    expect(LIBRARY_VALUES.get("TextEncoder")).toBe("bun-types/globals.d.ts");
    expect(LIBRARY_VALUES.get("queueMicrotask")).toBe("bun-types/globals.d.ts");
    expect(LIBRARY_VALUES.get("structuredClone")).toBe("bun-types/globals.d.ts");
    expect(LIBRARY_VALUES.get("Bun")).toBe("bun-types/bun.ns.d.ts");
    // A namespace of types only is no value.
    expect(LIBRARY_VALUES.has("HTMLRewriterTypes")).toBe(false);
    // Strict code cannot declare `eval`; the CommonJS names would be `$globals.ts`'s own.
    for (const name of ["eval", "require", "module", "exports"]) expect(LIBRARY_VALUES.has(name)).toBe(false);
    // Bun's test globals are not loaded by `"types": ["bun"]`, and Node's own globals are not followed.
    for (const name of ["describe", "expect", "process", "Buffer"]) expect(LIBRARY_VALUES.has(name)).toBe(false);
  });
});
