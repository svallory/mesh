import { dirname, resolve } from "node:path";
import {
  attributeTypeInfo,
  type AttributeType,
  type Action,
  type Argument,
  type Attribute,
  type Entity,
  type ModelDocument,
  type SourcePosition,
} from "@meshfw/model";
import { naming } from "../../model/naming.ts";
import { inputOptional } from "../../model/input-optional.ts";
import { derivedInputs, type RelateStep } from "../../model/derived-input.ts";
import { entitiesByFile, keyHolderOf } from "../../model/key-holder.ts";
import { lowerComputed, type Lowered } from "../../model/sql-condition.ts";
import { emitError } from "../emit-error.ts";
import { pathSegment } from "../emitters/order.ts";
import { globalAlias } from "./globals.ts";

/**
 * The decisions the types and validators views share: how names are cased and
 * quoted, which actions an entity has, and what each action's input holds. Nothing
 * here prints a file.
 */

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
export function pascalCase(name: string): string {
  const leading = /^_*/.exec(name)?.[0] ?? "";
  return (
    leading +
    name
      .slice(leading.length)
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((word) => word[0]!.toUpperCase() + word.slice(1))
      .join("")
  );
}
export function typeName(name: string, position: SourcePosition): string {
  const result = pascalCase(name);
  if (!IDENTIFIER.test(result))
    throw emitError(
      "mesh_emit_name",
      `${JSON.stringify(name)} does not become a valid TypeScript type name`,
      position,
    );
  return result;
}
export const propertyName = (name: string) =>
  IDENTIFIER.test(name) ? name : JSON.stringify(name);
export type FieldShape = Pick<
  Attribute,
  | "name"
  | "type"
  | "concept"
  | "nullable"
  | "default"
  | "values"
  | "min"
  | "max"
  | "match"
  | "ruleMessage"
  | "ruleCode"
  | "position"
>;
/** The names a read's input reserves beside its own arguments; `load` only on an entity that has something to load. */
export const QUERY_FIELDS = ["filter", "sort", "limit", "offset", "load"] as const;
export type QueryField = (typeof QUERY_FIELDS)[number];
/** The fields a read of this entity takes from its caller, in the order its input type lists them. */
export const queryFieldsOf = (entity: Entity): readonly QueryField[] =>
  QUERY_FIELDS.filter((name) => name !== "load" || entity.relationships.length + entity.computed.length > 0);
export interface PlannedField {
  attribute: FieldShape;
  optional: boolean;
  reference?: Entity;
  /** Set on the fields every read takes from its caller (`load` only when the entity has something to load); their type and schema are not an attribute's. */
  query?: QueryField;
  /**
   * Set on a field a step adds (`derivedInputs`): `expectedVersion` for `lock &version`, typed as an argument is, and the
   * list `tracks` for `relate &tracks`, typed by `related`. Neither is ever applied to the record.
   */
  derived?: "lock" | "relate";
  /** Set on the list a `relate` adds: what one item of it holds, printed inline by the types and validators views. */
  related?: RelatedItems;
}
/**
 * The items of a `relate &tracks` list: a keyed item names a current child by `key` and holds `keyed` (the key, then the
 * `update=` action's fields without the key and the inverse; the key alone without `update=`; absent without `update=` and
 * `destroy=`, when no item may name a child, rule R8), a new item holds `fresh` (the `create=` action's fields without
 * the inverse; absent without `create=`, when no item may be new). Each field
 * keeps its own optionality, taken from the target's own planned input, so an item has exactly the shape of the input
 * the child action takes, less what the relate fills.
 */
export interface RelatedItems {
  step: RelateStep;
  /** The entity whose rows the list holds. */
  target: Entity;
  /** The target's primary key. */
  key: Attribute;
  /** The `belongs-to` of the target that points back at the owner: the relate fills it on a new item. */
  inverse: string;
  keyed?: PlannedField[];
  fresh?: PlannedField[];
  /** True when the target is the entity itself (a self-referencing has-many). */
  self: boolean;
}
/** A stored column a caller may filter and sort by. */
export interface QueryColumn {
  name: string;
  type: AttributeType;
  nullable: boolean;
  values?: Attribute["values"];
}
/**
 * What a caller's filter and sort can name: the entity's attributes of a queryable type (not
 * `json`), the key column of each `belongs-to`, and its computed fields of a queryable type. A
 * computed field that translates runs as SQL (`callerComputed`); one Mesh runs in memory and a rollup
 * are named too, so that using one is the run-time error that says so and not an "unrecognized key".
 * A relationship itself is not a column.
 */
