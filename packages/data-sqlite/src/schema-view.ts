import { relative } from "node:path";
import { EmitError, conceptTypeImport, naming, type EmitInput } from "@meshfw/compiler";
import type { Attribute, AttributeType, Entity, ModelDocument, SourcePosition } from "@meshfw/model";
import { sqliteNameKey, sqliteNameProblem } from "./identifiers.ts";
import { DELIVERY_PROCESS_TABLE, coreTablesFor, type CoreColumnType, type CoreTable } from "@meshfw/runtime";

/**
 * What `schema.ts.jig` renders: the Drizzle SQLite table of every entity, the
 * `tables` map that `createSchema` and `mesh db push` take. Every string is final;
 * the template prints, loops and branches on these fields and computes nothing.
 * A project's own `schema.ts.jig` depends on this shape.
 */
export interface SchemaView {
  /** The column builders the tables use, sorted, for the `drizzle-orm/sqlite-core` import. */
  readonly builders: readonly string[];
  /**
   * One table per entity, sorted by entity name, module and file; then, when the project declares an event, core's
   * tables (`coreTablesFor`), with the multi-process table and columns when the configured bus declares `multi-process`.
   */
  readonly tables: readonly TableView[];
  /**
   * The concepts a column holds, one type-only import per concept file, sorted by specifier:
   * `import type { Money as $Money$concept } from "./domain/money.concept";`. Type-only, so loading `schema.ts` (drizzle-kit
   * does) loads neither zod nor the concept module. Empty when no column holds a concept.
   */
  readonly typeImports: readonly { readonly names: string; readonly fromLiteral: string }[];
}

/** `<key>: _meshSqlite(<nameLiteral>, { ...columns }),`, one entry of the `tables` map. */
export interface TableView {
  /** The entity's name as authored, e.g. `Post`; for one of core's tables, the table's name, e.g. `mesh_outbox`. */
  readonly entity: string;
  /** The entity's `tables` key as printed: its table name as stored, quoted when not an identifier, e.g. `posts` or `"late-result"`. */
  readonly key: string;
  /** The SQL table name (the entity's `table`) as a string literal, e.g. `"posts"`. */
  readonly nameLiteral: string;
  /** The columns: the entity's attributes in authored order, then one key column per relationship that has one. */
  readonly columns: readonly ColumnView[];
}

/** `<key>: <builder>(<nameLiteral>[, <options>])[.notNull()][.primaryKey([{ autoIncrement: true }])][.unique()],` */
export interface ColumnView {
  /** The property key as printed: the attribute name, JSON-quoted when it is not an identifier. */
  readonly key: string;
  /** The `drizzle-orm/sqlite-core` builder: `text`, `integer` or `real`. */
  readonly builder: string;
  /** The SQL column name as a string literal: the attribute name in the project's `columns` casing (`naming().column`), the name as written by default. */
  readonly nameLiteral: string;
  /** The builder's options object as printed, e.g. `{ mode: "boolean" }`, or `null` when it takes none. */
  readonly options: string | null;
  /** True when the column is not nullable; the template prints `.notNull()`. */
  readonly notNull: boolean;
  /** True for the entity's primary key; the template prints `.primaryKey()`. */
  readonly primaryKey: boolean;
  /**
   * True for an integer primary key whose values SQLite assigns with `AUTOINCREMENT`, never reusing one even after the
   * highest row is deleted; the template prints `.primaryKey({ autoIncrement: true })`. Only the outbox's `position`
   * has it: an entity's integer key is filled by the data layer (`integer-key-fill`).
   */
  readonly autoIncrement: boolean;
  /** True for an attribute declared `unique`; the template prints `.unique()`. */
  readonly unique: boolean;
  /**
   * The TypeScript type the column holds, for a concept member (`$Money$concept`, the local `conceptTypeImport` gives),
   * printed as `.$type<$Money$concept>()` so Drizzle infers the concept's type; `null` for every other column.
   */
  readonly typeArgument: string | null;
}

/**
 * How each attribute type is stored. The TypeScript type Drizzle infers for each
 * column equals the record type the `types` generator writes for the attribute
 * (`string`, `number`, `boolean`, `Date`, `unknown` for `json`, or the union of an enum's values); a
 * type-level test checks every entry. No defaults: the generated actions write
 * every default, generated id and timestamp themselves (ADR-0003).
 */
