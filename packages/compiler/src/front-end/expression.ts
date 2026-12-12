import type {
  Diagnostic,
  ExprNode,
  FunctionId,
  InternalNames,
  PlainReason,
  PlainWhy,
  SourceEdit,
  SourcePosition,
} from "@meshfw/model";
import type { PublishTarget } from "../model/publish-steps.ts";
import type { EntityCall } from "../model/architecture-rules.ts";
import type { At, AtomForwards, MemberForwards, SyntaxNode } from "./tree.ts";
import { resolutionFixes, writtenReference, type Resolution, type WrittenReference } from "./references.ts";
import { LIBRARY_VALUES } from "../library-values.ts";
import type { ProjectLib } from "../project-lib.ts";

/**
 * Babel node to Mesh's expression tree (M4, ADR-0056). The only code that reads the Babel
 * node types of a function body. A one-expression function whose every construct the
 * registry defines becomes a tree; anything else becomes a `PlainReason` and stays authored
 * TypeScript. A free variable is an error either way.
 */
type N = SyntaxNode & { [key: string]: any };

export interface ConvertContext {
  source: string;
  at: At;
  /** The atoms the function holds (`Expr.nodes`, read through `atomForwards` in `tree.ts`): a string literal is an atom only when it is one of these forwards. */
  atoms?: AtomForwards;
  /** The members the function holds (`Expr.nodes`, read through `memberForwards` in `tree.ts`): a `self.name` is the member `&name` only when it is one of these forwards. */
  members?: MemberForwards;
  /** Imported names that are helper functions (not entities) and the module each comes from. */
  helpers: ReadonlyMap<string, string>;
  /** Every name the file binds besides its own entity: its imports (helpers, entities, events, commands) and its inline declarations. */
  imported: ReadonlySet<string>;
  /**
   * The entities the file names: its own and the ones it imports, by the name the file gives them, and the alias
   * of each namespace import of an entity file (`billing`, read as `billing.Invoice`).
   */
  entities?: ReadonlySet<string>;
  /**
   * The aliases of the file's namespace imports, of entity files (also in `entities`) and of helper modules (also
   * in `helpers`, whose functions a function calls as `h.isStaff(...)`).
   */
  namespaces?: ReadonlySet<string>;
  /** Resolves `billing.Invoice`, a member of an entity file's namespace import, as `entity=` does (`resolveReference`). */
  reference?: (written: WrittenReference) => Resolution;
  /**
   * Resolves `billing.X` as a member of any kind the namespace import's file declares (an entity, an event or a command),
   * for an alias that is in `entities` and in `events` or `commands`: a file that declares an entity and inline declarations.
   */
  memberReference?: (written: WrittenReference) => Resolution;
  /** The names an import binds to nothing (two imports bind them, `mesh_reference_duplicate_import`, or one names its file's aggregate, `mesh_reference_unknown_import`): a use of one reports nothing more. */
  duplicates?: ReadonlySet<string>;
  /** The names the file imports `Mesh` under, from "meshfw": `Mesh`, or its alias. */
  mesh?: ReadonlySet<string>;
  /**
   * The names the file binds to an event: a named import's local, a namespace import's alias of a file that declares one (a
   * function names `InvoicePaid`, or `billing.InvoicePaid` through the alias `billing`), and the class name of each event
   * the file declares inline. An alias of a file that declares an entity too is also in `entities`.
   */
  events?: ReadonlySet<string>;
  /** The same for commands. A function may name a command (`new PayInvoice({ ... })`); only an event may be published. */
  commands?: ReadonlySet<string>;
  /** Resolves `billing.InvoicePaid` or `InvoicePaid` as an event, as `entity=` resolves an entity (`resolveReference`; `mesh_event_publish` is its code). */
  eventReference?: (written: WrittenReference) => Resolution;
  /**
   * Resolves `billing.VoidInvoice` or `VoidInvoice` as a command. `checkPublished` calls a published `new` a command only
   * when it resolves to one: the alias of a file that declares an entity, events and commands is in `commands`, and
   * `new billing.Invoice` through it names the entity.
   */
  commandReference?: (written: WrittenReference) => Resolution;
  /** The project's library (`typescript.target` in mesh.config.ts): which globals a function may read. */
  lib: ProjectLib;
  report: (diagnostic: Diagnostic) => void;
  /**
   * A rollup's `filter=(line) => ...` (ruling D33, OD6): the function's one identifier parameter is the record the path
   * reaches, bound as a `var` node as a quantifier's parameter is, and a scope root it reads (`input`, `actor`, `context`,
   * `before`) is a `var` node too, so the build can say the filter reads only the record (`mesh_relationship_rollup_filter`).
   */
  rowParameter?: boolean;
  /** A `run` step is plain by form. */
  runStep?: boolean;
  /** A `publish` step is plain by form, and its value is checked: what it returns must be an event of the file (`mesh_event_publish`). */
  publishStep?: boolean;
  /**
   * A handler body (a `process` or `listen` line of a `handlers` section): plain by form, and its scope roots are `event`
   * and `context` only (`HANDLER_ROOTS`); a read of another root, a member or a transaction value is `mesh_event_handler_scope`.
   */
  handlerBody?: boolean;
  /**
   * The file may import no helper and no `Mesh` (an aggregate file, whose only functions are handler bodies): the
   * free-variable message and fix say what such a body can read instead of telling it to import one.
   */
  noHelpers?: boolean;
  /**
   * The function is one of a mixin's lines (mixins design, R12): a mixin file takes no import, so the free-variable message
   * and fix say what its functions can read and send what needs `Mesh` or a helper to the entity instead.
   */
  mixin?: boolean;
  /**
   * A function of a service file (services design, section 5.1): plain by position, `why` `service` (an operation's body
   * is a `run` step too, and `runStep` comes first). A service function is never a tree, so the model's type pass has
   * nothing to do for one; `tsc` checks it in the generated file.
   */
  service?: boolean;
  /**
   * Identifiers a `publish` function names as the callee of a `new` it returns: `checkPublished` reports a name that is no
   * event as `mesh_event_publish` with the suggestion `entity=` gives, so neither the free-variable error nor a namespace
   * member's `mesh_reference_unknown_entity` reports it too.
   */
  exemptFree?: ReadonlySet<unknown>;
}

const ROOTS = new Set(["self", "input", "actor", "context", "before"]);
/**
 * The names of the scope a function is handed. They behave as the function's parameters do: inside the function
 * a free `input` or `context` is the root, even when the file imports something under that name (a helper, or an entity
 * under an alias such as `import { List as context }`), which stays the import everywhere outside the function.
 */
export const SCOPE_NAMES: ReadonlySet<string> = ROOTS;
/** The scope roots of a handler body: the event it handles and the context it runs with (`notes/architecture/handlers-design.md`, H12). */
const HANDLER_ROOTS: ReadonlySet<string> = new Set(["event", "context"]);
/** The roots of every other function a handler body cannot read: it runs for an event, with no record and no input. */
const NOT_HANDLER_ROOTS: ReadonlySet<string> = new Set([...ROOTS].filter((name) => !HANDLER_ROOTS.has(name)));
/** The scope roots of the function `ctx` is about: a handler body's, or every other function's. */
const rootNames = (ctx: Pick<ConvertContext, "handlerBody">): ReadonlySet<string> => (ctx.handlerBody ? HANDLER_ROOTS : SCOPE_NAMES);
const HANDLER_SCOPE = "a handler runs for an event, with no record, no input and no transaction value";
/** `mesh_event_handler_scope` at `offset`, for a root (`self`), a member (`&x`) or a transaction value (`%.now`) a handler body reads. */
function handlerScope(ctx: ConvertContext, what: string, offset: number): void {
  const [message, fix] = what === "actor"
    ? [`${HANDLER_SCOPE}: \`actor\` is not in its scope; it reads \`event\` and \`context\``, "read `context.actor`"]
    : what.startsWith("&")
      ? [`\`${what}\` reads a record, and a handler has none: it reads \`event\` and \`context\``, "read the event's payload (`event.payload`), or call an action of the entity"]
      : what.startsWith("%.")
        ? [`${HANDLER_SCOPE}: \`${what}\` is not in its scope; it reads \`event\` and \`context\``, "read when the event happened as `event.occurredAt`"]
        : [`${HANDLER_SCOPE}: \`${what}\` is not in its scope; it reads \`event\` and \`context\``, "read the event's payload (`event.payload`), or call an action of the entity"];
  ctx.report({ severity: "error", code: "mesh_event_handler_scope", message, position: ctx.at(offset), hint: fix });
}
/**
 * The globals a function may use: `undefined`, and every global value the project's type files declare
 * (`LIBRARY_VALUES`, generated from the TypeScript library's ECMAScript files and from `bun-types`: `WeakMap`,
 * `TextEncoder`, `URL`, `queueMicrotask`; bead mesh-6d59). `structuredClone` is one: the expressions file binds it to
 * `cloneValue`, which copies a read-only record. Only those the project's `lib` loads (`ProjectLib.includes`): a newer one
 * (`Temporal` under ES2025) is a free variable whose message says so (`freeVariableReport`, beads mesh-g46u, mesh-yh69).
 * `bound` is what a printed plain function binds from `$globals.ts` when it reads one: all but `undefined`, which names no
 * declaration, and `structuredClone`, bound to `cloneValue`. One pair per target.
 */
const GLOBALS_OF = new Map<ProjectLib, { all: ReadonlySet<string>; bound: ReadonlySet<string> }>();
function globalsOf(lib: ProjectLib): { all: ReadonlySet<string>; bound: ReadonlySet<string> } {
  const known = GLOBALS_OF.get(lib);
  if (known) return known;
  const all: ReadonlySet<string> = new Set(["undefined", ...[...LIBRARY_VALUES].filter(([, file]) => lib.includes(file)).map(([name]) => name)]);
  const globals = { all, bound: new Set([...all].filter((name) => name !== "undefined" && name !== "structuredClone")) };
  GLOBALS_OF.set(lib, globals);
  return globals;
}
/** The message and fix of a free variable: a global newer than the project's `lib` says so, any other name gets `FREE_VARIABLE`'s. */
function freeVariableReport(name: string, ctx: Pick<ConvertContext, "handlerBody" | "noHelpers" | "mixin" | "lib">, fix: () => string | null): { message: string; hint: string | null } {
  const file = LIBRARY_VALUES.get(name);
  if (file !== undefined && !ctx.lib.includes(file)) { const newer = ctx.lib.newerGlobal(name, file, "value"); return { message: newer.message, hint: newer.fix }; }
  return { message: FREE_VARIABLE(name, ctx), hint: fix() };
}
/**
 * Mesh's own functions, which a function in an entity file reads as members of `Mesh`, imported from "meshfw"
 * (`import { Mesh } from "meshfw"`, or under an alias). `privileged` and `checkPolicies` and `can` have no
 * `fn`: a function that calls one is plain code, since what it reads is not an expression over the record. `args` is what a call passes, for the examples.
 * The instant is not one of them: it is the current transaction's, `%.now` (`TRANSACTION_MEMBERS`).
 */