export function queryColumns(entity: Entity): QueryColumn[] {
  const columns: QueryColumn[] = entity.attributes
    // A concept member is one JSON value, which a query does not look inside (ADR-0092).
    .flatMap(({ name, type, nullable, values }): QueryColumn[] =>
      type !== "concept" && attributeTypeInfo(type).queryable ? [{ name, type, nullable, ...(values ? { values } : {}) }] : []);
  for (const relation of entity.relationships)
    if (relation.keyColumn) columns.push({ name: relation.keyColumn, type: relation.keyType ?? "string", nullable: relation.nullable });
  columns.push(...computedColumns(entity));
  return columns;
}
/** The computed fields a filter or sort type names; an enum that lists no values has no type to compare. */
export function computedColumns(entity: Entity): QueryColumn[] {
  return entity.computed
    .filter((field) => attributeTypeInfo(field.type).queryable && (field.type !== "enum" || (field.values?.length ?? 0) > 0))
    .map((field) => ({ name: field.name, type: field.type, nullable: field.nullable ?? false, ...(field.values ? { values: field.values } : {}) }));
}
/**
 * What a caller's filter and sort may do with each computed field they name (`computedColumns`, in that order): a
 * translated field (one whose body lowers to SQL) is translated (`callerQuery` in `@meshfw/runtime`), and a rollup or a
 * field Mesh runs in memory is refused at run time.
 */
export type CallerField =
  | { readonly column: QueryColumn; readonly kind: "rollup" | "plain" }
  | { readonly column: QueryColumn; readonly kind: "translated"; readonly lowered: Lowered };
export function callerComputed(document: ModelDocument, entity: Entity): CallerField[] {
  return computedColumns(entity).map((column): CallerField => {
    const computed = entity.computed.find((field) => field.name === column.name)!;
    if (computed.rollup) return { column, kind: "rollup" };
    const lowered = lowerComputed(document, entity, computed);
    return lowered.ok ? { column, kind: "translated", lowered: lowered.lowered } : { column, kind: "plain" };
  });
}
/**
 * The name an entity's own class has wherever generated code names it: its record type, its value export, the name its
 * barrel exports. The front end converted it already (the `classes` casing target, `model/naming.ts`), so it is printed as
 * it is.
 */
export const classTypeName = (entity: Pick<Entity, "name">): string => entity.name;
/**
 * A type Mesh derives from an entity: the PascalCase of its class name, then `suffix`, in the project's `types` casing
 * (`TaskFilter`, `TaskLoadable`, `TaskTxWith`; `task_filter` under snake_case types). The parts are PascalCase whatever the
 * `classes` casing, so a derived type reads the same for every class style.
 */
export const entityType = (entity: Pick<Entity, "name" | "position">, suffix: string): string =>
  naming().type(`${typeName(entity.name, entity.position)}${suffix}`);
export const filterTypeName = (entity: Entity) => entityType(entity, "Filter");
export const sortTypeName = (entity: Entity) => entityType(entity, "Sort");
/** The validators of an entity's filter and sort: `taskFilterSchema`, `taskSortSchema` (`schemaName`). */
export const filterSchemaName = (entity: Entity) => schemaName(`${typeName(entity.name, entity.position)}Filter`);
export const sortSchemaName = (entity: Entity) => schemaName(`${typeName(entity.name, entity.position)}Sort`);
/**
 * A function Mesh generates for an entity: `prefix`, the PascalCase of its class name and `suffix`, in the project's
 * `functions` casing (`bindTask`, `bindTaskReads`, `loadTaskFields`).
 */
export const entityFunction = (entity: Pick<Entity, "name" | "position">, prefix: string, suffix = ""): string =>
  naming().func(`${prefix}${typeName(entity.name, entity.position)}${suffix}`);
