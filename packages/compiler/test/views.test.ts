import { describe, expect, test } from "bun:test";
import type { Entity, ModelDocument } from "@meshfw/model";
import { buildModel } from "../src/front-end/build.ts";
import type { ResolvedConfig } from "../src/config.ts";
import type { EmitInput } from "../src/typescript/emit.ts";
import { EmitError } from "../src/typescript/emit-error.ts";
import { typesView, validatorsView, type TypesView, type ValidatorsView } from "../src/index.ts";
import { project } from "./v4.ts";

/**
 * The views are the whole decision layer of the types and validators generators;
 * the templates only print them. Every `@if` and `@each` in
 * `templates/types.ts.jig` and `templates/validators.ts.jig` names the test here
 * that covers both of its sides (see the Jig port report).
 */

function documentOf(): ModelDocument {
  const built = buildModel(project());
  expect(built.diagnostics).toEqual([]);
  return built.document!;
}
/**
 * The project plus a Note: an entity with no actions, which only one that no relationship reaches may be (a
 * relationship's target needs a read, `mesh_action_on_load`). It refers to a Todo, as a List does.
 */
function documentWithNote(): ModelDocument {
  const { root, files } = project();
  const note = 'import { Todo } from "./todo.mesh.mx"\nentity :Note\n  attributes\n    uuid :id primary-key\n    decimal :amount\n  relationships\n    belongs-to :owner entity=Todo nullable\n';
  const built = buildModel({ root, files: [...files, { file: "todo/note.mesh.mx", source: note }] });
  expect(built.diagnostics).toEqual([]);
  return built.document!;
}
const config: ResolvedConfig = {
  root: "/project",
  configFile: "/project/mesh.config.ts",
  entityFiles: [],
  domainRoot: "/project",
  data: { kind: "data-adapter", name: "sqlite", build: "@meshfw/data-sqlite/build", capabilities: { adapter: "sqlite", capabilities: [] }, options: { file: ":memory:" } },
  output: "/project/generated",
};
const inputOf = (document: ModelDocument): EmitInput => ({ document, config });
const entityOf = (document: ModelDocument, name: string): Entity =>
  document.entities.find((entity) => entity.name === name)!;
const types = (document: ModelDocument, name: string): TypesView => typesView(inputOf(document), entityOf(document, name));
const validators = (document: ModelDocument, name: string): ValidatorsView =>
  validatorsView(inputOf(document), entityOf(document, name));

describe("views are plain data", () => {
  test("synchronous, JSON round-trips unchanged, and equal on a second call", () => {
    const document = documentOf();
    for (const entity of document.entities) {
      for (const view of [typesView(inputOf(document), entity), validatorsView(inputOf(document), entity)]) {
        expect(view).not.toBeInstanceOf(Promise);
        expect(JSON.parse(JSON.stringify(view))).toEqual(view);
      }
      expect(typesView(inputOf(document), entity)).toEqual(typesView(inputOf(document), entity));
    }
  });

  test("the model is not mutated", () => {
    const document = documentOf();
    const before = structuredClone(document);
    for (const entity of document.entities) {
      typesView(inputOf(document), entity);
      validatorsView(inputOf(document), entity);
    }
    expect(document).toEqual(before);
  });
});