const MESH_FUNCTIONS: ReadonlyMap<string, { fn?: FunctionId; arity: number; args: string }> = new Map([
  ["isSystem", { fn: "isSystem", arity: 1, args: "context" }],
  ["privileged", { arity: 1, args: "Task" }],
  // ask another action's policies. Plain code too: what they read is not an expression over the record.
  ["checkPolicies", { arity: 3, args: "Task.complete, input, context" }],
  ["can", { arity: 3, args: "Task.complete, input, context" }],
]);
/** The functions of `MESH_FUNCTIONS` that ask another action's policies (`Mesh.checkPolicies`, `Mesh.can`). */
const ASKING = new Set(["checkPolicies", "can"]);
/**
 * What `%.` reads: `%` is the current transaction, and these are its properties, values and not calls: `%.now`,
 * its instant, and `%.today`, that instant at 00:00 UTC: the registry's `now` and `today`, one instant per transaction,
 * read by translated and plain code alike.
 */
const TRANSACTION_MEMBERS: ReadonlyMap<string, { fn: "now" | "today"; what: string }> = new Map([
  ["now", { fn: "now", what: "the current transaction's instant" }],
  ["today", { fn: "today", what: "the current transaction's date, its instant at 00:00 UTC" }],
]);
const TRANSACTION_LIST = [...TRANSACTION_MEMBERS.keys()].map((name) => `\`%.${name}\``).join(" and ");
/** The `%.name` mark MX's transaction row leaves on the node it lowers `%.name` to (`syntax/transaction.ts`). */
const transactionMark = (n: N | undefined): { name: string; span: { sourceStart: number; sourceEnd: number } } | undefined =>
  (n?.extra as { mxTransaction?: { name: string; span: { sourceStart: number; sourceEnd: number } } } | undefined)?.mxTransaction;
/**
 * The `%.name` reads an assignment, an update, a `for...in`/`for...of` head or a `delete` writes to or through (`%.now`,
 * `%.now.x`, `[%.now] = ...`), from the marks only: the target's member-access root is marked, as `&name` is.
 */
function writtenTransaction(target: N | undefined): N[] {
  if (!target) return [];
  let root = target;
  while (!transactionMark(root) && (root.type === "MemberExpression" || root.type === "OptionalMemberExpression") && root.object)
    root = root.object as N;
  if (transactionMark(root)) return [root];
  if (target.type === "ArrayPattern") return ((target.elements ?? []) as (N | null)[]).flatMap((e) => writtenTransaction(e ?? undefined));
  if (target.type === "ObjectPattern")
    return ((target.properties ?? []) as N[]).flatMap((p) => writtenTransaction((p.value ?? p.argument) as N | undefined));
  if (target.type === "RestElement" || target.type === "AssignmentPattern") return writtenTransaction((target.argument ?? target.left) as N | undefined);
  return [];
}
/**
 * The `%.name` reads a call's callee or a tagged template's tag can be the value of, so that the call calls it: the read
 * itself (`%.now()`), through parentheses and type assertions, a sequence's last expression (`(0, %.now)()`), a
 * conditional's branches, and the operands of `||` and `??` and the right one of `&&`.
 */