/**
 * The type parameter of a read's input type and of a read function: `N`, the names its `load` lists. The input type
 * is `<N extends keyof PostLoadable = never>` (a type alias takes no `const`); the function is the same with `const`,
 * so `load: ["author"]` is read as the tuple of literals without `as const`. With no `load`, `N` is `never` and the
 * result is the bare record.
 */
export const loadGenerics = (entity: Entity, forFunction: boolean) => {
  const loadable = entityType(entity, "Loadable");
  // A function infers the tuple of names written (`const L`); a type alias takes the union of them.
  return forFunction ? `<const L extends readonly (keyof ${loadable})[] = readonly []>` : `<N extends keyof ${loadable} = never>`;
};
/** True for the input of a read that takes `load`. */
export const takesLoad = (input: PlannedInput) => input.fields.some((field) => field.query === "load");
export const hasRead = (entity: Entity) => effectiveActions(entity).some((action) => action.kind === "read");
export interface PlannedInput {
  /** The input's type: `ArchiveItemInput` for `:archive` of `Item` (`inputNames`). */
  name: string;
  /** The value of its validator: `archiveItemInputSchema` (`inputNames`). */
  validator: string;
  /** The compile-time assertion that the validator and the type agree: `ArchiveItemInputShape` (`inputNames`). */
  shape: string;
  /** The action it is the input of, as written: what a message about a generated name names. */
  action: string;
  position: SourcePosition;
  fields: PlannedField[];
}
/**
 * The name of the validator (a Zod schema) of a generated type: the type's name after any leading underscores with its
 * leading run of capitals lowered, then `Schema` (`naming().schema`; a project's `schemas` casing target applies its style to
 * the type's words and `schema` instead: `create_user_input_schema`). `type` is the type's name in PascalCase parts, before
 * the `types` casing (`CreateUserInput` gives
 * `createUserInputSchema`, `UserFilter` gives `userFilterSchema`, `URLFilter` gives `urlFilterSchema`). Every validator is named this way, so it ends in `InputSchema`, `FilterSchema` or `SortSchema`, even
 * where the first letter has no lower case (`_1stItemInput` gives `_1stItemInputSchema`). No other plain name in a
 * generated file ends that way: Mesh's own names end in other words (`Input`, `Filter`, `Sort`, `With`, `LoadNames`,
 * `LoadArg`, `Loadable`, `Shape`, `Reads`), other entities' names come in under `$` aliases, and an entity's own name
 * (`Item`, `bindItem`) ends that way only when the entity is named so (`ItemInputSchema`), and then every validator holds
 * that name and adds to it. So no validator is spelled like another name.
 */
export function schemaName(type: string): string {
  return naming().schema(type);
}
/**
 * The two names an action's input gives the generated files: its type, the action's name in PascalCase, the entity's and
 * `Input` (`ArchiveItemInput`), and its validator (`schemaName`: `archiveItemInputSchema`). PascalCase keeps leading
 * underscores and drops every other one (`pascalCase`), so `_archive` gives `_ArchiveItemInput` and
 * `_archiveItemInputSchema`, and `archive_` gives what `archive` gives. The method of the entity value is the action's
 * name as written, so it needs no name here.
 */
export function inputNames(action: Pick<Action, "name" | "position">, entity: Entity): { name: string; validator: string; shape: string } {
  const pascal = `${typeName(action.name, action.position)}${typeName(entity.name, entity.position)}Input`;
  return { name: naming().type(pascal), validator: schemaName(pascal), shape: naming().type(`${pascal}Shape`) };
}
/**
 * Two actions whose inputs would get one generated name are `mesh_emit_name` naming both: PascalCase drops the
 * underscores inside and at the end of a name, so `fooBar` and `foo_bar`, or `archive` and `archive_`, give one type.
 * The build fails rather than spell the names apart, so that every generated name stays the PascalCase of the action
 * (PR #92).
 */
