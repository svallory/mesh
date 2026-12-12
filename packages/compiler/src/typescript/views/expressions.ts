import { dirname, posix, relative } from "node:path";
import { isCheckGroup, isExpression, type Action, type Entity, type Expression, type ExprNode, type Policy, type SourcePosition, type Step, type ValidateItem } from "@meshfw/model";
import { lowerCondition, type LowerResult } from "../../model/sql-condition.ts";
import { policyExpressions, readsRecord } from "../../model/policies.ts";
import type { EmitInput } from "../emit.ts";
import { emitError } from "../emit-error.ts";
import { newInstanceComputed, newInstanceGaps, newInstanceMembers } from "../../model/new-instance.ts";
import { emittedNothing, printMapped, printTree, ROOTS, type EntityLocals, type NamedInTypes } from "../expression-printer.ts";
import { markOrigin, type CodeMap } from "../origins.ts";
import { stableJsonStringify } from "../stable-json.ts";
import { dataCapabilities, destroyStrategy } from "../strategy.ts";
import { policyConditions, rollupFilters, sqlPositions } from "../../model/sql-required.ts";
import { typeNames } from "../type-names.ts";
import { boundGlobals, globalsImport, newerTypeError, newerTypes, typedGlobals as typedGlobalsOf, type GlobalsImport } from "./globals.ts";
import { projectLib } from "../../project-lib.ts";
import { hasLoader } from "./load.ts";
import { entityFileComment, relationTarget } from "./types.ts";
import { classLocal, className, declarationFile, declarationsOf, type Declaration } from "./declarations.ts";
import { callerComputed, effectiveActions, entityInputs, entityLocal, entityPath, entitySegment, hasRead, typeName, classTypeName, entityType, propertyName } from "./inputs.ts";

/**
 * What `expressions.ts.jig` renders for one entity: every expression in its entity file as
 * one function of a scope, keyed by a stable id. Every string is final; the template prints,
 * loops and branches on these fields and computes nothing.
 */
export interface ExpressionsView {
  /** The entity file this file is generated from, project-relative, line terminators escaped as `\uXXXX`. */
  readonly entityFile: string;
  /** True when some entry is a translated tree, so the file calls `$`. */
  readonly usesExpr: boolean;
  /** True when a scope names `$SharedInput`: an `always` block or a policy covers actions with different inputs. */
  readonly usesSharedInput: boolean;
  /** True when a plain function's `self` takes members off the loaded record (`$Narrow`, D66). */
  readonly usesNarrow: boolean;
  /** True when such a `self` reads a related record's type off its parent's (`$RowOf`). */
  readonly usesRow: boolean;
  /**
   * The scope types' parameters: `I = unknown`, the input, and, when a plain function's `self` is narrowed (D66),
   * `S = <the loaded record>`, the type of `self`.
   */
  readonly scopeParams: string;
  /** The arguments a scope type passes another: `I`, or `I, S`. */
  readonly scopeArgs: string;
  /** The entity's record type name, e.g. `Invoice`, for the comments. */
  readonly recordName: string;
  /** The local the file imports the record type under, `entityLocal(entity, "Record")`, e.g. `$billing$Invoice$Record`. */
  readonly recordLocal: string;
  /** The module specifier of the entity's types file as a quoted string literal. */
  readonly typesFromLiteral: string;
  /**
   * What the file imports from the types file, as printed: the record type, its fully loaded type and the input types the
   * scopes name, each under its `entityLocal` (`Invoice as $billing$Invoice$Record`, `PayInvoiceInput as
   * $billing$Invoice$PayInvoiceInput`), so that no generated name at module level is one a helper import could have.
   */
  readonly typeImports: readonly string[];
  /**
   * The entity file's `Mesh` import as the file imports it from `@meshfw/runtime`, one entry per name the entity
   * file gives it that a function reads, as printed inside the runtime import's braces: `Mesh`, `Mesh as M`, or `type Mesh`
   * when the functions name it only in a type (`typeof Mesh.isSystem`). Empty when no function reads it. It is a constant,
   * the same object application code imports from `meshfw`, so the functions read it as they read a helper.
   */
  readonly meshImports: readonly string[];
  /**
   * The entity values the functions name, one import per entity's actions file: the value as
   * `entityLocal(target, "value")` and its read-only type as `entityLocal(target, "ReadOnly")` (`Task as $work$Task$value,
   * type $ReadOnly as $work$Task$ReadOnly`), so that two entities with one name never share a local. A function binds
   * each under the name the entity file gives it, the alias its import wrote included (`const BList: ... = $b$List$value`).
   * Another entity a function names as a type comes from the same file as `entityLocal(target, "Record")` (`type Task as
   * $work$Task$Record`, the record type the actions file exports with the value), and the function binds it as a type
   * (`type BList = $b$List$Record`); `keyword` is `import type` when that is all the file takes from it.
   */
  readonly entityImports: readonly { keyword: "import" | "import type"; names: string; fromLiteral: string }[];
  /**
   * The namespace imports of entity files that the functions name in a type (`billing.Invoice | null`), each a
   * module-level `declare namespace billing { export type Invoice = $billing$Invoice$Record; }`: a function cannot declare
   * a namespace, and the value a function binds under the alias (`const billing = { Invoice: ... }`) has no types. `name`
   * is the alias, `members` the printed body, one `export type` per entity the file declares.
   */
  readonly entityNamespaces: readonly { name: string; members: string }[];
  /**
   * True when a plain function calls the global `structuredClone` (no binding of the function and no import of the file
   * has that name): the file imports `cloneValue` as `$cloneValue`, and each such function binds `structuredClone` to it,
   * since it copies a read-only record.
   */
  readonly shadowsStructuredClone: boolean;
  /**
   * The scope type's exported name, `entityLocal(entity, "Scope")`, e.g. `$billing$Invoice$Scope`; it takes the input type
   * as its parameter. Every scope type is named the same way (`StoredScope`, `CheckScope`, `NewScope`, `CreateScope`,
   * `ComputedScope`).
   */
  readonly scopeName: string;
  /** The scope type's definition, a generic over `I`, the input. */
  readonly scopeType: string;
  /** The scope of an expression that only runs on a stored record (an update or a destroy): the same, with `before` not null. */
  readonly storedScopeName: string;
  /**
   * The scope of a check, which sees `self` before the input is applied and has no `before`; null when no
   * check uses it.
   */
  readonly checkScope: ScopeDeclaration | null;
  /** The scope of a check that can run on a create, where `self` may be the new instance and some members are still null; null when none uses it. */
  readonly newScope: ScopeDeclaration | null;
  /** The scope of a step that can run on a create before the write, where the integer key is still null; null when none uses it. */
  readonly createScope: ScopeDeclaration | null;
  /**
   * The scope of a computed field's body, where `actor` may be `undefined` and every key of `context` is optional: a
   * `Mesh.privileged` read takes an optional context whatever the project declares, and the fields it loads are computed
   * with the context it was given. Null when no computed field has a body.
   */
  readonly computedScope: ScopeDeclaration | null;
  /**
   * The import of `DomainEvent`, the return type of a `publish` function (`DomainEvent | Promise<DomainEvent>`), from the
   * project's `#mesh` file as a quoted string literal; null when no function is a `publish` step.
   */
  readonly domainEventFromLiteral: string | null;
  /** Imports of the helpers the expressions name, one per module. */
  readonly helperImports: readonly HelperImport[];
  /** One function per expression, in the order of the entity file. */
  readonly entries: readonly ExpressionEntry[];
  /**
   * `$conditions` (M10): one condition literal per declared filter, per declared sort key that is a computed field, per
   * function of a read or load policy that reads the record, per rollup filter (`rollup.<name>.filter`), and, on an entity
   * with a read, per computed field a caller's filter and sort may name that translates (`computed.<name>`): the filters
   * and sorts first, then the policies, then the rollup filters, then the computed fields, each group in file order. The read (and a caller's load) binds it and hands it to the data layer as SQL. Empty when the entity has none,
   * and then the file declares no `$conditions`.
   */
  readonly conditions: readonly ExpressionEntry[];
  /** The globals the scope types name (`$Omit`), from `$globals.ts`; null when they name none. */
  readonly globals: GlobalsImport | null;
}
/** One import of the entity file's helpers into the expressions file. */
export interface HelperImport {
  /** `import type` when every name is named only in a type, else `import`. */
  readonly keyword: "import" | "import type";
  /**
   * What the import binds, as printed between `import` and `from`: the names in braces, sorted by the name the entity file
   * gives each, `{ fmt, type Money }`, where `type` marks a helper the functions name only in a type (`const x: Money`,
   * `typeof fmt`), or `{ Money }` alone when `keyword` is `import type`. A helper the entity file imports under an alias
   * keeps it: `{ fmt as format }`. A namespace import is its own import: `* as h`.
   */
  readonly bindings: string;
  /** The helper module from the expressions file, a quoted string literal, e.g. `"../../../domain/work/money"`. */
  readonly fromLiteral: string;
}
/** A scope type the file declares: its exported name and its definition, a generic over `I`, the input. */
export interface ScopeDeclaration {
  readonly name: string;
  readonly type: string;
}
export interface ExpressionEntry {
  /** The stable id, as a quoted string literal: `"pay.check.invoiceIsSent.that"`. */
  readonly key: string;
  /** One line saying what it is and where it was written. */
  readonly comment: string;
  /** `(s: $billing$Invoice$CheckScope<$billing$Invoice$PayInvoiceInput>) => ...`. */
  readonly code: string;
}