function calledTransaction(callee: N | undefined): N[] {
  if (!callee) return [];
  if (transactionMark(callee)) return [callee];
  switch (callee.type) {
    case "ParenthesizedExpression": case "TSAsExpression": case "TSSatisfiesExpression": case "TSNonNullExpression": case "TSTypeAssertion": case "TypeCastExpression":
      return calledTransaction(callee.expression as N | undefined);
    case "SequenceExpression": return calledTransaction(((callee.expressions ?? []) as N[]).at(-1));
    case "ConditionalExpression": return [...calledTransaction(callee.consequent as N), ...calledTransaction(callee.alternate as N)];
    case "LogicalExpression":
      return callee.operator === "&&" ? calledTransaction(callee.right as N) : [...calledTransaction(callee.left as N), ...calledTransaction(callee.right as N)];
    default: return [];
  }
}
/** The members every object has, which TypeScript gives `Mesh` too: reading one is no unknown Mesh function. */
const OBJECT_MEMBERS = new Set(["constructor", "toString", "toLocaleString", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable"]);
/** `a`, `a and b`, `a, b and c`: the last item joined with "and" (an item may hold commas). */
const listed = (items: readonly string[]): string => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
/** `Mesh.isSystem(context)` as a file that imports `Mesh` under `local` writes it, with the call's own arguments when it has them. */
const meshCall = (local: string, name: string, args?: string) => `${local}.${name}(${args ?? MESH_FUNCTIONS.get(name)?.args ?? ""})`;
/**
 * The authored arguments of the call whose callee is the identifier the walk is at (`Eone` for `privileged(Eone)`), when
 * their number is the arity of Mesh's function of that name: a fix that rewrites the call keeps them.
 */
function ownArguments(name: string, parent: N | undefined, key: string | undefined, ctx: ConvertContext): string | undefined {
  if (!parent || key !== "callee" || (parent.type !== "CallExpression" && parent.type !== "OptionalCallExpression")) return undefined;
  const args = (parent.arguments ?? []) as N[];
  if (args.length !== MESH_FUNCTIONS.get(name)?.arity || args.length === 0) return undefined;
  const end = args[args.length - 1]!.end;
  return typeof end === "number" ? ctx.source.slice(start(args[0]!), end) : undefined;
}
/**
 * The member a node reads from the file's `Mesh` import (`isSystem` for `Mesh.isSystem`, `Mesh?.isSystem` or `Mesh["isSystem"]`), or undefined
 * when the node reads no named member of it. `shadowed` says whether a binding of the function in scope hides the name;
 * a scope name (`input`) is always the root, never an import of that name.
 */
function meshMember(n: N, ctx: ConvertContext, shadowed: (name: string) => boolean): { local: string; name: string } | undefined {
  if (n.type !== "MemberExpression" && n.type !== "OptionalMemberExpression") return undefined;
  const object = n.object as N;
  if (object?.type !== "Identifier" || !isMeshImport(object.name!, ctx, shadowed)) return undefined;
  const property = n.property as N;
  const name = fixedKey(property, n.computed);
  return name === undefined ? undefined : { local: object.name!, name };
}
/** The fixed key a member name or an object pattern key writes: an identifier, a string, or a template literal with no `${}` (its cooked text). */
function fixedKey(key: N | undefined, computed: boolean | undefined): string | undefined {
  if (key?.type === "Identifier") return computed ? undefined : key.name;
  if (key?.type === "StringLiteral") return String(key.value);
  if (key?.type === "TemplateLiteral" && ((key.expressions ?? []) as N[]).length === 0) {
    const cooked = ((key.quasis ?? []) as N[])[0]?.value as { cooked?: string | null } | undefined;
    return cooked?.cooked ?? undefined;
  }
  return undefined;
}
const isMeshImport = (name: string, ctx: ConvertContext, shadowed: (name: string) => boolean) =>
  ctx.mesh?.has(name) === true && !shadowed(name) && !rootNames(ctx).has(name);
/**
 * The members of the file's `Mesh` import that a read of it (`n`, an identifier that is that import) names, each with the
 * node that names it: the member it reads (`Mesh.isSystem`, `Mesh?.isSystem`, `Mesh["isSystem"]`), or each fixed key of an object pattern
 * it initialises (`const { privileged, now: clock } = Mesh`, `({ today } = Mesh)`, a parameter's default `{ now } = Mesh`).
 * A rest element or a computed key names no member: such a read is opaque, as passing `Mesh` to a helper is. So is any read of
 * `Mesh` whole (`const M = Mesh; M.can(...)`, `(0, Mesh).can`, `Mesh[k]`, `[Mesh].map(...)`): the build sees no call in it and
 * adds no error for it, since `const M = Mesh; M.isSystem(context)` is legal in a policy. It hides a call as a helper does:
 * refused at run time where a hidden call is refused (a computed field, a read policy), and run in a write policy.
 */
function meshReads(n: N, parent: N | undefined, key: string | undefined, ctx: ConvertContext, shadowed: (name: string) => boolean): { local: string; name: string; at: N }[] {
  if (!parent) return [];
  if (key === "object") {
    const member = meshMember(parent, ctx, shadowed);
    return member ? [{ ...member, at: parent.property as N }] : [];
  }
  const destructured = (parent.type === "VariableDeclarator" && key === "init") ? parent.id as N
    : ((parent.type === "AssignmentExpression" || parent.type === "AssignmentPattern") && key === "right") ? parent.left as N
    : undefined;
  if (destructured?.type !== "ObjectPattern") return [];
  return ((destructured.properties ?? []) as N[]).flatMap((property) => {
    if (property.type !== "ObjectProperty") return [];
    const at = property.key as N;
    const name = at?.type === "StringLiteral" ? String(at.value) : fixedKey(at, property.computed);
    return name === undefined ? [] : [{ local: n.name!, name, at }];
  });
}
const FREE_VARIABLE = (name: string, ctx: Pick<ConvertContext, "handlerBody" | "noHelpers" | "mixin">) =>
  ctx.mixin
    ? ctx.handlerBody
      ? `\`${name}\` is not defined here: a handler in a mixin file may use its \`event\` and \`context\` and its own locals, and a mixin file takes no import`
      : `\`${name}\` is not defined here: a function in a mixin file may use its parameters, \`&members\`, the transaction's ${TRANSACTION_LIST} and JavaScript's globals, and a mixin file takes no import`
  : ctx.noHelpers
    ? `\`${name}\` is not defined here: a handler in an aggregate file may use its \`event\` and \`context\`, its own locals and the entities the file imports`
    : ctx.handlerBody
      ? `\`${name}\` is not defined here: a handler may use its \`event\` and \`context\`, its own locals, imported helpers, its own entity and the imported ones, and Mesh's functions through \`Mesh\`, imported from "meshfw"`
      : `\`${name}\` is not defined here: a function in an entity file may use its parameters, \`&members\`, imported helpers, its own entity and the imported ones, the transaction's ${TRANSACTION_LIST}, and Mesh's functions through \`Mesh\`, imported from "meshfw"`;
/**
 * What fixes an unknown name: a Mesh function written bare is a member of `Mesh`, which the file may not import yet. The
 * fix names the file's `Mesh` import where it can be read: an alias that a binding hides at the reference (`shadowed`), or
 * that is a scope name (`input`: the import is accepted, and in every function the name is the root), is not one, and the
 * fix says so instead of naming it.
 */
function freeVariableFix(name: string, ctx: ConvertContext, shadowed: (name: string) => boolean, args?: string): string {
  // A bare `now` or `today` is the transaction's.
  if (TRANSACTION_MEMBERS.has(name)) return ctx.handlerBody ? "read when the event happened as `event.occurredAt`" : `write \`%.${name}\`, ${TRANSACTION_MEMBERS.get(name)!.what}, with no \`()\``;
  // A mixin file imports no helper and no `Mesh`: a function that needs one belongs in the entity, which may import it.
  if (ctx.mixin)
    return MESH_FUNCTIONS.has(name) || name === "Mesh"
      ? "a mixin file cannot import `Mesh`: write this function in the entity that uses the mixin, which can"
      : ctx.handlerBody ? "read it from `event` or `context`, or write this handler in the entity that uses the mixin" : "write this function in the entity that uses the mixin, which can import it";
  // An aggregate file imports no helper and no `Mesh`: what its handler needs from one, an action of an entity does.
  if (ctx.noHelpers)
    return MESH_FUNCTIONS.has(name) || name === "Mesh"
      ? "an aggregate file cannot import `Mesh`: call an action of an entity that does the check"
      : "read it from `event` or `context`, or call an action of an imported entity";
  const locals = [...(ctx.mesh ?? [])];
  const local = locals.find((candidate) => isMeshImport(candidate, ctx, shadowed));
  const hidden = local === undefined ? locals.find((candidate) => !rootNames(ctx).has(candidate)) : undefined;
  if (MESH_FUNCTIONS.has(name)) {
    if (local !== undefined) return `write \`${meshCall(local, name, args)}\``;
    if (hidden !== undefined) return `write \`${meshCall(hidden, name, args)}\`, renaming the binding that hides \`${hidden}\` here`;
    return locals.length
      ? `write \`${meshCall("Mesh", name, args)}\` and import \`Mesh\` under a name that is not a scope name: \`import { Mesh } from "meshfw"\``
      : `write \`${meshCall("Mesh", name, args)}\` and import \`Mesh\` from "meshfw": \`import { Mesh } from "meshfw"\``;
  }
  if (name === "Mesh") {
    if (local !== undefined) return `write \`${local}\`, the name this file imports \`Mesh\` under`;
    if (hidden !== undefined) return `write \`${hidden}\`, the name this file imports \`Mesh\` under, renaming the binding that hides it here`;
    return `import it: \`import { Mesh } from "meshfw"\``;
  }
  return "import it from a helper module, or pass it in through `context`";
}
const BINARY: Record<string, FunctionId> = {
  "<": "lt", "<=": "lte", ">": "gt", ">=": "gte", "+": "add", "-": "sub", "*": "mul", "/": "div",
};

class Plain extends Error {
  constructor(readonly why: PlainWhy, readonly detail: string, readonly node: N) { super(detail); }
}

const start = (n: N): number => n.start ?? n.loc?.start.index ?? 0;

/** Adds to `names` the names a binding pattern (a parameter, a declarator's id, a catch parameter) binds. */
function patternNames(p: N | null | undefined, names: Set<string>): void {
  if (!p) return;
  switch (p.type) {
    case "Identifier": names.add(p.name!); break;
    case "ObjectPattern": for (const prop of p.properties ?? []) patternNames((prop.type === "RestElement" ? prop.argument : prop.value) as N, names); break;
    case "ArrayPattern": for (const e of p.elements ?? []) patternNames(e as N | null, names); break;
    case "AssignmentPattern": patternNames(p.left as N, names); break;
    case "RestElement": patternNames(p.argument as N, names); break;
    case "TSParameterProperty": patternNames(p.parameter as N, names); break;
  }
}

const FUNCTION_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);

/** The `var` declarations of a function body, hoisted to the function: every one outside a nested function. */
function hoistedVars(body: unknown, names: Set<string>): void {
  if (!body || typeof body !== "object") return;
  if (Array.isArray(body)) { for (const b of body) hoistedVars(b, names); return; }
  const n = body as N;
  if (typeof n.type === "string" && (n.type.startsWith("TS") || FUNCTION_TYPES.has(n.type))) return;
  if (n.type === "VariableDeclaration" && n.kind === "var") for (const d of n.declarations ?? []) patternNames((d as N).id, names);
  for (const [k, child] of Object.entries(n)) if (k !== "loc" && k !== "extra") hoistedVars(child, names);
}

/** The lexical declarations of a statement list: `let`, `const`, `using`, classes and functions. */
function lexicalNames(statements: readonly N[], names: Set<string>): void {
  for (const statement of statements) {
    if (statement.type === "VariableDeclaration") for (const d of statement.declarations ?? []) patternNames((d as N).id, names);
    if ((statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") && statement.id) patternNames(statement.id as N, names);
  }
}

/**
 * The names a node declares for the code inside it, or undefined when it opens no scope: a function's parameters, its
 * own name (an expression's) and its `var`s; a block's lexical declarations; a loop head's; a catch clause's parameter;
 * a class expression's name. A reference resolves to the nearest of these that has its name.
 *
 * A function's `var`s share the scope of its parameters, so `function f(at = Mesh.isSystem(c)) { var Mesh = 0 }` binds no
 * `Mesh`. JavaScript gives that default the outer `Mesh`, but Bun's engine does not when the outer binding is two or more
 * functions up, which a printed function's `Mesh` always is: it throws `ReferenceError: Mesh is not defined` (Bun 1.3.14
 * and 1.4.2; Node gives the outer one). Binding none keeps the failure at the type check (TS2304) instead of at run time.
 */
function scopeNames(n: N): Set<string> | undefined {
  const names = new Set<string>();
  if (FUNCTION_TYPES.has(n.type)) {
    if (n.type === "FunctionExpression" && n.id) patternNames(n.id as N, names);
    for (const p of n.params ?? []) patternNames(p as N, names);
    if (n.body?.type === "BlockStatement") hoistedVars(n.body.body, names);
    return names;
  }
  switch (n.type) {
    case "BlockStatement": case "Program": case "StaticBlock": lexicalNames((n.body ?? []) as N[], names); return names;
    case "SwitchStatement": lexicalNames(((n.cases ?? []) as N[]).flatMap((c) => (c.consequent ?? []) as N[]), names); return names;
    case "ForStatement": if (n.init?.type === "VariableDeclaration") lexicalNames([n.init as N], names); return names;
    case "ForInStatement": case "ForOfStatement": if (n.left?.type === "VariableDeclaration") lexicalNames([n.left as N], names); return names;
    case "CatchClause": patternNames(n.param as N, names); return names;
    case "ClassExpression": if (n.id) patternNames(n.id as N, names); return names;
    default: return undefined;
  }
}

/** Every name bound anywhere in the function. Flat on purpose: it never reports a false error. */
function bindings(root: N): Set<string> {
  const names = new Set<string>();
  const pattern = (p: N | null | undefined): void => patternNames(p, names);
  const walk = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    const n = value as N;
    if (typeof n.type === "string" && n.type.startsWith("TS")) return;
    switch (n.type) {
      case "VariableDeclarator": pattern(n.id); break;
      case "FunctionDeclaration": case "FunctionExpression": case "ArrowFunctionExpression": case "ObjectMethod": case "ClassMethod":
        if (n.id) pattern(n.id);
        for (const p of n.params ?? []) pattern(p);
        break;
      case "ClassDeclaration": case "ClassExpression": if (n.id) pattern(n.id); break;
      case "CatchClause": pattern(n.param); break;
    }
    for (const [k, child] of Object.entries(n)) if (k !== "loc" && k !== "extra") walk(child);
  };
  walk(root);
  return names;
}

/**
 * Free-variable errors for one function, at the identifier. Returns the scope names the function reads as variables
 * that no scope of the function binds, in a fixed order: what the printed function takes from the scope. `&name` reads
 * none of them: it is the record's member whatever the function names a local, so it sets `names.record` instead. Each reference is resolved against its own enclosing scopes, as the `Mesh` import is: a
 * loop variable, a nested parameter or a `catch` parameter called `input` shadows the root only where it is in scope,
 * and a read of `input` elsewhere in the function is still the root.
 * Adds to `called` each of Mesh's functions (`isSystem`, `privileged`) the function reads as a member of the file's `Mesh`
 * import, called or not, and each member of the transaction it reads (`now` for `%.now`, `today` for `%.today`), reports
 * a `%.` name, call or write it refuses, and adds to `names.mesh` each name of the `Mesh` import it reads, where no enclosing scope
 * binds the name: each reference is resolved against its own scopes, so `[1].some((Mesh) => Mesh === 1) && Mesh.isSystem(c)`
 * reads the import (a function's `var`s count for its parameters: `scopeNames`).
 */
/** The identifier a member chain starts at: `billing` in `billing?.Invoice["open"]`, through any wrapper MX leaves. */
function chainRoot(n: N): N | undefined {
  let at: N | undefined = n;
  while (at && at.type !== "Identifier") {
    if (at.type === "MemberExpression" || at.type === "OptionalMemberExpression") at = at.object as N;
    else if (CHAIN_WRAPPERS.has(at.type)) at = at.expression as N;
    else return undefined;
  }
  return at;
}
const CHAIN_WRAPPERS = new Set(["ParenthesizedExpression", "TSNonNullExpression", "TSAsExpression", "TSSatisfiesExpression", "TSTypeAssertion"]);

/**
 * The call a member chain that starts at an entity makes, for the architecture rules: the first member after the entity
 * (`close` in `Task.close(...)`, `Task["close"](...)`, ``Task[`close`](...)`` and `Task.close.call(...)`), and through a namespace import the
 * entity it names (`work.Task.close`). A member the build cannot read (`Task[name]`) gives none.
 */
function entityCall(callee: N, root: N, ctx: ConvertContext): EntityCall | undefined {
  const members: (string | undefined)[] = [];
  for (let at: N | undefined = callee; at && at !== root; ) {
    if (at.type === "MemberExpression" || at.type === "OptionalMemberExpression") {
      const property = at.property as N;
      members.unshift(!at.computed && property.type === "Identifier" ? property.name : at.computed ? staticString(property) : undefined);
      at = at.object as N;
    } else at = at.expression as N;
  }
  const namespace = ctx.namespaces?.has(root.name!) === true;
  const qualified = namespace ? members[0] : undefined;
  const member = namespace ? members[1] : members[0];
  if (member === undefined || (namespace && qualified === undefined)) return undefined;
  return { binding: root.name!, ...(qualified !== undefined ? { qualified } : {}), member, position: ctx.at(start(root)) };
}

/** The string a computed member names when the build can read it: `"close"`, or a template with no substitution. */
function staticString(n: N): string | undefined {
  if (n.type === "StringLiteral") return String(n.value);
  const quasis = n.quasis as { value: { cooked?: string | null } }[] | undefined;
  if (n.type === "TemplateLiteral" && (n.expressions as unknown[] | undefined)?.length === 0 && quasis?.length === 1) return quasis[0]!.value.cooked ?? undefined;
  return undefined;
}

function freeVariables(fn: N, ctx: ConvertContext, called: Set<string>, names: Names): string[] {
  const bound = bindings(fn);
  const roots = new Set<string>();
  const entities = ctx.entities ?? new Set<string>();
  const scopeRoots = rootNames(ctx);
  // In a handler body another function's root (`self`) is reported as out of the handler's scope, not as a free variable.
  const known = (name: string) =>
    bound.has(name) || ctx.imported.has(name) || entities.has(name) || scopeRoots.has(name) || globalsOf(ctx.lib).all.has(name)
    || (ctx.handlerBody === true && NOT_HANDLER_ROOTS.has(name));
  /** Whether a free `name` read in `scope` is an entity the file names: no scope binds it and it is no scope name. */
  const namesEntity = (name: string, scope: ReadonlySet<string>) => entities.has(name) && !scope.has(name) && !scopeRoots.has(name);
  /**
   * Whether `n` names one entity: an entity's name (`Invoice`), or a member of an entity file's namespace import
   * (`billing.Invoice`) that the file declares. A namespace alias alone names a file, not an entity.
   */
  const isEntity = (n: N | undefined, scope: ReadonlySet<string>): boolean => {
    if (n?.type === "Identifier") return namesEntity(n.name!, scope) && !ctx.namespaces?.has(n.name!);
    const object = n?.object as N | undefined;
    return n?.type === "MemberExpression" && !n.computed && object?.type === "Identifier" && (n.property as N)?.type === "Identifier"
      && namesEntity(object.name!, scope) && ctx.namespaces?.has(object.name!) === true
      && ctx.reference?.({ qualifier: { name: object.name!, offset: start(object) }, name: (n.property as N).name!, offset: start(n.property as N) }).ok !== false;
  };
  // What a call calls (`limit()`, `h.limit()`, `new Limit()`, a template's tag) and what it is handed, through the
  // wrappers MX leaves: a parent is walked before its children, so a helper module's name knows whether it is called.
  const callees = new WeakSet<N>();
  const handedOver = new WeakSet<N>();
  const walk = (value: unknown, parent: N | undefined, key: string | undefined, scope: ReadonlySet<string>): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const v of value) walk(v, parent, key, scope); return; }
    const n = value as N;
    if (typeof n.type === "string" && n.type.startsWith("TS")) return;
    if (n.type === "PrivateName") return; // `#x` names a class member, never a variable
    // `%.now`: the current transaction's. It is read as a value, never called; its object, `%`, is no variable.
    const mark = transactionMark(n);
    if (mark) {
      const member = TRANSACTION_MEMBERS.get(mark.name);
      if (!member)
        ctx.report({
          severity: "error",
          code: "mesh_expression_unknown_transaction_member",
          message: `\`%.${mark.name}\` is not a member of the transaction: \`%\` is the current transaction, and holds ${TRANSACTION_LIST}`,
          position: ctx.at(mark.span.sourceStart),
          hint: `write \`%.now\` for ${TRANSACTION_MEMBERS.get("now")!.what}, or \`%.today\` for ${TRANSACTION_MEMBERS.get("today")!.what}`,
        });
      else if (ctx.handlerBody) handlerScope(ctx, `%.${mark.name}`, mark.span.sourceStart);
      else called.add(member.fn);
      return;
    }
    // `%.now()`, `new %.now`, `%.now\`x\``, `(0, %.now)()`: a call of the transaction's value, which is no function.
    const calledValue = n.type === "CallExpression" || n.type === "OptionalCallExpression" || n.type === "NewExpression" ? n.callee as N
      : n.type === "TaggedTemplateExpression" ? n.tag as N
      : undefined;
    const calledNode = unwrapped(calledValue);
    if (calledNode) callees.add(calledNode);
    if (n.type === "CallExpression" || n.type === "OptionalCallExpression" || n.type === "NewExpression")
      for (const argument of (n.arguments ?? []) as N[]) {
        const handed = unwrapped(argument);
        if (handed) handedOver.add(handed);
      }
    for (const target of calledTransaction(calledValue)) {
      const mark = transactionMark(target)!;
      const member = TRANSACTION_MEMBERS.get(mark.name);
      if (member)
        ctx.report({
          severity: "error",
          code: "mesh_expression_transaction_call",
          message: `\`%.${mark.name}\` is a value, not a function: it is ${member.what}`,
          position: ctx.at(mark.span.sourceStart),
          hint: `write \`%.${mark.name}\`, without ${n.type === "TaggedTemplateExpression" ? "the template after it" : n.type === "NewExpression" ? "\`new\`" : "\`()\`"}`,
        });
    }
    // `&name`: the record's member, whatever the function names a local (`self`): its stand-in `self` is no variable.
    if (ctx.members?.has(n)) {
      if (ctx.handlerBody) {
        const member = ctx.members.get(n)!;
        handlerScope(ctx, `&${member.name}`, member.span.sourceStart);
        return;
      }
      names.record = true;
      return;
    }
    // Writing to `%.now`, or through it, is refused: the transaction pins its instant.
    const written = n.type === "AssignmentExpression" ? n.left as N
      : n.type === "UpdateExpression" || (n.type === "UnaryExpression" && n.operator === "delete") ? n.argument as N
      : n.type === "ForInStatement" || n.type === "ForOfStatement" ? n.left as N
      : undefined;
    for (const target of writtenTransaction(written)) {
      const name = transactionMark(target)!.name;
      ctx.report({
        severity: "error",
        code: "mesh_expression_transaction_assign",
        message: `\`%.${name}\` cannot be written: \`%\` is the current transaction, and ${TRANSACTION_MEMBERS.get(name)?.what ?? `\`%.${name}\``} is read only`,
        position: ctx.at(start(n)),
        hint: `read it into a local of the function and change that: \`let at = %.${TRANSACTION_MEMBERS.has(name) ? name : "now"}\``,
      });
    }
    if (n.type === "Identifier") {
      const property = parent && (parent.type === "MemberExpression" || parent.type === "OptionalMemberExpression") && key === "property" && !parent.computed;
      const objectKey = parent && (parent.type === "ObjectProperty" || parent.type === "ObjectMethod" || parent.type === "ClassMethod" || parent.type === "ClassProperty") && key === "key" && !parent.computed;
      const label = parent && /^(LabeledStatement|BreakStatement|ContinueStatement)$/.test(parent.type) && key === "label";
      if (!property && !objectKey && !label && scopeRoots.has(n.name!) && !scope.has(n.name!)) roots.add(n.name!);
      // An import of that name is no root there: in a handler body `input` is the import (`import { x as input }`).
      if (!property && !objectKey && !label && ctx.handlerBody && NOT_HANDLER_ROOTS.has(n.name!) && !scope.has(n.name!) && n.start !== undefined
        && !ctx.imported.has(n.name!) && !entities.has(n.name!))
        handlerScope(ctx, n.name!, start(n));
      // The file's `Mesh` import, where no binding of the function hides it: the expressions file imports `Mesh` under
      // that name, as it imports a helper, and a member it reads is one of Mesh's functions.
      if (!property && !objectKey && !label && isMeshImport(n.name!, ctx, (name) => scope.has(name))) {
        names.mesh.add(n.name!);
        // A destructured member counts as a read of it, so `const { privileged } = Mesh` is still a call to `privileged`
        // for mesh_model_computed_composes, mesh_policy_read_privileged and a check's timing.
        for (const member of meshReads(n, parent, key, ctx, (name) => scope.has(name))) {
          if (MESH_FUNCTIONS.has(member.name)) {
            called.add(member.name);
            if (member.name === "privileged") (names.privileged ??= []).push(ctx.at(start(key === "object" ? n : member.at)));
            if (ASKING.has(member.name)) (names.asks ??= []).push(ctx.at(start(key === "object" ? n : member.at)));
            continue;
          }
          if (OBJECT_MEMBERS.has(member.name)) continue;
          const at = member.at;
          // `Mesh.now()` and `Mesh.today()` are gone: the instant is the current transaction's.
          const instant = TRANSACTION_MEMBERS.get(member.name);
          if (instant) {
            ctx.report({
              severity: "error",
              code: "mesh_expression_unknown_function",
              message: `\`${member.local}.${member.name}\` is not one of Mesh's functions: ${instant.what} is \`%.${member.name}\`, a property of \`%\`, the current transaction`,
              position: ctx.at(start(at)),
              hint: `write \`%.${member.name}\`, with no \`()\``,
            });
            continue;
          }
          ctx.report({
            severity: "error",
            code: "mesh_expression_unknown_function",
            message: `\`${member.local}.${member.name}\` is not one of Mesh's functions: \`${member.local}\` holds ${listed([...MESH_FUNCTIONS.keys()].map((name) => `\`${meshCall(member.local, name)}\``))}`,
            position: ctx.at(start(at)),
            hint: `call one of them, or import a function of your own from a helper module`,
          });
        }
      }
      // A scope name is the root wherever no scope of the function binds it, so an import of that name is not named here.
      if (!property && !objectKey && !label && !scope.has(n.name!) && !scopeRoots.has(n.name!)) {
        if (entities.has(n.name!)) names.entities.add(n.name!);
        if (ctx.events?.has(n.name!) || ctx.commands?.has(n.name!)) names.events.add(n.name!);
        if (ctx.helpers.has(n.name!)) {
          names.helpers.add(n.name!);
          // A helper module's name is a function to call: `limit()`, or `h.limit()` through a namespace import. Any other
          // read of it is a read of a value (`LIMIT`, `limits.max`, `h.LIMIT`, `h` itself, a function passed along).
          const namespace = ctx.namespaces?.has(n.name!) === true;
          const member = key === "object" && (parent!.type === "MemberExpression" || parent!.type === "OptionalMemberExpression") ? parent! : undefined;
          if (!callees.has(n) && !(namespace && member && callees.has(member))) {
            // `h.LIMIT`, or `h["LIMIT"]`, which names the same member.
            const memberKey = member?.property as N | undefined;
            const property = !namespace || !member || !memberKey ? undefined
              : !member.computed && memberKey.type === "Identifier" ? memberKey.name!
              : member.computed && memberKey.type === "StringLiteral" ? String(memberKey.value)
              : undefined;
            // A namespace import is never a function, so handing it over is no function passed along.
            const handed = handedOver.has(property !== undefined ? member! : n) && !(namespace && property === undefined);
            (names.values ??= []).push({ name: property !== undefined ? `${n.name}.${property}` : n.name!, position: ctx.at(start(n)), ...(handed ? { handed: true as const } : {}) });
          }
        }
        // `billing.Invoice`: what the namespace import's file declares, resolved as `entity=` resolves it.
        // A computed member written as a string (`billing["Invoice"]`) names the same member.
        const member = parent?.property as N | undefined;
        const memberName = !parent?.computed && member?.type === "Identifier" ? member.name
          : parent?.computed && member?.type === "StringLiteral" ? String(member.value) : undefined;
        // The callee of a `new` a `publish` returns is checkPublished's to report, as an event.
        // The alias of a file that declares no entity (an event, a command or an aggregate file) is read the same way: its
        // members are what the file declares, so `t.TaskAggregate` or `t.Nope` is the namespace member's unknown code (R24a).
        const merged = ctx.events?.has(n.name!) || ctx.commands?.has(n.name!);
        const lookup = entities.has(n.name!) ? (merged && ctx.memberReference ? ctx.memberReference : ctx.reference) : merged ? ctx.memberReference : undefined;
        if (lookup && ctx.namespaces?.has(n.name!) && key === "object" && !ctx.exemptFree?.has(n)
          && (parent!.type === "MemberExpression" || parent!.type === "OptionalMemberExpression") && memberName !== undefined) {
          // An alias whose file also declares events or commands: `billing.InvoiceVoided` is a member as `billing.Invoice` is.
          const resolved = lookup({ qualifier: { name: n.name!, offset: start(n) }, name: memberName, offset: start(member!) });
          if (!resolved.ok && "code" in resolved)
            ctx.report({ severity: "error", code: resolved.code, message: resolved.message, position: ctx.at(resolved.offset), hint: resolved.fix ?? null, ...resolutionFixes(resolved, ctx.at) });
        }
        // The global `structuredClone`, unless the file imports something under its name.
        if (n.name === "structuredClone" && !ctx.imported.has(n.name) && !entities.has(n.name)) names.structuredClone = true;
        // Any other global the function may use (`Set`, `Error`), unless the file imports something under its name: the
        // printed function binds it from `$globals.ts`, so no name of the generated file can hide it.
        else if (globalsOf(ctx.lib).bound.has(n.name!) && !ctx.imported.has(n.name!) && !entities.has(n.name!)) names.globals.add(n.name!);
      }
      if (!property && !objectKey && !label && !known(n.name!) && n.start !== undefined && !ctx.exemptFree?.has(n)) {
        ctx.report({
          severity: "error",
          code: "mesh_expression_free_variable",
          ...freeVariableReport(n.name!, ctx, () => freeVariableFix(n.name!, ctx, (name) => scope.has(name), ownArguments(n.name!, parent, key, ctx))),
          position: ctx.at(start(n)),
        });
      }
      return;
    }
    // `new InvoicePaid(...)` in a function that is no `publish` step raises nothing: only a `publish` step raises an event.
    if (n.type === "NewExpression" && !ctx.publishStep) {
      const written = writtenReference(n.callee as N);
      const rootName = written?.qualifier?.name ?? written?.name;
      if (written && rootName !== undefined && ctx.events?.has(rootName) && !scope.has(rootName) && !scopeRoots.has(rootName) && ctx.eventReference?.(written).ok !== false)
        ctx.report({
          severity: "warning",
          code: "mesh_event_not_published",
          message: `\`new ${referenceTextOf(written)}(...)\` constructs an event here, and constructing one raises nothing: only a \`publish\` step raises an event`,
          position: ctx.at(start(n)),
          hint: `raise it with a \`publish\` step in the action's \`do\`: \`publish=() => new ${referenceTextOf(written)}({ ... })\``,
        });
    }
    // One of Mesh's functions called with the wrong number of arguments is an error, translated or plain (N3 of the M8a review).
    const callee = n.type === "CallExpression" || n.type === "OptionalCallExpression" ? n.callee as N : undefined;
    const member = callee ? meshMember(callee, ctx, (name) => scope.has(name)) : undefined;
    const spec = member ? MESH_FUNCTIONS.get(member.name) : undefined;
    const args = (n.arguments ?? []) as N[];
    if (member && spec && args.length !== spec.arity)
      ctx.report({
        severity: "error",
        code: "mesh_expression_arity",
        message: `\`${member.local}.${member.name}()\` takes ${spec.arity === 0 ? "no arguments" : `${spec.arity} argument${spec.arity === 1 ? "" : "s"}`}, and this call passes ${args.length}`,
        position: ctx.at(start(n)),
        hint: `write \`${meshCall(member.local, member.name)}\``,
      });
    // `Mesh.privileged(X)` takes an entity the file names: its own or an imported one, never a variable that holds one.
    const argument = args[0];
    const argumentRoot = argument && chainRoot(argument)?.name;
    if (member?.name === "privileged" && argument && !isEntity(argument, scope)
      && !(argumentRoot !== undefined && !scope.has(argumentRoot) && ctx.duplicates?.has(argumentRoot)))
      ctx.report({
        severity: "error",
        code: "mesh_expression_privileged_entity",
        message: `\`${member.local}.privileged()\` takes an entity this file names, its own or an imported one${argument.type === "Identifier" ? `, and \`${argument.name}\` is not one${ctx.namespaces?.has(argument.name!) ? `: it is a namespace import, and \`${argument.name}.Name\` names the entity it holds` : ""}` : ""}`,
        position: ctx.at(start(argument)),
        hint: `write \`${member.local}.privileged(Task)\`, naming the entity, and import it when it is another file's`,
      });
    // `Task.touch(...)`: a call to an entity's action, through a namespace import too (`billing.Invoice.open(...)`).
    // Any call on a member chain that starts at an entity the file names acts, whatever the member syntax
    // (`billing?.Invoice.open`, `billing["Invoice"].open`, `Task.touch.call`), so no spelling escapes `mesh_policy_acts`
    // and `mesh_model_computed_composes`.
    const root = callee && (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") ? chainRoot(callee) : undefined;
    if (root && namesEntity(root.name!, scope)) {
      names.acts = true;
      const call = entityCall(callee!, root, ctx);
      if (call) (names.calls ??= []).push(call);
    }
    const opened = scopeNames(n);
    const inner = opened && opened.size > 0 ? new Set([...scope, ...opened]) : scope;
    for (const [k, child] of Object.entries(n)) if (k !== "loc" && k !== "extra") walk(child, n, k, inner);
  };
  // The function's own parameters, name and `var`s; its body block adds its lexical declarations when the walk enters it.
  const own = scopeNames(fn) ?? new Set<string>();
  walk(fn.body, fn, "body", own);
  for (const p of fn.params ?? []) walk(p, fn, "params", own);
  // A handler body destructures its roots from its one parameter: a key naming another function's root is out of its scope.
  const params = (fn.params as N[] | undefined) ?? [];
  const param = params[0];
  // Its one parameter is `{ event, context }` (ruling D44 Q9): a second parameter, or a first that is no object pattern
  // (`(event, { context })`, `(args) => args.self`), would bind a name to the wrong value and hide the scope check.
  if (ctx.handlerBody) {
    const wrong = params.length > 1 ? params[1] : param && param.type !== "ObjectPattern" ? param : undefined;
    if (wrong)
      ctx.report({
        severity: "error",
        code: "mesh_event_handler_scope",
        message: "a handler takes one parameter, an object it destructures: `({ event, context })`",
        position: ctx.at(start(wrong)),
        hint: "destructure `{ event, context }` from the one parameter",
      });
  }
  if (ctx.handlerBody && param?.type === "ObjectPattern")
    for (const property of (param.properties ?? []) as N[]) {
      const key = property.type === "ObjectProperty" && !property.computed ? property.key as N | undefined : undefined;
      const name = key?.type === "Identifier" ? key.name : key?.type === "StringLiteral" ? String(key.value) : undefined;
      if (name !== undefined && NOT_HANDLER_ROOTS.has(name)) handlerScope(ctx, name, start(key!));
    }
  return [...scopeRoots].filter((name) => roots.has(name));
}

