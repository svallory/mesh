import { dirname, relative } from "node:path";
import { isCheckGroup, isExpression, type Action, type Always, type Atom, type Attribute, type Check, type Entity, type Expression, type Literal, type ModelDocument, type Policy, type SourcePosition, type Step, type ValidateItem } from "@meshfw/model";
import { checksOf, isEmptyGroup, validateExpressions } from "../../model/action-expressions.ts";
import { filledKey } from "../../model/new-instance.ts";
import { lockOf } from "../../model/derived-input.ts";
import { alwaysCovers, policiesCovering, policyExpressions, readsRecord } from "../../model/policies.ts";
import { hopTables, lowerCondition, valueClassOf } from "../../model/sql-condition.ts";
import { policyConditions, sqlPositions } from "../../model/sql-required.ts";
import { emitError } from "../emit-error.ts";
import { conceptByFqn } from "./concepts.ts";
import type { EmitInput } from "../emit.ts";
import { expressionIds, policySpecs } from "./expressions.ts";
import { globalAlias, globalsImport, withoutStrings, type GlobalsImport } from "./globals.ts";
import { hasLoader, loaderName } from "./load.ts";
import { callerComputed, effectiveActions, queryColumns, entityInputs, entityLocal, entityPath, entitySegment, loadGenerics, propertyName, takesLoad, typeName, type PlannedInput, classTypeName, entityType, entityFunction } from "./inputs.ts";
import { entityFileComment, txLoadTypes } from "./types.ts";
import { dataCapabilities, destroyStrategy } from "../strategy.ts";

/**
 * What `actions.ts.jig` renders for one entity: `bind<Entity>(layer, options)`, returning one
 * method per action with its whole body written out, phase by phase (roadmap principle 1, ADR-0003), and the entity
 * value: a frozen object with one method per action, `Post.publish(input, context)`, that runs the action on
 * the binding in scope, exported with the record type under the entity's name. Every
 * string is final, statements included; the template prints, loops and branches on
 * these fields and computes nothing. A project's own `actions.ts.jig` depends on this shape.
 */
export interface ActionsView {
  /** The entity file this file is generated from, project-relative, line terminators escaped as `\uXXXX`. */
  readonly entityFile: string;
  /** True when the entity has at least one action; when false the file binds an empty object and its entity value has no method. */
  readonly hasActions: boolean;
  /** The exported binding function, e.g. `bindPost`. */
  readonly bindName: string;
  /**
   * The entity's name as code writes it, e.g. `Post`: the name the entity value and the record type are exported under
   * (one name, a value and a type). The record type is imported from the types file as `$Record` and re-exported under it.
   */
  readonly entityName: string;
  /** The entity's FQN as a quoted string literal, e.g. `"blog.Post"`: what the entity value carries under the runtime's `ENTITY` symbol. */
  readonly fqnLiteral: string;
  /** The read binder the entity value carries, as printed: `readsBindName`, or `null` when the entity has no read action. */
  readonly readsBindValue: string;
  /**
   * Value imports from `@meshfw/runtime` as printed inside `import { ... }`, sorted by name.
   * A class is imported under a `$` alias (`NotFoundError as $NotFoundError`): no entity
   * name becomes a `$` name, so an entity's types can never collide with Mesh's imports.
   */
  readonly runtimeValues: readonly string[];
  /** Type imports from `@meshfw/runtime` beyond `ContextArgument`, `DataLayer` and `BindOptions`, aliased with `$`, e.g. `Issue as $Issue`. */
  readonly runtimeTypes: readonly string[];
  /** Type imports from the types file beyond the record type (`entityName`, imported as `$Record`): each input type and the load types. */
  readonly typeImports: readonly string[];
  /** The types file as a quoted string literal, e.g. `"./post.types"`. */
  readonly typesFromLiteral: string;
  /** Validator constants imported from the validators file, one per action. */
  readonly validatorImports: readonly string[];
  /**
   * The entity values a `relate` step calls, other than the file's own: `{ names: "Track as $music$Track$value", fromLiteral:
   * "./track.actions" }`, imported by value. An import cycle between two actions files is safe: the value is read inside a
   * method, when it is called, never while the module evaluates.
   */
  readonly entityValueImports: readonly { readonly local: string; readonly names: string; readonly fromLiteral: string }[];
  /** The validators file as a quoted string literal, e.g. `"./post.validators"`. */
  readonly validatorsFromLiteral: string;
  /** The adapter's schema file as a quoted string literal, e.g. `"../schema"`. */
  readonly schemaFromLiteral: string;
  /** The entity's expressions file as a quoted string literal, or `null` when it has no expression an action runs. */
  readonly expressionsFromLiteral: string | null;
  /** What the file imports from the expressions file as values: `$expressions`, and `$conditions` when a read binds a condition or a read policy folds one (M10). */
  readonly expressionsValues: readonly string[];
  /**
   * Module-level declarations printed after the imports, each line in full: `$tableOf` and `$sortClasses`, which a read
   * with its own filter or sort uses (M10). Empty otherwise.
   */
  readonly moduleLines: readonly string[];
  /** The scope types the actions read the expressions with, from the expressions file, aliased `$Scope` and `$StoredScope`: `$blog$Post$Scope as $Scope`. */
  readonly scopeImports: readonly string[];
  /** The load file as a quoted string literal, imported for its plan (`loadPlan as $loadPlan`), or `null` when nothing here reads the plan. */
  readonly loadFromLiteral: string | null;
  /** The entity's load function, or `null` when it has no relationship and no computed field. */
  readonly loader: LoadFunction | null;
  /** What `bind<Entity>` names its second parameter: `options`, or `_options` when no action reads it. */
  readonly optionsName: string;
  /**
   * What `bind<Entity>` names its third parameter, the binding's frame (`ActionFrame`): `frame`, or `_frame` when no action
   * uses it. An action's transaction runs inside `frame.within`, so an entity call or `privileged` read made by one of its
   * functions joins it, reads its instant and hands back read-only views; a computed field or a read
   * policy runs marked with it.
   */
  readonly frameName: string;
  /** What `bind<Entity>Reads` names its third parameter, the binding's frame: `frame`, or `_frame` when no body loads. */
  readonly readsFrameName: string;
  /**
   * The members of `$Privileged`, what `Mesh.privileged(<Entity>)` returns: one per read action, `(input, context?)`, resolving
   * with what the read gives with no policy run (`<Entity>TxWith` when it loads). Each printed in full.
   */
  readonly privilegedMembers: readonly string[];
  /** The same as a function of an entity file sees them (`$PrivilegedReadOnly`): every result deeply read-only. */
  readonly privilegedReadOnlyMembers: readonly string[];
  /** The entity value's methods as a function of an entity file sees them (`$ReadOnly`): every result deeply read-only. */
  readonly readOnlyMembers: readonly string[];
  /** One method per effective action: declared actions in authored order, then the `auto` ones. */
  readonly methods: readonly ActionMethod[];
  /** The exported function that binds the read bodies, e.g. `bindPostReads`, or `null` when the entity has no read action. */
  readonly readsBindName: string | null;
  /** What `bind<Entity>Reads` names its second parameter, the binding's options (the clock a loaded computed field reads): `options`, or `_options` when no body loads. */
  readonly readsOptionsName: string;
  /** One body per read action, without its policies: what `privileged` calls and what the read method calls after evaluating them. */
  readonly reads: readonly ReadBody[];
  /** The globals the file names (`$Promise`, `$Object`), from `$globals.ts`; null when it names none. */
  readonly globals: GlobalsImport | null;
}

/**
 * `export async function <name><const N extends keyof <loadable>>(tx, rows: readonly $Record[], names: readonly N[], options?): Promise<<with><N>[]>`:
 * the entity's load function (`loadTaskFields`), which the module's barrel re-exports. It runs no policy, as `privileged`
 * loads, so it is typed with the entity's `TxWith` when it has one.
 */
export interface LoadFunction {
  /** The function's name, e.g. `loadTaskFields`. */
  readonly name: string;
  /** The map of what it can load, e.g. `TaskLoadable`. */
  readonly loadable: string;
  /** The loaded record's generic type, e.g. `TaskTxWith`. */
  readonly with: string;
  /** The entity's FQN (e.g. `blog.Post`) as a quoted string literal: its entry in the load plan. */
  readonly entityLiteral: string;
}

/** `async <name>(input: <inputType>): Promise<<returnType>> { ... }` inside `bind<Entity>Reads`: a read without its policies. */
export interface ReadBody {
  /** The method key: the action's name as written, e.g. `read`. */
  readonly name: string;
  /** The read's input type, e.g. `ReadPostInput`, or `ReadPostInput<N>` when it takes `load`. */
  readonly inputType: string;
  /** The type parameter list as printed (`<const N extends keyof PostLoadable = never>` when the read takes `load`), or the empty string. */
  readonly generics: string;
  /**
   * What follows `input` in the parameter list: `, context?: unknown, clock?: () => $Date, policies?: boolean` when the body
   * loads, and `, context?: unknown, clock?: () => $Date, _policies?: boolean` when it declares a filter or sort without
   * loading (its scope reads the caller's context and clock); `, _context?: unknown, _clock?: () => $Date, _policies?: boolean`
   * otherwise; then `cast` (`usesParsed`).
   */
  readonly contextParam: string;
  /** The validator constant, e.g. `readPostInputSchema`. */
  readonly validator: string;
  /** The resolved type, e.g. `Post[]`, or `PostWith<N>[]` when the read takes `load`. */
  readonly returnType: string;
  /**
   * Always `null` since a read's own filter and sort run as SQL (M10). Kept, with its template branch, so a project
   * template exported before then (`mesh export generators`) still renders; it goes when the view contract is next broken.
   */
  readonly unsupported: string | null;
  /**
   * True when the statements read the validated input, bound to `parsed`: then the body also takes `cast`, the input its
   * read action already cast for the read's policies, and casts only when it is absent (a read through `privileged`), so
   * `contextParam` ends with `, cast?: $CastOutput<typeof validator>`.
   */
  readonly usesParsed: boolean;
  /** The statements inside `layer.transaction(async (tx) => { ... })`. */
  readonly statements: readonly string[];
}

