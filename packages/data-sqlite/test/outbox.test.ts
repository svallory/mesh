// The outbox on data-sqlite: the emitted tables (AUTOINCREMENT), the three operations, the conformance checks with
// gapless-positions, and what only a file database shows: a read beside another connection's open transaction.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelDocument } from "@meshfw/model";
import { buildModel, generateFiles, writeGeneratedFiles, type ResolvedConfig } from "@meshfw/compiler";
import { FrameworkError, type DataLayer, type OutboxPage, type TableHandle } from "@meshfw/runtime";
import { outboxConformance, outboxRow, retentionConformance } from "@meshfw/runtime/testing";
import build from "../src/build.ts";
import { capabilities, createSchema, sqlite } from "../src/index.ts";
import { openPolicies } from "./open-policy.ts";

const invoice = `import { InvoicePaid } from "./invoice-paid.mesh.mx"
entity :Invoice table="invoices"
  attributes
    uuid :id primary-key
    integer :n default=0
  actions
    create :open
      do
        publish=() => new InvoicePaid({ n: 1 })
`;
const paid = `event :InvoicePaid
  integer :n
`;

let dir: string;
let tables: Record<string, TableHandle>;
let schema: string;
beforeAll(async () => {
  dir = await mkdtemp(join(import.meta.dir, ".scratch-outbox-"));
  const config: ResolvedConfig = {
    root: dir, configFile: join(dir, "mesh.config.ts"), entityFiles: [], domainRoot: join(dir, "src/domain"), output: join(dir, ".mesh"),
    data: { kind: "data-adapter", name: "sqlite", build: "@meshfw/data-sqlite/build", capabilities: { adapter: "sqlite", capabilities: [] }, options: { file: ":memory:" } },
  };
  const built = buildModel({ root: dir, domainRoot: join(dir, "src/domain"), files: openPolicies([
    { file: "src/domain/invoice.mesh.mx", source: invoice }, { file: "src/domain/invoice-paid.mesh.mx", source: paid }]) });
  expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  await writeGeneratedFiles(await generateFiles({ config, document: built.document as ModelDocument }, build), config);
  schema = await Bun.file(join(dir, ".mesh/schema.ts")).text();
  ({ tables } = await import(join(dir, ".mesh/schema.ts")) as { tables: Record<string, TableHandle> });
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe("the emitted outbox tables", () => {
  test("a project that declares an event gets core's tables after its entities' tables", () => {
    expect(Object.keys(tables)).toEqual(["invoices", "mesh_outbox", "mesh_outbox_state", "mesh_handler_progress", "mesh_subscription_progress", "mesh_outbox_failures"]);
    expect(schema).toMatch(/position: integer\("position"\)\s*\.notNull\(\)\s*\.primaryKey\(\{ autoIncrement: true \}\)/);
    expect(schema).toMatch(/failure: integer\("failure"\)\s*\.notNull\(\)\s*\.primaryKey\(\{ autoIncrement: true \}\)/);
    expect(schema.match(/autoIncrement/g)).toHaveLength(2);
  });

  test("an entity whose table is mesh_outbox, in letter case or not, is mesh_schema_duplicate_table once an event is declared", async () => {
    for (const table of ["mesh_outbox", "MESH_OUTBOX_STATE"]) {
      const clash = `entity :Log table="${table}"\n  attributes\n    uuid :id primary-key\n`;
      const config = { root: dir, configFile: join(dir, "mesh.config.ts"), entityFiles: [], domainRoot: join(dir, "src/domain"), output: join(dir, ".clash"),
        data: { kind: "data-adapter", name: "sqlite", build: "@meshfw/data-sqlite/build", capabilities: { adapter: "sqlite", capabilities: [] }, options: { file: ":memory:" } } } as ResolvedConfig;
      const files = openPolicies([{ file: "src/domain/log.mesh.mx", source: clash }, { file: "src/domain/invoice-paid.mesh.mx", source: paid }]);
      const built = buildModel({ root: dir, domainRoot: join(dir, "src/domain"), files });
      expect(built.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
      const error = await generateFiles({ config, document: built.document as ModelDocument }, build).then(() => null, (thrown: unknown) => thrown);
      expect((error as { diagnostic?: { code: string; message: string } }).diagnostic).toMatchObject({ code: "mesh_schema_duplicate_table", message: expect.stringContaining("Mesh's own") });
      // Without an event the name is free.
      const alone = buildModel({ root: dir, domainRoot: join(dir, "src/domain"), files: [files[0]!] });
      await generateFiles({ config, document: alone.document as ModelDocument }, build);
    }
  });

  test("createSchema creates the outbox with AUTOINCREMENT, and pushing again changes nothing", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "mesh-outbox-schema-"));
    try {
      const file = join(scratch, "app.db");
      const layer = sqlite({ file });
      await createSchema(layer, tables);
      await createSchema(layer, tables);
      await layer.close();
      const probe = new Database(file);
      try {
        const sqlOf = (name: string) => (probe.query("SELECT sql FROM sqlite_master WHERE name = ?").get(name) as { sql: string }).sql;
        expect(sqlOf("mesh_outbox")).toMatch(/`position` integer PRIMARY KEY AUTOINCREMENT NOT NULL/);
        expect(sqlOf("mesh_outbox_state")).toMatch(/`deleted_through` integer NOT NULL/);
      } finally { probe.close(); }
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
});

for (const kind of ["memory", "file"] as const) {
  describe(`outbox conformance, ${kind} database`, () => {
    const dirs: string[] = [];
    afterAll(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
    const make = async () => {
      const scratch = kind === "file" ? mkdtempSync(join(tmpdir(), "mesh-outbox-")) : undefined;
      if (scratch) dirs.push(scratch);
      const layer = sqlite({ file: scratch ? join(scratch, "app.db") : ":memory:" });
      await createSchema(layer, tables);
      return layer;
    };
    // A second connection exists only over a file: a private memory database has no sibling.
    const sibling = kind === "file" ? { sibling: async (layer: { database?: string }) => sqlite({ file: layer.database! }) } : {};
    const checks = outboxConformance(make, capabilities, sibling);
    test(`the manifest declares gapless-positions, so its checks run beside the 10 every adapter passes${kind === "file" ? " and the one a second connection runs" : ""}`, () => {
      expect(Object.keys(checks).filter((name) => name.startsWith("gapless-positions"))).toHaveLength(2);
      expect(Object.keys(checks)).toHaveLength(kind === "file" ? 13 : 12);
      expect(Object.keys(checks).some((name) => name.includes("two more connections"))).toBe(kind === "file");
      // never reusing a position is the spec's rule for every adapter, not part of gapless-positions
      const without = Object.keys(outboxConformance(make, { ...capabilities, capabilities: capabilities.capabilities.filter((c) => c !== "gapless-positions") }));
      expect(without).toHaveLength(10);
      expect(without).toContain("a delete that empties the outbox never lets a position be reused");
    });
    for (const [name, check] of Object.entries(checks)) test(name, check, 30_000);
    for (const [name, check] of Object.entries(retentionConformance(make))) test(`retention: ${name}`, check, 30_000);
  });
}

describe("outbox conformance refuses a layer whose pages break the invariants", () => {
  // data-sqlite keeps the page invariants, so these wrap it with a readOutbox that breaks one each and show the suite
  // fails: a check turned around would otherwise pass until a server adapter breaks the rule.
  const check = "with no transaction open, settled is highest, after appends, a rollback and a delete";
  const broken = (bend: (page: OutboxPage) => OutboxPage) => async (): Promise<DataLayer> => {
    const layer: DataLayer = sqlite({ file: ":memory:" });
    await createSchema(layer, tables);
    return {
      database: layer.database,
      transaction: (body, given) => layer.transaction(body, given),
      refuseIfFailed: () => layer.refuseIfFailed(),
      close: () => layer.close(),
      readOutbox: async (after, limit) => bend(await layer.readOutbox!(after, limit)),
    };
  };
  const run = (bend: (page: OutboxPage) => OutboxPage) => outboxConformance(broken(bend), capabilities)[check]!();

  test("a page whose settled is above highest", async () => {
    await expect(run((page) => ({ ...page, settled: page.highest + 1 }))).rejects.toThrow(/^Outbox conformance: .*deletedThrough <= settled <= highest must hold/);
  });
  test("a page with a row above settled", async () => {
    await expect(run((page) => page.rows.length === 0 ? page : { ...page, settled: page.rows.at(-1)!.position - 1 }))
      .rejects.toThrow(/^Outbox conformance: .*row 2 is out of order, at or below after, or above settled/);
  });
  test("a page whose settled is below deletedThrough", async () => {
    await expect(run((page) => page.deletedThrough === 0 ? page : { ...page, settled: page.deletedThrough - 1, rows: [] }))
      .rejects.toThrow(/^Outbox conformance: .*deletedThrough 1, settled 0, .*deletedThrough <= settled <= highest must hold/);
  });
  test("the same check passes on data-sqlite itself", async () => {
    await run((page) => page);
  });
});

describe("data-sqlite's outbox", () => {
  let scratch: string;
  beforeAll(() => { scratch = mkdtempSync(join(tmpdir(), "mesh-outbox-file-")); });
  afterAll(() => { rmSync(scratch, { recursive: true, force: true }); });

  test("a read while another connection's transaction is open sees none of its rows", async () => {
    const file = join(scratch, "beside.db");
    const reader = sqlite({ file });
    const writer = sqlite({ file });
    try {
      await createSchema(reader, tables);
      await writer.transaction(async (tx) => { await tx.appendEvent!(outboxRow(1)); });
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let appended!: () => void;
      const inside = new Promise<void>((resolve) => { appended = resolve; });
      const open = writer.transaction(async (tx) => {
        await tx.appendEvent!(outboxRow(2));
        await tx.appendEvent!(outboxRow(3));
        appended();
        await held;
      });
      await inside;
      const during = await reader.readOutbox(0, 10);
      expect(during.rows.map((row) => row.position)).toEqual([1]);
      expect(during.highest).toBe(1);
      release();
      await open;
      const after = await reader.readOutbox(0, 10);
      expect(after.rows.map((row) => row.position)).toEqual([1, 2, 3]);
      expect(after.highest).toBe(3);
    } finally { await reader.close(); await writer.close(); }
  });

  test("a read on the same layer queues behind the running transaction and sees what it committed", async () => {
    const layer = sqlite({ file: ":memory:" });
    try {
      await createSchema(layer, tables);
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let appended!: () => void;
      const inside = new Promise<void>((resolve) => { appended = resolve; });
      const open = layer.transaction(async (tx) => { await tx.appendEvent!(outboxRow(1)); appended(); await held; });
      await inside;
      let read = false;
      const reading = layer.readOutbox(0, 10).then((page) => { read = true; return page; });
      await Bun.sleep(20);
      expect(read).toBe(false);
      release();
      await open;
      expect((await reading).rows).toHaveLength(1);
    } finally { await layer.close(); }
  });

  test("core's tables are not reachable through data operations", async () => {
    const layer = sqlite({ file: ":memory:" });
    try {
      await createSchema(layer, tables);
      for (const name of ["mesh_outbox", "mesh_outbox_state", "mesh_handler_progress", "mesh_subscription_progress", "mesh_outbox_failures"]) {
        await expect(layer.transaction((tx) => tx.select(tables[name]!))).rejects.toThrow(`The table ${name} is Mesh's own`);
        await expect(layer.transaction((tx) => tx.insert(tables[name]!, { id: 1, deleted_through: 9 }))).rejects.toBeInstanceOf(FrameworkError);
      }
    } finally { await layer.close(); }
  });

  test("a database pushed before mesh_outbox_failures existed names that table when a failure operation runs", async () => {
    const layer = sqlite({ file: ":memory:" });
    try {
      const { mesh_outbox_failures: _failures, ...older } = tables;
      await createSchema(layer, older);
      const refused = await layer.transaction((tx) => tx.readFailures!("h", null, 10)).then(() => undefined, (error: unknown) => error);
      expect(refused).toBeInstanceOf(FrameworkError);
      expect((refused as Error).message).toContain("mesh_outbox_failures");
      expect((refused as Error).message).toContain("mesh db push");
    } finally { await layer.close(); }
  });

  test("a database without the outbox tables says how to create them", async () => {
    const layer = sqlite({ file: ":memory:" });
    try {
      await createSchema(layer, { invoices: tables.invoices! });
      await expect(layer.readOutbox(0, 10)).rejects.toThrow("mesh db push");
      await expect(layer.transaction((tx) => tx.appendEvent!(outboxRow(1)))).rejects.toThrow("mesh db push");
      // The same rewrite on the outbox delete and on core's delivery operations, each naming its own tables.
      const refusal = (work: Promise<unknown>) => work.then(() => undefined, (error: unknown) => error as Error);
      const deleted = await refusal(layer.transaction((tx) => tx.deleteOutboxThrough!(0)));
      expect(deleted).toBeInstanceOf(FrameworkError);
      expect(deleted!.message).toStartWith("The outbox table mesh_outbox does not exist in this database: prepare the schema with `mesh db push`");
      const state = await refusal(layer.transaction((tx) => tx.readDeliveryState!()));
      expect(state).toBeInstanceOf(FrameworkError);
      expect(state!.message).toStartWith("The deliverer's tables (mesh_outbox_state with the claim, mesh_handler_progress, mesh_subscription_progress, mesh_outbox_failures) do not exist in this database: prepare the schema with `mesh db push`");
    } finally { await layer.close(); }
  });

  test.each([["not a Date", "2026-01-01"], ["an invalid Date", new Date("nope")]])("an outbox row whose occurredAt is %s is refused", async (_, occurredAt) => {
    const layer = sqlite({ file: ":memory:" });
    try {
      await createSchema(layer, tables);
      await expect(layer.transaction((tx) => tx.appendEvent!({ ...outboxRow(1), occurredAt: occurredAt as Date })))
        .rejects.toThrow(new FrameworkError("mesh_outbox_invalid_row", "An outbox row's occurredAt must be a valid Date"));
      expect((await layer.readOutbox(0, 10)).rows).toEqual([]);
    } finally { await layer.close(); }
  });

  test.each([[-1, 10], [1.5, 10], [0, 0], [0, -2], [Number.NaN, 1]])("readOutbox(%p, %p) is refused", async (after, limit) => {
    const layer = sqlite({ file: ":memory:" });
    try {
      await createSchema(layer, tables);
      await expect(layer.readOutbox(after, limit)).rejects.toBeInstanceOf(FrameworkError);
    } finally { await layer.close(); }
  });

  test("operations kept past their transaction refuse to append", async () => {
    const layer = sqlite({ file: ":memory:" });
    try {
      await createSchema(layer, tables);
      const kept = await layer.transaction(async (tx) => tx);
      await expect(kept.appendEvent!(outboxRow(1))).rejects.toThrow("no longer active");
      await expect(kept.deleteOutboxThrough!(0)).rejects.toThrow("no longer active");
    } finally { await layer.close(); }
  });
});