/**
 * What a function names besides its scope: the entities, whether it calls an entity's action, the helpers it reads as
 * values, each read of a helper module's name that is no call of it (`values`, which `translate` reports for a
 * one-expression function), whether it calls the global `structuredClone` and whether it reads the record through `&name` (`record`). The
 * node has no types (MX strips them), so a helper named only in a type is left to the TypeScript back end (`typeNames` in
 * `typescript/type-names.ts`).
 */
interface Names { entities: Set<string>; events: Set<string>; acts: boolean; helpers: Set<string>; mesh: Set<string>; globals: Set<string>; structuredClone?: true; privileged?: SourcePosition[]; asks?: SourcePosition[]; calls?: EntityCall[]; record?: true; values?: CapturedValue[] }
/** A read of a helper module's name that is no call of it: the name as written (`LIMIT`, `h.LIMIT`), and whether a call is handed it. */
interface CapturedValue { name: string; position: SourcePosition; handed?: true }

/** Whether the code uses an operator whose null rule differs between JavaScript and Mesh (`??` and `?.` do not). */
function hasDifferingOperator(root: unknown): boolean {
  const COMPARE = new Set(["<", "<=", ">", ">=", "===", "!==", "==", "!=", "+", "-", "*", "/"]);
  const walk = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some(walk);
    const n = value as N;
    if (typeof n.type === "string" && n.type.startsWith("TS")) return false;
    if (n.type === "BinaryExpression" && COMPARE.has(n.operator as string)) return true;
    if (n.type === "UnaryExpression" && (n.operator === "!" || n.operator === "-")) return true;
    if (n.type === "LogicalExpression" && n.operator !== "??") return true;
    if (n.type === "ConditionalExpression") return true; // truthiness of the test
    return Object.entries(n).some(([k, child]) => k !== "loc" && k !== "extra" && walk(child));
  };
  return walk(root);
}

