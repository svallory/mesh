// D66 (bead mesh-rklh): a plain function's `self` holds the stored columns and only the relationships and computed fields
// the function reads as `&name` (its `needs`), so `mesh check` reports a read of anything else at the `.mesh.mx` line.
// The fixture (`fixtures/narrowed-self/domain/tasks/`) reads, as `self.x`, a member that is not loaded in a computed body,
// a check, a `set` value, a `run` step (through a related record it loads), a write policy and a computed body that
// reaches through a loaded has-many, and reads a stored column
// as `self.title` in a create's check, which is fine. The second test rewrites each bad read as `&x`, which loads it.
import { afterAll, describe, expect, test } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mesh, project, removeProjects } from "./project.ts";

const fixture = join(import.meta.dir, "fixtures/narrowed-self/domain");

/** A built project whose tsconfig.json is the one `mesh build` writes. */
async function built(): Promise<string> {
  const root = await project({ prefix: "mesh-narrowed-", name: "narrowed", domain: fixture });
  await rm(join(root, "tsconfig.json"));
  expect((await mesh(root, "build")).code).toBe(0);
  return root;
}

const RECORD = "'{ readonly id: string; readonly title: string; readonly size: number; readonly listId: string; }'";

afterAll(removeProjects);

describe("a plain function's self", () => {
  test("a read of a member the function does not load is reported at its .mesh.mx line and column", async () => {
    const root = await built();
    const result = await mesh(root, "check");
    expect(result.code).toBe(1);
    const reported = result.stderr.trimEnd().split("\n").map((line) => line.replace(/ \(in [^)]+\)$/, ""));
    expect(reported).toEqual([
      // computed :firstList of List, `&tasks` then `.list` on a task: the tasks are loaded, their relationships are not.
      `domain/tasks/list.mesh.mx:13:24 error mesh_cli_typecheck TS2339: Property 'list' does not exist on type ${RECORD}.`,
      // computed :label, `self.list`: a computed body loads only what it reads as `&name`.
      `domain/tasks/task.mesh.mx:12:25 error mesh_cli_typecheck TS2339: Property 'list' does not exist on type ${RECORD}.`,
      // check :loud, `self.shout`: a computed field the check does not read as `&shout`.
      `domain/tasks/task.mesh.mx:32:30 error mesh_cli_typecheck TS2339: Property 'shout' does not exist on type ${RECORD}.`,
      // set &size, `self.list`.
      `domain/tasks/task.mesh.mx:38:31 error mesh_cli_typecheck TS2339: Property 'list' does not exist on type ${RECORD}.`,
      // run, `&list` then `.taskCount` through a variable: the list is loaded, its computed field is not.
      "domain/tasks/task.mesh.mx:43:23 error mesh_cli_typecheck TS2339: Property 'taskCount' does not exist on type '{ readonly id: string; readonly name: string; }'.",
      // policy :labelled, `self.label`.
      `domain/tasks/task.mesh.mx:50:28 error mesh_cli_typecheck TS2339: Property 'label' does not exist on type ${RECORD}.`,
      "6 errors, 0 warnings",
    ]);
  }, 120_000);

  test("the same reads written as &name load what they read and type-check", async () => {
    const root = await built();
    const entity = join(root, "domain/tasks/task.mesh.mx");
    const source = await readFile(entity, "utf8");
    const fixed = source
      .replaceAll("const list = self.list", "const list = &list")
      .replace("const shout = self.shout", "const shout = &shout")
      .replace("const label = self.label", "const label = &label")
      .replace("const list = &list\n          return list.taskCount", "const count = &list.taskCount\n          return count");
    expect(fixed).not.toContain("self.list");
    expect(fixed).toContain("const count = &list.taskCount");
    await writeFile(entity, fixed);
    const list = join(root, "domain/tasks/list.mesh.mx");
    await writeFile(list, (await readFile(list, "utf8")).replace("tasks[0]?.list.name", "tasks[0]?.title"));
    expect((await mesh(root, "build")).code).toBe(0);
    expect(await mesh(root, "check")).toEqual({ code: 0, stdout: "", stderr: "0 errors, 0 warnings\n" });
  }, 120_000);
});
