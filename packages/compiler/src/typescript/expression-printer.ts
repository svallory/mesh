import { lazyOperands, type ExprNode, type Expression } from "@meshfw/model";
import { bindingsOf } from "./views/globals.ts";
import type { CodeMap, CodeSegment } from "./origins.ts";

/**
 * Prints an expression as TypeScript over `@meshfw/runtime`'s `expr` namespace (imported as
 * `$`), reading the model only. A tree becomes a call chain, so the generated file shows the
 * rule; a plain expression keeps its authored text with `&name` and `:atom` desugared.
 */
/**
 * Internal names are `$` (the functions) and `$s` (the scope). An authored name can be anything,
 * so every authored local is printed with the prefix `l$`, which neither internal name has. A plain
 * function keeps its authored names, so it reads neither: its edits read the names `internal` gives
 * the record and the instant (`$self`, `$now`, `$today`), which its text does not spell.
 */
const SCOPE = "$s";
const local = (name: string) => `l$${name}`;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** The names of the scope a function is handed, in the order a function binds them. */
export const ROOTS = ["self", "input", "actor", "context", "before"] as const;

function access(name: string, optional: boolean): string {
  return IDENTIFIER.test(name) ? `${optional ? "?." : "."}${name}` : `${optional ? "?." : ""}[${JSON.stringify(name)}]`;
}

/**
 * What the printer itself wrote into a function, recorded as it writes, so the file's imports and the function's
 * parameter name follow from what was printed and never from a search of the text, where an author's string or comment
 * could spell `$.` or `$s`.
 */
export interface Emitted {
  /** The printer wrote a call on the runtime's `expr` namespace (`$.`), so the file imports it. */
  expr: boolean;
  /** The printer wrote a read of the scope (`$s`), so the function's parameter is named. */
  scope: boolean;
}
export const emittedNothing = (): Emitted => ({ expr: false, scope: false });

/**
 * A tree as one TypeScript expression of the scope `$s`. `bool` says the value sits where a boolean is required.
 * `rename` maps a helper's import name to the local the file imports it under (a condition's parameter taken from
 * another entity's computed body, whose helpers the file imports under an alias).
 */
export function printTree(n: ExprNode, bool = false, emitted: Emitted = emittedNothing(), rename?: ReadonlyMap<string, string>): string {
  const print = (node: ExprNode, b = false) => printTree(node, b, emitted, rename);
  switch (n.kind) {
    case "literal": return JSON.stringify(n.value);
    case "atom": return JSON.stringify(n.value);
    case "var": {
      if (!ROOTS.includes(n.name as (typeof ROOTS)[number])) return local(n.name);
      emitted.scope = true;
      return `${SCOPE}.${n.name}`;
    }
    case "member": {
      // Every access is `?.` except on the roots that are never null: a null anywhere in a chain gives null, as a left join does.
      const safe = n.object.kind === "var" && (n.object.name === "self" || !ROOTS.includes(n.object.name as (typeof ROOTS)[number]));
      return `${print(n.object)}${access(n.name, n.optional || !safe)}`;
    }
    case "call": {
      emitted.expr = true;
      if (n.fn === "now" || n.fn === "today") {
        emitted.scope = true;
        return `$.${n.fn}(${SCOPE})`;
      }
      const booleanArgs = n.fn === "and" || n.fn === "or" || n.fn === "not";
      // The right side of `&&`, `||` and `??` and both branches of `?:` are thunks, so what a guard rules out never runs.
      const lazy = lazyOperands(n.fn);
      const args = n.args.map((a, i) => {
        const text = print(a, booleanArgs || (n.fn === "cond" && i === 0));
        return lazy.includes(i) ? `() => ${text.startsWith("{") ? `(${text})` : text}` : text;
      });
      return `$.${n.fn}(${args.join(", ")})`;
    }
    case "helper": {
      emitted.expr = true;
      // Through `$.pure`: an imported function a translated expression calls must not return a promise.
      const [root, ...rest] = n.name.split(".");
      const callee = [rename?.get(root!) ?? root, ...rest].join(".");
      const call = `$.pure(${callee}(${n.args.map((a) => print(a)).join(", ")}), ${JSON.stringify(n.name)})`;
      return bool ? `$.asBool(${call})` : call;
    }
    case "quantify": emitted.expr = true; return `$.${n.op}(${print(n.source)}, (${local(n.param)}: any) => ${print(n.body, true)})`;
  }
}

