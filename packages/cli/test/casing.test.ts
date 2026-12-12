// End to end: the `casing` key of mesh.config.ts (rulings D79, D80; bead mesh-5zyz), through the real `mesh build` on the
// SQLite adapter. The fixture (`fixtures/casing/domain/teamTools`) is a TeamMember with notes, where a note belongs to
// its author and, optionally, to a reviewer, and a rename takes a `lock`. The project sets kebab-case files and
// folders, snake_case columns, key members and lock inputs, and PascalCase functions. The test checks the names on disk
// and in the schema, type-checks the tree and a caller under the strictest flags, and runs it on SQLite: the columns
// are snake_case in the database while the records keep the members' names.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { mesh, project, removeProjects, repo } from "./project.ts";

const fixture = join(import.meta.dir, "fixtures/casing/domain");

const CONFIG = `const adapter: string = "@meshfw/data-sqlite";
const { sqlite } = (await import(adapter)) as { sqlite(options: { file: string }): { readonly name: string } };
export default {
  domain: "domain", output: ".mesh", data: sqlite({ file: ":memory:" }),
  casing: { files: "kebab-case", folders: "kebab-case", columns: "snake_case", functions: "PascalCase", foreignKeys: "snake_case", lockInputs: "snake_case" },
};
`;

/** A caller of the generated code: the kebab-case module specifier, the PascalCase load function, the snake_case inputs. */
const CHECK = `import { Note, TeamMember, LoadTeamMemberFields, type TeamMemberWith } from "#mesh/domain/team-tools";
export async function check(): Promise<string> {
  const member = await TeamMember.join({ displayName: "Ada" });
  const note = await Note.write({ bodyText: "hi", teamMember: member.id, reviewer: null });
  const key: string = note.team_member_id;
  const renamed = await TeamMember.rename({ id: member.id, displayName: "Ada L.", expected_version: 0 });
  const loaded: TeamMemberWith<"notes">[] = await LoadTeamMemberFields(null as never, [renamed], ["notes"]);
  return key + loaded.length;
}
`;

let root: string;
let build: { code: number; stdout: string; stderr: string };
beforeAll(async () => {
  root = await project({ prefix: "mesh-casing-", name: "casing", domain: fixture, config: CONFIG, files: { "check.ts": CHECK } });
  build = await mesh(root, "build");
}, 60_000);
afterAll(removeProjects);

describe("a project with a casing", () => {
  test("mesh build writes kebab-case files in kebab-case folders", async () => {
    expect(build).toEqual({ code: 0, stdout: "", stderr: "0 errors, 0 warnings\n" });
    expect((await readdir(join(root, ".mesh/domain/team-tools"))).sort()).toEqual([
      "index.ts",
      "note.actions.ts", "note.expressions.ts", "note.types.ts", "note.validators.ts",
      "team-member.actions.ts", "team-member.expressions.ts", "team-member.types.ts", "team-member.validators.ts",
    ]);
  });

  test("the schema stores snake_case columns under the members' own keys", async () => {
    const schema = await readFile(join(root, ".mesh/schema.ts"), "utf8");
    expect(schema).toContain('displayName: text("display_name").notNull()');
    expect(schema).toContain('bodyText: text("body_text").notNull()');
    // The key member is snake_case itself (`foreignKeys`), so its column is the same.
    expect(schema).toContain('team_member_id: text("team_member_id").notNull()');
    expect(schema).toContain('reviewer_id: text("reviewer_id")');
    expect(schema).toContain('_meshSqlite("team_member"');
  });

  test("tsc type-checks the generated tree and a caller under the strictest flags", async () => {
    const files = (await readdir(join(root, ".mesh"), { recursive: true })).filter((name) => name.endsWith(".ts")).map((name) => join(".mesh", name));
    const child = Bun.spawnSync([
      join(repo, "node_modules/.bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--noUncheckedIndexedAccess",
      "--module", "esnext", "--moduleResolution", "bundler", "--target", "es2022", "--skipLibCheck", "--noUnusedLocals", "--noUnusedParameters",
      "--exactOptionalPropertyTypes", "--verbatimModuleSyntax", "--isolatedModules", "--allowImportingTsExtensions", "--types", "bun",
      "mesh.config.ts", "check.ts", ...files,
    ], { cwd: root });
    expect(child.stdout.toString() + child.stderr.toString()).toBe("");
    expect(child.exitCode).toBe(0);
  }, 60_000);

  test("on SQLite the actions write and read through the snake_case columns", async () => {
    const app = await import(join(root, ".mesh/index.ts"));
    const { TeamMember, Note } = await import(join(root, ".mesh/domain/team-tools/index.ts"));
    const { sqlite, createSchema } = await import(Bun.resolveSync("@meshfw/data-sqlite", root));
    const layer = sqlite({ file: ":memory:" });
    await createSchema(layer, app.tables);
    try {
      await app.bind(layer).run(async () => {
        const member = await TeamMember.join({ displayName: "Ada" });
        expect(member).toMatchObject({ displayName: "Ada", version: 0 });
        const note = await Note.write({ bodyText: "first", teamMember: member.id, reviewer: null });
        expect(note).toMatchObject({ bodyText: "first", team_member_id: member.id, reviewer_id: null });
        // The lock input is `expected_version`; a stale one is refused with the issue under that name.
        await expect(TeamMember.rename({ id: member.id, displayName: "Stale", expected_version: 7 })).rejects.toMatchObject({
          issues: [expect.objectContaining({ code: "expected_version", path: ["expected_version"] })],
        });
        expect(await TeamMember.rename({ id: member.id, displayName: "Ada L.", expected_version: 0 })).toMatchObject({ displayName: "Ada L.", version: 1 });
        const [read] = await TeamMember.read({ filter: { displayName: { eq: "Ada L." } }, load: ["notes"] });
        expect(read.notes).toEqual([note]);
        // The database itself holds snake_case columns.
        const columns = await app.query`select name from pragma_table_info('note') order by cid`;
        expect(columns.map((row: { name: string }) => row.name)).toEqual(["id", "body_text", "team_member_id", "reviewer_id"]);
        const members = await app.query`select display_name, version from team_member`;
        expect(members).toEqual([{ display_name: "Ada L.", version: 1 }]);
      });
    } finally {
      await layer.close?.();
    }
  }, 30_000);
});
