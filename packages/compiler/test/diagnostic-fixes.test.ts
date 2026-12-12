// A diagnostic carries the end of its range and, where the repair is mechanical, the edits that fix it (ruling D64).
// Each producer is checked the same way: the build reports the diagnostic, its range covers what the author wrote, the
// fix applied to the source gives the line the author meant, and the fixed project no longer reports it.
import { describe, expect, test } from "bun:test";
import type { Diagnostic, DiagnosticFix } from "@meshfw/model";
import { buildModel, meshDiagnostic, type MxDiagnostic } from "../src/front-end/build.ts";
import { architectureFileText } from "../src/front-end/architecture-file.ts";

type Files = Record<string, string>;
type Options = { domainRoot?: string; surfaces?: Files };

const build = (files: Files, { domainRoot, surfaces }: Options = {}) =>
  buildModel({
    root: "/project",
    ...(domainRoot ? { domainRoot } : {}),
    files: Object.entries(files).map(([file, source]) => ({ file, source })),
    ...(surfaces ? { surfaces: { root: "src/surfaces", files: Object.entries(surfaces).map(([file, source]) => ({ file, source })) } } : {}),
  });

/** The fix applied to the text: every edit against the original text, the last one first. */
function applyFix(source: string, fix: DiagnosticFix): string {
  return [...fix.edits].sort((a, b) => b.offset - a.offset).reduce((text, edit) => text.slice(0, edit.offset) + edit.newText + text.slice(edit.end), source);
}

interface Case {
  files: Files;
  options?: Options;
  code: string;
  /** The text the diagnostic's range covers. */
  written: string;
  /** The text the fix replaces and what it writes instead, as `source.replace(from, to)` makes it. */
  from: string;
  to: string;
}

/** Builds, finds the one diagnostic of `code`, applies its one fix and builds again. */
function checkFix({ files, options = {}, code, written, from, to }: Case): Diagnostic {
  const all = { ...files, ...options.surfaces };
  const found = build(files, options).diagnostics.filter((d) => d.code === code);
  expect(found).toHaveLength(1);
  const d = found[0]!;
  const source = all[d.position.file];
  expect(source).toBeDefined();
  expect(d.end).toBeDefined();
  expect(source!.slice(d.position.offset, d.end!.offset)).toBe(written);
  expect(d.end!.line).toBe(d.position.line);
  expect(d.end!.column - d.position.column).toBe(written.length);
  expect(d.fixes).toHaveLength(1);
  const fixed = applyFix(source!, d.fixes![0]!);
  expect(source!.includes(from)).toBe(true);
  expect(fixed).toBe(source!.replace(from, to));
  const refile = (set: Files | undefined) => set && Object.fromEntries(Object.entries(set).map(([file, text]) => [file, file === d.position.file ? fixed : text]));
  const again = build(refile(files)!, { ...options, ...(options.surfaces ? { surfaces: refile(options.surfaces) } : {}) });
  expect(again.diagnostics.filter((x) => x.code === code && x.position.file === d.position.file && x.position.line === d.position.line)).toEqual([]);
  return d;
}

const TODO = "entity :Todo\n  attributes\n    uuid :id primary-key\n    string :title\n";
const todo = (rest: string) => ({ "todo/todo.mesh.mx": TODO + rest });