/**
 * What a plain function names only in its types, which the front end does not see (MX strips the types from the node it
 * reads), as `typeNames` found it in the function printed without it. Each is bound as the names the function reads as
 * values are.
 */
export interface NamedInTypes {
  /** Scope roots read only in a `typeof` (`typeof input.id`): bound with the roots the function reads. */
  readonly roots: readonly string[];
  /** Entities read only in a `typeof` (`typeof List`): bound to their value, as an entity the function reads is. */
  readonly values: readonly string[];
  /** Entities named as a type (`List | null`): bound to their record type, `type List = $b$List$Record`. */
  readonly types: readonly string[];
  /** Globals named as a type (`Set<string>`, `Error`): bound to their alias, `type Set<T> = $Set<T>` (`bindingsOf`). */
  readonly globals?: readonly string[];
}
const NOTHING: NamedInTypes = { roots: [], values: [], types: [] };

/** The whole function of one expression: `(s: Scope) => ...`. */
export function printExpression(e: Expression, scopeType: string, boolean: boolean, async = false, entities: EntityLocals = NO_ENTITIES, inTypes: NamedInTypes = NOTHING, emitted: Emitted = emittedNothing(), returns = "", rootNames: readonly string[] = ROOTS): string {
  return printMapped(e, scopeType, boolean, async, entities, inTypes, emitted, returns, rootNames).code;
}

/**
 * `printExpression`, with where each range of the code came from in the authored text (`CodeMap`, bead mesh-k34s):
 * authored characters map one to one, an edit's replacement to the edit's start (the member of `$self.body` to the
 * member of `&body`), and everything Mesh wraps around the text, or a translated expression whole, to the function's
 * start.
 */