/**
 * Every identifier the authored text spells, in its code, its types, its strings and its comments alike, with `\u`
 * escapes decoded (`$\u006eow` spells `$now`): more than the names it binds, which is never wrong for `internalNames`.
 */
function spelled(text: string): Set<string> {
  const decoded = text.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (escape, braced?: string, plain?: string) => {
    const code = parseInt(braced ?? plain!, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
  });
  return new Set(decoded.match(/[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/gu) ?? []);
}

/**
 * The names the printed function binds what Mesh's own edits read under (`InternalNames`): `$self` for the record when
 * the function reads `&name`, `$now` and `$today` for the transaction's `%.now` and `%.today`, each with the first number
 * that makes it a name the authored text does not spell (`$now1`). An author's local or parameter (`self`, `$`, `$s`)
 * cannot hide one, so `&n` is the record's member and `%.now` the transaction's instant wherever they are written.
 */
function internalNames(text: string, record: boolean, clock: readonly ("now" | "today")[]): InternalNames {
  const taken = spelled(text);
  const fresh = (base: string) => {
    let name = base;
    for (let n = 1; taken.has(name); n++) name = `${base}${n}`;
    return name;
  };
  return {
    ...(record ? { self: fresh("$self") } : {}),
    ...(clock.includes("now") ? { now: fresh("$now") } : {}),
    ...(clock.includes("today") ? { today: fresh("$today") } : {}),
  };
}

/**
 * The edits that turn the authored text into TypeScript: `&name` to the record's member (`$self.name`), `:atom` to a
 * string, and `%.now` and `%.today` to calls of the printed function's own `$now()` and `$today()`, which call the
 * run-time functions a translated expression calls over the scope the printed function is handed, so plain and
 * translated code read one instant, a fresh `Date` each read. The names are `internal`'s, which the authored text
 * does not spell. A `%.` name Mesh does not know is reported by `freeVariables` and left as written.
 */
function editsFor(fn: N, base: number, internal: InternalNames, atoms: AtomForwards, members: MemberForwards): SourceEdit[] {
  const edits: SourceEdit[] = [];
  // The `&x` of an `input.x ?? &x`.
  const fallbacks = new Set<unknown>();
  const walk = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    const n = value as N;
    const member = members.get(n);
    if (n.type === "LogicalExpression" && n.operator === "??") {
      const left = n.left as N, right = n.right as N;
      const name = right ? members.get(right)?.name : undefined;
      if (left?.type === "MemberExpression" && (left.object as N)?.type === "Identifier" && (left.object as N).name === "input"
        && !left.computed && (left.property as N)?.name === name && name !== undefined) fallbacks.add(right);
    }
    if (member)
      edits.push({ from: member.span.sourceStart - base, to: member.span.sourceEnd - base, text: `${internal.self}.${member.name}`, member: member.name, ...(fallbacks.has(n) ? { fallback: true as const } : {}) });
    const instant = transactionMark(n);
    if (instant) {
      const known = TRANSACTION_MEMBERS.get(instant.name);
      if (known) edits.push({ from: instant.span.sourceStart - base, to: instant.span.sourceEnd - base, text: `${internal[known.fn]}()` });
      return;
    }
    const atom = n.type === "StringLiteral" ? atoms.get(n) : undefined;
    if (atom)
      edits.push({ from: atom.sourceStart - base, to: atom.sourceEnd - base, text: JSON.stringify(String(n.value)) });
    for (const [k, child] of Object.entries(n)) if (k !== "loc" && k !== "extra") walk(child);
  };
  walk(fn);
  return edits.sort((a, b) => a.from - b.from);
}

interface Env {
  /** Parameter name in the function to the root it stands for. */
  roots: Map<string, string>;
  /** Quantifier parameters in scope. */
  locals: Set<string>;
  /** Whether the walk so far reads the record (self, before or a quantifier parameter). */
  reads: { record: boolean };
}

/** Written as a float (`2.0`, `1e3`): Babel's parsed value cannot tell, its raw text can. */
const isFloatLiteral = (n: N): boolean => {
  const raw = String((n.extra as { raw?: string } | undefined)?.raw ?? "");
  return !/^0[xXbBoO]/.test(raw) && /[.eE]/.test(raw);
};
const isNull = (n: SyntaxNode | undefined) => n?.type === "NullLiteral";