describe("typesView", () => {
  test("an entity with no actions and one reference: its import, no inputs, the record's members in order", () => {
    expect(types(documentWithNote(), "Note")).toEqual({
      entityFile: "todo/note.mesh.mx",
      imports: [{ name: "$todo$Todo$Record", names: "Todo as $todo$Todo$Record, TodoLoaded as $todo$Todo$Loaded", fromLiteral: '"./todo.types"' }],
      record: {
        name: "Note",
        members: [
          { name: "id", optional: false, key: "id", type: "string" },
          { name: "amount", optional: false, key: "amount", type: "number" },
          { name: "ownerId", optional: false, key: "ownerId", type: "string | null" },
        ],
      },
      inputs: [],
      query: null,
      loadable: {
        name: "NoteLoadable",
        withName: "NoteWith",
        tx: null,
        namesName: "NoteLoadNames",
        argName: "NoteLoadArg",
        members: [{ name: "owner", optional: false, key: "owner", type: "$todo$Todo$Record | null" }],
        // What a function of the entity file sees as `self`: every relationship and computed field, related records loaded alike.
        loadedName: "NoteLoaded",
        loadedMembers: [{ name: "owner", optional: false, key: "owner", type: "$todo$Todo$Loaded | null" }],
      },
      // The loaded types name `Pick` as `$Pick`, from `$globals.ts`: no entity name can hide it.
      globals: { typeOnly: true, keyword: "import type", names: "$Pick", fromLiteral: '"../../$globals"', libraryTypes: [], libraryValues: [] },
    });
  });

  test("imports: each referenced entity in another file once, with a relative quoted specifier", () => {
    const document = documentOf();
    // Under its FQN-derived locals: the import wrote no alias.
    expect(types(document, "Todo").imports).toEqual([{ name: "$todo$List$Record", names: "List as $todo$List$Record, ListLoaded as $todo$List$Loaded", fromLiteral: '"./list.types"' }]);
    entityOf(document, "List").module = "lists";
    entityOf(document, "Todo").module = "todos";
    expect(types(document, "Todo").imports).toEqual([{ name: "$lists$List$Record", names: "List as $lists$List$Record, ListLoaded as $lists$List$Loaded", fromLiteral: '"../lists/list.types"' }]);
  });

  test("record: attributes then relationship key columns; nullable and enum types are printed in full", () => {
    const document = documentOf();
    const record = types(document, "Todo").record;
    expect(record.name).toBe("Todo");
    expect(record.members.map((m) => `${m.key}: ${m.type}`)).toEqual([
      "id: string",
      "title: string",
      "done: boolean",
      'status: "draft" | "sent"',
      "views: number",
      "rating: number | null",
      "amount: number",
      "dueOn: $Date | null",
      "paidAt: $Date | null",
      "insertedAt: $Date",
      "updatedAt: $Date",
      "metadata: unknown",
      "listId: string",
    ]);
    entityOf(document, "Todo").relationships.find((r) => r.name === "list")!.nullable = true;
    expect(types(document, "Todo").record.members.at(-1)).toEqual({ name: "listId", optional: false, key: "listId", type: "string | null" });
  });

  test("inputs: one per action, explicit then auto; an input with members is not empty", () => {
    const view = types(documentOf(), "Todo");
    expect(view.inputs.map((input) => [input.name, input.empty])).toEqual([
      ["CreateTodoInput", false],
      ["CompleteTodoInput", false],
      ["PendingTodoInput", false],
      ["ReadTodoInput", false],
      ["DestroyTodoInput", false],
    ]);
    expect(view.inputs[0]!.members).toEqual([
      { name: "title", optional: false, key: "title", type: "string" },
      { name: "list", optional: false, key: "list", type: '$todo$List$Record["id"]' },
      { name: "status", optional: true, key: "status", type: '"draft" | "sent" | undefined' },
      { name: "reason", optional: true, key: "reason", type: "string | null | undefined" },
    ]);
  });

  test("inputs: a read takes the caller's filter, sort, limit, offset and load, all optional; load is generic in its names", () => {
    const read = types(documentOf(), "Todo").inputs.find((input) => input.name === "ReadTodoInput")!;
    expect(read).toEqual({ name: "ReadTodoInput", generics: "<N extends keyof TodoLoadable = never>", empty: false, members: [
      { name: "filter", optional: true, key: "filter", type: "TodoFilter | undefined" },
      { name: "sort", optional: true, key: "sort", type: "TodoSort | undefined" },
      { name: "limit", optional: true, key: "limit", type: "number | undefined" },
      { name: "offset", optional: true, key: "offset", type: "number | undefined" },
      { name: "load", optional: true, key: "load", type: "readonly N[] | undefined" },
    ] });
  });

  test("inputs: an action that is not a read has no empty input either; destroy holds its key", () => {
    const destroy = types(documentOf(), "Todo").inputs.find((input) => input.name === "DestroyTodoInput")!;
    expect(destroy.members.map((member) => member.name)).toEqual(["id"]);
  });

  test("inputs: update members are optional patches after the required row selector", () => {
    const complete = types(documentOf(), "Todo").inputs.find((input) => input.name === "CompleteTodoInput")!;
    expect(complete.members.map((m) => [m.key, m.optional, m.type])).toEqual([
      ["id", false, "string"],
      ["title", true, "string | undefined"],
      ["count", false, "number"],
    ]);
  });

  test("a nullable relationship input prints its reference type with `| null`", () => {
    const document = documentOf();
    entityOf(document, "Todo").relationships.find((r) => r.name === "list")!.nullable = true;
    const create = types(document, "Todo").inputs[0]!;
    expect(create.members.find((m) => m.name === "list")).toEqual({
      name: "list", optional: true, key: "list", type: '$todo$List$Record["id"] | null | undefined',
    });
  });

  test("a name that is not an identifier becomes a JSON-quoted key", () => {
    const document = documentOf();
    entityOf(document, "List").attributes[1]!.name = "unit price";
    expect(types(document, "List").record.members[1]).toEqual({ name: "unit price", optional: false, key: '"unit price"', type: "number" });
  });

  test("entityFile escapes line terminators so the header comment cannot be ended early", () => {
    const document = documentOf();
    entityOf(document, "List").file = "todo/a\nb\r  .mesh.mx";
    expect(types(document, "List").entityFile).toBe("todo/a\\u000ab\\u000d\\u2028\\u2029.mesh.mx");
  });

  test("names it cannot render are EmitErrors, not views", () => {
    const document = documentOf();
    const todo = entityOf(document, "Todo");
    todo.actions.push({ ...todo.actions[0]!, name: "Create" });
    expect(() => types(document, "Todo")).toThrow(EmitError);
  });

  test("an entity named Date with a date attribute is a view: the attribute's type is the global's `$` alias", () => {
    const document = documentOf();
    const list = entityOf(document, "List");
    list.name = "Date";
    list.attributes.push({ ...list.attributes[1]!, name: "at", type: "date" });
    const view = types(document, "Date");
    expect(view.record.name).toBe("Date");
    expect(view.record.members.find((m) => m.name === "at")!.type).toBe("$Date");
    expect(view.globals).toEqual({ typeOnly: true, keyword: "import type", names: "$Date, $Pick", fromLiteral: '"../../$globals"', libraryTypes: [], libraryValues: [] });
  });
});

