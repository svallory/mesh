// Where generated code came from (bead mesh-k34s): the printer's code map, the sentinels a view's code carries while a
// generator renders, and the alignment that carries the map through Prettier. `packages/cli/test/typecheck.test.ts`
// covers `mesh check`, which reports tsc's errors through it.
import { describe, expect, test } from "bun:test";
import type { Expression, ModelDocument } from "@meshfw/model";
import { buildModel } from "../src/front-end/build.ts";
import { generateFiles } from "../src/typescript/emit.ts";
import { printMapped } from "../src/typescript/expression-printer.ts";
import { mapFormatted, markOrigin, offsetOf, originAt, takeOrigins, withOrigins, type CodeMap } from "../src/typescript/origins.ts";
import { expressionsView } from "../src/typescript/views/expressions.ts";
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

/** The offset, line and 0-based column of the `index`th `needle` in the source. */
function sourceAt(needle: string, index = 0) {
  let offset = -1;
  for (let i = 0; i <= index; i++) offset = SOURCE.indexOf(needle, offset + 1);
  const before = SOURCE.slice(0, offset);
  return { file: FILE, line: before.split("\n").length, column: offset - before.lastIndexOf("\n") - 1, offset };
}

async function expressionsFile() {
  const files = await generateFiles({ document: documentOf(), config: configOf("/project") });
  return files.find((file) => file.path.endsWith("work/task.expressions.ts"))!;
}

describe("the printer's code map", () => {
  const computed = () => documentOf().entities[0]!.computed.find((c) => c.name === "label")!.body as Expression;

  test("maps authored characters one to one, `$self.title` onto `&title`, and Mesh's wrapper to the function's start", () => {
    const expression = computed();
    const { code, map } = printMapped(expression, "Scope", false);
    const sourceOf = (at: number) => {
      const segment = map.segments.find((s) => at >= s.from && at < s.to)!;
      return segment.exact ? segment.source + at - segment.from : segment.source;
    };
    expect(map.text).toBe(expression.source);
    // `'Task: '` is the author's, char for char.
    const quote = code.indexOf("'Task: '");
    expect(expression.source.slice(sourceOf(quote), sourceOf(quote) + 8)).toBe("'Task: '");
    // `$self.` stands for the `&`, and `title` is the member as written.
    const self = code.indexOf("$self.title");
    expect(expression.source[sourceOf(self)]).toBe("&");
    expect(expression.source.slice(sourceOf(self + 6), sourceOf(self + 6) + 5)).toBe("title");
    // The wrapper (`($s: Scope) => { const $self = $s.self; ...`) is the function's start.
    expect(sourceOf(0)).toBe(0);
    expect(sourceOf(code.length - 1)).toBe(0);
    // The segments cover the code in order, with no gap.
    map.segments.forEach((segment, i) => expect(segment.from).toBe(i === 0 ? 0 : map.segments[i - 1]!.to));
    expect(map.segments.at(-1)!.to).toBe(code.length);
  });

  test("maps a translated expression whole to its start", () => {
    const policy = documentOf().entities[0]!.policies[0]!;
    const expression = policy.authorizeIf[0]!;
    const { code, map } = printMapped(expression, "Scope", true);
    expect(map.segments).toEqual([{ from: 0, to: code.length, source: 0, exact: false }]);
  });
});

describe("the generated file's origins", () => {
  test("every exact run is the authored text it names, through Prettier's quotes and re-wrapping", async () => {
    const file = await expressionsFile();
    expect(file.contents).not.toContain("");
    expect(file.origins!.spans.length).toBe(4);
    for (const run of file.origins!.runs.filter((r) => r.exact)) {
      const generated = file.contents.slice(run.at, run.at + run.length).replace(/"/g, "'");
      expect(SOURCE.slice(run.position.offset, run.position.offset + run.length)).toBe(generated);
      expect(SOURCE.split("\n")[run.position.line - 1]!.slice(run.position.column, run.position.column + run.length)).toBe(generated);
    }
  });

  test("originAt gives the .mesh.mx position of a character, and of one Prettier added", async () => {
    const file = await expressionsFile();
    const at = (needle: string) => file.contents.indexOf(needle);
    expect(originAt(file.origins, at("shout ="))).toEqual(sourceAt("shout ="));
    expect(originAt(file.origins, at("toUpperCase"))).toEqual(sourceAt("toUpperCase"));
    // The run body's second line, wrapped by Prettier: its tail is still the author's.
    expect(originAt(file.origins, at("and a long tail"))).toEqual(sourceAt("and a long tail"));
    // `$self.title.length` in the set value: `$self` stands for `&`, `title` for `title`.
    const set = file.contents.indexOf("Math.round($self.title.length)");
    expect(originAt(file.origins, set + "Math.round(".length)).toEqual(sourceAt("&title.length"));
    expect(originAt(file.origins, set + "Math.round($self.".length)).toEqual({ ...sourceAt("&title.length"), column: sourceAt("&title.length").column + 1, offset: sourceAt("&title.length").offset + 1 });
    // A semicolon Prettier added after `const words = ...` has no origin of its own: the character before it is used.
    const semicolon = file.contents.indexOf(`split(" ");`) + `split(" ")`.length;
    expect(originAt(file.origins, semicolon)).toEqual(sourceAt(")\n          const shout"));
    // Outside every marked function (the file's imports), there is none.
    expect(originAt(file.origins, 0)).toBeUndefined();
  });

  test("offsetOf reads tsc's 1-based line and column", () => {
    expect(offsetOf("ab\ncd\n", 2, 2)).toBe(4);
    expect(offsetOf("ab", 1, 1)).toBe(0);
  });
});

describe("sentinels and alignment", () => {
  const map: CodeMap = { text: "() => x", position: { file: FILE, line: 3, column: 4, offset: 40 }, segments: [{ from: 0, to: 7, source: 0, exact: true }] };

  test("a view made outside an origin scope carries no sentinel", () => {
    const document = documentOf();
    const view = expressionsView({ document, config: configOf("/project") }, document.entities[0]!, "generated/domain/work/task.expressions.ts");
    expect(JSON.stringify(view)).not.toContain("");
    expect(markOrigin("() => x", map)).toBe("() => x");
  });

  test("the sentinel is taken out, and the code is found where it was", () => {
    const { result, scope } = withOrigins(() => `const f = ${markOrigin("() => x", map)};\n`);
    const { text, anchors } = takeOrigins(result, scope);
    expect(text).toBe("const f = () => x;\n");
    expect(anchors).toEqual([{ at: 10, length: 7, map }]);
    const origins = mapFormatted(text, "const f = () =>\n  x;\n", anchors)!;
    expect(originAt(origins, "const f = () =>\n  ".length)).toEqual({ file: FILE, line: 3, column: 10, offset: 46 });
  });

  test("a template that does not print the code, or a formatter output too far from the input, gives no origins", () => {
    const { scope } = withOrigins(() => markOrigin("() => x", map));
    const { text, anchors } = takeOrigins("const f = 1;\n", scope);
    expect(anchors).toEqual([]);
    expect(mapFormatted(text, text, anchors)).toBeUndefined();
    const far = mapFormatted("a".repeat(3000), "b".repeat(3000), [{ at: 0, length: 3000, map }]);
    expect(far).toBeUndefined();
  });
});