/** `async <name>(input: <inputType>, ...[context]: ContextArgument): Promise<<returnType>> { ... }` */
export interface ActionMethod {
  /** The method key: the action's name as written (`publish`, `_archive`, `toString`); the entity value's member (`Post.publish`). */
  readonly name: string;
  /** `name` as a quoted string literal, which the entity value's method dispatches by. */
  readonly nameLiteral: string;
  /** The action's label as a quoted string literal, e.g. `"blog.Post#publish"`: what its transaction runs under in the frame. */
  readonly labelLiteral: string;
  /** The action's input type, e.g. `PublishPostInput`, or `ReadPostInput<N>` for a read that takes `load`. */
  readonly inputType: string;
  /** The type parameter list as printed (`<const N extends keyof PostLoadable = never>` for a read that takes `load`), or the empty string. */
  readonly generics: string;
  /** The validator constant, e.g. `publishPostInputSchema`. */
  readonly validator: string;
  /** The resolved type, e.g. `Post`, `Post[]`, `void`, `PostWith<N>[]` for a read that takes `load`, or `PostWith<"comments">` when a `load` step names fields. */
  readonly returnType: string;
  /**
   * What the same call returns through `privileged`, which runs no policy: for a read that takes `load`, the loaded record
   * typed by `PostTxWith` when a `belongs-to` that is not nullable makes it differ; `returnType` otherwise.
   */
  readonly txReturnType: string;
  /** What the method names its context parameter: `context`, or `_context` when the statements do not read it. */
  readonly contextName: string;
  /** One comment line naming what this version does not run for the action, or `null` when everything runs. */
  readonly notRun: string | null;
  /**
   * When not `null`, the method validates its input and then throws a `FrameworkError` with this message, a quoted string
   * literal; `statements` is then empty. Always `null` since a read's own filter and sort run as SQL (M10); kept, as on
   * `ReadBody`, for project templates exported before then.
   */
  readonly unsupported: string | null;
  /** True when the statements read the validated input, which is then bound to `parsed`; a read validates and discards it. */
  readonly usesParsed: boolean;
  /** The statements inside `layer.transaction(async (tx) => { ... })`, in order, each printed in full; a line comment names the phase it starts. */
  readonly statements: readonly string[];
  /** True for a read action. */
  readonly isRead: boolean;
  /** For a create, update or destroy, the seam target as an object literal, e.g. `{ entity: "blog.Post", action: "publish" }`, which `$runAction` takes; `null` for a read (a read runs no seam). */
  readonly seamTarget: string | null;
  /** For a read, the call of its body in `bind<Entity>Reads` that the method returns after the read's policies, e.g. `$reads.read(input)`; `null` otherwise, when `statements` hold the body. */
  readonly readsCall: string | null;
  /**
   * The pre-check (M8): statements printed before the transaction opens (after the cast on a write, first on a read); on a
   * write they come before `$runAction`, so a call they deny runs no seam, `beforeTransaction` included. On a write they evaluate the checks of the covering policies that read only `actor`, `context` and `input`, once; on a read,
   * the read's policies as a filter, returning no rows when they do not admit the caller. Each line printed in full.
   */
  readonly preCheck: readonly string[];
}

/** How the actions file reaches each other generated file; fixed by the other generators' paths. */
function fromLiteral(entity: Entity, target: string): string {
  let path = relative(dirname(entityPath(entity)), target).replace(/\\/g, "/");
  if (!path.startsWith(".")) path = `./${path}`;
  return JSON.stringify(path);
}

/** `tables.posts`, or `tables["late-result"]` when the table name is not an identifier: `tables` is keyed by the table name as stored. */
export function tableAccess(entity: Entity): string {
  const printed = propertyName(entity.table);
  return printed === entity.table ? `tables.${entity.table}` : `tables[${printed}]`;
}

/** `parsed.title`, or `parsed["..."]` when the name is not an identifier. */
function read(object: string, name: string): string {
  const printed = propertyName(name);
  return printed === name ? `${object}.${name}` : `${object}[${printed}]`;
}

/** The fourth argument of a caller read's `$castInput` for the entity's `max-limit=` (`ReadCap` in `@meshfw/runtime`), or nothing. */
function readCap(entity: Entity): string {
  const cap = entity.maxLimit;
  if (!cap) return "";
  const { file, line, column } = cap.position;
  return `, { max: ${cap.max}, source: { file: ${JSON.stringify(file)}, line: ${line}, column: ${column + 1} } }`;
}

/**
 * Whether the caller gave a member input: `$Object.hasOwn(parsed, "title") && parsed.title !== undefined`. The input is an
 * ordinary object, so a member named like a member of `Object.prototype` (`toString`) that the caller left out
 * reads as the inherited method; only an own member is the caller's. An own `undefined` is a member left out, as the
 * input type says (`title?: string | undefined`), and the validator keeps it.
 */
function given(name: string): string {
  return `$Object.hasOwn(parsed, ${JSON.stringify(name)}) && ${read("parsed", name)} !== undefined`;
}

function isAtom(value: Literal | Atom): value is Atom {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === 1 && typeof (value as { value?: unknown }).value === "string";
}

/**
 * A concept literal as plain data (`set &total={ currency: "EUR", amount: 0 }`), walked by the concept's fields in their
 * written order, never by the value's own shape: an enum field's atom becomes its name, a nested concept recurses, a
 * `json` field is kept as written, and `null` stays null. So a concept whose one field is named `value` gives
 * `{ value: "x" }`, never the atom reading `"x"`. The build checked the literal against the concept (`literalFits`).
 */
export function conceptData(value: Literal | Atom, fqn: string, document: Pick<ModelDocument, "concepts">): unknown {
  if (value === null) return null;
  const concept = conceptByFqn(document, fqn);
  const record = value as Record<string, Literal | Atom>;
  const data: Record<string, unknown> = {};
  for (const field of concept.fields) {
    const each = record[field.name]!;
    const printed = field.type === "concept" ? conceptData(each, field.concept!, document)
      : field.type === "json" ? each
      : isAtom(each as Literal | Atom) ? (each as Atom).value : each;
    // A field named `__proto__` is refused by the build; `defineProperty` keeps any other name an own key.
    Object.defineProperty(data, field.name, { value: printed, enumerable: true, configurable: true, writable: true });
  }
  return data;
}

/** A literal or atom as a TypeScript value of the attribute's type: an atom is its name as a string. */
function printValue(value: Literal | Atom, column: { type: Attribute["type"]; concept?: string }, document: Pick<ModelDocument, "concepts">): string {
  const type = column.type;
  // A concept is printed by its fields, never by the value's shape (`conceptData`).
  if (type === "concept") return JSON.stringify(conceptData(value, column.concept!, document));
  // A json value is data as written; an object with a lone string `value` is not an atom there.
  if (type === "json") return JSON.stringify(value);
  const plain = isAtom(value) ? value.value : value;
  const json = JSON.stringify(plain);
  const dated = type === "date" || type === "datetime" || type === "timestamp";
  return dated && (typeof plain === "string" || typeof plain === "number") ? `new ${globalAlias("Date")}(${json})` : json;
}

/**
 * The `always` blocks that apply to an action, in the order they are written: one that names the action's type or the
 * action, and one that names neither, which covers every action of the entity.
 */
export function alwaysFor(entity: Entity, action: Action): Always[] {
  return entity.always.filter((block) => alwaysCovers(block, action));
}

/**
 * The steps a generated action runs. A destroy returns nothing and writes nothing, so a `set` or a `load` has nothing to
 * act on: the build rejects one written for a destroy, declared or auto (`checkLifecycleLimits`), and the only ones left here come from an
 * `always` block with no scope, which covers every action and which a destroy skips. Shared with `mesh explain`, so the two agree.
 */
export function stepsFor(action: Action, steps: readonly Step[]): Step[] {
  if (action.kind !== "destroy") return [...steps];
  const out: Step[] = [];
  for (const step of steps) {
    if (step.kind === "set" || step.kind === "load") continue;
    if (step.kind === "when") {
      const inner = stepsFor(action, step.steps);
      if (inner.length) out.push({ ...step, steps: inner });
    } else out.push(step);
  }
  return out;
}

/** The stored column a member names: an attribute, or a belongs-to's key column. */
function columnOf(entity: Entity, name: string, position: SourcePosition): { name: string; type: Attribute["type"]; concept?: string; relation?: string } {
  const attribute = entity.attributes.find((a) => a.name === name);
  if (attribute) return attribute;
  const relation = entity.relationships.find((r) => r.name === name && r.keyColumn);
  if (relation) return { name: relation.keyColumn!, type: relation.keyType ?? "string", relation: relation.name };
  throw emitError("mesh_reference_unknown_member", `Unknown member &${name} in entity ${entity.fqn}`, position);
}

/** `NotFoundError as $NotFoundError`. */
const runtimeImport = (name: string) => `${name} as $${name}`;

/**
 * `set &x=({ input }) => input.x` for the member input `&x`: the one form ADR-0012 exempts from the null-to-required
 * error; when the caller omits `x`, the step is skipped and the stored value stays. The same holds for an action that
 * does not take `&x` at all (an `always` block shared by actions of which only some take it). An input argument that
 * happens to share the column's name is not the member input, nullable column or not: an omitted argument is no value,
 * as it is under any other name.
 */
function isPassthrough(action: Action, name: string, value: Expression): boolean {
  if (inputArgument(action, name)) return false;
  const tree = value.tree;
  return tree?.kind === "member" && tree.object.kind === "var" && tree.object.name === "input" && tree.name === name;
}

const KEY = "$key";

/**
 * The head of a create: `$changes`, the row to insert, and `$record`, the new instance the checks and the steps see.
 * Both are typed with the record's own columns, so a column named like a member of `Object.prototype`
 * (`toString`, `constructor`) is that column, never the inherited method. `pending` are the columns the input or a `set`
 * step fills later: both hold them as null until then. The row is not left without them: TypeScript gives every object
 * the members of `Object.prototype`, so an object without a `toString` key cannot be assigned to a type whose `toString`
 * is an optional string. `written` is an `integer` key, which the data layer gives when it writes the row: the row leaves
 * it out (the data layer is handed no value for it), and the instance holds it as null until the write.
 */