function checkInputNames(entity: Entity, inputs: readonly PlannedInput[]): void {
  const taken = new Map<string, string>();
  for (const input of inputs) {
    for (const [kind, name] of [["type", input.name], ["value", input.validator]] as const) {
      const other = taken.get(name);
      if (other !== undefined)
        throw emitError("mesh_emit_name", `Entity ${entity.fqn} would generate the ${kind} ${name} twice: for :${other} and for :${input.action}`, input.position, "Rename one of the two actions");
      taken.set(name, input.action);
    }
  }
}
/** The TypeScript type of an attribute type's values as generated code prints it: `Date` through its `$` alias. */
export function tsTypeOf(type: AttributeType): string {
  const tsType = attributeTypeInfo(type).tsType;
  return tsType === "Date" ? globalAlias("Date") : tsType;
}
/**
 * What a generated file calls a concept it imports, by FQN: `$`, the module's folder namespace names, the concept's name
 * and the role, joined by `$` (`$billing$Money$concept` for the type, `$billing$Money$schema` for the Zod schema;
 * `$Money$concept` at the domain root), the rule `entityLocal` follows, so no import of a concept hides a global or
 * another name.
 */
export function conceptLocal(fqn: string, role: "concept" | "schema"): string {
  const segments = fqn.split(".");
  const name = segments.pop()!;
  return `$${[...segments.map(namespaceName), name, role].join("$")}`;
}
/** The FQNs of the concepts some of `fields` hold, sorted, each once: what a generated file imports. */
export function conceptsUsed(fields: readonly Pick<FieldShape, "type" | "concept">[]): string[] {
  return [...new Set(fields.flatMap((field) => (field.type === "concept" && field.concept !== undefined ? [field.concept] : [])))].sort();
}
/** The TypeScript type of an attribute's values, without `null`: an enum's union, a concept's imported type, or its type's own. */
export function baseType(field: Pick<FieldShape, "type" | "values" | "concept">): string {
  if (field.type === "concept") return conceptLocal(field.concept!, "concept");
  return field.type === "enum"
    ? (field.values ?? []).map((a) => JSON.stringify(a.value)).join(" | ") ||
        "never"
    : tsTypeOf(field.type);
}
export function valueType(field: FieldShape): string {
  const base = baseType(field);
  // `unknown` already holds null.
  return base + (field.nullable && base !== "unknown" ? " | null" : "");
}
export function effectiveActions(entity: Entity): Action[] {
  return [
    ...entity.actions,
    ...entity.auto.map(
      (kind): Action => ({
        kind,
        name: kind,
        input: [],
        validate: [],
        do: [],
        position: entity.position,
      }),
    ),
  ];
}
export function entityInputs(
  entity: Entity,
  document: ModelDocument,
  /** False when the inputs are planned for a relate's items: the actions it names hold no `relate` (`mesh_action_relate_action`), and planning one would recurse. */
  relate = true,
): PlannedInput[] {
  const key = entity.attributes.find((a) => a.primaryKey);
  if (!key)
    throw emitError(
      "mesh_emit_key",
      `Entity ${entity.fqn} has no primary key`,
      entity.position,
    );
  const inputs = effectiveActions(entity).map((action): PlannedInput => {
    const fields: PlannedField[] =
      action.kind === "update" || action.kind === "destroy"
        ? [{ attribute: key, optional: false }]
        : [];
    for (const input of action.input) {
      let field: Attribute | Argument | FieldShape;
      let reference: Entity | undefined;
      if (input.kind === "argument") field = input;
      else {
        const attribute = entity.attributes.find(
          (a) => a.name === input.ref.name,
        );
        if (attribute) {
          field = attribute;
        } else {
          const relation = entity.relationships.find(
            (r) => r.name === input.ref.name && r.kind === "belongs-to",
          );
          if (!relation)
            throw emitError(
              "mesh_reference_unknown_member",
              `Unknown input &${input.ref.name}`,
              input.ref.position,
            );
          const destination = resolve(
            dirname(entity.file),
            relation.entity.from,
          );
          reference = document.entities.find(
            (e) => resolve(e.file) === destination,
          );
          if (!reference)
            throw emitError(
              "mesh_reference_unknown_entity",
              `Imported entity ${relation.entity.identifier} is not in the model`,
              relation.position,
            );
          const relatedKey = reference.attributes.find((a) => a.primaryKey);
          if (!relatedKey)
            throw emitError(
              "mesh_emit_key",
              `Entity ${reference.fqn} has no primary key`,
              reference.position,
            );
          field = {
            ...relatedKey,
            name: relation.name,
            nullable: relation.nullable,
            position: relation.position,
          };
          // The target key's creation default does not supply a relationship input.
          delete field.default;
        }
      }
      if (fields.some((f) => f.attribute.name === field.name))
        throw emitError(
          "mesh_name_duplicate_input",
          `Input ${field.name} conflicts with the row selector`,
          field.position,
        );
      if (action.kind === "read" && (queryFieldsOf(entity) as readonly string[]).includes(field.name))
        throw emitError(
          "mesh_name_duplicate_input",
          `Input ${field.name} conflicts with the ${queryFieldsOf(entity).join(", ")} that a read takes from its caller`,
          field.position,
          `Rename the argument of read :${action.name}`,
        );
      const optional = inputOptional(action.kind, input.kind, field);
      fields.push({
        attribute: field,
        optional,
        ...(reference ? { reference } : {}),
      });
    }
    for (const field of derivedInputs(entity, action)) {
      if (field.source === "relate" && !relate) continue;
      if (fields.some((f) => f.attribute.name === field.name))
        throw emitError("mesh_name_duplicate_input", `Input ${field.name} conflicts with the row selector`, field.step.position);
      if (field.source === "lock")
        fields.push({
          attribute: { name: field.name, type: "integer", nullable: field.nullable, position: field.step.position },
          optional: !field.required,
          derived: field.source,
        });
      else
        fields.push({
          // `json` stands for "no attribute type": the types and validators views print a related field from `related`.
          attribute: { name: field.name, type: "json", nullable: false, position: field.step.position },
          optional: true,
          derived: field.source,
          related: relatedItems(entity, document, field.step),
        });
    }
    if (action.kind === "read")
      for (const name of queryFieldsOf(entity))
        fields.push({
          attribute: { name, type: name === "filter" || name === "sort" || name === "load" ? "json" : "integer", nullable: false, position: action.position },
          optional: true,
          query: name,
        });
    return { ...inputNames(action, entity), action: action.name, position: action.position, fields };
  });
  checkInputNames(entity, inputs);
  return inputs;
}
/** The items of the list a `relate` step adds (`RelatedItems`), planned from the target's own input. */
function relatedItems(entity: Entity, document: ModelDocument, step: RelateStep): RelatedItems {
  const relation = entity.relationships.find((candidate) => candidate.name === step.relationship.name && candidate.kind === "has-many");
  const target = relation ? keyHolderOf(entitiesByFile(document), entity, relation) : undefined;
  const key = target?.attributes.find((attribute) => attribute.primaryKey);
  // The build refused every other case (`checkLockRelate`); a model that reaches here without one was not checked.
  if (!relation?.inverse || !target || !key)
    throw emitError("mesh_action_relate_step", `\`relate &${step.relationship.name}\` of ${entity.fqn} does not name a has-many the build resolved`, step.relationship.position);
  const inverse = relation.inverse;
  const own = entityInputs(target, document, false);
  const fieldsOf = (name: string | undefined) => {
    if (name === undefined) return undefined;
    const input = own.find((candidate) => candidate.action === name);
    if (!input) throw emitError("mesh_reference_unknown_action", `:${name} is not an action of ${target.fqn}`, step.position);
    return input.fields;
  };
  const updated = fieldsOf(step.update?.name);
  const created = fieldsOf(step.create?.name);
  return {
    step,
    target,
    key,
    inverse,
    // A keyed item names a child to keep, update or spare: without `update=` and `destroy=` no item may (rule R8).
    ...(step.update || step.destroy ? { keyed: [{ attribute: key, optional: false }, ...(updated ?? []).slice(1).filter((field) => field.attribute.name !== inverse)] } : {}),
    ...(created ? { fresh: created.filter((field) => field.attribute.name !== inverse && field.attribute.name !== key.name) } : {}),
    self: target === entity,
  };
}
/** The one segment every generated file of an entity, event, command, concept or service is named by (`naming().file`, the `files` casing target). */
export function entitySegment(entity: Pick<Entity, "name" | "position">): string {
  return pathSegment({ value: naming().file(entity.name), position: entity.position });
}
/**
 * The folder under the output directory that holds everything generated from the domain: one folder per module,
 * mirroring the domain folder, each with the module's `index.ts` and its entities' files. Mesh's own files
 * (`index.ts`, `binding.ts`, `load.ts`, the adapter's `schema.ts`, `model.json`) sit beside it, so
 * no module name can reach one of them.
 */