describe("fixes Mesh writes for MX's diagnostics (meshDiagnostic)", () => {
  test("mesh_syntax_unspaced_name: the spaced spelling", () => {
    checkFix({ files: todo("    string:note\n"), code: "mesh_syntax_unspaced_name", written: "string:note", from: "string:note", to: "string :note" });
  });

  test("mesh_option_duplicate: the dropped option goes, so the line keeps its meaning", () => {
    checkFix({ files: todo("    string :a :b\n"), code: "mesh_option_duplicate", written: ":a", from: "string :a :b", to: "string :b" });
    checkFix({ files: todo("    string :a min=1 min=2\n"), code: "mesh_option_duplicate", written: "min=1", from: "min=1 min=2", to: "min=2" });
  });

  test("mesh_name_invalid: a name written as a string becomes the atom", () => {
    const d = checkFix({ files: todo('  actions auto=[:read]\n    read name="settled"\n'), code: "mesh_name_invalid", written: "name=\"settled\"", from: 'name="settled"', to: ":settled" });
    expect(d.fixes![0]!.title).toBe("Write `:settled`");
  });

  test("a string name Mesh cannot write as an atom gets no fix", () => {
    const d = build(todo('  actions auto=[:read]\n    read name="two words"\n')).diagnostics.find((x) => x.code === "mesh_name_invalid");
    expect(d).toBeDefined();
    expect(d!.fixes).toBeUndefined();
  });
});

// Mesh never reads MX's message text (mesh-z9am): each fix comes from the code, the range and the file's text. Each
// diagnostic below is the one MX gives (its code and range) with the message stubbed to unrelated words, so a fix that
// still keys on the wording disappears here.
describe("a fix does not depend on the message's wording", () => {
  const STUB = "reworded: this text names nothing the fix could read";
  /** The MX diagnostic of `code` placed at `written` (the `nth` time it occurs), with or without an end. */
  const mx = (source: string, code: string, written: string, { end = true, nth = 0 } = {}): MxDiagnostic => {
    let offset = -1;
    for (let i = 0; i <= nth; i++) offset = source.indexOf(written, offset + 1);
    expect(offset).toBeGreaterThanOrEqual(0);
    const at = (o: number) => {
      const before = source.slice(0, o);
      return { line: before.split("\n").length, column: o - (before.lastIndexOf("\n") + 1), offset: o };
    };
    const start = at(offset);
    return { severity: "error", code, message: STUB, line: start.line, column: start.column, offset, ...(end ? { end: at(offset + written.length) } : {}) } as unknown as MxDiagnostic;
  };
  const fixed = (source: string, d: MxDiagnostic) => {
    const out = meshDiagnostic(d, "a.mesh.mx", undefined, source);
    return out.fixes?.map((fix) => applyFix(source, fix));
  };

  test("mesh_option_value on a string `name=`: MX places it at the value, with no end", () => {
    const source = TODO + '    Money name="price"\n';
    const d = mx(source, "mesh_option_value", '"price"', { end: false });
    expect(fixed(source, d)).toEqual([source.replace('name="price"', ":price")]);
    expect(meshDiagnostic(d, "a.mesh.mx", undefined, source).end?.offset).toBe(source.indexOf('"price"') + '"price"'.length);
    const single = TODO + "    Money :q name='r'\n";
    expect(fixed(single, mx(single, "mesh_option_value", "'r'", { end: false }))).toEqual([single.replace("name='r'", ":r")]);
  });

  test("mesh_option_value with an end at the value's closing quote", () => {
    const source = TODO + '    Money name="price" nullable\n';
    expect(fixed(source, mx(source, "mesh_option_value", '"price"'))).toEqual([source.replace('name="price"', ":price")]);
  });

  test("mesh_option_value anywhere else on a `name=` line gets no fix", () => {
    const source = TODO + '    Money name="price" scale="x"\n';
    expect(fixed(source, mx(source, "mesh_option_value", '"x"'))).toBeUndefined();
    expect(fixed(source, mx(source, "mesh_option_value", "name", { end: false }))).toBeUndefined();
    expect(fixed(source, mx(source, "mesh_option_value", '"pri', { end: true }))).toBeUndefined();
    const words = TODO + '    Money name="two words"\n';
    expect(fixed(words, mx(words, "mesh_option_value", '"two words"', { end: false }))).toBeUndefined();
  });

  test("mesh_name_invalid: the hook reports at the option", () => {
    const source = TODO + '  actions auto=[:read]\n    read name="settled"\n';
    expect(fixed(source, mx(source, "mesh_name_invalid", 'name="settled"', { end: false }))).toEqual([source.replace('name="settled"', ":settled")]);
  });

  test("mesh_syntax_unspaced_name: the kind is what the name has before its first colon", () => {
    const source = TODO + "    string:first-name\n";
    expect(fixed(source, mx(source, "mesh_syntax_unspaced_name", "string:first-name"))).toEqual([source.replace("string:first-name", "string :first-name")]);
    const html = "<entity:Todo/>";
    expect(fixed(html, mx(html, "mesh_syntax_unspaced_name", "entity:Todo"))).toEqual(["<entity :Todo/>"]);
  });

  test("mesh_syntax_unspaced_name with no kind before the colon, or no end, gets no fix", () => {
    const source = "<set>\n  <:x/>\n</set>";
    expect(fixed(source, mx(source, "mesh_syntax_unspaced_name", ":x"))).toBeUndefined();
    const concise = TODO + "    uuid:id\n";
    expect(fixed(concise, mx(concise, "mesh_syntax_unspaced_name", "uuid:id", { end: false }))).toBeUndefined();
  });

  test("mesh_option_duplicate: the earlier option goes", () => {
    const source = TODO + "    string :a min=1 min=2\n";
    expect(fixed(source, mx(source, "mesh_option_duplicate", "min=1"))).toEqual([source.replace("min=1 min=2", "min=2")]);
  });
});