/** The scope roots, in the order a function binds them. */
const SCOPE_NAMES: readonly string[] = ROOTS;
/** A name an import can print bare; any other export name is printed as a string literal (`import { "a-b" as ab }`). */
const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u;

/**
 * Which scope an expression reads: `base` (an action's filter, a step that can run on a create after the write),
 * `stored` (a step on an update or a destroy), `check` (a check or a policy on a stored record), `new` (a check or a policy
 * that can run on a create), `create` (a step that can run on a create before the write) or `computed` (a computed
 * field's body, which a read with no context can run).
 */
type ScopeKind = "base" | "stored" | "check" | "new" | "create" | "computed";
/** `actions`: the actions whose input the expression reads as `input`; none (a computed field) reads no input. */
interface Found { id: string; what: string; expression: Expression; boolean: boolean; run?: true; publish?: true; scope: ScopeKind; actions: readonly Action[] }

function collect(entity: Entity): Found[] {
  const found: Found[] = [];
  let stored = false;
  let actions: readonly Action[] = [];
  let phase: "computed" | "other" | "check" | "step" = "computed";
  const add = (id: string, what: string, expression: Expression, boolean: boolean, run?: "before" | "after", publish?: true) => {
    const scope: ScopeKind = phase === "check" ? (stored ? "check" : "new")
      : phase === "step" ? (stored ? "stored" : run === "after" ? "base" : "create")
        : phase === "computed" ? "computed" : "base";
    found.push({ id, what, expression, boolean, actions, scope, ...(run && !publish ? { run: true as const } : {}), ...(publish ? { publish: true as const } : {}) });
  };
  const covers = (scope: { types?: readonly string[]; actions?: readonly { name: string }[] }) => effectiveActions(entity).filter((action) => action.kind !== "read"
    && ((!scope.types && !scope.actions) || scope.types?.includes(action.kind) || scope.actions?.some((ref) => ref.name === action.name)));
  // The computed bodies come first, while `phase` is still `computed`; every action, block and policy below sets its own.
  entity.computed.forEach((c) => { if (c.body) add(`computed.${c.name}`, `computed ${c.name}`, c.body, false); });
  const checks = (prefix: string, list: readonly ValidateItem[], path = "") => {
    phase = "check";
    list.forEach((check, index) => {
      // A `when` line in `validate` has no name: its id is positional, as a step's is (`send.validate.0.1.when`).
      if (isCheckGroup(check)) {
        const here = path === "" ? String(index) : `${path}.${index}`;
        add(`${prefix}.validate.${here}.when`, "when in validate", check.condition, true);
        checks(prefix, check.lines, here);
        return;
      }
      add(`${prefix}.check.${check.label}.that`, `check :${check.label} that`, check.that, true);
      if (check.when) add(`${prefix}.check.${check.label}.when`, `check :${check.label} when`, check.when, true);
      if (check.details) add(`${prefix}.check.${check.label}.details`, `check :${check.label} details`, check.details, false);
      if (typeof check.message !== "string") add(`${prefix}.check.${check.label}.message`, `check :${check.label} message`, check.message, false);
    });
  };
  const steps = (prefix: string, list: Step[], path: string) => {
    phase = "step";
    list.forEach((step, index) => {
      const here = path === "" ? String(index) : `${path}.${index}`;
      if (step.kind === "set") {
        for (const { member, value } of step.assignments)
          if (isExpression(value))
            add(`${prefix}.step.${here}.set.${member.name}`, `set &${member.name}`, value, false);
      } else if (step.kind === "when") {
        add(`${prefix}.step.${here}.when`, "step when", step.condition, true);
        steps(prefix, step.steps, here);
      } else if (step.kind === "run") add(`${prefix}.step.${here}.run`, "run", step.fn, false, step.after === "write" ? "after" : "before");
      // A `publish` runs after the write, as an `after=:write` step does, and sees what such a step sees.
      else if (step.kind === "publish") add(`${prefix}.step.${here}.publish`, "publish", step.fn, false, "after", true);
    });
  };
  for (const action of entity.actions) {
    stored = action.kind === "update" || action.kind === "destroy";
    actions = [action];
    phase = "other";
    if (action.filter) add(`${action.name}.filter`, `${action.name} filter`, action.filter, true);
    checks(action.name, action.validate);
    steps(action.name, action.do, "");
  }
  entity.always.forEach((block, i) => {
    // Does the block reach a create? One that names neither a type nor an action reaches every action.
    const kinds = new Set<string>([
      ...(block.types ?? []),
      ...(block.actions ?? []).map((ref) => entity.actions.find((a) => a.name === ref.name)?.kind ?? ref.name),
    ]);
    stored = kinds.size > 0 && !kinds.has("create");
    actions = covers(block);
    checks(`always.${i}`, block.validate);
    steps(`always.${i}`, block.do, "");
  });
  // A policy sees what a check sees: `self` before the input, no `before`; the new instance when it covers a create.
  phase = "check";
  for (const policy of entity.policies) {
    actions = covers(policy);
    stored = !actions.some((action) => action.kind === "create");
    policy.authorizeIf.forEach((e, i) => add(`policy.${policy.name}.authorize-if.${i}`, `policy :${policy.name} authorize-if`, e, true));
    policy.forbidIf.forEach((e, i) => add(`policy.${policy.name}.forbid-if.${i}`, `policy :${policy.name} forbid-if`, e, true));
    if (policy.when) add(`policy.${policy.name}.when`, `policy :${policy.name} when`, policy.when, true);
  }
  return found;
}