export const DOMAIN_FOLDER = "domain";
/** The import specifier of the domain root's module; a module's own is this, a `/` and the module path. */
export const DOMAIN_SPECIFIER = `#mesh/${DOMAIN_FOLDER}`;
/**
 * A module's folder below the output directory: `domain` for the domain root, `domain/sales/billing` for `sales/billing`.
 * Each segment takes the `folders` casing (`naming().folder`), so under kebab-case `webTools` is `domain/web-tools`.
 */
export function modulePath(module: string, position: SourcePosition): string {
  const segments = module === "" ? [] : module.split("/").map((value) => pathSegment({ value: naming().folder(value), position }));
  return [DOMAIN_FOLDER, ...segments].join("/");
}
/** What application code imports a module as: `#mesh/domain` for the domain root, `#mesh/domain/sales/billing` for `sales/billing`; each segment as `modulePath` spells it. */
export function moduleSpecifier(module: string): string {
  return module === "" ? DOMAIN_SPECIFIER : `${DOMAIN_SPECIFIER}/${module.split("/").map((segment) => naming().folder(segment)).join("/")}`;
}
/**
 * A folder name as an export name: every character that cannot appear in a JavaScript identifier becomes `_`,
 * and `_` goes in front of a first character that cannot start one (`order-management` gives `order_management`,
 * `2024-reports` gives `_2024_reports`). A reserved word stays as it is: `export * as class` and `domain.class` are valid.
 */
