// Standard source maps for generated files (bead mesh-nvhy): `typescript.sourceMaps` makes `generateFiles` write a
// version 3 map beside each file that prints authored code, from the same origins `mesh check` reads. The maps are read
// back here with a standard consumer (`@jridgewell/trace-mapping`, the decoder Babel and Vite use), so what a debugger
// or another tool resolves is checked, not only what Mesh wrote.
import { describe, expect, test } from "bun:test";
import { dirname, posix } from "node:path";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import type { ModelDocument } from "@meshfw/model";
import { buildModel } from "../src/front-end/build.ts";
import { generateFiles, type GeneratedFile } from "../src/typescript/emit.ts";
import { offsetOf, originAt } from "../src/typescript/origins.ts";
import { sourceMapOf, withSourceMaps } from "../src/typescript/source-map.ts";
import { configOf } from "./generated.ts";

const FILE = "work/task.mesh.mx";
const SOURCE = `entity :Task
  attributes
    uuid :id primary-key
    string :title
    integer :size default=0
  computed
    string :label() { return ('Task: ' + (&title)).slice(0, 80) }
  actions auto=[:read]
    create :make
      input
        &title
    update :finish
      do
        run({ self }) {
          const words = self.title.split(' ')
          const shout = words.map((word) => word.toUpperCase()).join('-') + 'and a long tail that makes Prettier wrap the line'
          return shout
        }
        set
          &size=() => Math.round(&title.length)
  policies
    policy :open
      authorize-if=() => true
`;

function documentOf(): ModelDocument {
  const built = buildModel({ root: "/project", files: [{ file: FILE, source: SOURCE }] });
  expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return built.document!;
}

async function generated(sourceMaps: boolean): Promise<GeneratedFile[]> {
  return generateFiles({ document: documentOf(), config: { ...configOf("/project"), ...(sourceMaps ? { sourceMaps: true } : {}) } });
}

const EXPRESSIONS = "generated/domain/work/task.expressions.ts";

/** The 1-based line and 0-based column of `offset` in `text`, as a source map consumer takes them. */
function lineColumn(text: string, offset: number) {
  const before = text.slice(0, offset);
  return { line: before.split("\n").length, column: offset - before.lastIndexOf("\n") - 1 };
}

/** What a standard consumer gives for `offset` of `file`, with `source` resolved against the map's folder. */
function consumed(file: GeneratedFile, map: string, offset: number) {
  const found = originalPositionFor(new TraceMap(map), lineColumn(file.contents, offset));
  return found.source === null ? null : { file: posix.join(dirname(file.path), found.source), line: found.line, column: found.column };
}

const isWord = (char: string) => /[\p{L}\p{N}_$]/u.test(char);