function createHead(lines: readonly { column: string; value: string }[], pending: readonly string[], written: readonly string[]): string[] {
  const entries = [...lines.map(({ column, value }) => `${propertyName(column)}: ${value},`), ...pending.map((column) => `${propertyName(column)}: null,`)];
  const nullable = (columns: readonly string[]) => columns.map((column) => `${propertyName(column)}: $Record[${JSON.stringify(column)}] | null`).join("; ");
  const without = (columns: readonly string[]) => `$Omit<$Record, ${columns.map((column) => JSON.stringify(column)).join(" | ")}>`;
  const changes = pending.length + written.length === 0 ? "$Record"
    : pending.length === 0 ? without(written)
    : `${without([...pending, ...written])} & { ${nullable(pending)} }`;
  if (written.length === 0) return [`const $changes: ${changes} = {`, ...entries, "};", `const $record: ${changes} = { ...$changes };`];
  const record = `${without([...pending, ...written])} & { ${nullable([...pending, ...written])} }`;
  return [`const $changes: ${changes} = {`, ...entries, "};",
    `const $record: ${record} = { ...$changes, ${written.map((column) => `${propertyName(column)}: null`).join(", ")} };`];
}

/** The actions view of one entity. Pure and synchronous; a model it cannot render is an `EmitError`. */
export function actionsView({ document, config }: EmitInput, entity: Entity): ActionsView {
  const recordName = classTypeName(entity);
  const key = entity.attributes.find((a) => a.primaryKey)!;
  const inputs = entityInputs(entity, document);
  const actions = effectiveActions(entity);
  const table = tableAccess(entity);
  const loader = hasLoader(entity);
  const ids = expressionIds(entity);
  const capabilities = dataCapabilities(config);
  /** The record-reading policy checks a guarded destroy's statement evaluates (ADR-0046, option B), over every action. */
  const guardedChecks = new Set<Expression>();
  const runtime = new Set<string>();
  const runtimeTypes = new Set<string>();
  const extraTypes = new Set<string>();
  let usesExpressions = false;
  const scopes = new Set<string>();
  let planUsed = false;
  let optionsUsed = false;
  let frameUsed = false;
  let readsLoad = false;
  let conditionsUsed = false;
  let readsClock = false;
  let tableOfUsed = false;
  let sortClassesUsed = false;
  let callerComputedUsed = false;
  /** The entity values the `relate` steps call, other than this file's own, imported from their actions files (`ActionsView.entityValueImports`). */
  const entityValues = new Map<string, { local: string; names: string; fromLiteral: string }>();
  // What a caller's filter and sort may do with each computed field they name (O6 (a)).
  const callerFields = callerComputed(document, entity);
  const readBodies: ReadBody[] = [];
  const idOf = (expression: Expression): string => {
    const id = ids.get(expression);
    if (id === undefined) throw emitError("mesh_emit_name", "An expression has no id", expression.position);
    return `$expressions[${JSON.stringify(id)}]`;
  };
  // ---- policies (M8): what the pre-check and the in-transaction phase print ---------------------
  /** `$authorizer("blog.Post", "publish", [...])`: the policies that cover the action, each function with where it runs (`record`). */
  const authorizerCall = (action: Action, covering: readonly Policy[], guarded: ReadonlySet<Expression> = new Set()): string => {
    runtime.add("authorizer");
    const specs = policySpecs(covering, (expression) => {
      usesExpressions = true;
      return idOf(expression);
    }, action.kind === "read" ? "read" : "write", (expression) => {
      // A read policy that reads the record is folded into the query: its condition literal, read when the policy runs;
      // a guarded destroy's record-reading check carries the literal its guard binds. Any other write check has none.
      if (action.kind !== "read" && !guarded.has(expression)) return undefined;
      conditionsUsed = true;
      return `() => $conditions[${JSON.stringify(ids.get(expression)!)}]`;
    });
    // A read's policies run marked with the frame: a `privileged` read made while one is evaluated throws.
    if (action.kind === "read") frameUsed = true;
    return `$authorizer(${JSON.stringify(entity.fqn)}, ${JSON.stringify(action.name)}, ${specs}${action.kind === "read" ? ", frame" : ""})`;
  };
  /** The scope the checks before the transaction see: no record yet, only `input`, `actor` and `context`. */
  const preScope = (inputValue: string, where: string) => {
    runtime.add("scope");
    runtime.add("readOnlyRecord");
    return `$scope({ input: $readOnlyRecord(${inputValue}, ${where}), actor: $actor, context: $context }, { clock: $clock })`;
  };
  // ---- end policies ----------------------------------------------------------------------------
  const methods = actions.map((action, index): ActionMethod => {
    const input = inputs[index]!;
    // The method is the action's name as written (`_archive`, `archive_`, `toString`): a declared name is an identifier.
    const name = action.name;
    const validator = input.validator;
    const base = {
      name,
      nameLiteral: JSON.stringify(name),
      labelLiteral: JSON.stringify(`${entity.fqn}#${action.name}`),
      inputType: input.name,
      generics: "",
      validator,
    };
    runtime.add("castInput");
    const keyRead = read("parsed", key.name);
    const keyObject = `{ ${propertyName(key.name)}: ${keyRead} }`;
    const notRun = (parts: string[]) => {
      if (entity.onLoad && action.kind !== "destroy") parts.push(`on:load ${entity.onLoad.name}`);
      return parts.length ? `Not run in this version: ${parts.join("; ")}` : null;
    };
    const covering = policiesCovering(entity, action);
    const where = JSON.stringify(`${entity.fqn}#${action.name}`);
    if (action.kind === "read") {
      // The body goes to `bind<Entity>Reads`, which `privileged` calls; the method evaluates the read's policies, then calls the body.
      // A read that takes `load` is generic in the names it lists: the result is the record with exactly those loaded.
      const loads = takesLoad(input);
      const { inputType, generics, returnType } = methodSignature(entity, action, input);
      // A caller's load runs the read policies of what it reaches, so a `belongs-to` it may not read is null; `privileged` runs none.
      const tx = txLoadTypes(entity);
      const txReturnType = loads ? `(L extends unknown ? ${tx.with}<${entityType(entity, "LoadNames")}<L>>[] : never)` : `${recordName}[]`;
      if (loads) {
        extraTypes.add(entityType(entity, "With"));
        extraTypes.add(tx.with);
        extraTypes.add(entityType(entity, "LoadNames"));
        extraTypes.add(entityType(entity, "LoadArg"));
        extraTypes.add(entityType(entity, "Loadable"));
      }
      // `policies` is true only from the read action below: a `privileged` read loads everything.
      // The read action casts the input for its policies and hands the result over as `cast` (R2-N4), so it is cast once.
      const castParam = `, cast?: $CastOutput<typeof ${validator}>`;
      const body = { name, inputType, generics,
        contextParam: loads ? `, context?: unknown, clock?: () => $Date, policies?: boolean${castParam}` : `, _context?: unknown, _clock?: () => $Date, _policies?: boolean${castParam}`,
        validator, returnType: txReturnType };
      // ---- policies (M8): a read's policies are a filter on the read (ADR-0022, lead ruling 2 of M8a) --------------
      optionsUsed = true;
      // Does a covering policy read the record? Then the policies are a condition on each row, folded into the query.
      const folded = covering.some((policy) => policyExpressions(policy).some(({ expression }) => readsRecord(expression, "read")));
      if (folded) {
        runtimeTypes.add("Where");
        tableOfUsed = true;
      }
      const preCheck = [
        "// pre-check: the read's policies, evaluated once before the read: a caller they do not admit gets no rows, never an error; a `Mesh.privileged` read skips them",
        "const $context = (context ?? {}) as unknown as { [key: string]: unknown };",
        "const $actor = $context.actor;",
        // the instant of the transaction the read joins, else its own, pinned on its first read.
        "const $clock = frame.clock(options.clock);",
        // The checks see the input as the action does, cast; an invalid input is reported as one, denied or not. With
        // `max-limit=`, the cast also refuses a larger `limit` and fills in the cap when none is given: before the
        // policies, so a denied caller gets that error too; the body reads `$parsed`, so the `limit` reaches the query.
        `const $parsed = await $castInput(layer, ${validator}, input${readCap(entity)});`,
        ...(folded
          ? [
            // A policy that reads the record is a condition on each row (M10): the checks that do not run first, and the
            // rest is bound and handed to the body, which folds it into the query; false is no row and no query.
            `const $rows = await ${authorizerCall(action, covering)}.rows(layer, ${preScope("$parsed as never", where)}, $tableOf);`,
            `if ($rows === false) return [] as unknown as ${returnType};`,
          ]
          : [`if (!(await ${authorizerCall(action, covering)}.filter(layer, ${preScope("$parsed as never", where)}))) return [] as unknown as ${returnType};`]),
      ];
      const differs = loads && tx.with !== entityType(entity, "With");
      const readsCall = `$reads.${name}(input, context, $clock, true, $parsed${folded ? ", $rows" : ""})`;
      // ---- end policies ----------------------------------------------------------------------------------------
      const method = { ...base, inputType, generics, returnType, txReturnType, contextName: "context", notRun: notRun([]), unsupported: null, usesParsed: false,
        statements: [], isRead: true, seamTarget: null, readsCall: differs ? `(await ${readsCall}) as unknown as ${returnType}` : readsCall, preCheck };
      // A caller's filter or sort by a computed field (O6 (a)): one that translates runs as SQL, `callerQuery` binding its
      // literal on the read's scope; a rollup or one Mesh runs in memory is refused before touching the database. What the
      // data layer gets as `filter` is the caller's less the computed fields given as `undefined`, which are left out.
      const hasComputed = callerFields.length > 0;
      const callerSql = callerFields.some((field) => field.kind === "translated");
      if (hasComputed) {
        runtime.add("callerQuery");
        callerComputedUsed = true;
      }
      // ---- SQL (M10): the read's own filter and sort run as SQL, beside the caller's filter, sort and paging ------
      // The filter is bound (its parameters computed in memory on the read's scope) and handed over as `where`; a filter
      // that folds to false or unknown returns no row without a query. The declared sort follows the caller's (O3) as `order`.
      const declared = Boolean(action.filter || action.sort);
      // The read builds its scope when something it binds reads it: a declared filter or sort, or a translated computed field.
      const scoped = declared || callerSql;
      const sql: string[] = [];
      let whereOption = "";
      let order = `sort: ${read("parsed", "sort")}`;
      let declaredKeys: string[] = [];
      if (scoped) {
        runtime.add("scope").add("readOnlyRecord").add("pinClock");
        sql.push(
          "const $context = (context ?? {}) as unknown as { [key: string]: unknown };",
          // One instant per call: the caller's (a `privileged` read inside an action carries the action's), else this read's own.
          "const $clock = clock ?? $pinClock(options.clock);",
          `const $s = $scope({ input: $readOnlyRecord(parsed as never, ${where}), actor: $context.actor, context: $context }, { clock: $clock });`,
        );
        if (action.filter) {
          runtime.add("bindCondition");
          conditionsUsed = true;
        }
        if (action.sort) {
          sortClassesUsed = true;
          declaredKeys = action.sort.map((key, index) => {
            const desc = key.direction === "desc";
            const attribute = entity.attributes.find((a) => a.name === key.member.name);
            if (attribute) return `{ column: ${JSON.stringify(attribute.name)}, class: ${JSON.stringify(valueClassOf(attribute.type) ?? "string")}, desc: ${desc} }`;
            conditionsUsed = true;
            return `{ literal: $conditions[${JSON.stringify(`read.${action.name}.sort.${index}`)}], desc: ${desc} }`;
          });
          if (!callerSql) {
            runtime.add("orderOf");
            order = `order: $orderOf($tableOf, ${read("parsed", "sort")}, $sortClasses, [${declaredKeys.join(", ")}], $s as never)`;
          }
        }
        // With a translated computed field, `callerQuery` gives the order (the caller's keys, then the declared ones) or
        // the caller's sort, whichever the call needs.
        if (callerSql) {
          sortClassesUsed = true;
          order = "sort: $caller.sort, order: $caller.order";
        }
        tableOfUsed = true;
      }
      // The caller's filter less what it leaves out; with a translated computed field, the filter or, when it compares
      // one, its condition, with the read's scope, the column classes and the declared sort keys.
      const callerCall = !hasComputed ? []
        : callerSql
          ? [`const $caller = $callerQuery(${JSON.stringify(entity.fqn)}, $callerComputed, parsed, { tableOf: $tableOf, scope: $s as never, classes: $sortClasses, layer${declaredKeys.length ? `, declared: [${declaredKeys.join(", ")}]` : ""} });`]
          : [`const $caller = $callerQuery(${JSON.stringify(entity.fqn)}, $callerComputed, parsed);`];
      // The caller's condition, the read's filter and, from the read action, its policies' condition (`rows`; absent from a
      // `Mesh.privileged` read), all of which must hold for a row: a part that is false or unknown for every row returns no
      // row with no query.
      const whereParts = [
        ...(callerSql ? ["$caller.where"] : []),
        ...(action.filter ? [`$bindCondition($tableOf, $conditions[${JSON.stringify(`read.${action.name}.filter`)}], $s as never)`] : []),
        ...(folded ? ["rows ?? true"] : []),
      ];
      if (callerSql) sql.push(...callerCall);
      if (whereParts.length) {
        runtime.add("allOf").add("whereFor");
        sql.push(`const $where = $allOf([${whereParts.join(", ")}]);`, `if ($where === false) return [] as unknown as ${txReturnType};`);
        whereOption = ", where: $whereFor(layer, $where)";
      }
      const query = [`filter: ${hasComputed ? "$caller.filter" : read("parsed", "filter")}${whereOption}`, order, `limit: ${read("parsed", "limit")}`, `offset: ${read("parsed", "offset")}`].join(", ");
      const select = `await tx.select(${table}, { ${query} })`;
      if (loads) {
        // The names were validated before the transaction opened. The rows are read, then loaded in the same transaction.
        runtime.add("loadRows");
        runtime.add("pinClock");
        planUsed = true;
        readsLoad = true;
      }
      if (scoped) readsClock = true;
      runtimeTypes.add("CastOutput");
      const rowsParam = folded ? ", rows?: $Where" : "";
      readBodies.push({ ...body, contextParam: `${scoped && !loads ? `, context?: unknown, clock?: () => $Date, _policies?: boolean${castParam}` : body.contextParam}${rowsParam}`, unsupported: null, usesParsed: true,
        statements: [
          ...(callerSql ? [] : callerCall),
          ...sql,
          ...(loads
            ? [
              `const $rows = (${select}) as ${recordName}[];`,
              `if (!parsed.load?.length) return $rows as unknown as ${txReturnType};`,
              ...(scoped ? [] : [
                "const $context = (context ?? {}) as unknown as { [key: string]: unknown };",
                // One instant per call: the caller's (a `privileged` read inside an action carries the action's), else this read's own.
                "const $clock = clock ?? $pinClock(options.clock);",
              ]),
              // From the read action, what the rows load runs the read policies of the entity it reaches.
              `return (await $loadRows($loadPlan, ${JSON.stringify(entity.fqn)}, tx, $rows, parsed.load, { actor: $context.actor, context: $context, clock: $clock, policies, frame, layer })) as unknown as ${txReturnType};`,
            ]
            : [`return (${select}) as ${recordName}[];`]),
        ] });
      return method;
    }

    // ---- create, update, destroy: the lifecycle --------------------------------------------------
    const blocks: { validate: ValidateItem[]; steps: Step[] }[] = [
      ...alwaysFor(entity, action).map((block) => ({ validate: block.validate, steps: block.do })),
      { validate: action.validate, steps: action.do },
    ];
    const checks = checksOf(blocks.flatMap((block) => block.validate));
    // Every function of the `validate` blocks that can run: the checks' and the conditions of the `when` lines that guard one.
    const validateFns = blocks.flatMap((block) => validateExpressions(block.validate));
    const writes = action.kind !== "destroy";
    const steps = stepsFor(action, blocks.flatMap((block) => block.steps));
    // ---- policies (M8): the checks that read the record run inside the transaction, before validate ----
    const recordPolicies = covering.flatMap((policy) => policyExpressions(policy).map(({ expression }) => expression)).filter((expression) => readsRecord(expression));
    const policyNeeds = [...new Set(recordPolicies.flatMap((expression) => expression.needs ?? []))].sort();
    // ---- end policies ------------------------------------------------------------------------------------------

    // What the checks read through a relationship or a computed field, loaded onto the record before they run.
    const checkNeeds = [...new Set(validateFns.flatMap((e) => e.needs ?? []))].sort();
    // Does the call need the stored row? An update always reads it (every update is read then write, ADR-0072);
    // a destroy reads it only when something in its body can see it.
    const reads = action.kind === "update" || checks.length > 0 || steps.length > 0 || recordPolicies.length > 0;
    // A destroy whose only reason to read is record-reading policy checks that translate runs as one guarded delete when
    // the data adapter declares policy-guards (ADR-0046, option B): the read path above stays in the generated code for a
    // seam that wants `before`, a permission question, a data layer without the guarded delete and a value the checks
    // compare with a column that the column cannot hold.
    const strategy = action.kind === "destroy" ? destroyStrategy(document, entity, action, capabilities) : undefined;
    const guarded = strategy?.strategy === "guarded";
    const guardedSet = new Set(strategy?.guarded.map(({ expression }) => expression) ?? []);
    if (guarded) {
      for (const expression of guardedSet) guardedChecks.add(expression);
      tableOfUsed = true;
      runtime.add("wantsChanges");
    }
    // The columns a `set` step assigns: a create may fill a required column from one (D04), from the top level of the body.
    const setColumns = new Set<string>();
    for (const step of steps)
      if (step.kind === "set")
        for (const { member } of step.assignments) setColumns.add(columnOf(entity, member.name, member.position).name);
    const { loadNames, maybeLoadNames, anyLoad } = writeLoads(steps);
    const stamped = entity.attributes.filter((a) => a.on === "update");
    // Does any function of the action read a relationship or computed field? Only then is something ever loaded onto the record.
    const anyNeeds = [...recordPolicies, ...validateFns, ...steps.flatMap(function expressionsOf(step): (Expression | undefined)[] {
      if (step.kind === "set") return step.assignments.map(({ value }) => (isExpression(value) ? value : undefined));
      if (step.kind === "when") return [step.condition, ...step.steps.flatMap(expressionsOf)];
      return step.kind === "run" || step.kind === "publish" ? [step.fn] : [];
    })].some((expression) => (expression?.needs?.length ?? 0) > 0);

    // What the body ends up using decides what is declared before it; the statements come first and the declarations after.
    const used = { scope: false, load: false, now: false, plan: false, options: false };
    const head: string[] = [];
    const body: string[] = [];
    const emit = (...lines: string[]) => body.push(...lines);
    /** `$expressions["id"]($s)`, or with the scope after the write. */
    const call = (expression: Expression, scope = "$s") => { used.scope = true; usesExpressions = true; return `${idOf(expression)}(${scope})`; };
    const loadFor = (paths: readonly string[], record = "$record", options = "$load") => {
      if (!paths.length) return;
      used.load = true;
      used.plan = true;
      runtime.add("loadInto");
      emit(`await $loadInto($loadPlan, ${JSON.stringify(entity.fqn)}, tx, ${record}, ${JSON.stringify(paths)}, ${options});`);
    };
    // A `when` that holds a step after the write keeps what its condition gave, so that step runs after the write only if it held.
    const whenFlags = new Map<Step, string>();
    const flagWhens = (list: readonly Step[]) => {
      for (const step of list)
        if (step.kind === "when") {
          if (hasAfterWrite(step.steps)) whenFlags.set(step, `$when${whenFlags.size}`);
          flagWhens(step.steps);
        }
    };
    flagWhens(steps);

    // The member inputs (`&x`), applied to the record once the checks have passed: the checks see `self` as it is.
    const applied: string[] = [];
    if (action.kind === "create") {
      // the new instance: its key, the defaults, the stamped timestamps and null where nothing fills it yet
      head.push("// plan: a create is one insert; nothing is read first");
      // With no check or step, nothing sees the instance before the input, so the row is built with the input in it.
      // A `relate` runs after the insert and sees the stored row, not the instance.
      const seen = checks.length > 0 || steps.some((step) => step.kind !== "relate");
      const accepted = new Map<string, { value: string; given: string }>();
      for (const field of input.fields) {
        if (field.derived || inputArgument(action, field.attribute.name)) continue;
        const column = columnOf(entity, field.attribute.name, field.attribute.position).name;
        const value = read("parsed", field.attribute.name);
        const present = given(field.attribute.name);
        accepted.set(column, { value, given: present });
        if (seen) applied.push(`if (${present}) ${read("$changes", column)} = ${read("$record", column)} = ${value};`);
      }
      const lines: { column: string; value: string }[] = [];
      // What the record type says is set but the instance does not hold yet: null on the row and on `$record` (`createHead`).
      const pending: string[] = [];
      // An `integer` key the data layer gives when it writes the row: left out of the row, null on `$record` (`createHead`).
      const written: string[] = [];
      const fill = (column: string, position: SourcePosition, rules: {
        key: "filled" | "written" | null; stamped: boolean; fallback: string | undefined; nullable: boolean }) => {
        // A `uuid` or `string` key is filled now, so `self.id` is known to the checks and the steps; the data layer gives
        // an `integer` key (the next one) when it writes the row, so until then it is null.
        if (rules.key === "filled") { runtime.add("uuidv7"); lines.push({ column, value: "$uuidv7()" }); return; }
        if (rules.key === "written") { written.push(column); return; }
        let fallback: string | undefined;
        if (rules.stamped) { fallback = "$now"; used.now = true; }
        else if (rules.fallback !== undefined) fallback = rules.fallback;
        else if (rules.nullable) fallback = "null";
        const provided = seen ? undefined : accepted.get(column);
        if (provided !== undefined) lines.push({ column, value: fallback === undefined ? provided.value : `${provided.given} ? ${provided.value} : ${fallback}` });
        else if (fallback !== undefined) lines.push({ column, value: fallback });
        // The input fills it after the checks, or a `set` step does before the row is inserted.
        else if (accepted.has(column) || setColumns.has(column)) pending.push(column);
        else throw emitError("mesh_emit_unfillable",
          `Create action :${action.name} of ${entity.fqn} cannot fill \`${column}\`: it is not accepted, has no default and is not nullable`,
          position, `Accept &${column} in the action's input, give it a default, make it nullable or fill it with a \`set\` step`);
      };
      for (const attribute of entity.attributes)
        fill(attribute.name, attribute.position, {
          key: attribute.primaryKey ? (filledKey(attribute.type) ? "filled" : "written") : null,
          stamped: attribute.on !== undefined,
          fallback: attribute.default === undefined ? undefined : printValue(attribute.default, attribute, document),
          nullable: attribute.nullable,
        });
      for (const relation of entity.relationships)
        if (relation.keyColumn)
          fill(relation.keyColumn, relation.position, { key: null, stamped: false, fallback: undefined, nullable: relation.nullable });
      head.push(...createHead(lines, pending, written));
    } else {
      head.push(reads
        ? "// plan: read the row under the write lock, check, apply the input, change it, write it (every update is a read then a write)"
        : "// plan: nothing in the body can see the record, so the row is deleted without being read, unless a seam wants it: then it is read under the lock first, so the seam gets `before`");
      head.push(`const ${KEY} = ${keyObject};`);
      runtime.add("NotFoundError");
      if (!reads) {
        runtime.add("wantsChanges");
        head.push(`const $before = $wantsChanges(options.seams) ? await tx.selectByKeyForUpdate(${table}, ${KEY}) : undefined;`);
        head.push(`if ($wantsChanges(options.seams) && $before === undefined) throw new $NotFoundError(${JSON.stringify(entity.fqn)}, ${KEY});`);
      }
      if (reads) {
        // The data layer returns an untyped row; it is the stored record, typed as one so that every column is itself.
        head.push(`const $before = (await tx.selectByKeyForUpdate(${table}, ${KEY})) as $Record | undefined;`);
        head.push(`if ($before === undefined) throw new $NotFoundError(${JSON.stringify(entity.fqn)}, ${KEY});`);
        // the stored record, as the checks see it; the accepted input is applied after them
        head.push(...(writes ? ["const $changes: $Partial<$Record> = {};"] : []), "const $record: $Record = { ...$before };");
        for (const field of input.fields.slice(1)) {
          if (field.query || field.derived || inputArgument(action, field.attribute.name)) continue;
          const column = columnOf(entity, field.attribute.name, field.attribute.position);
          const value = read("parsed", field.attribute.name);
          applied.push(`if (${given(field.attribute.name)}) ${writes ? `${read("$changes", column.name)} = ` : ""}${read("$record", column.name)} = ${value};`);
        }
      }
    }

    // ---- policies (M8): the checks that read the record, before validate ------------------------------------
    if (recordPolicies.length > 0) {
      emit("// policies: the checks that read the record run here, on the locked row (on a create, the new instance before the input), before validate, so a caller who may not run the action is told so and never which check their input fails");
      loadFor(policyNeeds, "$record", action.kind === "create" ? "{ ...$load, newInstance: true }" : "$load");
      used.scope = true;
      runtime.add("checkScope");
      emit("await $policies.inside($checkScope($s));");
    }
    // ---- end policies ------------------------------------------------------------------------------------------

    // lock (ADR-0100): the caller's version against the stored one, after the policies that read the record and before
    // validate, reported alone; the row is locked, so it cannot change before the write. The issue's label is `lock`, not
    // null: a null label is a cast's (shape) issue, and a stale version is a content failure.
    const lock = lockOf(entity, action);
    if (lock) {
      const member = lock.step.member.name;
      const sent = read("parsed", lock.field);
      const stored = read("$before", member);
      const line = `${lock.step.position.file}:${lock.step.position.line}`;
      const source = `{ file: ${JSON.stringify(lock.step.position.file)}, line: ${lock.step.position.line}, column: ${lock.step.position.column + 1} }`;
      const message = `\`the record changed since it was read: ${member} is \${${stored}}, and the call expected \${${sent}}\``;
      runtime.add("InvalidInputError");
      emit(`// lock &${member} (${line}): the caller must have read the stored ${member}; the row is locked, so it cannot change before the write`);
      emit(`if (${lock.step.optional ? `${sent} != null && ` : ""}${sent} !== ${stored})`);
      emit(`  throw new $InvalidInputError([{ label: "lock", code: "expected_version", path: [${JSON.stringify(lock.field)}], message: ${message}, source: ${source}, details: { ${propertyName(lock.field)}: ${sent}, ${propertyName(`actual${lock.field.slice("expected".length)}`)}: ${stored} } }]);`);
    }

    // validate
    if (checks.length > 0) {
      emit("// validate: every check runs, and every failed check is reported together");
      runtime.add("InvalidInputError");
      runtime.add("runCheck");
      runtime.add("checkScope");
      runtimeTypes.add("Issue");
      emit("const $issues: $Issue[] = [];");
      // A check sees no `before`: `self` there is the record before the input.
      emit("const $checks = $checkScope($s);");
      // On a create the record is the new instance: a required relationship the input has not filled yet is null on it.
      loadFor(checkNeeds, "$record", action.kind === "create" ? "{ ...$load, newInstance: true }" : "$load");
      const runCheck = (check: Check) => {
        used.scope = true;
        usesExpressions = true;
        const source = `{ file: ${JSON.stringify(check.position.file)}, line: ${check.position.line}, column: ${check.position.column + 1} }`;
        const parts = [
          `label: ${JSON.stringify(check.label)}`,
          `code: ${JSON.stringify(check.code)}`,
          // Only a message function names its entity (in the error it can cause); text needs nothing more.
          ...(typeof check.message === "string" ? [] : [`entity: ${JSON.stringify(entity.fqn)}`]),
          `message: ${typeof check.message === "string" ? JSON.stringify(check.message) : idOf(check.message)}`,
          `source: ${source}`,
          `that: ${idOf(check.that)}`,
          ...(check.when ? [`when: ${idOf(check.when)}`] : []),
          ...(check.details ? [`details: ${idOf(check.details)}`] : []),
        ];
        emit(`await $runCheck($issues, $checks, { ${parts.join(", ")} });`);
      };
      // A `when` line in `validate` is one `if` around its lines: its condition runs once, and false or unknown skips them.
      const emitValidate = (list: readonly ValidateItem[]) => {
        for (const item of list) {
          if (!isCheckGroup(item)) { runCheck(item); continue; }
          // An empty `when` line guards nothing, so nothing runs for it.
          if (isEmptyGroup(item)) continue;
          emit(`if (await ${call(item.condition, "$checks")}) {`);
          emitValidate(item.lines);
          emit("}");
        }
      };
      for (const block of blocks) emitValidate(block.validate);
      emit("if ($issues.length > 0) throw new $InvalidInputError($issues);");
    }

    // apply the input: the caller's values over the record the checks saw; a field the caller did not send keeps its value
    if (applied.length > 0) {
      emit("// the input: the member inputs the caller sent, applied now that the checks have passed", ...applied);
      // What the checks and the policies loaded was worked out from the record before the input.
      if (checkNeeds.length > 0 || policyNeeds.length > 0) {
        used.plan = true;
        runtime.add("unloadFrom");
        emit(`$unloadFrom($loadPlan, ${JSON.stringify(entity.fqn)}, $record);`);
      }
    }

    // do
    const target = (column: string) => (writes ? `${read("$changes", column)} = ${read("$record", column)}` : read("$record", column));
    const emitSteps = (list: readonly Step[]) => {
      for (const step of list) {
        if (step.kind === "set") {
          for (const { member, value } of step.assignments) {
            const column = columnOf(entity, member.name, member.position);
            if (isExpression(value)) {
              loadFor(value.needs ?? []);
              const nullable = column.relation ? entity.relationships.find((r) => r.name === column.relation)!.nullable : entity.attributes.find((a) => a.name === column.name)!.nullable;
              if (isPassthrough(action, member.name, value)) {
                // `set &x=({ input }) => input.x`: the caller omitted x, so the stored value stays (ADR-0012).
                // A null for a required column is the caller's mistake, so it is an invalid input and not a database error.
                if (nullable || !writes) emit(`{ const $value = await ${call(value)}; if ($value !== undefined) ${target(column.name)} = $value; }`);
                else {
                  runtime.add("InvalidInputError");
                  const issue = `{ label: null, code: "required", path: [${JSON.stringify(member.name)}], message: ${JSON.stringify(`${member.name} is required and cannot be null`)}, source: null, details: null }`;
                  emit(`{ const $value = await ${call(value)}; if ($value === null) throw new $InvalidInputError([${issue}]); if ($value !== undefined) ${target(column.name)} = $value; }`);
                }
              } else if (nullable || !writes) {
                emit(`{ const $value = await ${call(value)}; ${target(column.name)} = $value === undefined ? null : $value; }`);
              } else {
                // A required column cannot take "no value": say which step produced it, with its line, instead of a constraint error from the database.
                runtime.add("FrameworkError");
                const where = `${value.position.file}:${value.position.line}:${value.position.column + 1}`;
                emit(`{ const $value = await ${call(value)}; if ($value === undefined || $value === null) throw new $FrameworkError("mesh_authored_invalid_result", ${JSON.stringify(`set &${member.name} (${where}) produced no value, and ${column.relation ? `the relationship ${member.name}` : member.name} is required`)}); ${target(column.name)} = $value; }`);
              }
            } else emit(`${target(column.name)} = ${printValue(value, column, document)};`);
          }
          // What was loaded was worked out from columns this step has just changed.
          if (anyNeeds) {
            used.plan = true;
            runtime.add("unloadFrom");
            emit(`$unloadFrom($loadPlan, ${JSON.stringify(entity.fqn)}, $record);`);
          }
        } else if (step.kind === "when") {
          loadFor(step.condition.needs ?? []);
          const flag = whenFlags.get(step);
          if (flag === undefined) emit(`if (await ${call(step.condition)}) {`);
          else {
            emit(`${flag} = !!(await ${call(step.condition)});`);
            if (!hasBeforeWrite(step.steps)) continue;
            emit(`if (${flag}) {`);
          }
          emitSteps(step.steps);
          emit("}");
        } else if (step.kind === "load") {
          emit(step.members.map((member) => `$loads.add(${JSON.stringify(member.name)});`).join(" "));
        } else if (step.kind === "run" && step.after !== "write") {
          loadFor(step.fn.needs ?? []);
          emit(`await ${call(step.fn)};`);
        }
      }
    };
    /** The `run [after=:write]` steps, in written order, under the `when` blocks they were written in. */
    const emitAfterWrite = (list: readonly Step[], record: string) => {
      for (const step of list) {
        if (step.kind === "when" && whenFlags.has(step)) {
          emit(`if (${whenFlags.get(step)}) {`);
          emitAfterWrite(step.steps, record);
          emit("}");
        } else if (step.kind === "run" && step.after === "write") {
          loadFor(step.fn.needs ?? [], record);
          emit(`await ${call(step.fn, "$after")};`);
        } else if (step.kind === "publish") {
          // The function builds the event; `$publishEvent` checks it is an instance of a declared event, runs the
          // project's `metadata` and appends the row in this transaction. Application code (`metadata`) runs in it, so
          // what it calls resolves with plain values, as in the afterWrite seam.
          loadFor(step.fn.needs ?? [], record);
          runtime.add("publishEvent");
          optionsUsed = true;
          const where = `${step.fn.position.file}:${step.fn.position.line}:${step.fn.position.column + 1}`;
          const publishTarget = `{ entity: ${JSON.stringify(entity.fqn)}, action: ${JSON.stringify(action.name)}, key: { ${propertyName(key.name)}: ${read(record, key.name)} }, at: ${JSON.stringify(where)} }`;
          emit(`{ const $event = await ${call(step.fn, "$after")}; await frame.plain(() => $publishEvent(tx, options.events, ${publishTarget}, $event, $context, $clock)); }`);
        } else if (step.kind === "relate") {
          // The children follow the caller's list through the target's own actions, with the caller's context, in this
          // transaction: the current ones are those a load gives the caller (the target's read policies run), so a child
          // the caller cannot read is neither listed nor destroyed (ADR-0100, "The relate step").
          const field = input.fields.find((candidate) => candidate.related?.step === step)!;
          const related = field.related!;
          let value = "$entityValue";
          if (!related.self) {
            const local = entityLocal(related.target, "value");
            entityValues.set(local, { local, names: `${classTypeName(related.target)} as ${local}`, fromLiteral: fromLiteral(entity, `${entityPath(related.target)}.actions`) });
            value = local;
          }
          used.load = true;
          used.plan = true;
          runtime.add("loadRows");
          runtime.add("relateRows");
          runtimeTypes.add("Row");
          const name = step.relationship.name;
          const position = step.position;
          const source = `{ file: ${JSON.stringify(position.file)}, line: ${position.line}, column: ${position.column + 1} }`;
          const loaded = `((await $loadRows($loadPlan, ${JSON.stringify(entity.fqn)}, tx, [$stored], [${JSON.stringify(name)}], { ...$load, policies: true }))[0] as unknown as { readonly ${propertyName(name)}: readonly $Row[] })`;
          const parts = [
            `where: ${JSON.stringify(`${entity.fqn}#${name}`)}`,
            `field: ${JSON.stringify(name)}`,
            `key: ${JSON.stringify(related.key.name)}`,
            `uuidKey: ${related.key.type === "uuid"}`,
            `source: ${source}`,
            `current: async () => ${read(loaded, name)}`,
            ...(step.destroy ? [`destroy: (key) => ${read(value, step.destroy.name)}(key, ...[context])`] : []),
            ...(step.update ? [`update: (item) => ${read(value, step.update.name)}(item, ...[context])`] : []),
            ...(step.create ? [`create: (item) => ${read(value, step.create.name)}({ ...item, ${propertyName(related.inverse)}: ${read("$stored", key.name)} as $Record[${JSON.stringify(key.name)}] }, ...[context])`] : []),
          ];
          emit(`// relate &${name} (${position.file}:${position.line}): the rows of ${name} follow the caller's list, through ${typeName(related.target.name, related.target.position)}'s own actions and policies`);
          emit(`await $relateRows({ ${parts.join(", ")} }, ${read("parsed", name)});`);
        }
      }
    };
    if (anyLoad) emit("const $loads = new $Set<string>();");
    if (hasBeforeWrite(steps) || whenFlags.size > 0) {
      emit("// do: the steps run in written order, each seeing the record as the ones before it left it");
      emit(...[...whenFlags.values()].map((flag) => `let ${flag} = false;`));
      emitSteps(steps);
    }

    // data layer, commit
    const { returnType } = methodSignature(entity, action, input);
    emit("// data layer");
    if (action.kind === "create") {
      emit(`const $stored = await tx.insert(${table}, $changes);`);
    } else if (action.kind === "update") {
      for (const attribute of stamped) { used.now = true; emit(`${read("$changes", attribute.name)} = $now;`); }
      // The lock writes its member: the stored value plus 1, after every step before the write (which saw the stored one).
      if (lock) emit(`${read("$changes", lock.step.member.name)} = ${read("$record", lock.step.member.name)} = ${read("$before", lock.step.member.name)} + 1;`);
      if (used.scope) {
        // A call a function made before this write may have changed this very row; the action must not write after deciding on a stale copy.
        runtime.add("writeCount");
        runtime.add("checkUnchanged");
        head.push("const $writes = $writeCount(tx);");
        emit("// a call made before this write must not have changed this row: the checks and steps above decided on the row as read");
        emit(`await $checkUnchanged(tx, $writes, ${table}, ${KEY}, $before, ${where});`);
      }
      emit(`const $stored = await tx.updateByKey(${table}, ${KEY}, $changes);`);
      emit(`if ($stored === undefined) throw new $NotFoundError(${JSON.stringify(entity.fqn)}, ${KEY});`);
    } else {
      emit(`if (!(await tx.deleteByKey(${table}, ${KEY}))) throw new $NotFoundError(${JSON.stringify(entity.fqn)}, ${KEY});`);
    }
    runtime.add("noteWrite");
    emit("$noteWrite(tx);");
    runtime.add("recordWrite");
    optionsUsed = true;
    const seamTarget = `{ entity: ${JSON.stringify(entity.fqn)}, action: ${JSON.stringify(action.name)} }`;
    emit("// seam: afterWrite runs here, inside the transaction, before the steps marked after=:write; application code, so what it calls resolves with plain values");
    emit(`await frame.plain(() => $recordWrite(tx, options.seams, ${seamTarget}, ${action.kind === "create" ? "null" : guarded ? "$seen ?? null" : reads ? "$before" : "$before ?? null"}, ${writes ? "$stored" : "null"}, parsed, context));`);
    let result = "$stored";
    // after the write: still inside the transaction, with the stored record (a destroy: the row as it was) as `self`
    if (hasAfterWrite(steps)) {
      const record = writes ? "$written" : "$record";
      // A `relate` reads `$stored` and no scope: `$written` and `$after` are declared only for the steps that run a function.
      if (needsAfterScope(steps)) {
        runtime.add("readOnlyRecord");
        runtime.add("rescope");
        if (writes) {
          runtimeTypes.add("Row");
          emit("// after the write: the steps marked after=:write run here, inside the transaction, and see the stored record as self");
          emit("const $written: $Row = { ...$stored };");
        } else emit("// after the write: the steps marked after=:write run here, inside the transaction, and see the deleted row as it was as self");
        if (loader) {
          used.plan = true;
          runtime.add("guarded");
          emit(`const $after = $rescope($s, { self: $readOnlyRecord($guarded($loadPlan, ${JSON.stringify(entity.fqn)}, ${record}, "action function"), ${where}) });`);
        } else emit(`const $after = $rescope($s, { self: $readOnlyRecord(${record}, ${where}) });`);
      }
      emitAfterWrite(steps, record);
      if (writes) {
        // A step after the write may have changed the row through an entity call: the result is the row as the steps left it.
        runtime.add("FrameworkError");
        emit("// the result: the row as the steps after the write left it, read again by key");
        emit(`const $result = await tx.selectByKey(${table}, { ${propertyName(key.name)}: ${read("$stored", key.name)} });`);
        emit(`if ($result === undefined) throw new $FrameworkError("mesh_record_deleted_by_step", ${JSON.stringify(`${entity.fqn}#${action.name}: a step after the write deleted the row this action returns`)});`);
        result = "$result";
      }
    }
    // The transaction commits when this callback returns. The typed result carries anything a `load` step named.
    if (writes) {
      if (anyLoad) {
        runtime.add("loadRows");
        used.load = true;
        used.plan = true;
        emit("// still inside the transaction: the result, with what a load step named");
        if (loadNames.length || maybeLoadNames.length) {
          extraTypes.add(entityType(entity, "With"));
          if (maybeLoadNames.length) extraTypes.add(entityType(entity, "Loadable"));
        }
        // The caller gets the result, so what it loads runs the read policies of the entity it reaches.
        emit(`return (await $loadRows($loadPlan, ${JSON.stringify(entity.fqn)}, tx, [${result}], [...$loads], { ...$load, policies: true }))[0] as unknown as ${returnType};`);
      } else emit(`return ${result} as ${recordName};`);
    }

    // The declarations the body turned out to need, in front of it. The pre-check reads the context and the clock before
    // the transaction opens, so they are declared there, and the transaction's functions read the same instant.
    const prelude: string[] = [];
    used.options = true;
    // One instant per transaction: the policies, the scope's `%.now`, the `$now` stamps, the `load` step, every
    // `Mesh.privileged` read and every action the call makes inside its transaction read it.
    if (used.now) prelude.push("const $now = $clock();");
    const afterHead: string[] = [];
    if (used.load) afterHead.push("const $load = { actor: $actor, context: $context, clock: $clock, frame, layer };");
    if (used.scope) {
      runtime.add("scope");
      // An update or a destroy reads a stored record, so `before` is never null for its functions.
      const stored = action.kind !== "create";
      const scopeAlias = stored ? "$StoredScope" : "$Scope";
      scopes.add(stored ? `${entityLocal(entity, "StoredScope")} as $StoredScope` : `${entityLocal(entity, "Scope")} as $Scope`);
      runtime.add("readOnlyRecord");
      if (loader) {
        used.plan = true;
        runtime.add("guarded");
        afterHead.push(`const $self = $readOnlyRecord($guarded($loadPlan, ${JSON.stringify(entity.fqn)}, $record, "action function"), ${where});`);
      } else afterHead.push(`const $self = $readOnlyRecord($record, ${where});`);
      // `before` holds the stored columns only: a relationship or computed field read on it throws instead of coming back undefined.
      const beforeView = action.kind === "create" ? "null"
        : loader ? `$readOnlyRecord($guarded($loadPlan, ${JSON.stringify(entity.fqn)}, $before, "before"), ${where}) as unknown as ${recordName}`
          : `$readOnlyRecord($before, ${where}) as unknown as ${recordName}`;
      afterHead.push(`const $s = $scope({ self: $self, input: $readOnlyRecord(parsed, ${where}), actor: $actor, context: $context, before: ${beforeView} }, { clock: $clock }) as unknown as ${scopeAlias}<${input.name}>;`);
    }
    if (used.plan) planUsed = true;
    if (used.options) optionsUsed = true;

    const opening = "// transaction: opens here; what follows commits together or not at all";
    let statements = [opening, ...prelude, ...head, ...afterHead, ...body];
    if (guarded) {
      // The read path, built as for any read-first destroy, runs inside the `if`; the guarded delete in the `else`.
      const [, keyLine, ...readHead] = head;
      const written = body.indexOf("$noteWrite(tx);");
      const notFound = `throw new $NotFoundError(${JSON.stringify(entity.fqn)}, ${KEY});`;
      statements = [
        opening,
        ...prelude,
        "// plan: the policy checks that read the record are checked by the delete statement itself (ADR-0046, option B); the row is read under the lock first only when a seam wants `before`, a permission question asks, the data layer has no guarded delete, or a value the checks compare with a column is one the column cannot hold (the guard is then null)",
        keyLine!,
        "let $seen: $Record | undefined;",
        "const $guard = $wantsChanges(options.seams) || $policies.answering || !tx.deleteByKeyGuarded ? null : $policies.guard($preScope, $tableOf);",
        "if ($guard === null) {",
        "// read the row under the write lock, run the policies on it in memory, then delete it",
        ...readHead,
        ...afterHead,
        ...body.slice(0, written),
        "$seen = $before;",
        "} else {",
        "// one delete: it fails as forbidden inside the database when the checks that read the record deny, and deletes nothing",
        `const $deleted = $guard === undefined ? await tx.deleteByKey(${table}, ${KEY}) : await $policies.statement(() => tx.deleteByKeyGuarded!(${table}, ${KEY}, $guard));`,
        `if (!$deleted) ${notFound}`,
        "}",
        ...body.slice(written),
      ];
    }
    // ---- policies (M8): the pre-check, before the transaction opens -------------------------------------------
    const preCheck = [
      "// pre-check: every policy that covers the action must pass; the checks that read only actor, context and input run here, once, before any seam, so a denial writes nothing, takes no lock and runs no seam",
      "const $context = (context ?? {}) as unknown as { [key: string]: unknown };",
      "const $actor = $context.actor;",
      // the instant of the transaction the call joins, else its own, pinned on its first read.
      "const $clock = frame.clock(options.clock);",
      `const $policies = ${authorizerCall(action, covering, guardedSet)};`,
      // A guarded destroy binds its guard on the scope the pre-check saw.
      ...(guarded
        ? [`const $preScope = ${preScope("parsed", where)};`, "await $policies.before(layer, $preScope);"]
        : [`await $policies.before(layer, ${preScope("parsed", where)});`]),
    ];
    // ---- end policies ------------------------------------------------------------------------------------------
    // The working copy of the record is declared only when something reads it.
    const declared = statements.findIndex((line) => line.startsWith("const $record:"));
    if (declared >= 0 && !statements.some((line, at) => at !== declared && /\$record\b/.test(withoutStrings(line)))) statements.splice(declared, 1);
    runtime.add("runAction");
    frameUsed = true;
    return { ...base, returnType, txReturnType: returnType, contextName: "context", notRun: notRun([]), unsupported: null, usesParsed: true, statements, isRead: false, seamTarget, readsCall: null, preCheck };
  });
  // What `Mesh.privileged(<Entity>)` returns, and the entity value and those reads as a function of an entity file sees them,
  // every result deeply read-only. Written out, not mapped, because a read is generic in the names its `load`
  // lists and a mapped type would erase that; a read's read-only result is the read-only record intersected with the
  // read-only loaded members, since a deep-readonly conditional type over the generic `L` cannot be related to its twin.
  const txTypes = txLoadTypes(entity);
  const readOnly = (method: ActionMethod, loadable: string, returnType: string) => method.isRead && method.generics
    ? `(L extends unknown ? readonly ($DeepReadonly<${recordName}> & $Pick<$DeepReadonly<${loadable}>, ${entityType(entity, "LoadNames")}<L>>)[] : never)`
    : returnType === "void" ? "void" : `$DeepReadonly<${returnType}>`;
  const reads = methods.filter((method) => method.isRead);
  if (reads.some((method) => method.generics)) extraTypes.add(txTypes.loadable);
  const privilegedMembers = reads.map((method) => `${method.name}${method.generics}(input: ${method.inputType}, context?: $ActionContext): $Promise<${method.txReturnType}>;`);
  const privilegedReadOnlyMembers = reads.map((method) => `${method.name}${method.generics}(input: ${method.inputType}, context?: $ActionContext): $Promise<${readOnly(method, txTypes.loadable, method.txReturnType)}>;`);
  const readOnlyMembers = methods.map((method) => `${method.name}${method.generics}(input: ${method.inputType}, ...context: $ContextArgument): $Promise<${readOnly(method, entityType(entity, "Loadable"), method.returnType)}>;`);
  if (readBodies.length) frameUsed = true;
  // The load function lives here, beside the entity value, so the barrel re-exports both from this file; it reads the plan
  // from the load file, which imports no actions file.
  const loadFunction: LoadFunction | null = loader
    ? { name: loaderName(entity), loadable: entityType(entity, "Loadable"), with: txTypes.with, entityLiteral: JSON.stringify(entity.fqn) }
    : null;
  if (loadFunction) {
    runtime.add("loadRows");
    runtimeTypes.add("DataOperations").add("LoadOptions");
    extraTypes.add(loadFunction.loadable).add(loadFunction.with);
    planUsed = true;
  }
  // ---- SQL (M10): what the read bodies above bind their conditions with -------------------------------------------
  // `$tableOf` resolves each entity a condition's hops reach to its table (the literals name them by FQN), and
  // `$sortClasses` gives the class of each column a caller may sort by, for `orderOf`.
  const moduleLines: string[] = [];
  if (tableOfUsed) {
    const reached = new Set<string>();
    for (const place of [...sqlPositions(document, entity), ...policyConditions(document, entity)]) {
      const lowered = place.lower();
      if (lowered.ok) hopTables(lowered.lowered.tree, reached);
    }
    for (const expression of guardedChecks) {
      const lowered = lowerCondition(document, entity, expression, { mode: "write" });
      if (lowered.ok) hopTables(lowered.lowered.tree, reached);
    }
    if (callerComputedUsed) for (const field of callerFields) if (field.kind === "translated") hopTables(field.lowered.tree, reached);
    const entries = [...reached].sort().map((fqn) => `${JSON.stringify(fqn)}: ${tableAccess(document.entities.find((candidate) => candidate.fqn === fqn)!)}`);
    runtimeTypes.add("TableHandle").add("TableOf");
    moduleLines.push(`/** The table of each entity the conditions of this file's reads${guardedChecks.size ? " and guarded deletes" : ""} reach, by FQN. */`,
      `const $tableOf: $TableOf = (fqn) => (${entries.length ? `{ ${entries.join(", ")} }` : "{}"} as { readonly [fqn: string]: $TableHandle })[fqn]!;`);
  }
  // Both maps end in `as const`: a key named like a member of Object (`toString`) would otherwise take that member's type
  // as its context, and its string would widen to `string`.
  if (sortClassesUsed) {
    runtimeTypes.add("ValueClass");
    const columns = queryColumns(entity).filter((column) => !entity.computed.some((field) => field.name === column.name));
    moduleLines.push("/** How each column a caller may filter and sort by is stored, for the order and the conditions a read hands the data layer. */",
      `const $sortClasses: { readonly [name: string]: $ValueClass } = { ${columns.map((column) => `${propertyName(column.name)}: ${JSON.stringify(valueClassOf(column.type) ?? "string")}`).join(", ")} } as const;`);
  }
  if (callerComputedUsed) {
    runtimeTypes.add("CallerComputed");
    const entries = callerFields.map((field) => {
      if (field.kind !== "translated") return `${propertyName(field.column.name)}: ${JSON.stringify(field.kind)}`;
      conditionsUsed = true;
      return `${propertyName(field.column.name)}: { class: ${JSON.stringify(valueClassOf(field.column.type) ?? "string")}, literal: () => $conditions[${JSON.stringify(`computed.${field.column.name}`)}] }`;
    });
    moduleLines.push("/** What a caller's filter and sort may do with each computed field: translate its condition literal, read when a read runs, or refuse it. */",
      `const $callerComputed: { readonly [name: string]: $CallerComputed } = { ${entries.join(", ")} } as const;`);
  }
  // ---- end SQL ------------------------------------------------------------------------------------------------------
  const view = {
    entityFile: entityFileComment(entity),
    hasActions: methods.length > 0,
    bindName: entityFunction(entity, "bind"),
    entityName: recordName,
    fqnLiteral: JSON.stringify(entity.fqn),
    readsBindValue: readBodies.length ? `${entityFunction(entity, "bind", "Reads")} as $EntityReadsBind<$Privileged>` : "null",
    runtimeValues: [...runtime, "entity", ...(methods.length ? ["NO_FRAME"] : [])].sort(compareCode).map(runtimeImport),
    runtimeTypes: [...runtimeTypes].sort(compareCode).map((name) => `${name} as $${name}`),
    typeImports: [...extraTypes, ...(methods.length ? inputs.map((input) => input.name) : [])],
    entityValueImports: [...entityValues.values()].sort((a, b) => compareCode(a.local, b.local)),
    typesFromLiteral: JSON.stringify(`./${entitySegment(entity)}.types`),
    validatorImports: methods.map((method) => method.validator),
    validatorsFromLiteral: JSON.stringify(`./${entitySegment(entity)}.validators`),
    schemaFromLiteral: fromLiteral(entity, "schema"),
    expressionsFromLiteral: usesExpressions || conditionsUsed ? JSON.stringify(`./${entitySegment(entity)}.expressions`) : null,
    expressionsValues: [...(conditionsUsed ? ["$conditions"] : []), ...(usesExpressions ? ["$expressions"] : [])],
    moduleLines,
    scopeImports: [...scopes].sort(compareCode),
    loadFromLiteral: planUsed ? fromLiteral(entity, "load") : null,
    loader: loadFunction,
    optionsName: optionsUsed || readBodies.length > 0 ? "options" : "_options",
    frameName: frameUsed ? "frame" : "_frame",
    readsFrameName: readsLoad ? "frame" : "_frame",
    privilegedMembers,
    privilegedReadOnlyMembers,
    readOnlyMembers,
    methods,
    readsBindName: readBodies.length ? entityFunction(entity, "bind", "Reads") : null,
    readsOptionsName: readsLoad || readsClock ? "options" : "_options",
    reads: readBodies,
  };
  // The template prints `$Object.freeze` and, around the methods and the load function, `$Promise` and `$Omit` itself.
  const fixed = [...(["Object"] as const), ...(methods.length || loadFunction ? (["Promise"] as const) : []), ...(loadFunction ? (["Omit"] as const) : [])];
  return { ...view, globals: globalsImport(`${entityPath(entity)}.actions`, view, fixed) };
}

/**
 * What a write's `load` steps name: at the top of the body a load always runs, so its member is present on the result;
 * one under a `when` may not run, so its member is typed as possibly absent.
 */
function writeLoads(steps: readonly Step[]): { loadNames: string[]; maybeLoadNames: string[]; anyLoad: boolean } {
  const loadNames = [...new Set(steps.flatMap((step) => (step.kind === "load" ? step.members.map((member) => member.name) : [])))];
  const nestedLoads = (list: readonly Step[]): string[] => list.flatMap((step) => (step.kind === "load" ? step.members.map((member) => member.name) : step.kind === "when" ? nestedLoads(step.steps) : []));
  const maybeLoadNames = [...new Set(steps.flatMap((step) => (step.kind === "when" ? nestedLoads(step.steps) : [])))].filter((name) => !loadNames.includes(name));
  const anyLoad = steps.some(function hasLoad(step): boolean { return step.kind === "load" || (step.kind === "when" && step.steps.some(hasLoad)); });
  return { loadNames, maybeLoadNames, anyLoad };
}

/** The types of an entity value's method, as the actions file prints them: `<name><generics>(input: <inputType>, ...context): Promise<<returnType>>`. */
export interface MethodSignature {
  /** `PublishPostInput`, or `$Omit<ReadPostInput, "load"> & PostLoadArg<L>` for a read that takes `load`. */
  readonly inputType: string;
  /** `<const L extends readonly (keyof PostLoadable)[] = readonly []>` for a read that takes `load`, else the empty string. */
  readonly generics: string;
  /** `Post`, `void`, `PostWith<"comments" | "excerpt">`, or `(L extends unknown ? PostWith<PostLoadNames<L>>[] : never)`. */
  readonly returnType: string;
  /** The names the two types read from the entity's types file beside the record type, in the order first read (`ReadPostInput`, `PostLoadArg`). */
  readonly typeNames: readonly string[];
  /** The globals of `$globals.ts` the two types read (`$Omit`, `$Partial`, `$Pick`). */
  readonly globals: readonly string[];
}

/**
 * The input and result types of one action's method on the entity value (`Post.publish`), shared by the actions view and
 * the surfaces view, which wraps them. `input` is the action's planned input (`entityInputs`, same index as the action in
 * `effectiveActions`).
 */
export function methodSignature(entity: Entity, action: Action, input: PlannedInput): MethodSignature {
  const recordName = classTypeName(entity);
  if (action.kind === "read") {
    if (!takesLoad(input)) return { inputType: input.name, generics: "", returnType: `${recordName}[]`, typeNames: [input.name], globals: [] };
    // The `load` member comes from the tuple `L` itself, so that TypeScript infers the names written.
    return {
      inputType: `$Omit<${input.name}, "load"> & ${entityType(entity, "LoadArg")}<L>`,
      generics: loadGenerics(entity, true),
      returnType: `(L extends unknown ? ${entityType(entity, "With")}<${entityType(entity, "LoadNames")}<L>>[] : never)`,
      typeNames: [input.name, entityType(entity, "LoadArg"), entityType(entity, "Loadable"), entityType(entity, "With"), entityType(entity, "LoadNames")],
      globals: ["$Omit"],
    };
  }
  const base = { inputType: input.name, generics: "", typeNames: [input.name] };
  if (action.kind === "destroy") return { ...base, returnType: "void", globals: [] };
  const steps = stepsFor(action, [...alwaysFor(entity, action).flatMap((block) => block.do), ...action.do]);
  const { loadNames, maybeLoadNames, anyLoad } = writeLoads(steps);
  if (!anyLoad || !(loadNames.length || maybeLoadNames.length)) return { ...base, returnType: recordName, globals: [] };
  const quoted = (names: readonly string[]) => names.map((name) => JSON.stringify(name)).join(" | ");
  const present = loadNames.length ? `${entityType(entity, "With")}<${quoted(loadNames)}>` : recordName;
  return maybeLoadNames.length
    ? { ...base, returnType: `${present} & $Partial<$Pick<${entityType(entity, "Loadable")}, ${quoted(maybeLoadNames)}>>`, typeNames: [input.name, ...(loadNames.length ? [entityType(entity, "With")] : []), entityType(entity, "Loadable")], globals: ["$Partial", "$Pick"] }
    : { ...base, returnType: present, typeNames: [input.name, entityType(entity, "With")], globals: [] };
}

/** True when a `run [after=:write]`, a `publish` or a `relate` is among the steps, at any depth: each runs after the write. */
export function hasAfterWrite(steps: readonly Step[]): boolean {
  return steps.some((step) => step.kind === "publish" || step.kind === "relate" || (step.kind === "run" && step.after === "write") || (step.kind === "when" && hasAfterWrite(step.steps)));
}

/** True when a step after the write runs a function (a `run [after=:write]` or a `publish`), which reads the scope `$after`; a `relate` reads none. */
function needsAfterScope(steps: readonly Step[]): boolean {
  return steps.some((step) => step.kind === "publish" || (step.kind === "run" && step.after === "write") || (step.kind === "when" && needsAfterScope(step.steps)));
}

/** True when something among the steps runs before the write: a `set`, a `load`, a plain `run`, or a `when` holding one (a `lock` runs before `validate`, at its own point). */
function hasBeforeWrite(steps: readonly Step[]): boolean {
  return steps.some((step) => (step.kind === "run" ? step.after !== "write" : step.kind === "publish" || step.kind === "lock" || step.kind === "relate" ? false : step.kind === "when" ? hasBeforeWrite(step.steps) : true));
}

/** True when `name` is a typed input argument of the action, which is not stored. */
function inputArgument(action: Action, name: string): boolean {
  return action.input.some((field) => field.kind === "argument" && field.name === name);
}

function compareCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