function convert(n: N, env: Env, ctx: ConvertContext, inArgs = false): ExprNode {
  const position: SourcePosition = ctx.at(start(n));
  const call = (fn: FunctionId, args: ExprNode[]): ExprNode => ({ kind: "call", fn, args, position });
  const sub = (child: SyntaxNode | null | undefined, inside = inArgs) => {
    if (!child) throw new Plain("unsupported-construct", "an empty slot", n);
    return convert(child as N, env, ctx, inside);
  };
  switch (n.type) {
    case "NumericLiteral": return { kind: "literal", value: n.value as number, ...(isFloatLiteral(n) ? { float: true as const } : {}), position };
    case "BooleanLiteral": return { kind: "literal", value: n.value as boolean, position };
    case "NullLiteral": return { kind: "literal", value: null, position };
    case "StringLiteral":
      return ctx.atoms?.has(n) ? { kind: "atom", value: String(n.value), position } : { kind: "literal", value: String(n.value), position };
    case "ParenthesizedExpression": return sub(n.expression);
    case "Identifier": {
      const name = n.name!;
      const root = env.roots.get(name);
      if (root) {
        if (root === "self" || root === "before") env.reads.record = true;
        return { kind: "var", name: root, position };
      }
      if (env.locals.has(name)) { env.reads.record = true; return { kind: "var", name, position }; }
      if (name === "self") { env.reads.record = true; return { kind: "var", name: "self", position }; }
      if (ctx.rowParameter && SCOPE_NAMES.has(name)) return { kind: "var", name, position };
      if (name === "undefined") throw new Plain("unsupported-construct", "`undefined` (Mesh has no undefined; use null)", n);
      if (ctx.entities?.has(name) && !SCOPE_NAMES.has(name)) throw new Plain("calls-entity", `the entity \`${name}\``, n);
      if (!ctx.imported.has(name) && !globalsOf(ctx.lib).all.has(name) && !SCOPE_NAMES.has(name)) {
        // Not bound in this expression's own scope (a quantifier parameter used outside its quantifier, say).
        ctx.report({
          severity: "error",
          code: "mesh_expression_free_variable",
          ...freeVariableReport(name, ctx, () => freeVariableFix(name, ctx, (local) => env.roots.has(local) || env.locals.has(local))),
          position: ctx.at(start(n)),
        });
        throw new Plain("unsupported-construct", `the name \`${name}\``, n);
      }
      throw new Plain("unsupported-construct", `the name \`${name}\``, n);
    }
    case "MemberExpression": case "OptionalMemberExpression": {
      // `%.now`: the transaction's instant, the function `now` of the scope. An unknown name was reported.
      const instant = transactionMark(n);
      if (instant) {
        const known = TRANSACTION_MEMBERS.get(instant.name);
        if (!known) throw new Plain("unsupported-construct", `\`%.${instant.name}\``, n);
        return { kind: "call", fn: known.fn, args: [], position: ctx.at(instant.span.sourceStart) };
      }
      if (n.computed) throw new Plain("unsupported-construct", "computed member access", n);
      const name = String(n.property.name);
      const mark = ctx.members?.get(n);
      const here = mark ? ctx.at(mark.span.sourceStart) : position;
      if (mark && n.object?.type === "Identifier" && n.object.name === "self") {
        env.reads.record = true;
        return { kind: "member", object: { kind: "var", name: "self", position: here }, name, optional: false, position: here };
      }
      if (name === "length" && !mark) return { kind: "call", fn: "length", args: [sub(n.object)], position };
      return { kind: "member", object: sub(n.object), name, optional: n.type === "OptionalMemberExpression" && n.optional === true, position: here };
    }
    case "UnaryExpression": {
      if (n.operator === "!") return call("not", [sub(n.argument)]);
      if (n.operator === "-") {
        if (n.argument?.type === "NumericLiteral") return { kind: "literal", value: -Number(n.argument.value), ...(isFloatLiteral(n.argument as N) ? { float: true as const } : {}), position };
        return call("neg", [sub(n.argument)]);
      }
      throw new Plain("unsupported-construct", `unary \`${n.operator}\``, n);
    }
    case "BinaryExpression": {
      const op = n.operator as string;
      if (op === "===" || op === "!==" || op === "==" || op === "!=") {
        const loose = op === "==" || op === "!=";
        const negate = op === "!==" || op === "!=";
        if (isNull(n.left) || isNull(n.right)) {
          const other = isNull(n.left) ? n.right : n.left;
          return call(negate ? "isNotNull" : "isNull", [sub(other)]);
        }
        if (loose) throw new Plain("unsupported-construct", `\`${op}\` (loose equality; only \`== null\` is translated)`, n);
        return call(negate ? "ne" : "eq", [sub(n.left), sub(n.right)]);
      }
      const fn = BINARY[op];
      if (!fn) throw new Plain("unsupported-construct", `operator \`${op}\``, n);
      return call(fn, [sub(n.left), sub(n.right)]);
    }
    case "LogicalExpression": {
      const fn = ({ "&&": "and", "||": "or", "??": "coalesce" } as Record<string, FunctionId>)[n.operator as string];
      if (!fn) throw new Plain("unsupported-construct", `operator \`${n.operator}\``, n);
      return call(fn, [sub(n.left), sub(n.right)]);
    }
    case "ConditionalExpression": return call("cond", [sub(n.test), sub(n.consequent), sub(n.alternate)]);
    case "CallExpression": {
      const callee = n.callee as N;
      const args = (n.arguments ?? []) as N[];
      // `Mesh.isSystem(context)`: one of Mesh's functions, through the file's `Mesh` import that no parameter hides.
      const member = meshMember(callee, ctx, (local) => env.roots.has(local) || env.locals.has(local));
      const spec = member && n.type === "CallExpression" ? MESH_FUNCTIONS.get(member.name) : undefined;
      if (member && spec) {
        if (args.length !== spec.arity)
          throw new Plain("unsupported-construct", spec.arity === 0 ? `\`${member.local}.${member.name}()\` takes no arguments` : `\`${member.local}.${member.name}()\` takes ${spec.arity} argument`, n);
        if (!spec.fn)
          throw ASKING.has(member.name) ? new Plain("asks-policies", `asks through \`${member.local}.${member.name}\``, n) : new Plain("uses-privileged", `reads through \`${member.local}.privileged\``, n);
        return call(spec.fn, args.map((arg) => sub(arg)));
      }
      if (callee.type === "Identifier") {
        const name = callee.name!;
        // A free scope name is the root, never a helper imported under that name.
        // A namespace import (`h`) is the module, not one of its functions: `h.isStaff(...)` is the call.
        const from = SCOPE_NAMES.has(name) || ctx.namespaces?.has(name) ? undefined : ctx.helpers.get(name);
        if (from !== undefined) {
          const before = env.reads.record;
          env.reads.record = false;
          const converted = args.map((a) => sub(a, true));
          if (env.reads.record) throw new Plain("reads-record-in-helper", `a call to ${name}, which is given the record`, n);
          env.reads.record = before;
          return { kind: "helper", name, from, args: converted, position };
        }
        throw new Plain("unsupported-construct", `the call to \`${name}\``, n);
      }
      if ((callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") && !callee.computed && !callee.optional && n.type === "CallExpression") {
        const op = String(callee.property.name);
        const object = callee.object as N;
        // `h.isStaff(...)`: a function of a helper module the file imports as a namespace, called as an imported one is.
        const local = object.type === "Identifier" ? object.name! : undefined;
        const from = local !== undefined && ctx.namespaces?.has(local) && !SCOPE_NAMES.has(local) && !env.roots.has(local) && !env.locals.has(local)
          ? ctx.helpers.get(local) : undefined;
        if (from !== undefined) {
          const name = `${local}.${op}`;
          const before = env.reads.record;
          env.reads.record = false;
          const converted = args.map((a) => sub(a, true));
          if (env.reads.record) throw new Plain("reads-record-in-helper", `a call to ${name}, which is given the record`, n);
          env.reads.record = before;
          return { kind: "helper", name, from, args: converted, position };
        }
        if (object.type === "Identifier" && ctx.entities?.has(object.name!) && !SCOPE_NAMES.has(object.name!) && !env.roots.has(object.name!) && !env.locals.has(object.name!))
          throw new Plain("calls-entity", `a call to \`${object.name}.${op}\``, n);
        if (op === "some" || op === "every" || op === "find" || op === "filter") {
          const fn = args[0] as N | undefined;
          if (args.length === 1 && fn?.type === "ArrowFunctionExpression" && fn.params?.length === 1 && fn.params[0]!.type === "Identifier" && fn.body?.type !== "BlockStatement") {
            const param = fn.params[0]!.name!;
            if (SCOPE_NAMES.has(param) || env.roots.has(param)) throw new Plain("unsupported-construct", `the parameter \`${param}\` shadows a scope name`, n);
            const inner: Env = { roots: env.roots, locals: new Set([...env.locals, param]), reads: env.reads };
            return { kind: "quantify", op, source: sub(callee.object), param, body: convert(fn.body, inner, ctx), position };
          }
        }
      }
      throw new Plain("unsupported-construct", "a method call", n);
    }
    default:
      throw new Plain("unsupported-construct", describeConstruct(n), n);
  }
}

/**
 * What the author wrote, for a node `convert` does not translate. The message `mesh_expression_plain` prints says "because of
 * <this>", so it names the construct in the author's own syntax, never the parser's node name (`OptionalCallExpression`).
 * A node the table does not know still gets a sentence the author can read.
 */
const CONSTRUCTS: Readonly<Record<string, string>> = {
  TemplateLiteral: "a template literal",
  TaggedTemplateExpression: "a tagged template literal",
  ArrayExpression: "an array literal",
  ObjectExpression: "an object literal",
  ArrowFunctionExpression: "an arrow function used as a value",
  FunctionExpression: "a function expression",
  ClassExpression: "a class expression",
  SequenceExpression: "the comma operator",
  ThisExpression: "`this`",
  Super: "`super`",
  RegExpLiteral: "a regular expression literal",
  BigIntLiteral: "a bigint literal",
  NewExpression: "a `new` expression",
  AssignmentExpression: "an assignment",
  UpdateExpression: "`++` or `--`",
  AwaitExpression: "`await`",
  YieldExpression: "`yield`",
  SpreadElement: "a spread (`...`)",
  MetaProperty: "`import.meta` or `new.target`",
  Import: "a dynamic `import()`",
  ImportExpression: "a dynamic `import()`",
  PrivateName: "a private name (`#name`)",
};
function describeConstruct(n: N): string {
  // `a?.()` is optional; `a?.b()` is a call inside a `?.` chain, which Babel also types as an optional call.
  if (n.type === "OptionalCallExpression") return n.optional === true ? "an optional call (`?.()`)" : "a method call in a `?.` chain";
  return CONSTRUCTS[n.type] ?? "a construct Mesh does not translate";
}

/** Whether `node` holds an `await`, in a nested function too. */
function awaits(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(awaits);
  const n = node as N;
  if (n.type === "AwaitExpression") return true;
  return Object.entries(n).some(([key, value]) => key !== "loc" && key !== "extra" && typeof value === "object" && awaits(value));
}

const PARAMETER_ERROR = (n: N) => new Plain("unsupported-parameter", "this parameter form is not translated; destructure { self, input, actor, context, before }", n);

/** The names the scope of a function in an entity file no longer holds, each with what replaces it. */
const REMOVED_SCOPE_NAMES: Readonly<Record<string, { message: string; fix: string }>> = {
  tx: {
    message: "`tx` is gone: a function in an entity file is no longer handed a transaction handle, and reads with no policy through `Mesh.privileged`",
    fix: "write `Mesh.privileged(<Entity>).<read>(input)`, naming the entity (import it when it is another file's) and importing `Mesh` from \"meshfw\"; it joins the running transaction",
  },
  actions: {
    message: "`actions` is gone: a function in an entity file calls another action as a method of the entity value",
    fix: "write `<Entity>.<action>(input, context)`, naming the entity (import it when it is another file's), and pass the context explicitly",
  },
};

/** An error at each name the function destructures from its scope that the scope no longer holds (`({ self, tx }) => ...`). */
function removedScopeNames(fn: N, ctx: ConvertContext): void {
  const param = (fn.params as N[] | undefined)?.[0];
  if (param?.type !== "ObjectPattern") return;
  for (const property of (param.properties ?? []) as N[]) {
    const key = property.type === "ObjectProperty" && !property.computed ? property.key as N | undefined : undefined;
    const name = key?.type === "Identifier" ? key.name : key?.type === "StringLiteral" ? String(key.value) : undefined;
    const removed = name !== undefined && Object.hasOwn(REMOVED_SCOPE_NAMES, name) ? REMOVED_SCOPE_NAMES[name]! : undefined;
    if (removed) ctx.report({ severity: "error", code: "mesh_expression_removed_scope_name", message: removed.message, position: ctx.at(start(key!)), hint: removed.fix });
  }
}

/** Translate one function (`fn` is its Babel node, `span` its authored extent). */
/** What printing a translated expression as plain code needs, for the checker if it later demotes one: its edits and the scope names it reads. */
export interface Demotion { edits: SourceEdit[]; roots: string[]; clock?: ("now" | "today")[]; internal?: InternalNames; isSystem?: true; helpers?: string[]; mesh?: string[]; method?: true }
const demotions = new WeakMap<object, Demotion>();
export const demotionOf = (expression: object): Demotion => demotions.get(expression) ?? { edits: [], roots: [] };
export const rememberDemotion = (expression: object, demotion: Demotion): void => { demotions.set(expression, demotion); };
/** Where a function names Mesh's `privileged` (`Mesh.privileged`), each call at its callee: a read policy must not (mesh_policy_read_privileged). */
const privilegedCalls = new WeakMap<object, readonly SourcePosition[]>();
export const privilegedCallsOf = (expression: object): readonly SourcePosition[] => privilegedCalls.get(expression) ?? [];
export const rememberPrivilegedCalls = (expression: object, calls: readonly SourcePosition[]): void => { privilegedCalls.set(expression, calls); };
/** Where a function names `Mesh.checkPolicies` or `Mesh.can`, each at its callee: a policy must not ask (mesh_policy_asks). */
const askCalls = new WeakMap<object, readonly SourcePosition[]>();
export const askCallsOf = (expression: object): readonly SourcePosition[] => askCalls.get(expression) ?? [];
export const rememberAskCalls = (expression: object, calls: readonly SourcePosition[]): void => { askCalls.set(expression, calls); };
/** Each call a function makes to a member of an entity value (`Task.close(...)`), for the architecture rules (`model/architecture-rules.ts`). */
const entityCalls = new WeakMap<object, readonly EntityCall[]>();
export const entityCallsOf = (expression: object): readonly EntityCall[] => entityCalls.get(expression) ?? [];
export const rememberEntityCalls = (expression: object, calls: readonly EntityCall[]): void => { entityCalls.set(expression, calls); };
/** How a function is asynchronous, if it is: written `async`, or using `await` in its own body: a computed field must not be (mesh_model_computed_async). */
export type Asynchrony = "async" | "await";
const asynchronous = new WeakMap<object, Asynchrony>();
export const asynchronyOf = (expression: object): Asynchrony | undefined => asynchronous.get(expression);
export const rememberAsynchrony = (expression: object, how: Asynchrony): void => { asynchronous.set(expression, how); };
const FUNCTION_NODES = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);
/** Whether `fn` is `async`, or awaits in its own body (`await x`, `for await`); a function nested in it is its own business. */
export function asynchronyOfFunction(fn: SyntaxNode): Asynchrony | undefined {
  if ((fn as N).async) return "async";
  const own = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    if (Array.isArray(node)) return node.some(own);
    const n = node as N;
    if (n.type === "AwaitExpression" || (n.type === "ForOfStatement" && n.await)) return true;
    if (FUNCTION_NODES.has(n.type)) return false;
    return Object.entries(n).some(([key, value]) => key !== "loc" && key !== "extra" && typeof value === "object" && own(value));
  };
  return own((fn as N).body) ? "await" : undefined;
}

