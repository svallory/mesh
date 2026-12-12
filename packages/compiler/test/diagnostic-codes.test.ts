// MX 0.1.0-alpha.27: Mesh's dialect renames every MX code but the four MX keeps through `diagnosticCodes`,
// so a Mesh user sees `mesh_*` codes, in the build and in every tool that loads the dialect. The map is `MX_TO_MESH_CODES`
// (`src/front-end/diagnostic-codes.ts`). The catalogue is MX's own list of every code core raises, so a new MX alpha that adds a
// code fails the first test until the map names it.
import { lowerSource, MX_DIAGNOSTIC_CODES, type Dialect } from "@mxlang/core";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildModel } from "../src/front-end/build.ts";
import { deepFreeze } from "../src/front-end/deep-freeze.ts";
import { MX_KEPT_CODES, MX_TO_MESH_CODES } from "../src/front-end/diagnostic-codes.ts";
import { MESH_DIALECT } from "../src/front-end/dialect.ts";

const map: Readonly<Record<string, string>> = MX_TO_MESH_CODES;
const kept = new Set<string>(MX_KEPT_CODES);
const catalogue = new Set<string>(MX_DIAGNOSTIC_CODES.map((entry) => entry.code));

/** Mesh's dialect without its map: what the same source gives with MX's own codes. */
function unmapped(dialect: Dialect): Dialect {
  const { diagnosticCodes: _, ...rest } = dialect;
  return deepFreeze(rest);
}

const codesOf = (diagnostics: readonly { code?: string; line: number; column: number }[]) =>
  diagnostics.map((d) => [d.code, d.line, d.column]);

/** The build categories (notes/spec/errors.md, "How codes are named"); a mapped code is in one of them. */
const BUILD_CATEGORIES = ["syntax", "name", "option", "reference", "model", "relationship", "action", "check", "policy", "expression",
  "aggregate", "concept", "event", "command", "architecture", "service", "surface", "emit", "schema", "config", "cli",
  "parse", "tag", "template", "project"];

describe("the map", () => {
  test("names a mesh_<category>_* code for every MX code but the four MX keeps", () => {
    const missing: string[] = [];
    let checked = 0;
    for (const { code } of MX_DIAGNOSTIC_CODES) {
      if (kept.has(code)) continue;
      checked++;
      if (!Object.hasOwn(map, code)) {
        missing.push(code);
        continue;
      }
      expect(map[code], code).toMatch(/^mesh_[a-z]+(_[a-z0-9]+)+$/);
      expect(BUILD_CATEGORIES, code).toContain(map[code]!.split("_")[1]!);
    }
    expect(missing).toEqual([]);
    expect(checked).toBe(MX_DIAGNOSTIC_CODES.length - MX_KEPT_CODES.length);
  });

  test("names no kept code and no code outside MX's catalogue", () => {
    for (const code of kept) expect(catalogue.has(code), code).toBe(true);
    for (const key of Object.keys(map)) {
      expect(kept.has(key), key).toBe(false);
      expect(catalogue.has(key), key).toBe(true);
    }
  });

  test("is the frozen map of MESH_DIALECT", () => {
    expect(MESH_DIALECT.diagnosticCodes).toBe(MX_TO_MESH_CODES);
    expect(Object.isFrozen(MX_TO_MESH_CODES)).toBe(true);
  });
});