export function namespaceName(folder: string): string {
  const name = folder.replace(/[^\p{ID_Continue}$‌‍]/gu, "_");
  return /^[\p{ID_Start}$_]/u.test(name) ? name : `_${name}`;
}
/**
 * The one rule for a local that generated code derives from an entity in a file that may name other entities (
 * generated locals never use a bare entity name): `$`, then the entity's path from the root barrel with `$` in place of
 * `.` (each module folder as its barrel's namespace name, `namespaceName`, then the entity's name as its barrel exports
 * it), then `$` and the local's role. `work.Task`'s expressions are `$work$Task$expressions` and its record type
 * `$work$Task$Record`; a root entity's are `$List$expressions` and `$List$Record`; `order-management.Invoice`'s loaded
 * type is `$order_management$Invoice$Loaded`.
 *
 * Two entities never get one local, and no local is one of Mesh's own. The last part is the role and the one before it
 * the entity's name, so two equal locals name entities with one name in folders whose namespace names are equal, and
 * each barrel refuses two folders that normalise alike (`mesh_emit_name` in `moduleView`): those are one entity,
 * since FQNs are unique. `$` appears in no folder name and no entity name (an entity's name is the converted
 * one, letters and digits only, else `mesh_name_entity`), and the refusal of a `$` at the start of an import binding keeps
 * it out of the front of every name an entity file imports, a helper or an entity's alias (`mesh_name_helper` in
 * `front-end/build.ts`), so no authored name is one of these locals; every such local has at least two `$`, where
 * Mesh's own imports (`$Comparison`) have one.
 */
export function entityLocal(entity: Pick<Entity, "module" | "name" | "position">, role: string): string {
  const segments = entity.module === "" ? [] : entity.module.split("/").map(namespaceName);
  return `$${[...segments, typeName(entity.name, entity.position), role].join("$")}`;
}
/** An entity's generated files below the output directory, without the kind and extension: `domain/work/task`. */
export function entityPath(entity: Pick<Entity, "module" | "name" | "position">): string {
  return `${modulePath(entity.module, entity.position)}/${entitySegment(entity)}`;
}