/** Each `new` a `publish` function returns that names an event, for the owner check (`model/publish-steps.ts`). */
const publishTargets = new WeakMap<object, readonly PublishTarget[]>();
export const publishTargetsOf = (expression: object): readonly PublishTarget[] => publishTargets.get(expression) ?? [];
export const rememberPublishTargets = (expression: object, targets: readonly PublishTarget[]): void => { publishTargets.set(expression, targets); };
/**
 * The scope names a function reaches through a parameter that binds the scope whole: a rest element (`{ ...rest }`) or a
 * plain parameter (`(s) => ...`). Each read of a member of it (`rest.before`, `rest["before"]`) names that member; any
 * other use (`rest[k]`, `const { before } = rest`, `f(rest)`) can reach every name, `"any"`. Undefined when no parameter
 * binds the scope whole. Shadowing is not followed: a nested binding of the same name counts as a use, the safe side.
 */
export type ScopeReach = ReadonlySet<string> | "any";
const scopeReaches = new WeakMap<object, ScopeReach>();
export const scopeReachOf = (expression: object): ScopeReach | undefined => scopeReaches.get(expression);
export const rememberScopeReach = (expression: object, reach: ScopeReach): void => { scopeReaches.set(expression, reach); };
/**
 * A copy of a built expression with its own identity, for a named check used by several `validate` blocks: the model pass
 * changes the object it types, so each block needs its own. The side tables above are keyed by the object, so the copy
 * gets their entries; a new table keyed by an expression must be copied here too.
 */
export type { PublishTarget };
export function copyExpression<T extends object>(expression: T): T {
  const copy = structuredClone(expression);
  const demotion = demotions.get(expression);
  if (demotion) demotions.set(copy, structuredClone(demotion));
  const privileged = privilegedCalls.get(expression);
  if (privileged) privilegedCalls.set(copy, privileged);
  const asks = askCalls.get(expression);
  if (asks) askCalls.set(copy, asks);
  const calls = entityCalls.get(expression);
  if (calls) entityCalls.set(copy, calls);
  const asynchrony = asynchronous.get(expression);
  if (asynchrony) asynchronous.set(copy, asynchrony);
  const reach = scopeReaches.get(expression);
  if (reach) scopeReaches.set(copy, reach);
  const targets = publishTargets.get(expression);
  if (targets) publishTargets.set(copy, targets);
  return copy;
}
export function scopeReachOfFunction(fn: SyntaxNode): ScopeReach | undefined {
  const bindings = new Set<string>();
  for (const param of ((fn as N).params ?? []) as N[]) {
    if (param.type === "Identifier") { bindings.add(param.name!); continue; }
    if (param.type !== "ObjectPattern") return "any";
    for (const property of (param.properties ?? []) as N[]) {
      if (property.type === "RestElement") {
        const argument = property.argument as N | undefined;
        if (argument?.type !== "Identifier") return "any";
        bindings.add(argument.name!);
      } else if (!(property.key as N | undefined)?.name) return "any";
    }
  }
  if (!bindings.size) return undefined;
  const reached = new Set<string>();
  let any = false;
  const walk = (value: unknown, parent: N | undefined, key: string | undefined): void => {
    if (any || !value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const v of value) walk(v, parent, key); return; }
    const n = value as N;
    if (typeof n.type !== "string") return;
    if (n.type === "MemberExpression" || n.type === "OptionalMemberExpression") {
      const object = unwrapped(n.object as N);
      if (object?.type === "Identifier" && bindings.has(object.name!)) {
        const property = n.property as N;
        if (!n.computed && property.type === "Identifier") reached.add(property.name!);
        else if (n.computed && property.type === "StringLiteral") reached.add(String(property.value));
        else any = true;
        if (n.computed) walk(property, n, "property");
        return;
      }
    }
    if (n.type === "Identifier" && bindings.has(n.name!)) {
      const spelled = (parent?.type === "MemberExpression" || parent?.type === "OptionalMemberExpression") && key === "property" && !parent.computed
        || /^(ObjectProperty|ObjectMethod|ClassMethod|ClassProperty)$/.test(parent?.type ?? "") && key === "key" && !parent!.computed;
      if (!spelled) any = true;
      return;
    }
    for (const [k, v] of Object.entries(n)) if (k !== "loc" && k !== "extra" && typeof v === "object") walk(v, n, k);
  };
  walk((fn as N).body, undefined, undefined);
  return any ? "any" : reached;
}

/** The identifier a callee starts with: `InvoicePaid`, or `billing` in `billing.InvoicePaid`. */
const rootIdentifier = (callee: N | undefined): N | undefined => {
  let at = unwrapped(callee);
  while (at && (at.type === "MemberExpression" || at.type === "OptionalMemberExpression")) at = unwrapped(at.object as N);
  return at?.type === "Identifier" ? at : undefined;
};
const referenceTextOf = (written: WrittenReference): string => (written.qualifier ? `${written.qualifier.name}.${written.name}` : written.name);
/** The node a wrapper leaves around an expression: parentheses and the type assertions MX strips from its own tree. */
const unwrapped = (n: N | undefined): N | undefined => {
  let at = n;
  while (at && CHAIN_WRAPPERS.has(at.type)) at = at.expression as N;
  return at;
};
/**
 * The `new` expressions a `publish` function can return, where the build can see one (`notes/spec/events-and-commands.md`,
 * "Publishing"): an expression body, each `return` of a block body (not one of a function nested in it), and each branch
 * of a conditional. A helper's result, a variable and anything else are checked at run time only.
 */
function returnedNews(fn: N): N[] {
  const found: N[] = [];
  const value = (n: N | undefined): void => {
    const at = unwrapped(n);
    if (!at) return;
    if (at.type === "NewExpression") found.push(at);
    else if (at.type === "ConditionalExpression") { value(at.consequent as N); value(at.alternate as N); }
  };
  const returns = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(returns); return; }
    const n = node as N;
    if (typeof n.type === "string" && n.type.startsWith("TS")) return;
    if (FUNCTION_NODES.has(n.type)) return;
    if (n.type === "ReturnStatement") { value(n.argument as N | undefined); return; }
    for (const [key, child] of Object.entries(n)) if (key !== "loc" && key !== "extra" && typeof child === "object") returns(child);
  };
  const body = fn.body as N;
  if (body?.type === "BlockStatement") returns(body.body);
  else value(body);
  return found;
}
/**
 * `mesh_event_publish` for a `new` a `publish` function returns that names no event the file imports: a command, an entity, a
 * helper, a local, anything but a declared event. A name no scope binds and no import gives is a free variable, which is
 * reported already. Returns each `new` that names an event, for the fourth case of the spec, an event that owners list and
 * the action's owner does not, which needs every entity built (`model/publish-steps.ts`).
 */