describe("a .mesh.mx file with an MX error builds to Mesh's code", () => {
  const source = "entity :Todo\n  mystery :x\n";
  const keyed = "entity :Todo\n  attributes\n    uuid :id primary-key\n";
  /** What Mesh's build reports for one entity file, as `[code, line, column]`. */
  const built = (text: string) =>
    buildModel({ root: "/project", files: [{ file: "todo.mesh.mx", source: text }] }).diagnostics.map((d) => [d.code, d.position.line, d.position.column]);

  test("an unknown tag is mesh_tag_unknown, at MX's position, with MX's message", () => {
    const result = buildModel({ root: "/project", files: [{ file: "todo.mesh.mx", source }] });
    expect(result.document).toBeNull();
    expect(result.diagnostics.map((d) => [d.severity, d.code, d.position.line, d.position.column, d.message])).toEqual([
      ["error", "mesh_tag_unknown", 2, 2, "`mystery` is not a known tag in the `mesh` dialect"],
    ]);
    // The control: the same file through the dialect without its map gives MX's own code at the same place.
    expect(codesOf(lowerSource(source, "/v/todo.mesh.mx", { dialect: unmapped(MESH_DIALECT) }).diagnostics)).toEqual([
      ["MX_UNKNOWN_TAG", 2, 2],
    ]);
  });

  test("an unknown option is mesh_option_unknown and a bad option value mesh_option_value", () => {
    const entity = (line: string) => `entity :Todo\n  attributes\n    uuid :id primary-key\n    ${line}\n`;
    const codes = (line: string) =>
      buildModel({ root: "/project", files: [{ file: "todo.mesh.mx", source: entity(line) }] }).diagnostics.map((d) => d.code);
    expect(codes("boolean :ok min=0")).toEqual(["mesh_option_unknown"]);
    expect(codes("timestamp :at default=%.now")).toEqual(["mesh_option_value"]);
  });

  // MX raises `MX_DUPLICATE_DECLARATION` for a name two module statements declare, but it checks the module scope only under
  // tag rules other than `none`, and Mesh's dialect has `tagRules: "none"`: MX never checks an entity file's imports, and
  // Mesh's own check gives `mesh_reference_duplicate_import` at the same place. Mesh's dialect with MX's `html` rules shows the map's
  // rename of MX's code to that same one. One case of MX's code does reach a Mesh file (since MX 0.1.0-alpha.37): a namespace
  // that holds a value followed by an enum of its name, inside a function's body, which MX refuses whatever the tag rules.
  describe("MX_DUPLICATE_DECLARATION is mesh_reference_duplicate_import", () => {
    const twice = 'import { List } from "./list.mesh.mx"\nimport { List } from "./list.mesh.mx"\nentity :Todo\n  attributes\n    uuid :id primary-key\n';
    const list = { file: "list.mesh.mx", source: "entity :List\n  attributes\n    uuid :id primary-key\n" };
    const checking = deepFreeze({ ...MESH_DIALECT, tagRules: "html" as const });

    test("where MX checks the imports, the map renames its code", () => {
      expect(map.MX_DUPLICATE_DECLARATION).toBe("mesh_reference_duplicate_import");
      expect(codesOf(lowerSource(twice, "/v/todo.mesh.mx", { dialect: checking }).diagnostics)).toEqual([["mesh_reference_duplicate_import", 2, 9]]);
      expect(codesOf(lowerSource(twice, "/v/todo.mesh.mx", { dialect: unmapped(checking) }).diagnostics)).toEqual([
        ["MX_DUPLICATE_DECLARATION", 2, 9],
      ]);
    });

    test("Mesh's build of the file gives the same code at the same place, and no MX code", () => {
      const result = buildModel({ root: "/project", files: [{ file: "todo.mesh.mx", source: twice }, list] });
      expect(result.diagnostics.map((d) => [d.code, d.position.line, d.position.column])).toEqual([["mesh_reference_duplicate_import", 2, 9]]);
    });

    describe("a namespace with a value, then an enum of its name, in a function's body", () => {
      // The body of a check's arrow function (line 8) and of a computed field's method (line 5).
      const inCheck = (body: string) =>
        `${keyed}    string :title\n  actions\n    update :rename\n      validate\n        check :named code="named" message="Named" that=() => { ${body} }\n`;
      const inMethod = (body: string) => `${keyed}  computed\n    boolean :named() { ${body} }\n`;
      const clash = "namespace A { export const x = 1 } enum A { y } return A.x === 1";

      test.each([
        ["an arrow function's body", inCheck(clash), 8, 103],
        ["a method's body", inMethod(clash), 5, 63],
      ])("in %s it is mesh_reference_duplicate_import at the enum's name, in Mesh's build", (_label, source, line, column) => {
        expect(built(source)).toEqual([["mesh_reference_duplicate_import", line, column]]);
        // The control: MX's own code at the same place, so this is MX's check renamed, not Mesh's check of the imports.
        expect(codesOf(lowerSource(source, "/v/todo.mesh.mx", { dialect: unmapped(MESH_DIALECT) }).diagnostics)).toEqual([
          ["MX_DUPLICATE_DECLARATION", line, column],
        ]);
      });

      test.each([
        ["the enum written first", "enum A { y } namespace A { export const x = 1 } return A.x === 1"],
        ["a namespace that holds only a type", "namespace A { export type T = string } enum A { y } return A.y === 0"],
        ["two enums of one name", "enum A { y } enum A { z = 1 } return A.y === 0"],
      ])("%s gives no diagnostic in a method's body", (_label, body) => {
        expect(built(inMethod(body))).toEqual([]);
      });

      test.each([
        ["a namespace that holds only a type", "namespace A { export type T = string } enum A { y } return A.y === 0"],
        ["two enums of one name", "enum A { y } enum A { z = 1 } return A.y === 0"],
      ])("%s gives no diagnostic in an arrow function's body", (_label, body) => {
        expect(built(inCheck(body))).toEqual([]);
      });

      // Since MX 0.1.0-alpha.38 a namespace that holds a value inside an arrow function's body is refused at the namespace
      // (`MX_INVALID_STATEMENT`, "move it to the top level"), as stock Marko refuses it; a method's body is not checked.
      test("the enum written first, in an arrow function's body, is mesh_template_invalid_statement at the namespace", () => {
        expect(built(inCheck("enum A { y } namespace A { export const x = 1 } return A.x === 1"))).toEqual([["mesh_template_invalid_statement", 8, 86]]);
      });
    });
  });

  // MX 0.1.0-alpha.37 added three codes, for a tag variable, a `const` and a `define`. MX checks them only under tag rules other
  // than `none`, and a Mesh file refuses each construct as such, so none reaches a Mesh file. Mesh's dialect with MX's `html`
  // rules shows the map's rename of each.
  describe("the three codes MX 0.1.0-alpha.37 added", () => {
    const label = (body: string) => `${keyed}  computed\n    string :label() { ${body} }\n`;
    const checking = deepFreeze({ ...MESH_DIALECT, tagRules: "html" as const });

    test.each([
      ["MX_TAG_VAR_SELF_READ", `${keyed}const/a=a\n`, [["mesh_template_tag_var_self_read", 4, 8]], ["mesh_tag_structural_construct", 4, 0]],
      [
        "MX_CONST_WRITE_BEFORE_DECLARATION",
        `${label('a = 2; return "x"')}const/a=1\n`,
        [["mesh_template_const_write_before_declaration", 5, 22]],
        ["mesh_tag_structural_construct", 6, 0],
      ],
      [
        "MX_DEFINE_READ_BEFORE_DECLARATION",
        `${label("return String(Foo)")}define/Foo\n  entity :X\n`,
        [["mesh_template_define_read_before_declaration", 5, 36], ["mesh_tag_not_in_entity_file", 6, 0]],
        ["mesh_tag_not_in_entity_file", 6, 0],
      ],
    ])("%s is renamed where MX checks it, and a Mesh file gets Mesh's refusal of the construct alone", (code, source, renamed, refused) => {
      expect(codesOf(lowerSource(source, "/v/todo.mesh.mx", { dialect: unmapped(checking) }).diagnostics)[0]?.[0]).toBe(code);
      expect(codesOf(lowerSource(source, "/v/todo.mesh.mx", { dialect: checking }).diagnostics)).toEqual(renamed);
      expect(built(source)).toEqual([refused]);
    });

    test("a tag variable on a Mesh line that reads itself stays mesh_syntax_invalid, at the variable, under either tag rules", () => {
      const selfRead = `${keyed}    string/t :title default=t\n`;
      expect(built(selfRead)).toEqual([["mesh_syntax_invalid", 4, 11]]);
      expect(codesOf(lowerSource(selfRead, "/v/todo.mesh.mx", { dialect: checking }).diagnostics)).toEqual([["mesh_syntax_invalid", 4, 11]]);
    });
  });
});