describe("fixes of the builder's own checks", () => {
  test("an authored `member name=` line becomes the member line", () => {
    checkFix({ files: todo('  actions\n    update :change\n      input\n        member name="title"\n'), code: "mesh_syntax_invalid", written: "member", from: 'member name="title"', to: "&title" });
    checkFix({
      files: todo('  actions\n    update :change\n      do\n        set\n          member name="title" value="new"\n'),
      code: "mesh_syntax_invalid", written: "member", from: 'member name="title" value="new"', to: '&title="new"',
    });
  });

  test("a member of the entity, misspelt: the member it means", () => {
    checkFix({ files: todo("  actions\n    update :change\n      input\n        &titel\n"), code: "mesh_reference_unknown_member", written: "&titel", from: "&titel", to: "&title" });
  });

  test("an action of the entity, misspelt in `actions=`", () => {
    checkFix({
      files: todo("  actions auto=[:read]\n    update :change\n  policies\n    policy :p actions=[&chnage] authorize-if=() => true\n"),
      code: "mesh_reference_unknown_action", written: "&chnage", from: "&chnage", to: "&change",
    });
  });

  test("an imported entity, misspelt, and a member of a namespace import", () => {
    const list = "entity :List\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n";
    const task = (imports: string, entity: string) =>
      `${imports}entity :Task\n  attributes\n    uuid :id primary-key\n  relationships\n    belongs-to :list entity=${entity}\n  actions auto=[:read]\n`;
    checkFix({
      files: { "todo/list.mesh.mx": list, "todo/task.mesh.mx": task('import { List } from "./list.mesh.mx"\n', "Lsit") },
      code: "mesh_reference_unknown_entity", written: "Lsit", from: "entity=Lsit", to: "entity=List",
    });
    checkFix({
      files: { "todo/list.mesh.mx": list, "todo/task.mesh.mx": task('import * as lists from "./list.mesh.mx"\n', "lists.Lst") },
      code: "mesh_reference_unknown_entity", written: "Lst", from: "lists.Lst", to: "lists.List",
    });
  });

  test("inverse= names a belongs-to back, misspelt", () => {
    const collaborator = 'import { Membership } from "./membership.mesh.mx"\nentity :Collaborator\n  attributes\n    uuid :id primary-key\n  relationships\n    has-many :memberships entity=Membership inverse=:collaborater\n  actions auto=[:read]\n';
    const membership = 'import { Collaborator } from "./collaborator.mesh.mx"\nentity :Membership\n  attributes\n    uuid :id primary-key\n  relationships\n    belongs-to :collaborator entity=Collaborator\n  actions auto=[:read]\n';
    checkFix({
      files: { "app/collaborator.mesh.mx": collaborator, "app/membership.mesh.mx": membership },
      code: "mesh_relationship_inverse_unknown", written: ":collaborater", from: "inverse=:collaborater", to: "inverse=:collaborator",
    });
  });

  test("relate's create= names an action of the target, misspelt", () => {
    const album = 'import { Track } from "./track.mesh.mx"\nentity :Album\n  attributes\n    uuid :id primary-key\n  relationships\n    has-many :tracks entity=Track\n  actions auto=[:read]\n    create :make\n      do\n        relate &tracks create=:ad\n';
    const track = 'import { Album } from "./album.mesh.mx"\nentity :Track\n  attributes\n    uuid :id primary-key\n    string :name\n  relationships\n    belongs-to :album entity=Album\n  actions auto=[:read]\n    create :add\n      input\n        &name\n        &album\n';
    checkFix({ files: { "album.mesh.mx": album, "track.mesh.mx": track }, code: "mesh_reference_unknown_action", written: ":ad", from: "create=:ad", to: "create=:add" });
  });

  test("an aggregate part's prop=, misspelt", () => {
    const task = "entity :Task\n  attributes\n    uuid :id primary-key\n  actions auto=[:read]\n";
    const dependency = 'import { Task } from "./task.mesh.mx"\nentity :Dependency\n  attributes\n    uuid :id primary-key\n  relationships\n    belongs-to :dependent entity=Task\n    belongs-to :prerequisite entity=Task\n  actions auto=[:read]\n';
    const aggregate = 'import { Task } from "./task.mesh.mx"\nimport { Dependency } from "./dependency.mesh.mx"\naggregate :TaskAggregate\n  root entity=Task\n  entities\n    Dependency prop=:dependnt\n';
    checkFix({
      files: { "work/task.mesh.mx": task, "work/dependency.mesh.mx": dependency, "work/task-aggregate.mesh.mx": aggregate },
      code: "mesh_aggregate_part", written: ":dependnt", from: "prop=:dependnt", to: "prop=:dependent",
    });
  });

  describe("surfaces and services", () => {
    const task = "entity :Task\n  attributes\n    uuid :id primary-key\n    string :title\n  actions auto=[:read]\n    update :complete\n  policies\n    policy :anyone\n      authorize-if=() => true\n";
    const domain = { "src/domain/work/task.mesh.mx": task };
    const surface = (lines: string) => ({ "src/surfaces/admin/admin.mesh.mx": `import { Task } from "../../domain/work/task.mesh.mx"\nsurface :admin\n${lines}` });

    test("a surface's fields= and action line, misspelt", () => {
      checkFix({
        files: domain, options: { domainRoot: "src/domain", surfaces: surface("  expose :tasks entity=Task fields=[:id, :titel]\n") },
        code: "mesh_reference_unknown_member", written: ":titel", from: ":titel", to: ":title",
      });
      checkFix({
        files: domain, options: { domainRoot: "src/domain", surfaces: surface("  expose :tasks entity=Task\n    action :complet\n") },
        code: "mesh_reference_unknown_action", written: "action :complet", from: "action :complet", to: "action :complete",
      });
    });

    const service = (operation: string, policies = "") => ({
      ...domain,
      "src/domain/work/work.mesh.mx": `import { Task } from "./task.mesh.mx"\nservice :Work\n  operation :go\n${operation}    run() {\n      return 1\n    }\n${policies}`,
    });

    test("a uses line's actions=, misspelt", () => {
      checkFix({
        files: service("    uses entity=Task actions=[:read, :compleet]\n"), options: { domainRoot: "src/domain" },
        code: "mesh_reference_unknown_action", written: ":compleet", from: ":compleet", to: ":complete",
      });
    });

    test("a service policy's actions=, misspelt", () => {
      checkFix({
        files: service("    uses entity=Task actions=[:read, :complete]\n", "  policies\n    policy :p actions=[&og] authorize-if=() => true\n"),
        options: { domainRoot: "src/domain" },
        code: "mesh_reference_unknown_action", written: "&og", from: "&og", to: "&go",
      });
    });
  });

  describe("the architecture file", () => {
    const IMPORT = 'import { MeshRecommended } from "meshfw/architecture"\n';
    const arch = (lines: string) => ({ [architectureFileText]: `${IMPORT}architecture :project\n${lines}` });

    test("a preset, misspelt", () => {
      checkFix({ files: arch("  use preset=MeshRecomended\n"), code: "mesh_reference_unknown_import", written: "MeshRecomended", from: "MeshRecomended", to: "MeshRecommended" });
    });

    test("a rule, misspelt or written in camelCase", () => {
      checkFix({ files: arch("  disable :serviceTouchesOneEntity\n"), code: "mesh_architecture_unknown_rule", written: ":serviceTouchesOneEntity", from: ":serviceTouchesOneEntity", to: ":service-touches-one-entity" });
      checkFix({ files: arch("  disable :service-touches-one-entty\n"), code: "mesh_architecture_unknown_rule", written: ":service-touches-one-entty", from: ":service-touches-one-entty", to: ":service-touches-one-entity" });
    });

    test("a rule with no near name gets the end and no fix", () => {
      const d = build(arch("  severity :cross-aggregate level=:error\n")).diagnostics.find((x) => x.code === "mesh_architecture_unknown_rule")!;
      expect(d.end!.offset - d.position.offset).toBe(":cross-aggregate".length);
      expect(d.fixes).toBeUndefined();
    });
  });
});