export const SQLITE_COLUMNS = Object.freeze({
  uuid: { builder: "text", options: null },
  string: { builder: "text", options: null },
  integer: { builder: "integer", options: null },
  float: { builder: "real", options: null },
  decimal: { builder: "real", options: null },
  boolean: { builder: "integer", options: '{ mode: "boolean" }' },
  enum: { builder: "text", options: "enum" },
  date: { builder: "integer", options: '{ mode: "timestamp_ms" }' },
  datetime: { builder: "integer", options: '{ mode: "timestamp_ms" }' },
  timestamp: { builder: "integer", options: '{ mode: "timestamp_ms" }' },
  json: { builder: "text", options: '{ mode: "json" }' },
} as const satisfies Record<AttributeType, { builder: string; options: string | null }>);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
// The compiler refuses `__proto__` as a name, so a quoted key always defines an own property.
const propertyKey = (name: string) => (IDENTIFIER.test(name) ? name : JSON.stringify(name));

function fail(code: string, message: string, position: SourcePosition, fix: string): never {
  throw new EmitError({ severity: "error", code, message, position, hint: fix });
}

/** A concept member is one JSON value (ADR-0092), stored as a `json` attribute is and typed with the concept's type. */
const CONCEPT_COLUMN = { builder: "text", options: '{ mode: "json" }' } as const;

function column(name: string, type: AttributeType, nullable: boolean, primaryKey: boolean, values: readonly string[], unique = false, sqlName = name): ColumnView {
  const { builder, options } = SQLITE_COLUMNS[type];
  return {
    key: propertyKey(name),
    builder,
    nameLiteral: JSON.stringify(sqlName),
    options: options === "enum" ? `{ enum: ${JSON.stringify(values)} }` : options,
    notNull: !nullable,
    primaryKey,
    autoIncrement: false,
    unique,
    typeArgument: null,
  };
}

/** The column of a concept member: `text(name, { mode: "json" }).$type<local>()`. */
function conceptColumn(attribute: Attribute, local: string): ColumnView {
  return { ...column(attribute.name, "json", attribute.nullable, false, [], false, naming().column(attribute.name)), ...CONCEPT_COLUMN, typeArgument: local };
}

// Core's column types must stay attribute types, so each maps through `SQLITE_COLUMNS` as an attribute would.
const coreTypeIsAttributeType: CoreColumnType extends AttributeType ? true : never = true;
void coreTypeIsAttributeType;

/**
 * One of core's tables (`CORE_TABLES` in `@meshfw/runtime`) as a table view: each column is stored as an attribute of
 * its type, and a `neverReuse` key is `AUTOINCREMENT`, so SQLite never hands out a position again.
 */
function coreTableView(core: CoreTable): TableView {
  return {
    entity: core.name, key: propertyKey(core.name), nameLiteral: JSON.stringify(core.name),
    columns: core.columns.map((spec) => ({ ...column(spec.name, spec.type, spec.nullable, spec.primaryKey, []), autoIncrement: spec.neverReuse })),
  };
}

function checkName(name: string, kind: "table" | "column", position: SourcePosition): void {
  const problem = sqliteNameProblem(name, kind);
  if (problem) fail("mesh_schema_identifier", problem, position, `Remove backticks and ASCII control characters from the ${kind} name`);
}