function checkPublished(fn: N, ctx: ConvertContext): PublishTarget[] {
  const targets: PublishTarget[] = [];
  const bound = bindings(fn);
  for (const made of returnedNews(fn)) {
    const callee = unwrapped(made.callee as N);
    const written = callee ? writtenReference(callee) : undefined;
    const root = written?.qualifier?.name ?? written?.name;
    if (!written || root === undefined) {
      ctx.report({
        severity: "error",
        code: "mesh_event_publish",
        message: "a `publish` function returns `new` of an event the file imports, as in `new InvoicePaid({ ... })`: this `new` names no event",
        position: ctx.at(start((callee ?? made) as N)),
        hint: "write `new` followed by the imported event's name",
      });
      continue;
    }
    if (ctx.duplicates?.has(root)) continue;
    // A binding of the function hides the import: that name is no event.
    if (bound.has(root)) {
      ctx.report({
        severity: "error",
        code: "mesh_event_publish",
        message: `\`${referenceTextOf(written)}\` is a variable of this function, not an imported event: a \`publish\` function returns \`new\` of an event the file imports`,
        position: ctx.at(start(callee as N)),
        hint: "name the imported event",
      });
      continue;
    }
    const resolved = ctx.eventReference?.(written);
    const command = ctx.commandReference ? ctx.commandReference(written).ok : ctx.commands?.has(root);
    if (command && !(resolved?.ok)) {
      ctx.report({
        severity: "error",
        code: "mesh_event_publish",
        message: `\`${referenceTextOf(written)}\` is a command, not an event: a \`publish\` function returns \`new\` of an event the file imports, and a command asks for a write instead of recording a fact`,
        position: ctx.at(start(callee as N)),
        hint: "publish an event that records what the action did",
      });
      continue;
    }
    if (resolved && !resolved.ok && "code" in resolved)
      ctx.report({ severity: "error", code: resolved.code, message: resolved.message, position: ctx.at(resolved.offset), hint: resolved.fix ?? null, ...resolutionFixes(resolved, ctx.at) });
    if (resolved?.ok)
      targets.push({ from: resolved.from, declared: resolved.declared, identifier: referenceTextOf(written), position: ctx.at(start(callee as N)) });
  }
  return targets;
}

export function translate(fn: SyntaxNode, span: { sourceStart: number; sourceEnd: number }, ctx: ConvertContext): { tree?: ExprNode; plain?: PlainReason; demotion?: Demotion; privilegedCalls?: SourcePosition[]; askCalls?: SourcePosition[]; entityCalls?: EntityCall[]; publishTargets?: PublishTarget[] } {
  const f = fn as N;
  const called = new Set<string>();
  const names: Names = { entities: new Set(), events: new Set(), acts: false, helpers: new Set(), mesh: new Set(), globals: new Set() };
  if (ctx.publishStep) ctx = { ...ctx, exemptFree: new Set(returnedNews(f).map((made) => rootIdentifier(unwrapped(made.callee as N)))) };
  const free = freeVariables(f, ctx, called, names);
  removedScopeNames(f, ctx);
  // A publish step is always plain code, so only a plain result carries what it publishes.
  const published = ctx.publishStep ? checkPublished(f, ctx) : [];
  // `%.now` and `%.today` in code Mesh does not translate read the same instant as a translated expression, and
  // `Mesh.isSystem(context)` is the same function: the expressions file imports `Mesh` under each name the file gives it
  // that a function reads. The demotion keeps them for a tree the checker demotes. The record `&name` reads and
  // the instant are bound under names the authored text does not spell, which the edits read.
  const clock = (["now", "today"] as const).filter((name) => called.has(name));
  const internal = internalNames(ctx.source.slice(span.sourceStart, span.sourceEnd), names.record === true, clock);
  const edits = editsFor(f, span.sourceStart, internal, ctx.atoms ?? new Map(), ctx.members ?? new Map());
  const clocked = {
    ...(clock.length ? { clock } : {}),
    ...(Object.keys(internal).length ? { internal } : {}),
    ...(called.has("isSystem") ? { isSystem: true as const } : {}),
    ...(names.mesh.size ? { mesh: [...names.mesh].sort() } : {}),
  };
  // `Mesh.privileged(...)`, the entities, the helpers and `structuredClone` the function names: the printed function binds
  // the entities and `structuredClone`, and its file imports the helpers.
  const named = {
    ...(called.has("privileged") ? { privileged: true as const } : {}),
    ...(called.has("checkPolicies") || called.has("can") ? { asks: true as const } : {}),
    ...(names.entities.size ? { entities: [...names.entities].sort() } : {}),
    ...(names.events.size ? { events: [...names.events].sort() } : {}),
    ...(names.acts ? { acts: true as const } : {}),
    ...(names.helpers.size ? { helpers: [...names.helpers].sort() } : {}),
    ...(names.structuredClone ? { structuredClone: true as const } : {}),
    ...(names.globals.size ? { globals: [...names.globals].sort() } : {}),
  };
  const roots = new Map<string, string>();
  /**
   * A body that is an object literal (a check's `details`) is plain only because of the literal. Each property value that Mesh can
   * translate on its own is kept as a tree, so the type pass can tell a comparison that cannot differ (non-null operands) from one that can.
   */
  const objectParts = (): { parts: ExprNode[]; rest: unknown[] } | undefined => {
    const body = f.body as N;
    if (body?.type !== "ObjectExpression") return undefined;
    const parts: ExprNode[] = [];
    const rest: unknown[] = [];
    for (const property of (body.properties ?? []) as N[]) {
      const value = property.value as N | undefined;
      if (property.type !== "ObjectProperty" || property.computed || !value) { rest.push(property); continue; }
      try { parts.push(convert(value, { roots, locals: new Set(), reads: { record: false } }, ctx)); }
      catch (error) { if (error instanceof Plain) rest.push(value); else throw error; }
    }
    return { parts, rest };
  };
  const plain = (e: Plain): { plain: PlainReason; privilegedCalls?: SourcePosition[]; askCalls?: SourcePosition[]; entityCalls?: EntityCall[]; publishTargets?: PublishTarget[] } => {
    // A parameter Mesh does not translate (`(s) => ({ n: s.self.n })`) binds no scope name, so the parts cannot be read on their own.
    const object = e.why === "unsupported-parameter" || e.why === "handler" ? undefined : objectParts();
    return {
      plain: { why: e.why, detail: e.detail, position: ctx.at(start(e.node) || span.sourceStart), edits, roots: free, ...clocked, ...named, ...((object ? hasDifferingOperator(object.rest) : hasDifferingOperator(f.body)) ? { operators: true as const } : {}), ...(object?.parts.length ? { parts: object.parts } : {}), ...(f.type === "FunctionExpression" ? { method: true as const } : {}) },
      // A function that names `privileged` is always plain (`uses-privileged`), so only a plain one carries the calls.
      ...(names.privileged ? { privilegedCalls: names.privileged } : {}),
      ...(names.asks ? { askCalls: names.asks } : {}),
      // A function that calls an entity is always plain (`calls-entity`), so only a plain one carries the calls.
      ...(names.calls ? { entityCalls: names.calls } : {}),
      ...(published.length ? { publishTargets: published } : {}),
    };
  };
  // A helper module hands values out through functions, so one of its names read as a value is an error in every
  // one-expression function (an arrow with an expression body, or a method whose one statement is a `return`), wherever
  // the read sits: which construct stops the translation first does not decide it, so this runs before any of them.
  // Run and publish steps are plain code by position. An object literal (a check's `details`) is plain code because of
  // the literal, and its values are the author's.
  const written = f.body as N;
  const statements = written?.type === "BlockStatement" ? (written.body as N[]) : undefined;
  const single = !statements ? written
    : f.type === "FunctionExpression" && statements.length === 1 && statements[0]!.type === "ReturnStatement" ? (statements[0]!.argument as N | undefined)
    : undefined;
  if (single && !ctx.runStep && !ctx.publishStep && !ctx.handlerBody && unwrapped(single)?.type !== "ObjectExpression")
    for (const value of names.values ?? [])
      ctx.report({
        severity: "error",
        code: "mesh_expression_captured_value",
        message: `\`${value.name}\` is read as a value, and an expression only calls what it imports from a helper module: a helper module hands values out through functions`,
        position: value.position,
        hint: `export a function from the helper module and call it: \`limit()\`${value.handed ? `; if \`${value.name}\` is a function, pass an arrow that calls it: \`(x) => ${value.name}(x)\`` : ""}`,
      });
  try {
    if (ctx.runStep) throw new Plain("run-step", "a run step is plain code", f);
    if (ctx.publishStep) throw new Plain("publish-step", "a publish step is plain code", f);
    if (ctx.handlerBody) throw new Plain("handler", "a handler is plain code", f);
    if (ctx.service) throw new Plain("service", "a service function is plain code", f);
    // A function that reads through `Mesh.privileged` or names an entity is plain code as a whole, whatever else it does: what
    // it reads is not an expression over the record, so its `await` or its comparisons are no reason to warn.
    if (called.has("privileged")) throw new Plain("uses-privileged", "reads through `Mesh.privileged`", f);
    // `Mesh.checkPolicies` and `Mesh.can` run another action's policies, which read what they read: plain code as well.
    if (called.has("checkPolicies") || called.has("can")) throw new Plain("asks-policies", "asks another action's policies", f);
    if (names.entities.size || names.acts) throw new Plain("calls-entity", "names an entity", f);
    // An imported function it awaits reads what it needs (through `Mesh.privileged`, say): the `await` is how it is called,
    // not something Mesh could translate, so it is no reason to warn either.
    if (names.helpers.size && awaits(f.body as N)) throw new Plain("awaits-helper", "awaits an imported function", f);
    const params = (f.params ?? []) as N[];
    const locals = new Set<string>();
    if (ctx.rowParameter) {
      // The contract refused every other form (`rollupFilterParameter` in `contracts.ts`).
      if (params.length !== 1 || params[0]!.type !== "Identifier") throw PARAMETER_ERROR(f);
      locals.add(params[0]!.name!);
    } else if (params.length > 1) throw PARAMETER_ERROR(f);
    else if (params[0]) {
      if (params[0].type !== "ObjectPattern") throw PARAMETER_ERROR(params[0]);
      for (const p of params[0].properties ?? []) {
        const key = (p as N).key as N | undefined;
        const value = (p as N).value as N | undefined;
        if ((p as N).type !== "ObjectProperty" || (p as N).computed || !key || value?.type !== "Identifier") throw PARAMETER_ERROR(f);
        const root = key.name!;
        if (!ROOTS.has(root)) throw PARAMETER_ERROR(f);
        roots.set(value.name!, root);
      }
    }
    let body = f.body as N;
    if (body.type === "BlockStatement") {
      const statements = body.body as N[];
      if (f.type !== "FunctionExpression" || statements.length !== 1 || statements[0]!.type !== "ReturnStatement" || !statements[0]!.argument)
        throw new Plain("block-body", `a block body of ${statements.length} statement${statements.length === 1 ? "" : "s"}`, f);
      body = statements[0]!.argument as N;
    }
    const tree = convert(body, { roots, locals, reads: { record: false } }, ctx);
    // A method (`() { return ... }`) printed as plain code needs `function` before it, whatever arrows its body holds.
    return { tree, demotion: { edits, roots: free, ...clocked, ...(names.helpers.size ? { helpers: [...names.helpers].sort() } : {}), ...(f.type === "FunctionExpression" ? { method: true as const } : {}) } };
  } catch (e) {
    if (e instanceof Plain) return plain(e);
    throw e;
  }
}