describe("typescript.sourceMaps", () => {
  test("off by default: no map is written and no file changes", async () => {
    const files = await generated(false);
    expect(files.some((file) => file.path.endsWith(".map"))).toBe(false);
    expect(files.some((file) => file.contents.includes("sourceMappingURL"))).toBe(false);
  });

  test("on: each file with origins ends with the comment and has its map beside it; no other file changes", async () => {
    const off = await generated(false);
    const on = await generated(true);
    const mapped = off.filter((file) => file.origins).map((file) => file.path);
    expect(mapped).toContain(EXPRESSIONS);
    expect(on.map((file) => file.path)).toEqual(off.flatMap((file) => mapped.includes(file.path) ? [file.path, `${file.path}.map`] : [file.path]));
    for (const file of off) {
      const now = on.find((other) => other.path === file.path)!;
      if (!mapped.includes(file.path)) { expect(now.contents).toBe(file.contents); continue; }
      expect(now.contents).toBe(`${file.contents}//# sourceMappingURL=${posix.basename(file.path)}.map\n`);
      const map = JSON.parse(on.find((other) => other.path === `${file.path}.map`)!.contents);
      expect(map).toMatchObject({ version: 3, file: posix.basename(file.path), names: [] });
      expect(map.sources).toEqual([posix.relative(dirname(file.path), FILE)]);
    }
  });

  test("the same build writes the same map: no nonce or other per-build value leaks into it", async () => {
    const maps = async () => (await generated(true)).filter((file) => file.path.endsWith(".map")).map((file) => file.contents);
    expect(await maps()).toEqual(await maps());
  });

  test("a standard consumer resolves every token start inside authored code to what originAt gives", async () => {
    const files = await generated(true);
    const file = files.find((f) => f.path === EXPRESSIONS)!;
    const map = files.find((f) => f.path === `${EXPRESSIONS}.map`)!.contents;
    let checked = 0;
    for (const run of file.origins!.runs) {
      for (let step = 0; step < run.length; step++) {
        const at = run.at + step;
        if (step > 0 && isWord(file.contents[at]!) && isWord(file.contents[at - 1]!)) continue;
        const origin = originAt(file.origins, at)!;
        expect(consumed(file, map, at)).toEqual({ file: origin.file, line: origin.line, column: origin.column });
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  test("named positions round-trip to the .mesh.mx line and column the author wrote", async () => {
    const files = await generated(true);
    const file = files.find((f) => f.path === EXPRESSIONS)!;
    const map = files.find((f) => f.path === `${EXPRESSIONS}.map`)!.contents;
    const sourceAt = (needle: string, shift = 0) => {
      const offset = SOURCE.indexOf(needle) + shift;
      return { file: FILE, ...lineColumn(SOURCE, offset) };
    };
    expect(consumed(file, map, file.contents.indexOf("toUpperCase"))).toEqual(sourceAt("toUpperCase"));
    expect(consumed(file, map, file.contents.indexOf("shout ="))).toEqual(sourceAt("shout ="));
    // Prettier wrapped the long line; its tail still resolves to the author's text.
    expect(consumed(file, map, file.contents.indexOf("and a long tail"))).toEqual(sourceAt("and a long tail"));
    // `$self.title`: `$self` stands for `&`, and `title` is the member as written.
    const set = file.contents.indexOf("Math.round($self.title.length)") + "Math.round(".length;
    expect(consumed(file, map, set)).toEqual(sourceAt("&title.length"));
    expect(consumed(file, map, set + "$self.".length)).toEqual(sourceAt("&title.length", 1));
    // A character inside a token resolves to the token's start: the map has a segment per token, not per character.
    expect(consumed(file, map, file.contents.indexOf("toUpperCase") + 4)).toEqual(sourceAt("toUpperCase"));
  });

  test("generated code outside authored functions maps to nothing", async () => {
    const files = await generated(true);
    const file = files.find((f) => f.path === EXPRESSIONS)!;
    const map = files.find((f) => f.path === `${EXPRESSIONS}.map`)!.contents;
    // The file's imports, and the line after each span ends.
    expect(consumed(file, map, 0)).toBeNull();
    for (const span of file.origins!.spans) {
      const after = file.contents.indexOf("\n", span.to) + 1;
      if (after > 0 && after < file.contents.length && !file.origins!.spans.some((s) => after >= s.from && after < s.to))
        expect(consumed(file, map, after)).toBeNull();
    }
    // The comment Mesh adds is not mapped either.
    expect(consumed(file, map, file.contents.indexOf("//# sourceMappingURL"))).toBeNull();
  });
});

describe("withSourceMaps and sourceMapOf", () => {
  const position = { file: "src/domain/a.mesh.mx", line: 12, column: 30, offset: 300 };
  const origins = {
    runs: [
      { at: 10, length: 5, position, exact: true },
      { at: 20, length: 3, position: { ...position, line: 3, column: 2 }, exact: false },
      { at: 40, length: 2, position: { file: "src/other.mesh.mx", line: 1, column: 0, offset: 0 }, exact: true },
    ],
    spans: [{ from: 10, to: 24 }, { from: 40, to: 42 }],
  };
  const contents = `${"x".repeat(9)}\n${"a.b+c".padEnd(14, " ")}\n${"y".repeat(5)}zzz${"q".repeat(10)}\nok\n`;

  test("a file without origins is left as it is, and a map path another emitter writes is refused", () => {
    const plain = { path: ".mesh/index.ts", contents: "export {};\n" };
    expect(withSourceMaps([plain])).toEqual([plain]);
    const file = { path: ".mesh/a.ts", contents, origins };
    expect(() => withSourceMaps([file, { path: ".mesh/a.ts.map", contents: "{}" }])).toThrow('another emitter writes ".mesh/a.ts.map"');
  });

  test("sources are relative to the map, several of them, and positions going back decode (negative deltas)", () => {
    const file = { path: ".mesh/domain/a.ts", contents, origins };
    const map = sourceMapOf(file);
    expect(JSON.parse(map).sources).toEqual(["../../src/domain/a.mesh.mx", "../../src/other.mesh.mx"]);
    const at = (offset: number) => consumed(file, map, offset);
    // The exact run `a.b+c` (offset 10): a segment per token, each on its own column.
    expect(at(10)).toEqual({ file: "src/domain/a.mesh.mx", line: 12, column: 30 });
    expect(at(11)).toEqual({ file: "src/domain/a.mesh.mx", line: 12, column: 31 });
    expect(at(14)).toEqual({ file: "src/domain/a.mesh.mx", line: 12, column: 34 });
    // The inexact run: one position for all of it, an earlier line and column than the run before.
    expect(at(20)).toEqual({ file: "src/domain/a.mesh.mx", line: 3, column: 2 });
    expect(at(22)).toEqual({ file: "src/domain/a.mesh.mx", line: 3, column: 2 });
    // After the first span ends, nothing; the second span is in the other source file.
    expect(at(24)).toBeNull();
    expect(at(40)).toEqual({ file: "src/other.mesh.mx", line: 1, column: 0 });
    expect(at(42)).toBeNull();
    expect(at(0)).toBeNull();
    expect(offsetOf(contents, 2, 1)).toBe(10);
  });
});
