import { and, asc, desc, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type Column, type SQL, type Table } from "drizzle-orm";
import { FrameworkError, type Comparison, type Filter, type Query, type Scalar } from "@meshfw/runtime";
import { conditionSql, orderSql, type ConditionSqlOptions, type SqlDialect } from "./condition.ts";

/** A read translated for Drizzle: conditions and order as SQL, paging as numbers. */
export interface DrizzleSelect {
  readonly where?: SQL;
  readonly orderBy: readonly SQL[];
  readonly limit?: number;
  readonly offset?: number;
}

const OPERATORS = ["eq", "ne", "lt", "lte", "gt", "gte", "in", "nil"] as const;
const ALWAYS = sql`1 = 1`;
const NEVER = sql`1 = 0`;

/** The column an attribute name stands for; an unknown name is an error, never a no-op. */
export function columnOf(table: Table, name: string): Column {
  const columns = getTableColumns(table);
  if (!Object.hasOwn(columns, name)) throw new FrameworkError("mesh_query_invalid", `Unknown column "${name}"; use an attribute in the emitted table`);
  return columns[name]!;
}

function scalar(value: unknown, where: string): Exclude<Scalar, null> | null {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  throw new FrameworkError("mesh_query_invalid", `${where} must be a string, finite number, boolean, valid Date or null, not ${value === undefined ? "undefined" : String(value)}`);
}

/**
 * A column as a range comparison or a sort reads it: a text column through the dialect's `collate`, so strings compare
 * and order by code point on every database (SQLite's BINARY already does, and its dialect has no `collate`).
 */
function ordered(column: Column, dialect: SqlDialect | undefined): Column | SQL {
  return dialect?.collate && column.dataType === "string" ? dialect.collate(sql`${column}`, "string") : column;
}

/** One sort key: `<column> asc|desc`, then the dialect's `nulls`, so nulls sort as the smallest value everywhere. */
function sortKey(column: Column, descending: boolean, dialect: SqlDialect | undefined): SQL {
  const key = ordered(column, dialect);
  const nulls = dialect?.nulls(descending);
  const direction = descending ? desc(key) : asc(key);
  return nulls ? sql`${direction} ${nulls}` : direction;
}

function comparison(column: Column, name: string, spec: unknown, dialect: SqlDialect | undefined): SQL {
  if (typeof spec !== "object" || spec === null || Array.isArray(spec) || spec instanceof Date) {
    throw new FrameworkError("mesh_query_invalid", `Filter on "${name}" must be an object such as { eq: value }, not a bare value`);
  }
  const given = Object.keys(spec);
  if (given.length === 0) throw new FrameworkError("mesh_query_invalid", `Filter on "${name}" has no operator; use one of ${OPERATORS.join(", ")}`);
  const parts: SQL[] = [];
  const op = spec as Record<string, unknown>;
  for (const key of given) {
    if (!(OPERATORS as readonly string[]).includes(key)) {
      throw new FrameworkError("mesh_query_invalid", `Unknown filter operator "${key}" on "${name}"; use one of ${OPERATORS.join(", ")}`);
    }
    const value = op[key];
    const at = `Filter ${name}.${key}`;
    if (key === "nil") {
      if (typeof value !== "boolean") throw new FrameworkError("mesh_query_invalid", `${at} must be true or false`);
      parts.push(value ? isNull(column) : isNotNull(column));
    } else if (key === "in") {
      if (!Array.isArray(value)) throw new FrameworkError("mesh_query_invalid", `${at} must be a list`);
      const items = value.map((item) => scalar(item, `${at} item`));
      if (items.includes(null)) throw new FrameworkError("mesh_query_invalid", `${at} must not contain null; combine it with nil: true under or`);
      parts.push(items.length === 0 ? NEVER : inArray(column, items as Exclude<Scalar, null>[]));
    } else {
      const operand = scalar(value, at);
      if (operand === null) {
        if (key === "eq") parts.push(isNull(column));
        else if (key === "ne") parts.push(isNotNull(column));
        else throw new FrameworkError("mesh_query_invalid", `${at} cannot compare with null; use nil`);
      } else {
        if (key === "eq" || key === "ne") parts.push((key === "eq" ? eq : ne)(column, operand));
        else {
          // A range comparison of text follows the dialect's collation; the operand is bound through the column's
          // encoding either way. Equality needs none: a deterministic collation compares equal bytes as equal.
          const build = { lt, lte, gt, gte }[key as "lt"];
          const left = ordered(column, dialect);
          parts.push(left === column ? build(column, operand) : build(left as SQL, sql.param(operand, column)));
        }
      }
    }
  }
  return parts.length === 1 ? parts[0]! : and(...parts)!;
}