describe("validatorsView", () => {
  test("an entity with no actions has no inputs and no schemas", () => {
    expect(validators(documentWithNote(), "Note")).toEqual({
      entityFile: "todo/note.mesh.mx",
      hasInputs: false,
      lineRules: false,
      relate: false,
      concepts: [],
      typesFromLiteral: '"./note.types"',
      schemas: [],
      json: false,
      query: null,
      globals: null,
    });
  });

  test("an entity with actions has one schema per input, in the types view's order and names", () => {
    const document = documentOf();
    const view = validators(document, "Todo");
    expect(view.hasInputs).toBe(true);
    expect(view.typesFromLiteral).toBe('"./todo.types"');
    expect(view.schemas.map((s) => [s.typeName, s.constName, s.shapeTypeName])).toEqual([
      ["CreateTodoInput", "createTodoInputSchema", "CreateTodoInputShape"],
      ["CompleteTodoInput", "completeTodoInputSchema", "CompleteTodoInputShape"],
      ["PendingTodoInput", "pendingTodoInputSchema", "PendingTodoInputShape"],
      ["ReadTodoInput", "readTodoInputSchema", "ReadTodoInputShape"],
      ["DestroyTodoInput", "destroyTodoInputSchema", "DestroyTodoInputShape"],
    ]);
    expect(view.schemas.map((s) => s.fields.map((f) => f.name))).toEqual(
      types(document, "Todo").inputs.map((input) => input.members.map((m) => m.name)),
    );
  });

  test("a read's schema holds the five query fields, each optional; load lists the relationships and computed fields", () => {
    expect(validators(documentOf(), "Todo").schemas.find((s) => s.typeName === "ReadTodoInput")!.fields).toEqual([
      { name: "filter", key: "filter", schema: "todoFilterSchema.optional()" },
      { name: "sort", key: "sort", schema: "todoSortSchema.optional()" },
      { name: "limit", key: "limit", schema: "z.int().min(0).optional()" },
      { name: "offset", key: "offset", schema: "z.int().min(0).optional()" },
      { name: "load", key: "load", schema: 'z.array(z.enum(["list", "children", "detail", "label", "childCount", "largest"])).readonly().optional()' },
    ]);
  });

  test("field schemas: bounds, pattern, enum values, nullability and optionality", () => {
    const view = validators(documentOf(), "Todo");
    expect(view.schemas[0]!.fields).toEqual([
      { name: "title", key: "title", schema: 'z.string().min(1, "must be at least 1 character").max(100, "must be at most 100 characters").regex(new $RegExp("^.+$", ""), "must match /^.+$/")' },
      { name: "list", key: "list", schema: "z.uuid()" },
      { name: "status", key: "status", schema: 'z.enum(["draft", "sent"]).optional()' },
      { name: "reason", key: "reason", schema: "z.string().nullable().optional()" },
    ]);
    expect(view.schemas[1]!.fields.map((f) => f.schema)).toEqual([
      "z.uuid()",
      'z.string().min(1, "must be at least 1 character").max(100, "must be at most 100 characters").regex(new $RegExp("^.+$", ""), "must match /^.+$/").optional()',
      'z.int().min(1, "must be at least 1")',
    ]);
  });

  test("a schema's rules table names each field with a line rule, its codes and its line; the read's limit and offset are no line rules", () => {
    const view = validators(documentOf(), "Todo");
    const title = '{ file: "todo/todo.mesh.mx", line: 5, column: 5 }';
    const count = '{ file: "todo/todo.mesh.mx", line: 39, column: 9 }';
    expect(view.lineRules).toBe(true);
    expect(view.schemas.map((schema) => [schema.typeName, schema.rules])).toEqual([
      ["CreateTodoInput", `{ title: { too_small: { code: "too_short", source: ${title} }, too_big: { code: "too_long", source: ${title} }, regex: { code: "no_match", source: ${title} } } }`],
      ["CompleteTodoInput", `{ title: { too_small: { code: "too_short", source: ${title} }, too_big: { code: "too_long", source: ${title} }, regex: { code: "no_match", source: ${title} } }, count: { too_small: { code: "too_small", source: ${count} } } }`],
      ["PendingTodoInput", null],
      ["ReadTodoInput", null],
      ["DestroyTodoInput", null],
    ]);
    // List has a read (limit, offset: `z.int().min(0)`) and no line rule: no table, no helper.
    const list = validators(documentOf(), "List");
    expect(list.schemas.map((schema) => schema.rules)).toEqual([null]);
    expect(list.lineRules).toBe(false);
  });

  test("a name that is not an identifier becomes a JSON-quoted key", () => {
    const document = documentOf();
    const todo = entityOf(document, "Todo");
    todo.actions[0]!.input.push({ kind: "argument", name: "two words", type: "boolean", nullable: false, position: todo.position });
    expect(validators(document, "Todo").schemas[0]!.fields.at(-1)).toEqual({ name: "two words", key: '"two words"', schema: "z.boolean()" });
  });
});