function helpersIn(n: ExprNode, into: Set<string>): void {
  // `h.isStaff`: the import is the namespace's, `h`.
  if (n.kind === "helper") { into.add(n.name.split(".")[0]!); n.args.forEach((a) => helpersIn(a, into)); }
  else if (n.kind === "call") n.args.forEach((a) => helpersIn(a, into));
  else if (n.kind === "member") helpersIn(n.object, into);
  else if (n.kind === "quantify") { helpersIn(n.source, into); helpersIn(n.body, into); }
}

/**
 * The id each expression of the entity has in its expressions file (`"pay.check.invoiceIsSent.that"`), by the expression
 * object itself, so the actions file can name the function that runs a check or a step.
 */
export function expressionIds(entity: Entity): Map<Expression, string> {
  return new Map(collect(entity).map((found) => [found.expression, found.id]));
}

/**
 * The policies as `authorizer` from `@meshfw/runtime` takes them, an array literal: each with its `when` and its checks,
 * every function with its source, where it runs (`record`: inside the transaction) and `ref(expression)`, how the generated
 * file reads it from the expressions file. A function that reads the record also gets `sql` when `sql(expression)` prints
 * a thunk for it: on a read, the condition literal (`$conditions`) the authorizer folds into the query; on a destroy that
 * runs as one statement, the literal the authorizer binds into the delete's guard (ADR-0046, option B).
 */
export function policySpecs(policies: readonly Policy[], ref: (expression: Expression) => string, on: "write" | "read", sql?: (expression: Expression) => string | undefined): string {
  const fn = (expression: Expression) => {
    const literal = readsRecord(expression, on) ? sql?.(expression) : undefined;
    return `check: ${JSON.stringify(expression.source)}, record: ${readsRecord(expression, on)}, run: ${ref(expression)}${literal ? `, sql: ${literal}` : ""}`;
  };
  const specs = policies.map((policy) => {
    const checks = policyExpressions(policy).filter(({ kind }) => kind !== "when").map(({ kind, expression }) => `{ kind: ${JSON.stringify(kind)}, ${fn(expression)} }`);
    return `{ name: ${JSON.stringify(policy.name)}, when: ${policy.when ? `{ ${fn(policy.when)} }` : "null"}, checks: [${checks.join(", ")}] }`;
  });
  return `[${specs.join(", ")}]`;
}

/**
 * The entities that have at least one expression get a file; the rest get none. A rollup's filter counts: it runs only as
 * SQL, so it is a condition literal in `$conditions` and no function in `$expressions`.
 */
export function hasExpressions(entity: Entity): boolean {
  return collect(entity).length > 0 || entity.computed.some((computed) => computed.rollup?.filter);
}