function tableView(entity: Entity, conceptLocalOf: (fqn: string) => string): TableView {
  checkName(entity.table, "table", entity.position);
  const columns: ColumnView[] = [];
  const owners = new Map<string, string>();
  const add = (name: string, position: SourcePosition, view: ColumnView) => {
    checkName(name, "column", position);
    const previous = owners.get(sqliteNameKey(name));
    if (previous !== undefined) {
      fail("mesh_schema_duplicate_column",
        `"${previous}" and "${name}" in entity ${entity.fqn} are the same SQLite column: SQLite compares column names without ASCII letter case`,
        position, "Rename one so the names differ by more than letter case");
    }
    owners.set(sqliteNameKey(name), name);
    columns.push(view);
  };
  for (const attribute of entity.attributes) {
    if (attribute.type === "concept") {
      add(naming().column(attribute.name), attribute.position, conceptColumn(attribute, conceptLocalOf(attribute.concept!)));
      continue;
    }
    add(naming().column(attribute.name), attribute.position, column(attribute.name, attribute.type, attribute.nullable, attribute.primaryKey,
      (attribute.values ?? []).map((atom) => atom.value), attribute.unique, naming().column(attribute.name)));
  }
  for (const relation of entity.relationships) {
    if (relation.keyColumn) add(naming().column(relation.keyColumn), relation.position, column(relation.keyColumn, relation.keyType ?? "string", relation.nullable, false, [], false, naming().column(relation.keyColumn)));
  }
  return { entity: entity.name, key: propertyKey(entity.table), nameLiteral: JSON.stringify(entity.table), columns };
}

/** The schema view of the whole model. Pure and synchronous; a model it cannot store is an `EmitError`. */
export function schemaView({ document, config }: EmitInput): SchemaView {
  // Each concept a column holds is imported into `schema.ts` by the compiler's one naming rule (`conceptTypeImport`).
  const imports = new Map<string, { local: string; specifier: string; name: string }>();
  const conceptLocalOf = (fqn: string): string => {
    const found = conceptTypeImport(document, fqn, "schema.ts");
    imports.set(fqn, { ...found, name: conceptName(document, fqn) });
    return found.local;
  };
  const sorted = [...document.entities].sort((a, b) =>
    compare(a.name, b.name) || compare(a.module, b.module) || compare(a.file, b.file));
  const tables: TableView[] = [];
  const tableOwners = new Map<string, Entity>();
  const describe = (entity: Entity) => `${entity.fqn} (${entity.file})`;
  for (const entity of sorted) {
    const view = tableView(entity, conceptLocalOf);
    const sameTable = tableOwners.get(sqliteNameKey(entity.table));
    if (sameTable) {
      fail("mesh_schema_duplicate_table",
        `Entities ${describe(sameTable)} and ${describe(entity)} both use the SQLite table "${entity.table}"`,
        entity.position, 'Set table="..." on one of the two entities');
    }
    tableOwners.set(sqliteNameKey(entity.table), entity);
    tables.push(view);
  }
  // Delivery from several processes adds a table and three columns, only when the configured bus declares it.
  const multiProcess = config.events?.bus?.manifest.capabilities.includes("multi-process") === true;
  for (const core of coreTablesFor(document, { multiProcess })) {
    const entity = tableOwners.get(sqliteNameKey(core.name));
    if (entity) {
      fail("mesh_schema_duplicate_table",
        core.name === DELIVERY_PROCESS_TABLE
          ? `Entity ${describe(entity)} uses the SQLite table "${entity.table}", which is Mesh's own once the project's bus declares multi-process: it holds the processes that deliver`
          : `Entity ${describe(entity)} uses the SQLite table "${entity.table}", which is Mesh's own once the project declares an event: it holds the outbox`,
        entity.position, 'Set table="..." on the entity to another name');
    }
    tables.push(coreTableView(core));
  }
  const builders = [...new Set(tables.flatMap((table) => table.columns.map((column) => column.builder)))].sort(compare);
  return { builders, tables, typeImports: typeImportsOf(imports) };
}

/** A concept's exported type name: its declared name (the compiler checked it is PascalCase). */
function conceptName(document: Pick<ModelDocument, "concepts">, fqn: string): string {
  return document.concepts!.find((concept) => concept.fqn === fqn)!.name;
}

/** One `import type { A as $A$concept, ... } from "<specifier>"` per concept file, sorted by specifier. */
function typeImportsOf(imports: ReadonlyMap<string, { local: string; specifier: string; name: string }>): { names: string; fromLiteral: string }[] {
  return [...imports.values()]
    .sort((a, b) => compare(a.specifier, b.specifier))
    .map(({ local, specifier, name }) => ({ names: `${name} as ${local}`, fromLiteral: JSON.stringify(specifier) }));
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `<output>/schema.ts`, project-relative with `/` separators. */
export function schemaPath({ config }: EmitInput): string {
  return `${relative(config.root, config.output).split("\\").join("/")}/schema.ts`;
}
