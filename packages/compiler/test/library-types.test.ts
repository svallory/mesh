// `src/typescript/library-types.ts` is generated from the installed TypeScript library by `scripts/library-types.ts`
// (bead mesh-3sqv). It must match what the script makes now, so a TypeScript upgrade that changes a library type's
// parameters fails here until the table is written again (`bun scripts/library-types.ts` in packages/compiler).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { libraryDirectory, libraryTypes, libraryTypesModule } from "../scripts/library-types.ts";
import { LIBRARY_TYPES } from "../src/typescript/library-types.ts";

describe("the library types table", () => {
  test("matches the installed TypeScript library", () => {
    const committed = readFileSync(resolve(import.meta.dir, "../src/typescript/library-types.ts"), "utf8");
    expect(libraryTypesModule(libraryTypes(libraryDirectory()))).toBe(committed);
  });

  test("keeps a merged interface's default and reads its parameters' library types through their aliases", () => {
    // `lib.es5.d.ts` gives the default; the later declarations of `Uint8Array` restate the parameter without it.
    expect(LIBRARY_TYPES.get("Uint8Array")).toEqual({
      params: "<TArrayBuffer extends ArrayBufferLike = ArrayBufferLike>",
      bound: "<TArrayBuffer extends $lib$ArrayBufferLike = $lib$ArrayBufferLike>",
      args: "<TArrayBuffer>",
      deps: ["ArrayBufferLike"],
    });
    expect(LIBRARY_TYPES.get("Record")).toEqual({ params: "<K extends keyof any, T>", bound: "<K extends keyof any, T>", args: "<K, T>", deps: [] });
    expect(LIBRARY_TYPES.get("PropertyKey")).toEqual({ params: "", bound: "", args: "", deps: [] });
    // Every dependency is itself in the table, so `$globals.ts` can export it.
    for (const entry of LIBRARY_TYPES.values()) for (const dep of entry.deps) expect(LIBRARY_TYPES.has(dep)).toBe(true);
    // No DOM type: a body runs on Bun.
    expect(LIBRARY_TYPES.has("HTMLElement")).toBe(false);
  });
});