export function printMapped(e: Expression, scopeType: string, boolean: boolean, async = false, entities: EntityLocals = NO_ENTITIES, inTypes: NamedInTypes = NOTHING, emitted: Emitted = emittedNothing(), returns = "", rootNames: readonly string[] = ROOTS): { code: string; map: CodeMap } {
  // The parameter is `_$s` unless the printed body reads it: an unused parameter fails `noUnusedParameters`.
  // `returns` is the return type a function must have (a `publish` step: `DomainEvent | Promise<DomainEvent>`).
  const withScope = (body: string) => `(${emitted.scope ? SCOPE : `_${SCOPE}`}: ${scopeType})${returns ? `: ${returns}` : ""} => ${body}`;
  const whole = (code: string) => ({ code, map: { text: e.source, position: e.position, segments: [{ from: 0, to: code.length, source: 0, exact: false }] } });
  if (e.tree) return whole(withScope(printTree(e.tree, boolean, emitted)));
  const plain = e.plain!;
  // The edited text, and its segments relative to its own start.
  let text = "";
  const textSegments: CodeSegment[] = [];
  const authoredRun = (from: number, to: number) => {
    if (to > from) textSegments.push({ from: text.length, to: text.length + to - from, source: from, exact: true });
    text += e.source.slice(from, to);
  };
  let read = 0;
  for (const edit of [...plain.edits].sort((a, b) => a.from - b.from)) {
    authoredRun(read, edit.from);
    const member = edit.member !== undefined && edit.text.endsWith(edit.member) && e.source.slice(edit.to - edit.member.length, edit.to) === edit.member ? edit.member : "";
    const head = edit.text.length - member.length;
    if (head > 0) textSegments.push({ from: text.length, to: text.length + head, source: edit.from, exact: false });
    if (member) textSegments.push({ from: text.length + head, to: text.length + edit.text.length, source: edit.to - member.length, exact: true });
    text += edit.text;
    read = edit.to;
  }
  authoredRun(read, e.source.length);
  // A `run` body may await: it is the one plain function that is async (a returned promise is awaited by the action).
  const authored = plain.method ? `function ${text}` : text;
  const fn = async && !/^\s*async\b/.test(authored) ? `async ${authored}` : authored;
  const textAt = fn.length - text.length;
  // The scope names the function reads without its parameters binding them: the front end found the ones read as values
  // in the syntax tree, `typeNames` the ones read only in a type.
  // `rootNames` are the roots the scope holds, in the order a function binds them: a handler body's are `event` and `context`.
  const roots = rootNames.filter((name) => plain.roots.includes(name) || inTypes.roots.includes(name));
  // What Mesh's own edits read, under names the authored text does not spell, so no local or parameter of the author's
  // (`self`, `$`, `$s`) hides them: `&name` reads the record (`$self.name`), and `%.now` and `%.today` call the functions
  // a translated expression calls (`$now()`), so a plain function and a translated one read one instant, a fresh
  // `Date` each read. `Mesh` is the file's import, as a helper is.
  const internal = plain.internal ?? {};
  if (roots.length || internal.self || internal.now || internal.today || e.takesScope || e.params.length) emitted.scope = true;
  if (internal.now || internal.today) emitted.expr = true;
  const declare = (roots.length ? `const { ${roots.join(", ")} } = ${SCOPE}; ` : "") +
    (internal.self ? `const ${internal.self} = ${SCOPE}.self; ` : "") +
    (internal.now ? `const ${internal.now} = () => $.now(${SCOPE}); ` : "") +
    (internal.today ? `const ${internal.today} = () => $.today(${SCOPE}); ` : "") +
    // `structuredClone` cannot copy the read-only views a function is handed (they are proxies); `cloneValue` can. It is
    // bound here, not at module level, so the file declares no name an entity file's helper import could also have.
    (plain.structuredClone ? `const structuredClone = ${CLONE_VALUE}; ` : "") +
    // Every other global the authored text reads, bound to its alias in `$globals.ts` (ruling D68): the text keeps the
    // global's own name, and the generated file reads none by it, whatever an entity, alias or helper is named.
    bindingsOf(plain.globals ?? [], inTypes.globals ?? []) +
    // Each entity the function names, bound when the function runs (an import cycle between two entities' files has
    // finished loading by then) and typed so that what its actions resolve with is read-only. A namespace alias whose file
    // declares an entity and events is in both lists, and is bound once, to one object of both.
    [...new Set([...(plain.entities ?? []), ...(plain.events ?? []), ...inTypes.values])].map((name) => {
      const { value, type } = entities(name);
      return `const ${name}: ${type} = ${value}; `;
    }).join("") +
    // An entity named as a type is its record type, as the barrel exports it with the value.
    inTypes.types.map((name) => `type ${name} = ${entities(name).record}; `).join("");
  const head = withScope(`{ ${declare}return (`);
  const code = `${head}${fn})(${e.takesScope || e.params.length ? SCOPE : ""}); }`;
  const start = head.length + textAt;
  const segments: CodeSegment[] = [
    { from: 0, to: start, source: 0, exact: false },
    ...textSegments.map((segment) => ({ ...segment, from: segment.from + start, to: segment.to + start })),
    { from: start + text.length, to: code.length, source: 0, exact: false },
  ];
  return { code, map: { text: e.source, position: e.position, segments } };
}

/** How the expressions file imports `cloneValue`, which a function that calls the global `structuredClone` binds under that name. */
export const CLONE_VALUE = "$cloneValue";
/**
 * The locals the expressions file imports an entity value, its read-only type and its record type under, by the name a
 * function of the entity file gives the entity: `List` (or the alias `BList`) to `{ value: "$b$List$value",
 * type: "$b$List$ReadOnly", record: "$b$List$Record" }`.
 */
export type EntityLocals = (name: string) => { readonly value: string; readonly type: string; readonly record: string };
const NO_ENTITIES: EntityLocals = (name) => {
  throw new Error(`No local for the entity ${name}`);
};