function filterSql(table: Table, filter: unknown, depth: number, dialect: SqlDialect | undefined): SQL {
  if (typeof filter !== "object" || filter === null || Array.isArray(filter)) {
    throw new FrameworkError("mesh_query_invalid", "A filter must be an object such as { title: { eq: 'x' } }");
  }
  if (depth > 64) throw new FrameworkError("mesh_query_invalid", "Filter is nested more than 64 levels deep");
  const parts: SQL[] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (key === "and" || key === "or") {
      if (!Array.isArray(value)) throw new FrameworkError("mesh_query_invalid", `Filter "${key}" must be a list of filters`);
      const inner = value.map((item) => filterSql(table, item, depth + 1, dialect));
      parts.push(inner.length === 0 ? (key === "and" ? ALWAYS : NEVER) : (key === "and" ? and : or)(...inner)!);
    } else {
      // The column must exist even when its comparison is `undefined`, which leaves it out (`Filter`).
      const column = columnOf(table, key);
      if (value !== undefined) parts.push(comparison(column, key, value, dialect));
    }
  }
  return parts.length === 0 ? ALWAYS : parts.length === 1 ? parts[0]! : and(...parts)!;
}

/**
 * Translate a plain-data filter. `undefined` and `{}` mean no condition (undefined result). With a `dialect`, a range
 * comparison of a text column goes through its `collate`.
 */
export function filterCondition(table: Table, filter: Filter | undefined, dialect?: SqlDialect): SQL | undefined {
  if (filter === undefined) return undefined;
  const condition = filterSql(table, filter, 0, dialect);
  return condition === ALWAYS ? undefined : condition;
}

function wholeNumber(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new FrameworkError("mesh_query_invalid", `${name} must be a non-negative integer, not ${String(value)}`);
  }
  return value;
}

/**
 * Translate a query: filter, sort or order (primary key last, so ties are stable) and paging. `where` and `order` need
 * `conditions` (the dialect and table resolver); without them a query that carries either is refused, never ignored.
 * With `conditions`, every sort key and range comparison follows its dialect's `nulls` and `collate`, as `order` does.
 */
export function selectOptions(table: Table, query: Query | undefined, conditions?: ConditionSqlOptions): DrizzleSelect {
  if (query !== undefined && (typeof query !== "object" || query === null)) throw new FrameworkError("mesh_query_invalid", "A query must be an object { filter, sort, limit, offset }");
  const columns = getTableColumns(table);
  const orderBy: SQL[] = [];
  const sorted = new Set<string>();
  const sort = query?.sort;
  const order = query?.order;
  if (sort !== undefined && order !== undefined) throw new FrameworkError("mesh_query_invalid", "A query takes sort or order, not both: order is the generated form of a read's sort");
  if ((order !== undefined || query?.where !== undefined) && conditions === undefined) {
    throw new FrameworkError("mesh_adapter_capability", "This data layer runs no condition: a query with where or order needs the conditions capability");
  }
  if (sort !== undefined && (!Array.isArray(sort) || sort.some((field) => typeof field !== "string"))) {
    throw new FrameworkError("mesh_query_invalid", 'sort must be a list of attribute names, "-name" for descending');
  }
  for (const field of sort ?? []) {
    const descending = field.startsWith("-");
    const name = descending ? field.slice(1) : field;
    if (name === "") throw new FrameworkError("mesh_query_invalid", 'A sort field needs a name: "title" or "-title"');
    const column = columnOf(table, name);
    sorted.add(name);
    orderBy.push(sortKey(column, descending, conditions?.dialect));
  }
  if (order !== undefined) {
    orderBy.push(...orderSql(table, order, conditions!));
    for (const key of order) if (key.by.kind === "column" && key.by.depth === 0) sorted.add(key.by.name);
  }
  for (const [name, column] of Object.entries(columns)) {
    if (column.primary && !sorted.has(name)) orderBy.push(sortKey(column, false, conditions?.dialect));
  }
  return {
    where: whereOf(table, query?.filter, query?.where, conditions),
    orderBy,
    limit: wholeNumber(query?.limit, "limit"),
    offset: wholeNumber(query?.offset, "offset"),
  };
}

/** The filter and the condition ANDed, or undefined when there is neither. */
export function whereOf(table: Table, filter: Filter | undefined, where: Query["where"], conditions: ConditionSqlOptions | undefined): SQL | undefined {
  const byFilter = filterCondition(table, filter, conditions?.dialect);
  if (where === undefined) return byFilter;
  if (conditions === undefined) throw new FrameworkError("mesh_adapter_capability", "This data layer runs no condition: a where needs the conditions capability");
  const byCondition = conditionSql(table, where, conditions);
  return byFilter === undefined ? byCondition : and(byFilter, byCondition);
}