describe("meshDiagnostic carries MX's end and fixes for project files", () => {
  const source = "entity :Todo\n  atributes\n";
  const fix = { title: "Rename to `attributes`", edits: [{ offset: 15, end: 24, newText: "attributes" }] };
  const base = { severity: "error", code: "mesh_tag_unknown", message: "m", line: 2, column: 2, offset: 15, end: { line: 2, column: 11, offset: 24 }, fixes: [fix] } as unknown as MxDiagnostic;

  test("in the file being built, as MX gives them", () => {
    const d = meshDiagnostic(base, "a.mesh.mx", undefined, source);
    expect(d.end).toEqual({ line: 2, column: 11, offset: 24 });
    expect(d.fixes).toEqual([fix]);
    expect(applyFix(source, d.fixes![0]!)).toBe("entity :Todo\n  attributes\n");
  });

  test("in another project file, with the offsets counted in that file's text", () => {
    const elsewhere = { ...base, offset: -1, file: "/p/other.mesh.mx", end: { line: 2, column: 11, offset: -1 }, fixes: undefined } as unknown as MxDiagnostic;
    const d = meshDiagnostic(elsewhere, "a.mesh.mx", () => ({ kind: "project", file: "other.mesh.mx", source }));
    expect(d.position).toEqual({ file: "other.mesh.mx", line: 2, column: 2, offset: 15 });
    expect(d.end).toEqual({ line: 2, column: 11, offset: 24 });
    expect(d.fixes).toBeUndefined();
  });

  test("a fix whose edits MX could not place in a file is dropped", () => {
    const unplaced = { ...base, fixes: [{ title: "t", edits: [{ offset: -1, end: -1, newText: "x" }] }] } as unknown as MxDiagnostic;
    expect(meshDiagnostic(unplaced, "a.mesh.mx", undefined, source).fixes).toBeUndefined();
  });

  test("a file the build has not read: no end and no fixes, as the diagnostic moves to 1:0", () => {
    const unread = { ...base, file: "/elsewhere/x.mx" } as unknown as MxDiagnostic;
    const d = meshDiagnostic(unread, "a.mesh.mx", () => ({ kind: "unread", name: "/elsewhere/x.mx" }));
    expect(d.end).toBeUndefined();
    expect(d.fixes).toBeUndefined();
  });
});