describe("what the map does not rename", () => {
  test("a Mesh hook that throws is MX_DIALECT_HOOK_ERROR, a kept code", () => {
    const throwing = deepFreeze({
      ...MESH_DIALECT,
      explainUnknownTag: () => {
        throw new Error("planted");
      },
    });
    const codes = lowerSource("entity :Todo\n  mystery :x\n", "/v/todo.mesh.mx", { dialect: throwing }).diagnostics.map((d) => d.code);
    expect(codes).toContain("MX_DIALECT_HOOK_ERROR");
    expect(codes.filter((code) => code?.startsWith("MX_") && !kept.has(code))).toEqual([]);
  });

  test("a dialect that fails to load renames nothing: its error is MX's", () => {
    const broken = deepFreeze({ ...MESH_DIALECT, contracts: { box: { attributes: { a: { type: "string", bogus: 1 } } } } } as unknown as Dialect);
    expect(lowerSource("<div/>", "/v/x.mesh.mx", { dialect: broken }).diagnostics.map((d) => d.code)).toEqual(["MX_INVALID_DIALECT_CONTRACT"]);
  });
});

describe("Mesh's own codes", () => {
  // Rulings D76/D80: every code Mesh raises is lowercase, `mesh_<category>_<what>`. A quoted code in the compiler's source
  // that is not (`"MESH_X"`, `"mesh_X"`, `"mesh_x"` with one word) is a code written the old way.
  test("every quoted mesh code in the compiler's source has the shape and a build category", () => {
    const root = join(import.meta.dir, "../src");
    const files = readdirSync(root, { recursive: true }).map(String).filter((file) => /\.(ts|jig)$/.test(file));
    const bad: string[] = [];
    let seen = 0;
    for (const file of files) {
      const text = readFileSync(join(root, file), "utf8");
      for (const [, code] of text.matchAll(/["'`]((?:MESH|mesh)_[A-Za-z0-9_]+)["'`]/g)) {
        if (/^MESH_[A-Z_]+$/.test(code!) && !/^MESH_(DIALECT|EXTENSIONS|FUNCTIONS|MESSAGE_VOCABULARY|SYNTAX_TABLE|TEMPLATES_DIR|CONTRACTS|ERROR_CODES)$/.test(code!)) bad.push(`${file}: ${code}`);
        if (code!.startsWith("mesh_") && /^mesh_[a-z]+_[a-z0-9_]+$/.test(code!) && !code!.startsWith("mesh_x_")) {
          const category = code!.split("_")[1]!;
          // Table and column names (`mesh_outbox`, `mesh_handler_progress`) share the prefix; only diagnostic codes are checked.
          if (BUILD_CATEGORIES.includes(category)) seen++;
        }
      }
    }
    expect(bad).toEqual([]);
    expect(seen).toBeGreaterThan(100);
  });
});

// Rulings D76/D80 cover every code Mesh emits, so no tracked page or source file may still name a code the old way
// (`MESH_X`). Decision records and research pages are history: they keep the codes they were written with.
// Every other `MESH_` identifier is in the allowlist below, each with what it is; a name used only as test data is allowed
// in the files that use it alone.
describe("no old-style code in the repository", () => {
  const repo = join(import.meta.dir, "../../..");
  const HISTORY = /^apps\/docs\/docs\/architecture\/(decisions|research)\//;
  const SELF = "packages/compiler/test/diagnostic-codes.test.ts";

  /** Identifiers that start with `MESH_` and are not codes: constants, environment variables and test data. */
  const NOT_CODES: Readonly<Record<string, { what: string; files?: readonly string[] }>> = {
    MESH_CONTRACTS: { what: "constant: the dialect's tag contracts" },
    MESH_DIALECT: { what: "constant: Mesh's MX dialect" },
    MESH_ERROR_CODES: { what: "constant: the run-time code table" },
    MESH_EXTENSIONS: { what: "constant: the entity file extensions" },
    MESH_FUNCTIONS: { what: "constant: the `Mesh.*` functions an expression may call" },
    MESH_IMPORT_FIX: { what: "constant: a fix text in config.ts" },
    MESH_MESSAGE_VOCABULARY: { what: "constant: the message vocabulary" },
    MESH_SYNTAX_TABLE: { what: "constant: the syntax table" },
    MESH_TEMPLATES_DIR: { what: "constant: Mesh's template folder" },
    MESH_V4_MEMBER_RENDER: { what: "constant: the docs highlighter's member overlay" },
    MESH_CONTRACTS_UPDATE: { what: "environment variable: rewrite the contracts golden" },
    MESH_CORPUS_UPDATE: { what: "environment variable: rewrite the corpus golden" },
    MESH_UPDATE_GOLDEN: { what: "environment variable: rewrite the generated goldens" },
    MESH_TEST_CLOSE_FAILS: { what: "environment variable of Hyper's test daemon" },
    MESH_TEST_DELIVERY_TIMING: { what: "environment variable of Hyper's test daemon" },
    MESH_TEST_GRACE_MS: { what: "environment variable of Hyper's test daemon" },
    MESH_TEST_POSTGRES_URL: { what: "environment variable: the Postgres server of the tests" },
    MESH_TEST_REDIS_URL: { what: "environment variable: the Redis server of the tests" },
    MESH_X: { what: "placeholder for an old-style code in this test's comment", files: [SELF] },
    MESH_ANYTHING: { what: "a code the MX map passes through as it is", files: ["packages/compiler/test/mx-codes.test.ts"] },
    MESH_TITLE: { what: "an authored code in upper case, refused as reserved", files: ["packages/compiler/test/reserved-code.test.ts"] },
    MESH_DELIVERY_PROCESS: { what: "an upper-case table name that clashes with a Mesh table", files: ["packages/data-postgres/test/schema.test.ts", "packages/data-sqlite/test/schema.test.ts"] },
    MESH_OUTBOX_STATE: { what: "an upper-case table name the outbox test looks for", files: ["packages/data-sqlite/test/outbox.test.ts"] },
  };
  const allowed = (name: string, file: string) => {
    const entry = NOT_CODES[name];
    if (!entry) return false;
    return file === SELF || entry.files === undefined || entry.files.includes(file);
  };

  const tracked = Bun.spawnSync(["git", "ls-files", "-z", "--", "*.ts", "*.md"], { cwd: repo })
    .stdout.toString()
    .split("\0")
    .filter((file) => file !== "" && !HISTORY.test(file));

  test("every tracked .ts and .md file outside decision records and research pages names codes the new way", () => {
    expect(tracked.length).toBeGreaterThan(500);
    const bad: string[] = [];
    const used = new Set<string>();
    for (const file of tracked) {
      const text = readFileSync(join(repo, file), "utf8");
      for (const match of text.matchAll(/\bMESH_[A-Z0-9_]+\b/g)) {
        if (allowed(match[0], file)) {
          // This file names every entry; it counts as a use only for an entry that lists it.
          if (file !== SELF || NOT_CODES[match[0]]!.files?.includes(SELF)) used.add(match[0]);
        }
        else bad.push(`${file}:${text.slice(0, match.index).split("\n").length}: ${match[0]}`);
      }
    }
    expect(bad).toEqual([]);
    // An allowlist entry no file needs any more is removed, so the list stays the list of what is really there.
    expect(Object.keys(NOT_CODES).filter((name) => !used.has(name))).toEqual([]);
  });

  test("the history folders exist, so the exclusion still names real pages", () => {
    const all = Bun.spawnSync(["git", "ls-files", "--", "apps/docs/docs/architecture"], { cwd: repo }).stdout.toString().split("\n");
    expect(all.some((file) => file.startsWith("apps/docs/docs/architecture/decisions/"))).toBe(true);
    expect(all.some((file) => file.startsWith("apps/docs/docs/architecture/research/"))).toBe(true);
  });
});