export function expressionsView({ document, config }: EmitInput, entity: Entity, generatedPath: string): ExpressionsView {
  const recordName = classTypeName(entity);
  // Every module-level name the file takes from generated code is a `$` local: Mesh's own imports have
  // one `$`, and the entity's own types and scopes, like the entity values it imports, are `entityLocal`s. The only
  // names without one are the entity file's helper imports, which cannot start with `$`.
  const recordLocal = entityLocal(entity, "Record");
  const scopeName = entityLocal(entity, "Scope");
  const storedScopeName = entityLocal(entity, "StoredScope");
  const checkScopeName = entityLocal(entity, "CheckScope");
  const newScopeName = entityLocal(entity, "NewScope");
  const createScopeName = entityLocal(entity, "CreateScope");
  const computedScopeName = entityLocal(entity, "ComputedScope");
  // `self` carries every relationship and computed field, each related record the same way (M7): the action loads what
  // a function reads before calling it, and a member that was not loaded throws instead of being undefined.
  const loaded = hasLoader(entity);
  const selfType = loaded ? entityLocal(entity, "Loaded") : recordLocal;
  // `context` is the project's `ActionContext` and `actor` its `actor` member, so a read of a member the
  // project did not declare fails tsc (a root is like a parameter, and a parameter has a type). A project that
  // declares no `actor` gets `undefined`, which is what the runtime binds (`options.actor`), so a read fails at the read,
  // not at this alias, and `actor` is assignable to nothing. The test is on `keyof`, so an optional `actor?: User`
  // is `User | undefined` (an `infer` pattern on `{ actor: infer A }` would miss it). `$ActionContext extends infer C` makes
  // `C` a type variable: TypeScript 7 refuses the index `C["actor"]` on the concrete interface in the branch of a conditional.
  const found = collect(entity);
  // D66: a plain function's `self` holds the stored columns and the relationships and computed fields the function itself
  // reads (`needs`), so tsc refuses a read of anything else, however it is reached. The scope types then take that `self` as
  // `S`, which defaults to the fully loaded record; a file with no such function keeps the one-parameter scopes.
  const narrows = loaded && found.some(({ expression }) => expression.plain);
  const selfOf = narrows ? "S" : selfType;
  const scopeArgs = narrows ? "I, S" : "I";
  const scopeType = `$Scope<{ self: $DeepReadonly<${selfOf}>; input: $DeepReadonly<I>; actor: $ActionContext extends infer C ? "actor" extends keyof C ? { [K in keyof C]-?: C[K] }["actor"] | (C extends { actor: unknown } ? never : undefined) : undefined : never; context: $ActionContext; before: $DeepReadonly<${recordLocal}> | null }>`;
  // On a create, `self` is the new instance: the members nothing has filled yet are null there, so the scopes
  // of the functions that can run on one say so.
  const gaps = newInstanceGaps(entity);
  const withNulls = (members: readonly string[]) => {
    const names = members.map((name) => JSON.stringify(name)).join(" | ");
    return narrows
      ? `$DeepReadonly<$Omit<S, ${names}> & { [K in (${names}) & keyof S]: S[K] | null }>`
      : `$DeepReadonly<$Omit<${selfType}, ${names}> & { [K in ${names}]: ${selfType}[K] | null }>`;
  };
  const unfilled = newInstanceMembers(gaps, loaded);
  // A computed field that reads one of them is evaluated over the nulls: null too, whatever its stored type says.
  const nullOnNew = [...unfilled, ...newInstanceComputed(entity, new Set(unfilled))];
  const scopeOf = (kind: ScopeKind): string =>
    kind === "new" ? (unfilled.length ? newScopeName : checkScopeName)
      : kind === "check" ? checkScopeName
        : kind === "create" ? (gaps.key ? createScopeName : scopeName)
          : kind === "stored" ? storedScopeName
            : kind === "computed" ? computedScopeName : scopeName;
  const usedScopes = new Set(found.map((f) => scopeOf(f.scope)));
  const checkScope = usedScopes.has(checkScopeName) || usedScopes.has(newScopeName)
    ? { name: checkScopeName, type: `$Omit<${scopeName}<${scopeArgs}>, "before">` } : null;
  const newScope = usedScopes.has(newScopeName)
    ? { name: newScopeName, type: `$Omit<${checkScopeName}<${scopeArgs}>, "self"> & { self: ${withNulls(nullOnNew)} }` } : null;
  const createScope = usedScopes.has(createScopeName) && gaps.key
    ? { name: createScopeName, type: `$Omit<${scopeName}<${scopeArgs}>, "self"> & { self: ${withNulls([gaps.key])} }` } : null;
  // A computed body is the one function a call with no context reaches: `Mesh.privileged(E).read(input)` takes an optional
  // context whatever the project declares (`privilegedMembers` in `views/actions.ts`), and so does the entity's load
  // function (`load<Entity>Fields`, whose options are optional). A read binds `(context ?? {})` and its `actor`, and the
  // load hands both to each body it runs (`loadRows`: `actor: options.actor, context: options.context ?? {}`). So `actor`
  // is the declared type or `undefined`, and `context` is an object whose every key may be missing, never `undefined`
  // itself. A read of either without a guard fails tsc here, where a check, a step or a policy keeps the declared types.
  const computedScope = usedScopes.has(computedScopeName)
    ? { name: computedScopeName, type: `$Omit<${scopeName}<${scopeArgs}>, "actor" | "context"> & { actor: ${scopeName}<${scopeArgs}>["actor"] | undefined; context: $Partial<$ActionContext> }` } : null;
  // The input an expression reads: its action's, the fields the covered actions share for an `always` block or a policy, none for a computed field.
  const inputs = entityInputs(entity, document);
  const inputNames = new Map(effectiveActions(entity).map((action, index) => [action.name, inputs[index]!.name]));
  const usedInputs = new Set<string>();
  let shared = false;
  const inputOf = (actions: readonly Action[]): string => {
    const names = [...new Set(actions.map((action) => inputNames.get(action.name)!))];
    names.forEach((name) => usedInputs.add(name));
    const locals = names.map((name) => entityLocal(entity, name));
    if (locals.length === 0) return "unknown";
    if (locals.length === 1) return locals[0]!;
    shared = true;
    return `$SharedInput<${locals.join(" | ")}>`;
  };
  // Helper imports: the entity file's non-entity imports, rewritten relative to the generated file, each by the name the
  // entity file gives it and the name its module exports it under (`import { fmt as format }`).
  const helperFrom = new Map<string, { from: string; imported: string; namespace?: true }>();
  for (const imported of entity.imports)
    if (imported.helper)
      imported.identifiers.forEach((name, index) => helperFrom.set(name, { from: imported.from, imported: imported.imported?.[index] ?? name, ...(imported.namespace ? { namespace: true as const } : {}) }));
  const used = new Set<string>();
  for (const { expression } of found) {
    if (expression.tree) helpersIn(expression.tree, used);
    else for (const name of expression.plain!.helpers ?? []) used.add(name);
  }
  // The entities the functions can name, each under the name the entity file gives it: its own and the imported
  // ones. Each is imported from its actions file under FQN-derived locals and bound in each function under that name.
  // A namespace import of an entity file names that file's entities under its alias, `billing` for
  // `billing.Invoice`: a function binds the alias to an object of their values, and the file declares a namespace of
  // their record types.
  // A named import stands for the declaration its imported name names, never for the file: a file may declare an entity
  // and the events and commands its owner sections declare inline.
  const targets = new Map<string, Entity>();
  const namespaceTargets = new Map<string, Entity[]>();
  for (const local of new Set([entity.name, ...entity.imports.filter((entry) => !entry.helper && !entry.mesh && !entry.mixin).flatMap((entry) => entry.identifiers)])) {
    const imported = entity.imports.find((entry) => !entry.helper && !entry.mesh && !entry.mixin && entry.identifiers.includes(local));
    const file = imported ? posix.normalize(posix.join(dirname(entity.file), imported.from)) : entity.file;
    const name = imported ? imported.imported?.[imported.identifiers.indexOf(local)] ?? local : entity.name;
    const target = document.entities.find((candidate) => candidate.file === file && (imported?.namespace || candidate.name === name));
    if (target && imported?.namespace) namespaceTargets.set(local, [target]);
    else if (target) targets.set(local, target); // else the front end reported the import, or it names an event or command
  }
  // The events and commands the functions can name, by the name the file's imports bind (a named import's local, or a
  // namespace import's alias) and the class name of each one the file declares inline: each is a class, imported from its
  // own generated file under a local derived from its FQN.
  const declared = declarationsOf(document);
  const eventTargets = new Map<string, Declaration>();
  const eventNamespaces = new Map<string, Declaration[]>();
  for (const target of declared) if (target.file === entity.file) eventTargets.set(className(target), target);
  for (const entry of entity.imports) {
    // A mixin is no value: its declarations are already the entity's members, so nothing is imported for it.
    if (entry.helper || entry.mesh || entry.mixin) continue;
    const file = posix.normalize(posix.join(dirname(entity.file), entry.from));
    const inFile = declared.filter((candidate) => candidate.file === file);
    if (entry.namespace) {
      if (inFile.length) for (const local of entry.identifiers) eventNamespaces.set(local, inFile);
      continue;
    }
    entry.identifiers.forEach((local, index) => {
      const target = inFile.find((candidate) => className(candidate) === (entry.imported?.[index] ?? local));
      if (target) eventTargets.set(local, target);
    });
  }
  /** The entities a name the functions read stands for: the one it names, or each one of a namespace import's file. */
  const entitiesOf = (name: string): readonly Entity[] => namespaceTargets.get(name) ?? (targets.has(name) ? [targets.get(name)!] : []);
  const locals: EntityLocals = (name) => {
    // A class: bound to itself, typed as the class (`typeof`), and as a type it is its instance type, the class name.
    const event = eventTargets.get(name);
    if (event) return { value: classLocal(event), type: `typeof ${classLocal(event)}`, record: classLocal(event) };
    // A namespace alias: one object of its file's entity values and classes (a file may declare both).
    const classes = eventNamespaces.get(name) ?? [];
    const members = namespaceTargets.get(name) ?? [];
    if (classes.length || members.length) {
      const named = (local: (target: Entity) => string) => members.map((target) => `${classTypeName(target)}: ${local(target)}`);
      return {
        value: `{ ${[...named((target) => entityLocal(target, "value")), ...classes.map((target) => `${className(target)}: ${classLocal(target)}`)].join(", ")} }`,
        type: `{ ${[...named((target) => entityLocal(target, "ReadOnly")), ...classes.map((target) => `${className(target)}: typeof ${classLocal(target)}`)].map((member) => `readonly ${member}`).join("; ")} }`,
        record: "",
      };
    }
    const target = targets.get(name);
    if (!target) throw emitError("mesh_reference_unknown_entity", `Entity ${name} is not imported by ${entity.file}`, entity.position);
    return { value: entityLocal(target, "value"), type: entityLocal(target, "ReadOnly"), record: entityLocal(target, "Record") };
  };
  // The `self` of a plain function (D66): the entity's record, the computed fields and relationships the function reads
  // (`$Pick` of the loaded record), and of each related record only what the function reads through it, along its `needs`
  // (`owner.todoCount` keeps `owner`, and of the owner only `todoCount`). Below the first level `$Narrow` takes off what
  // is not read; a related record's full type is read off its parent's (`$RowOf<…>["owner"]`), so no other entity's
  // types are imported. A related record whose entity has no relationship and no computed field keeps its full type.
  let usesNarrow = false;
  let usesRow = false;
  let usesPick = false;
  const narrowedSelf = (f: Found): string => {
    const needs = (f.scope === "computed" ? entity.computed.find((c) => c.body === f.expression)?.needs : f.expression.needs) ?? [];
    type Tree = Map<string, Tree>;
    const tree: Tree = new Map();
    for (const path of needs) {
      let at = tree;
      for (const segment of path.split(".")) {
        if (!at.has(segment)) at.set(segment, new Map());
        at = at.get(segment)!;
      }
    }
    /** Each relationship `reads` names, narrowed: `[name, type]`, or `[name]` when its full type is already what is read. */
    const related = (owner: Entity, full: string, reads: Tree): [string, string?][] =>
      [...reads].map(([name, below]) => {
        const relation = owner.relationships.find((r) => r.name === name);
        if (!relation) return [name];
        const whole = `$RowOf<${full}>[${JSON.stringify(name)}]`;
        const narrowed = level(relationTarget(document, owner, relation), whole, below);
        if (narrowed === whole) return [name];
        usesRow = true;
        return [name, narrowed];
      });
    const level = (owner: Entity, full: string, reads: Tree): string => {
      const drop = [...owner.relationships.map((r) => r.name), ...owner.computed.map((c) => c.name)].filter((name) => !reads.has(name));
      const over = related(owner, full, reads).filter(([, type]) => type !== undefined).map(([name, type]) => `${propertyName(name)}: ${type}`);
      if (drop.length === 0 && over.length === 0) return full;
      usesNarrow = true;
      return `$Narrow<${full}, ${drop.length ? drop.map((name) => JSON.stringify(name)).join(" | ") : "never"}${over.length ? `, { ${over.join("; ")} }` : ""}>`;
    };
    const members = related(entity, selfType, tree);
    const picked = members.filter(([, type]) => type === undefined).map(([name]) => JSON.stringify(name));
    const over = members.filter(([, type]) => type !== undefined).map(([name, type]) => `${propertyName(name)}: ${type}`);
    if (picked.length) usesPick = true;
    return [recordLocal, ...(picked.length ? [`$Pick<${selfType}, ${picked.join(" | ")}>`] : []), ...(over.length ? [`{ ${over.join("; ")} }`] : [])].join(" & ");
  };
  // Each function is printed again when it names something only in a type; `emitted` is the last print's record of what
  // the printer wrote (the runtime's `expr`), which the file's import follows from, never a search of the text.
  let emitted = emittedNothing();
  // The last print's code map: where each range of the code came from in the entity file (`markOrigin`).
  let printedMap: CodeMap | undefined;
  const print = (f: Found, inTypes?: NamedInTypes) => {
    emitted = emittedNothing();
    const self = narrows && f.expression.plain ? `, ${narrowedSelf(f)}` : "";
    const printed = printMapped(f.expression, `${scopeOf(f.scope)}<${inputOf(f.actions)}${self}>`, f.boolean, f.run === true, locals, inTypes, emitted, f.publish ? "$DomainEvent | $Promise<$DomainEvent>" : "");
    printedMap = printed.map;
    return printed.code;
  };
  let usesExpr = false;
  // What a plain function names only in a type: the front end never sees it (MX strips the types from the node it reads),
  // so the printed function is parsed for it (`typeNames`). A helper is imported as a type. A scope root read in a
  // `typeof` is bound as a root read as a value is (a root is like a parameter, so it hides a helper of its name
  // there), while a type reference never names a root (a root is a value) and is the helper of that name. An entity is
  // bound to its record type where it is named as a type, and to its value where it is read in a `typeof`.
  const unread = new Set([...helperFrom.keys()].filter((name) => !used.has(name)));
  const typed = new Set<string>();
  const valued = new Set<string>(found.flatMap(({ expression }) => [...(expression.plain?.entities ?? []), ...(expression.plain?.events ?? [])]));
  const recordTypes = new Set<string>();
  const meshLocals = new Set(entity.imports.filter((entry) => entry.mesh).flatMap((entry) => entry.identifiers));
  const namespaceTypes = new Set<string>();
  const named = new Set([...helperFrom.keys(), ...SCOPE_NAMES, ...targets.keys(), ...namespaceTargets.keys(), ...eventTargets.keys(), ...eventNamespaces.keys(), ...meshLocals]);
  // A global named in a type (`Set<string>`) is bound to its alias unless the file names something else so.
  const lib = projectLib(config.target);
  const typedGlobals = typedGlobalsOf(lib).filter((name) => !named.has(name));
  // A library type newer than the project's `lib` (`Float16Array`) fails the build, unless the file names something so.
  const newer = [...newerTypes(lib).keys()].filter((name) => !named.has(name));
  const candidates = new Set([...unread, ...SCOPE_NAMES, ...targets.keys(), ...namespaceTargets.keys(), ...eventTargets.keys(), ...eventNamespaces.keys(), ...meshLocals, ...typedGlobals, ...newer]);
  const globalReads: { values: readonly string[]; types: readonly string[] }[] = [];
  // The names of the file's `Mesh` import the functions read as values, as the front end found them, and those `typeNames`
  // finds only in a type, never from the printed text, where a string could spell `Mesh`: the file imports each.
  const meshValues = new Set<string>(found.flatMap(({ expression }) => expression.plain?.mesh ?? []));
  const meshTypes = new Set<string>();
  const entries = found.map((f): ExpressionEntry => {
    let code = print(f);
    if (f.expression.plain) {
      const { types, values } = typeNames(code, candidates);
      const refused = newerTypeError(types, newer, f.expression.position, lib);
      if (refused) throw refused;
      const roots = SCOPE_NAMES.filter((name) => values.has(name));
      const inTypes: NamedInTypes = {
        roots,
        values: [...values].filter((name) => (targets.has(name) || namespaceTargets.has(name) || eventTargets.has(name) || eventNamespaces.has(name)) && !SCOPE_NAMES.includes(name) && !helperFrom.has(name)).sort(),
        types: [...types].filter((name) => (targets.has(name) || eventTargets.has(name)) && !helperFrom.has(name)).sort(),
        globals: typedGlobals.filter((name) => types.has(name)),
      };
      globalReads.push({ values: f.expression.plain.globals ?? [], types: inTypes.globals! });
      // `billing.Invoice` as a type: the alias is the file's namespace, declared once at module level.
      for (const name of types) if ((namespaceTargets.has(name) || eventNamespaces.has(name)) && !helperFrom.has(name)) namespaceTypes.add(name);
      for (const name of values) if (meshLocals.has(name) && !SCOPE_NAMES.includes(name)) meshTypes.add(name);
      for (const name of [...types, ...[...values].filter((name) => !SCOPE_NAMES.includes(name))]) if (unread.has(name)) typed.add(name);
      if (roots.includes("before") && (f.scope === "check" || f.scope === "new")) {
        const policy = f.id.startsWith("policy.");
        throw emitError(policy ? "mesh_policy_before" : "mesh_check_before",
          `${f.what} reads \`before\` in a type, which ${policy ? "a policy" : "`validate`"} does not have: it sees \`self\` before the input is applied (the stored record, or a create's new instance), and the caller's values as \`input.x\``,
          f.expression.position, "write `typeof self` for the record before the input, and `typeof input` for the caller's values");
      }
      // A computed field has no `before` either (mesh_model_computed_before at build for a value); found by its body, since an
      // action may be named `computed`.
      const computed = roots.includes("before") ? entity.computed.find((c) => c.body === f.expression) : undefined;
      if (computed)
        throw emitError("mesh_model_computed_before",
          `computed :${computed.name} of ${entity.fqn} reads \`before\` in a type, which a computed field does not have: it is worked out on a loaded record, which has no earlier version`,
          f.expression.position, "write `typeof self` for the loaded record");
      if (inTypes.roots.length || inTypes.values.length || inTypes.types.length || inTypes.globals!.length) {
        inTypes.values.forEach((name) => valued.add(name));
        inTypes.types.forEach((name) => recordTypes.add(name));
        code = print(f, inTypes);
      }
    }
    usesExpr ||= emitted.expr;
    return {
      key: JSON.stringify(f.id),
      comment: `${f.what}, ${f.expression.tree ? "translated" : `plain (${f.expression.plain!.why})`} (${f.expression.position.file}:${f.expression.position.line}:${f.expression.position.column + 1})`
        .replace(/[\r\n\u2028\u2029]/g, " "),
      code: markOrigin(code, printedMap!),
    };
  });
  // The condition literals: each read's filter and each computed sort key, lowered (the build refused what has no SQL form).
  // A parameter is printed with the in-memory form; one taken from another entity's computed body calls that file's
  // helpers, imported here under a local derived from that entity (`$billing$Customer$limit`).
  const foreignHelpers = new Map<string, HelperImport>();
  // `rows`: the entity whose rows depth 0 reads, this one's but for a rollup filter, which reads the last entity its path reaches.
  const literalEntry = (lower: () => LowerResult, subject: string, position: SourcePosition, id: string, comment: string, scope: string, rows: string = entity.fqn): ExpressionEntry => {
    const lowered = lower();
    if (!lowered.ok) throw emitError("mesh_expression_not_sql", `${subject} has no SQL form`, lowered.problems[0]!.position);
    const renames = new Map<string, Map<string, string>>();
    for (const { name, module, file } of lowered.lowered.imports) {
      const source = document.entities.find((candidate) => candidate.file === file)!;
      const imported = source.imports.find((entry) => entry.helper && entry.identifiers.includes(name))!;
      const alias = entityLocal(source, name);
      if (!renames.has(source.fqn)) renames.set(source.fqn, new Map());
      renames.get(source.fqn)!.set(name, alias);
      let from = posix.relative(dirname(generatedPath), posix.join(dirname(file), module));
      if (!from.startsWith(".")) from = `./${from}`;
      const exported = imported.imported?.[imported.identifiers.indexOf(name)] ?? name;
      foreignHelpers.set(alias, { keyword: "import", bindings: imported.namespace ? `* as ${alias}` : `{ ${IDENTIFIER.test(exported) ? exported : JSON.stringify(exported)} as ${alias} }`, fromLiteral: JSON.stringify(from) });
    }
    const emittedHere = emittedNothing();
    const params = lowered.lowered.params.map((param) => printTree(param.tree, false, emittedHere, renames.get(param.from)));
    usesExpr ||= emittedHere.expr;
    return {
      key: JSON.stringify(id),
      comment: `${comment} (${position.file}:${position.line}:${position.column + 1})`.replace(/[\r\n\u2028\u2029]/g, " "),
      code: `{ what: ${JSON.stringify(subject)}, entity: ${JSON.stringify(rows)}, tree: ${stableJsonStringify(lowered.lowered.tree)}, params: (${emittedHere.scope ? "$s" : "_$s"}: ${scope}) => [${params.join(", ")}] }`,
    };
  };
  const readPolicies = policyConditions(document, entity);
  const capabilities = dataCapabilities(config);
  const guardedChecks = [...new Map(effectiveActions(entity).filter((action) => action.kind === "destroy")
    .flatMap((action) => destroyStrategy(document, entity, action, capabilities).guarded)
    .filter((check) => !readPolicies.some((place) => place.id === check.id))
    .map((check) => [check.id, check] as const)).values()];
  const conditions = [
    ...sqlPositions(document, entity).flatMap((place): ExpressionEntry[] => {
      if (place.kind === "sort" && !entity.computed.some((c) => c.name === place.key!.member.name)) return [];
      const id = place.kind === "filter" ? `read.${place.action.name}.filter` : `read.${place.action.name}.sort.${place.index}`;
      return [literalEntry(place.lower, place.subject, place.position, id,
        `read :${place.action.name} ${place.kind === "filter" ? "filter" : `sort key ${place.index}`}`, `${scopeName}<${inputOf([place.action])}>`)];
    }),
    // A read policy that reads the record: its scope is the one its in-memory form has in `$expressions`.
    ...readPolicies.map((place) => {
      const f = found.find((candidate) => candidate.id === place.id)!;
      return literalEntry(place.lower, place.subject, place.expression.position, place.id, place.what, `${scopeOf(f.scope)}<${inputOf(f.actions)}>`);
    }),
    // A record-reading check of a destroy that runs as one statement (ADR-0046, option B), lowered in write mode: the
    // literal the authorizer binds into the delete's guard. A check that also covers a read shares that read's literal,
    // since a write-mode lowering that succeeds gives the same tree.
    ...guardedChecks.map((check) => {
      const f = found.find((candidate) => candidate.id === check.id)!;
      return literalEntry(() => lowerCondition(document, entity, check.expression, { mode: "write" }), `${check.what} of ${entity.fqn}`, check.expression.position, check.id,
        check.what, `${scopeOf(f.scope)}<${inputOf(f.actions)}>`);
    }),
    // A rollup's filter: its parameters are `%.now` and `%.today` only, so its scope is the clock's.
    ...rollupFilters(document, entity).map((place) => literalEntry(place.lower, place.subject, place.filter.position, `rollup.${place.computed.name}.filter`,
      `${place.computed.rollup!.fn} :${place.computed.name} filter`, scopeName, place.last.fqn)),
    // Each computed field a caller's filter and sort may name that translates (O6 (a)): read by the entity's reads.
    ...(hasRead(entity) ? callerComputed(document, entity) : []).flatMap((field): ExpressionEntry[] => {
      if (field.kind !== "translated") return [];
      const computed = entity.computed.find((candidate) => candidate.name === field.column.name)!;
      return [literalEntry(() => ({ ok: true, lowered: field.lowered }), `computed :${computed.name} of ${entity.fqn}`, computed.position, `computed.${computed.name}`,
        `computed :${computed.name}, for a caller's filter and sort`, `${scopeName}<unknown>`)];
    }),
  ];
  // The entity imports: each value with its read-only type, and each record type, from the entity's actions file; its own
  // record type is already imported from its types file.
  const entityFrom = new Map<string, { names: Set<string>; value: boolean }>();
  for (const name of [...new Set([...valued, ...recordTypes, ...namespaceTypes])].sort()) {
    for (const target of entitiesOf(name)) { // none: `locals` reported it
      if (!valued.has(name) && target === entity) continue;
      let from = relative(dirname(entityPath(entity)), `${entityPath(target)}.actions`).replace(/\\/g, "/");
      if (!from.startsWith(".")) from = `./${from}`;
      const exported = classTypeName(target);
      const [value, type, record] = [entityLocal(target, "value"), entityLocal(target, "ReadOnly"), entityLocal(target, "Record")];
      const entry = entityFrom.get(from) ?? { names: new Set<string>(), value: false };
      if (valued.has(name)) { entry.names.add(`${exported} as ${value}`).add(`type $ReadOnly as ${type}`); entry.value = true; }
      if ((recordTypes.has(name) || namespaceTypes.has(name)) && target !== entity) entry.names.add(`type ${exported} as ${record}`);
      entityFrom.set(from, entry);
    }
  }
  // The classes the functions name, each imported from its generated file: a value import when a function reads it as a
  // value (`new InvoicePaid(...)`, `typeof InvoicePaid`), a type import when it only names it as a type.
  const classFrom = new Map<string, { local: string; exported: string; value: boolean }>();
  const classOf = (target: Declaration, asValue: boolean) => {
    let from = relative(dirname(entityPath(entity)), `${entityPath(target)}${declarationFile(target)}`).replace(/\\/g, "/");
    if (!from.startsWith(".")) from = `./${from}`;
    const found = classFrom.get(from) ?? { local: classLocal(target), exported: className(target), value: false };
    found.value ||= asValue;
    classFrom.set(from, found);
  };
  for (const name of [...new Set([...valued, ...recordTypes, ...namespaceTypes])].sort()) {
    const event = eventTargets.get(name);
    for (const target of event ? [event] : eventNamespaces.get(name) ?? []) classOf(target, valued.has(name));
  }
  const byModule = new Map<string, string[]>();
  for (const name of [...used, ...typed].filter((n) => helperFrom.has(n)).sort()) {
    const absolute = posix.join(dirname(entity.file), helperFrom.get(name)!.from);
    let relativePath = posix.relative(dirname(generatedPath), absolute);
    if (!relativePath.startsWith(".")) relativePath = `./${relativePath}`;
    byModule.set(relativePath, [...(byModule.get(relativePath) ?? []), name]);
  }
  const ownHelperImports = [...byModule].flatMap(([from, all]): HelperImport[] => {
    const named = (name: string) => {
      const { imported } = helperFrom.get(name)!;
      return imported === name ? name : `${IDENTIFIER.test(imported) ? imported : JSON.stringify(imported)} as ${name}`;
    };
    // A namespace import cannot share braces: `import * as h from …`, a type import when the functions name `h`
    // only in a type.
    const namespaces = all.filter((name) => helperFrom.get(name)!.namespace).map((name): HelperImport => ({
      keyword: typed.has(name) && !used.has(name) ? "import type" : "import",
      bindings: `* as ${name}`,
      fromLiteral: JSON.stringify(from),
    }));
    const names = all.filter((name) => !helperFrom.get(name)!.namespace);
    if (!names.length) return namespaces;
    const typeOnly = names.every((name) => typed.has(name));
    return [{
      keyword: typeOnly ? "import type" : "import",
      bindings: `{ ${names.map((name) => (!typeOnly && typed.has(name) ? `type ${named(name)}` : named(name))).join(", ")} }`,
      fromLiteral: JSON.stringify(from),
    }, ...namespaces];
  });
  // `structuredClone` cannot copy the read-only views a function is handed (they are proxies), so a function that calls
  // the global binds it to `cloneValue`. The front end decided which functions do: not one that binds the name itself,
  // nor one whose file imports something under it, as a JavaScript global is hidden by either.
  // A `publish` function returns `DomainEvent | Promise<DomainEvent>`, `DomainEvent` being `#mesh`'s: the file imports it as a type.
  const publishes = found.some((f) => f.publish);
  let indexFrom = relative(dirname(entityPath(entity)), "index").replace(/\\/g, "/");
  if (!indexFrom.startsWith(".")) indexFrom = `./${indexFrom}`;
  const shadowsStructuredClone = found.some(({ expression }) => expression.plain?.structuredClone === true);
  const bound = boundGlobals(globalReads);
  return {
    entityFile: entityFileComment(entity),
    usesExpr,
    usesSharedInput: shared,
    usesNarrow,
    usesRow,
    scopeParams: narrows ? `I = unknown, S = ${selfType}` : "I = unknown",
    scopeArgs,
    recordName,
    recordLocal,
    typesFromLiteral: JSON.stringify(`./${entitySegment(entity)}.types`),
    typeImports: [
      `${recordName} as ${recordLocal}`,
      ...(loaded ? [`${entityType(entity, "Loaded")} as ${selfType}`] : []),
      ...[...usedInputs].sort().map((name) => `${name} as ${entityLocal(entity, name)}`),
    ],
    meshImports: [...new Set([...meshValues, ...meshTypes])].sort()
      .map((name) => `${meshValues.has(name) ? "" : "type "}Mesh${name === "Mesh" ? "" : ` as ${name}`}`),
    entityImports: [
      ...[...entityFrom].map(([from, { names, value }]) => ({
        keyword: value ? "import" as const : "import type" as const,
        names: [...names].map((name) => (value ? name : name.replace(/^type /, ""))).join(", "),
        fromLiteral: JSON.stringify(from),
      })),
      ...[...classFrom].map(([from, { local, exported, value }]) => ({
        keyword: value ? "import" as const : "import type" as const,
        names: `${exported} as ${local}`,
        fromLiteral: JSON.stringify(from),
      })),
    ],
    entityNamespaces: [...namespaceTypes].sort().map((name) => ({
      name,
      members: [
        ...(namespaceTargets.get(name) ?? []).map((target) => `export type ${classTypeName(target)} = ${entityLocal(target, "Record")};`),
        ...(eventNamespaces.get(name) ?? []).map((target) => `export type ${className(target)} = ${classLocal(target)};`),
      ].join(" "),
    })),
    shadowsStructuredClone,
    scopeName,
    scopeType,
    storedScopeName,
    checkScope,
    newScope,
    createScope,
    computedScope,
    domainEventFromLiteral: publishes ? JSON.stringify(indexFrom) : null,
    helperImports: [...ownHelperImports, ...foreignHelpers.values()],
    entries,
    conditions,
    // Only the scope types: the functions' code is authored, and a `$Omit` in a string there is no reference. The globals
    // the functions bind come from what the front end and `typeNames` found (`boundGlobals`).
    globals: globalsImport(`${entityPath(entity)}.expressions`, { checkScope, newScope, createScope, computedScope }, [...(publishes ? ["Promise" as const] : []), ...(usesPick ? ["Pick" as const] : []), ...bound.fixed], false, bound.values, bound.library, bound.libraryValues),
  };
}
