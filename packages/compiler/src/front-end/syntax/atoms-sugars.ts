/**
 * Mesh's atoms and name sugar, as layer-2 triggers on MX's public dialect API.
 * Ported from MX's reference module `syntax/atoms-sugars.ts` at MX commit
 * `750c80ec1` (decision 183 addendum 6: Mesh vendors it and owns its copy). Mesh
 * owns this file; it is not kept in step with MX.
 *
 * What it reads:
 *
 * - `:name` in an expression is an atom: a `mesh:Atom` node (`syntax/mesh.ts`),
 *   listed in `Expr.nodes`, whose forward is a `StringLiteral` of the name,
 *   found by identity: core sets no mark on it. It is a
 *   name, not a value to operate on: member access, calls, unary operators,
 *   spreading and use as an object key are refused (`checkAtomUse`, called
 *   by the node's `lower`). `::name` is reserved.
 * - `:name` in an attribute list sets `name` to the atom, spelled by its
 *   token (`authored`), once per tag. Followed by `=value` or
 *   `(params) { body }` it also sets the tag's default value. An async
 *   method (`async :name(p) { b }`, `ctx.valueForm` `"async-method"`) is
 *   refused: Mesh's contracts accept no async method values.
 * - The `name` row ends a preceding attribute value (`terminatesValue`).
 * - The atom contract keys (`values`, `pattern`, `ref`, `declares`) are
 *   this module's (`contractFields`), checked by its `afterLower` from the
 *   unit's public view (see "Atom contracts" below).
 *
 * Dropped from MX's copy: the `#id` and `.class` shorthand rows and their
 * `shorthands` hook, which Mesh writes nowhere.
 *
 * Its messages are the user's: they quote no MX decision numbers.
 *
 * It imports types only from `@mxlang/core`'s public entry.
 */
import type {
  ContractAttr,
  ContractAttributeTag,
  ContractCall,
  ContractCheckContext,
  ContractData,
  ContractExpression,
  ContractFields,
  ContractString,
  DialectNode,
  LoweredUnit,
  SourceSpan,
  Trigger,
  TriggerAttribute,
  TriggerContext,
  TriggerResult,
} from "@mxlang/core";
import { tagLabel } from "../tag-spelling.ts";
import { unwrapped, type MemberNode } from "./member.ts";

/** An atom's name: an identifier, `-` between words (`:rename-all`). */
const NAME = "[A-Za-z_$][\\w$]*(?:-[\\w$]+)*";

/**
 * A `mesh:Atom` node (`syntax/mesh.ts`): `:name` as a whole value, as an
 * expression operand, or placed by the `:name` sugar. `name` is the text
 * after the first colon, so `::x` (reserved) reads as the name `:x`.
 */
export interface AtomNode extends DialectNode {
  readonly type: "mesh:Atom";
  readonly name: string;
}

/** `:name` in an expression: claimed as a `mesh:Atom`. `::` (with or without a name) is matched so `lower` can name it reserved. */
export const ATOM: Trigger = Object.freeze({
  id: "atom",
  chars: ":",
  match: `::(?:${NAME})?|:${NAME}`,
  standIn: "number",
  node: Object.freeze({ type: "Atom", dialect: "mesh" }),
});

/**
 * One item of a sugar token, as the attribute-name lexer reads it: a plain
 * character, a `/` that is no comment, a bracket run (`.bg-[#fff]`), or `:`
 * / `::` before a plain character (`::x`).
 */
const PLAIN = "[^\\x00-\\x20,=()<>/:;\"'`[\\]{}]";
const SLASH = "/[^\\x00-\\x20,=()<>/:;\"'`[\\]{}*]";
const BRACKETS = "\\[[^\\x00-\\x20\"'`[\\]{}]{0,64}\\]";
const ITEM = `(?:${PLAIN}|${SLASH}|${BRACKETS}|:{1,2}${PLAIN})`;

/** `:name` in an attribute list (`uuid :id`). */
export const NAME_SUGAR: Trigger = Object.freeze({
  id: "name",
  chars: ":",
  match: `::?[A-Za-z_$]${ITEM}*`,
  standIn: "keep",
  node: Object.freeze({ call: "name" }),
  terminatesValue: true,
});

const IDENTIFIER = /^[A-Za-z_$][\w$-]*$/;

const SECOND_NAME =
  'a tag takes one `:name`; this one already has a name (write the second as `name="…"`)';

/** `{written}` and `{first}` are filled by core (`once`): the later default as written, the earlier one's line:column. */
const SECOND_DEFAULT =
  "`{written}` would set the default option (`value`), but the tag already has a default value (at {first}); a sugar followed by `=value` or `(params) { body }` sets it, so write `value=…` once";

const BOUND =
  "a bound value is not supported on name sugar; write name=... value:=...";

/** `async` written before `:name(…) { … }`: the default value would be an async function. */
function asyncMethod(name: string): string {
  return `\`async :${name}(…) { … }\` is not supported: a \`:name\` method value cannot be async; remove \`async\``;
}

function reserved(name: string): string {
  return `\`::${name}\` is reserved: \`::\` will be the Symbol.for sugar; write \`:${name || "name"}\` for an atom`;
}

function misuse(name: string, what: string): string {
  return `\`:${name}\` is an atom, a name and not a value to operate on: ${what} is not allowed on it; write \`"${name}"\` for a string you mean to operate on`;
}

/**
 * `:name` in an expression: the module's refusal of a use of the atom it
 * cannot take. Called from `AtomValue.lower` when `ctx.position` is
 * `"expression"`; in value position the atom is the whole value, so no
 * operator reaches it.
 */
export function checkAtomUse(node: AtomNode, ctx: TriggerContext): void {
  if (node.name.startsWith(":")) ctx.fail(reserved(node.name.slice(1)), { code: "mesh_syntax_invalid" });
  const name = node.name;
  switch (ctx.use) {
    case "member-object":
      ctx.fail(misuse(name, "member access"), { code: "mesh_syntax_invalid" });
      break;
    case "callee":
      ctx.fail(misuse(name, "a call"), { code: "mesh_syntax_invalid" });
      break;
    case "unary":
      ctx.fail(misuse(name, `the unary operator \`${ctx.operator}\``), { code: "mesh_syntax_invalid" });
      break;
    case "spread":
      ctx.fail(misuse(name, "spreading"), { code: "mesh_syntax_invalid" });
      break;
    case "key":
      ctx.fail(
        `\`:${name}\` cannot be an object key: an atom is a value; write \`${name}:\` for the key, or \`[:${name}]\` to compute it from the atom`,
        { code: "mesh_syntax_invalid" },
      );
  }
}

/**
 * `:name` in an attribute list: `name` set to the atom, and the default
 * value when one follows. `at` is the `:name` token's span.
 */
function nameSugar(
  name: string,
  ctx: TriggerContext,
  at: SourceSpan,
): TriggerAttribute[] {
  if (name.startsWith(":")) ctx.fail(reserved(name.slice(1)), { code: "mesh_syntax_invalid" });
  const second = name.indexOf(":");
  if (second >= 0) {
    // At the second `:name`, as core's own check put it.
    const from = at.sourceStart + 1 + second;
    ctx.fail(SECOND_NAME, {
      at: { sourceStart: from, sourceEnd: at.sourceEnd },
      code: "mesh_syntax_invalid",
    });
  }
  if (!IDENTIFIER.test(name)) {
    ctx.fail(
      `\`:${name}\` is not name sugar; \`:name\` takes an identifier (\`:email\`, \`:first-name\`)`,
      { code: "mesh_syntax_invalid" },
    );
  }
  if (ctx.valueForm === ":=") ctx.fail(BOUND, { at, code: "mesh_syntax_invalid" });
  if (ctx.valueForm === "async-method") ctx.fail(asyncMethod(name), { at, code: "mesh_syntax_invalid" });
  if (ctx.valueForm === "arguments") {
    ctx.fail(
      `arguments are not allowed on \`:name\`: \`:${name}(…)\` is name sugar, not method shorthand`,
      { at, code: "mesh_syntax_invalid" },
    );
  }
  // A second spaced `:name` follows the duplicate rule (last wins, with a
  // warning), as any attribute; only `:a:b` in one token is refused above.
  const attrs = [
    ctx.attribute("name", { type: "mesh:Atom", span: at, name }, { authored: true, at }),
  ];
  if (ctx.value) {
    attrs.push(
      ctx.attribute(null, ctx.value, { authored: true, once: SECOND_DEFAULT }),
    );
  }
  return attrs;
}

/*
 * Atom contracts (decision 156, ADR 156 section 4), as this module's
 * `checkContract` and `afterLower` (lang-ext-move-sugars-to-mesh slice a2). The module claims
 * the contract keys (`contractFields`): an attribute's `values`, `pattern`
 * and `ref`, and a tag's `declares`. Core accepts them unchecked and hands
 * them over on `ContractCall.contract`; core keeps the whole-value shape
 * check (a `mesh:Atom` or an array of them as the slot's type). The diagnostics are
 * core's built-in ones, word for word and at the same positions.
 *
 * 0. **Register** (`checkContract`). Core hands every registered contract
 *    that uses a claimed key to the module, which checks those keys as
 *    core's registration checks them; core places the error as its own.
 * 1. **Declare.** Every call's `declares` entry, plus every name an
 *    `analyze` hook declared, becomes a declaration owned by a scope (a tag
 *    instance). Two of one name and kind in a scope clash.
 * 2. **Check.** Every atom of a contract attribute that states `values`,
 *    `pattern` or `ref` is checked; a `ref` resolves against every
 *    enclosing scope, innermost first, the file scope last.
 *
 * Single file only: a name `ref` cannot find in the file is an error.
 */

/** The contract keys this module owns. */
const CONTRACT_FIELDS: ContractFields = Object.freeze({
  attribute: Object.freeze(["values", "pattern", "ref"]),
  tag: Object.freeze(["declares"]),
});

/** An attribute declaration, as far as this module reads it. */
interface AtomDeclaration {
  readonly type?: unknown;
  readonly items?: unknown;
  readonly values?: readonly string[];
  readonly pattern?: string;
  readonly ref?: string | readonly string[];
}

/**
 * Whether a declaration holds atoms: one (`type: "mesh:Atom"`) or a list of
 * them (`type: "array"`, `items: "mesh:Atom"`). The keys this module claims
 * (`values`, `pattern`, `ref`) mean something only there. Core checks the
 * shape (an atom, or a list of atoms); which names are allowed is this
 * module's.
 */
function isAtomSlot(declaration: AtomDeclaration): boolean {
  return (
    declaration.type === "mesh:Atom" ||
    (declaration.type === "array" && declaration.items === "mesh:Atom")
  );
}

/** One `declares` entry. */
interface DeclaresEntry {
  readonly kind: string;
  readonly from: string;
  readonly scope?: string | readonly string[];
  readonly uniqueWith?: readonly string[];
  readonly under?: string | readonly string[];
}

interface Declaration {
  kind: string;
  name: string;
  span: SourceSpan;
  uniqueWith: readonly string[];
}

/** Scope owner -> name -> declarations of that name (one per kind). */
type Scopes = Map<object, Map<string, Declaration[]>>;

/** What a contract says about the names an atom may take. */
interface AtomContract {
  values?: readonly string[];
  pattern?: string;
  ref?: readonly string[];
}

/** The file scope: the default owner, and the outermost link of every chain (decision 156 addendum 7). */
const FILE_SCOPE = Object.freeze({});

const DECLARES_KEYS = ["kind", "from", "scope", "uniqueWith", "under"];

/** Most candidates a diagnostic lists before it says `+N more`. */
const CANDIDATE_CAP = 10;

function asList<T>(value: T | readonly T[] | undefined): readonly T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value as T];
}

/** A non-empty string, or a non-empty array of them. */
function nonEmptyStrings(value: unknown): boolean {
  const ok = (item: unknown) => typeof item === "string" && item !== "";
  return Array.isArray(value) ? value.length > 0 && value.every(ok) : ok(value);
}

/** "`a`", "`a` or `b`", "`a`, `b` or `c`". */
function orList(names: readonly string[]): string {
  const quoted = names.map((name) => `\`${name}\``);
  return quoted.length < 2
    ? quoted.join("")
    : `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}`;
}

/** `:a, :b, :c`, sorted, at most ten, then ` +N more`. */
function atomList(names: readonly string[]): string {
  const sorted = [...names].sort();
  const shown = sorted.slice(0, CANDIDATE_CAP).map((name) => `:${name}`);
  const rest = sorted.length - shown.length;
  return `${shown.join(", ")}${rest > 0 ? ` +${rest} more` : ""}`;
}

/** 1-based line and 0-based column of `offset`, as core reports positions. */
function lineColumn(
  source: string,
  offset: number,
): { line: number; column: number } {
  const lines = source.split("\n");
  let line = 1;
  let lineStart = 0;
  for (const text of lines) {
    const lineEnd = lineStart + text.length;
    if (offset <= lineEnd) return { line, column: offset - lineStart };
    line++;
    lineStart = lineEnd + 1;
  }
  return {
    line: Math.max(1, lines.length),
    column: Math.max(0, offset - lineStart),
  };
}

/** Optimal-string-alignment distance: insert, delete, substitute, swap adjacent. */
function distance(a: string, b: string): number {
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    const row: number[] = [i];
    for (let j = 1; j <= b.length; j++) row[j] = i === 0 ? j : 0;
    rows.push(row);
  }
  for (let i = 1; i <= a.length; i++) {
    const row = rows[i] as number[];
    const above = rows[i - 1] as number[];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(
        (above[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (above[j - 1] as number) + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(
          row[j] as number,
          ((rows[i - 2] as number[])[j - 2] as number) + 1,
        );
      }
    }
  }
  return (rows[a.length] as number[])[b.length] as number;
}

/**
 * The one candidate nearest to `name`, or `undefined` when nothing is close
 * enough or two tie: one edit always counts, two from five characters, and a
 * name under three never suggests; case-insensitive.
 */
function nearestName(
  name: string,
  candidates: Iterable<string>,
): string | undefined {
  if (name.length < 3) return undefined;
  const limit = name.length >= 5 ? 2 : 1;
  const lower = name.toLowerCase();
  let best: string | undefined;
  let bestDistance = limit + 1;
  let tied = false;
  for (const candidate of new Set(candidates)) {
    if (candidate === name) continue;
    const d = distance(lower, candidate.toLowerCase());
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
      tied = false;
    } else if (d === bestDistance && best !== undefined) {
      tied = true;
    }
  }
  return tied ? undefined : best;
}

// ---------------------------------------------------------------------------
// 0. Register (`checkContract`): the claimed keys, as core's registration
//    checks them, for every registered contract that uses one.
// ---------------------------------------------------------------------------

/** `ctx.fail` of `checkContract`: raised where core's registration error lands. */
type Fail = ContractCheckContext["fail"];

/** A malformed `declares`, as core's registration words it. */
function checkDeclares(fail: Fail, tag: string, declares: unknown): void {
  if (declares === undefined) return;
  const entries: unknown[] = Array.isArray(declares) ? declares : [declares];
  const reject = (problem: string): never =>
    fail(`Invalid \`declares\` of tag "${tag}": ${problem}`, { code: "mesh_syntax_invalid" });
  if (entries.length === 0) reject("it has no entries");
  for (const entry of entries as Array<Record<string, unknown>>) {
    if (typeof entry !== "object" || entry === null) {
      reject("each entry must be an object");
    }
    for (const key of Object.keys(entry)) {
      if (!DECLARES_KEYS.includes(key)) {
        reject(`unknown key "${key}"; allowed: ${DECLARES_KEYS.join(", ")}`);
      }
    }
    if (typeof entry.kind !== "string" || entry.kind === "") {
      reject("`kind` must be a non-empty kind name");
    }
    if (entry.from !== "id" && entry.from !== "name") {
      reject('`from` must be "id" or "name"');
    }
    for (const key of ["scope", "under"] as const) {
      if (entry[key] !== undefined && !nonEmptyStrings(entry[key])) {
        reject(`\`${key}\` must be a tag name or an array of tag names`);
      }
    }
    if (
      entry.uniqueWith !== undefined &&
      !(Array.isArray(entry.uniqueWith) && nonEmptyStrings(entry.uniqueWith))
    ) {
      reject("`uniqueWith` must be an array of kind names");
    }
  }
}

/** `values`, `pattern` and `ref` of one attribute declaration, as core's registration words a problem. */
function checkAttributeFields(
  fail: Fail,
  owner: string,
  attrName: string,
  declaration: AtomDeclaration,
): void {
  const reject = (problem: string): never =>
    fail(`Invalid "${attrName}" attribute declaration of ${owner}: ${problem}`, { code: "mesh_syntax_invalid" });
  for (const key of ["values", "pattern", "ref"] as const) {
    if (declaration[key] !== undefined && !isAtomSlot(declaration)) {
      reject(`\`${key}\` requires \`type: "mesh:Atom"\` (or \`type: "array"\` with \`items: "mesh:Atom"\`)`);
    }
  }
  if (!isAtomSlot(declaration)) return;
  if (
    declaration.values !== undefined &&
    !(
      Array.isArray(declaration.values) &&
      declaration.values.every((value) => typeof value === "string")
    )
  ) {
    reject("`values` must be an array of strings");
  }
  if (declaration.pattern !== undefined) {
    try {
      if (typeof declaration.pattern !== "string") throw new TypeError();
      new RegExp(declaration.pattern);
    } catch {
      reject("`pattern` must be a valid regular expression source string");
    }
  }
  if (declaration.ref !== undefined && !nonEmptyStrings(declaration.ref)) {
    reject("`ref` must be a kind name or an array of kind names");
  }
}

function entriesOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

/**
 * Every attribute declaration of a contract at any depth, in the order and
 * with the owner labels of core's registration walk: the attributes, then
 * inline `children["*"]` contracts, then named attribute tags, then the
 * `attributeTags["*"]` entries.
 */
function checkContractAttributes(
  fail: Fail,
  owner: string,
  contract: {
    readonly attributes?: unknown;
    readonly attributeTags?: unknown;
    readonly children?: unknown;
  },
  path: Set<object>,
): void {
  const attributes = contract.attributes as
    | Record<string, AtomDeclaration>
    | undefined;
  for (const [attrName, declaration] of Object.entries(attributes ?? {})) {
    if (declaration && typeof declaration === "object") {
      checkAttributeFields(fail, owner, attrName, declaration);
    }
  }
  const nested: Array<readonly [string, unknown]> = [];
  const children = contract.children as Record<string, unknown> | undefined;
  if (
    children &&
    typeof children === "object" &&
    Object.hasOwn(children, "*")
  ) {
    entriesOf(children["*"]).forEach((entry, index) => {
      // A reference by `contract` is that tag's contract, checked as its own.
      if (entry && typeof entry === "object" && "contract" in entry) return;
      nested.push([`${owner}: \`children["*"]\` entry ${index + 1}`, entry]);
    });
  }
  const tags = contract.attributeTags as Record<string, unknown> | undefined;
  for (const [name, declaration] of Object.entries(tags ?? {})) {
    if (name !== "*") nested.push([`${owner}: "<@${name}>"`, declaration]);
  }
  if (tags && Object.hasOwn(tags, "*")) {
    entriesOf(tags["*"]).forEach((entry, index) => {
      nested.push([
        `${owner}: \`attributeTags["*"]\` entry ${index + 1}`,
        entry,
      ]);
    });
  }
  for (const [label, entry] of nested) {
    if (!entry || typeof entry !== "object" || path.has(entry)) continue;
    path.add(entry);
    checkContractAttributes(fail, label, entry, path);
    path.delete(entry);
  }
}

/**
 * The module's `describeAttribute`: what a declaration accepts, for core's
 * whole-value shape error (` (one of :a, :b)`, ` (a declared attribute)`),
 * as core words it on its built-in path.
 */
function describeAttribute(
  declaration: Readonly<Record<string, unknown>>,
): string {
  const { values, ref } = declaration as AtomDeclaration;
  if (Array.isArray(values) && values.every((v) => typeof v === "string")) {
    return ` (one of ${atomList(values)})`;
  }
  if (
    typeof ref === "string" ||
    (Array.isArray(ref) && ref.every((kind) => typeof kind === "string"))
  ) {
    return ` (a declared ${asList(ref).join(" or ")})`;
  }
  return "";
}

/** The module's `checkContract`: the claimed keys of one registered contract. */
function checkContract(
  tag: string,
  contract: ContractData,
  ctx: ContractCheckContext,
): void {
  checkDeclares(ctx.fail, tag, contract.declares);
  checkContractAttributes(ctx.fail, `tag "${tag}"`, contract, new Set());
}

// ---------------------------------------------------------------------------
// 1. Declare.
// ---------------------------------------------------------------------------

/** The name an attribute states as one atom or string, with where it was written. */
function statedName(
  attr: ContractAttr | undefined,
): { name: string; span: SourceSpan } | null {
  if (!attr || "spread" in attr || !attr.value) return null;
  const value = attr.value;
  if (value.type === "mx:String") {
    return {
      name: (value as ContractString).value,
      span: (value.span ?? attr.nameSpan) as SourceSpan,
    };
  }
  if (value.type === "mesh:Member") {
    return {
      name: (value as MemberNode).name,
      span: (value.span ?? attr.nameSpan) as SourceSpan,
    };
  }
  if (value.type === "mesh:Atom") {
    return {
      name: (value as AtomNode).name,
      span: (value.span ?? attr.nameSpan) as SourceSpan,
    };
  }
  const expression = expressionOf(attr);
  if (!expression || expression.bound) return null;
  const node = expression.node as {
    type?: string;
    value?: unknown;
  } | null;
  if (node?.type !== "StringLiteral" || !expression.span) return null;
  const atom = expression.nodes?.find((each) => each.forward === node);
  return {
    name: String(node.value),
    span: atom?.span ?? expression.span,
  };
}

/** The attribute's value when it is an expression, else null. */
function expressionOf(attr: ContractAttr): ContractExpression | null {
  if ("spread" in attr || attr.value?.type !== "mx:Expression") return null;
  return attr.value as ContractExpression;
}

function pickEntry(
  declares: unknown,
  parent: string,
): DeclaresEntry | undefined {
  const entries = asList(declares as DeclaresEntry | DeclaresEntry[]);
  return (
    entries.find(
      (entry) =>
        entry.under !== undefined && asList(entry.under).includes(parent),
    ) ?? entries.find((entry) => entry.under === undefined)
  );
}

/** The scope that owns a declaration: the nearest ancestor named by `scope`, else the file. */
function scopeOwner(
  unit: LoweredUnit,
  ancestors: ContractCall["ancestors"],
  scope: string | readonly string[] | undefined,
  declared: { kind: string; name: string; span: SourceSpan },
): object {
  if (scope === undefined) return FILE_SCOPE;
  const names = asList(scope);
  for (let i = ancestors.length - 2; i >= 0; i--) {
    const ancestor = ancestors[i];
    if (ancestor && names.includes(ancestor.tag)) return ancestor.scope;
  }
  return unit.fail(
    `\`${declared.name}\` declares ${/^[aeiou]/.test(declared.kind) ? "an" : "a"} \`${declared.kind}\` scoped to ${orList(names)}, but has no such ancestor`,
    { at: declared.span, code: "mesh_syntax_invalid" },
  );
}

function contains(outer: SourceSpan | undefined, inner: SourceSpan): boolean {
  return (
    outer !== undefined &&
    outer.sourceStart <= inner.sourceStart &&
    inner.sourceEnd <= outer.sourceEnd
  );
}

/** Phase 1: every declaration, in source order, into its scope. */
function declare(unit: LoweredUnit): Scopes {
  const pending: Array<{ owner: object; decl: Declaration }> = [];
  for (const call of unit.calls) {
    const declares = call.contract.declares;
    if (!declares) continue;
    const { ancestors } = call;
    const parent =
      ancestors.length > 1
        ? (ancestors[ancestors.length - 2]?.tag ?? "")
        : "#root";
    const entry = pickEntry(declares, parent);
    if (!entry) continue;
    const stated = statedName(
      call.attrs.find(
        (attr) => !("spread" in attr) && attr.name === entry.from,
      ),
    );
    if (!stated) continue;
    const decl: Declaration = {
      kind: entry.kind,
      name: stated.name,
      span: stated.span,
      uniqueWith: entry.uniqueWith ?? [],
    };
    pending.push({
      owner: scopeOwner(unit, ancestors, entry.scope, decl),
      decl,
    });
  }
  for (const item of unit.declared) {
    // The tag that caused the derivation anchors the scope: the innermost
    // call whose span holds the declaration's span.
    let anchor: ContractCall | undefined;
    for (const call of unit.calls) {
      if (
        contains(call.span, item.span) &&
        (!anchor ||
          (call.span?.sourceStart ?? 0) >= (anchor.span?.sourceStart ?? 0))
      ) {
        anchor = call;
      }
    }
    const decl: Declaration = {
      kind: item.kind,
      name: item.name,
      span: item.span,
      uniqueWith: [],
    };
    pending.push({
      owner: scopeOwner(unit, anchor?.ancestors ?? [], item.scope, decl),
      decl,
    });
  }
  pending.sort((a, b) => a.decl.span.sourceStart - b.decl.span.sourceStart);

  const scopes: Scopes = new Map();
  for (const { owner, decl } of pending) {
    const names = scopes.get(owner) ?? new Map<string, Declaration[]>();
    scopes.set(owner, names);
    const same = names.get(decl.name) ?? [];
    names.set(decl.name, same);
    const clash = same.find(
      (other) =>
        other.kind === decl.kind ||
        decl.uniqueWith.includes(other.kind) ||
        other.uniqueWith.includes(decl.kind),
    );
    if (clash) {
      const at = lineColumn(unit.source, clash.span.sourceStart);
      const label =
        clash.kind === decl.kind
          ? `\`${decl.kind}\``
          : `\`${decl.kind}\` (it clashes with the \`${clash.kind}\` of the same name)`;
      unit.fail(
        `\`${decl.name}\` is already declared as ${label} at ${at.line}:${at.column + 1}`,
        { at: decl.span, also: [clash.span, decl.span], code: "mesh_syntax_invalid" },
      );
    }
    same.push(decl);
  }
  return scopes;
}

// ---------------------------------------------------------------------------
// 2. Check.
// ---------------------------------------------------------------------------

/** The names of `kinds` visible from a call: innermost scope first, the file last, each once. */
function visibleNames(
  scopes: Scopes,
  chain: readonly object[],
  kinds: readonly string[],
): Array<{ name: string; kind: string }> {
  const seen = new Set<string>();
  const found: Array<{ name: string; kind: string }> = [];
  for (const scope of [...chain].reverse().concat(FILE_SCOPE)) {
    const names = scopes.get(scope);
    if (!names) continue;
    for (const [name, decls] of names) {
      const decl = decls.find((d) => kinds.includes(d.kind));
      if (!decl || seen.has(name)) continue;
      seen.add(name);
      found.push({ name, kind: decl.kind });
    }
  }
  return found;
}

/**
 * The names a contract accepts: `values` and `ref` together intersect,
 * `pattern` filters, and a contract with neither `values` nor `ref` has no
 * list. `visible` is what `ref` can see at the call.
 */
function acceptedNames(
  contract: AtomContract,
  visible: ReadonlyArray<{ name: string }>,
): string[] {
  const { values, pattern, ref } = contract;
  let pool: readonly string[];
  if (ref !== undefined) {
    const names = visible.map((candidate) => candidate.name);
    pool = values ? names.filter((name) => values.includes(name)) : names;
  } else if (values) {
    pool = values;
  } else {
    return [];
  }
  if (pattern === undefined) return [...pool];
  const matcher = new RegExp(pattern);
  return pool.filter((name) => matcher.test(name));
}

function contractOf(declaration: AtomDeclaration): AtomContract {
  const { values, pattern, ref } = declaration;
  return { values, pattern, ref: ref === undefined ? undefined : asList(ref) };
}

/** Every `mesh:Atom` an expression holds, in source order (`Expr.nodes`). */
function atomsIn(
  expression: ContractExpression,
): Array<{ name: string; span: SourceSpan }> {
  const found: Array<{ name: string; span: SourceSpan }> = [];
  for (const each of expression.nodes ?? []) {
    if (each.type === "mesh:Atom") {
      found.push({ name: (each.node as AtomNode).name, span: each.span });
    }
  }
  return found.sort((a, b) => a.span.sourceStart - b.span.sourceStart);
}

/** The atoms an attribute's value holds: a whole-value atom, or those inside its expression. */
function atomsOf(
  attr: ContractAttr,
): Array<{ name: string; span: SourceSpan }> {
  if ("spread" in attr) return [];
  if (attr.value?.type === "mesh:Atom") {
    const { name, span } = attr.value as AtomNode;
    return span ? [{ name, span }] : [];
  }
  const expression = expressionOf(attr);
  if (!expression?.span) return [];
  return atomsIn(expression);
}

/** The text of an attribute written as a plain string (not an atom, not an expression), else undefined. */
function plainStringOf(attr: ContractAttr): string | undefined {
  if ("spread" in attr) return undefined;
  if (attr.value?.type === "mx:String") {
    return (attr.value as ContractString).value;
  }
  if (attr.value?.type === "mesh:Member") {
    return (attr.value as MemberNode).name;
  }
  const expression = expressionOf(attr);
  if (!expression || expression.bound) return undefined;
  const node = expression.node as {
    type?: string;
    value?: unknown;
  } | null;
  return node?.type === "StringLiteral" &&
    !expression.nodes?.some((each) => each.forward === node)
    ? String(node.value)
    : undefined;
}

function checkAtom(
  unit: LoweredUnit,
  call: ContractCall,
  scopes: Scopes,
  label: string,
  attrName: string,
  declaration: AtomDeclaration,
  atom: { name: string; span: SourceSpan },
): void {
  const owner = `${label}: option \`${attrName}\``;
  const { values, pattern, ref } = declaration;
  if (values && !values.includes(atom.name)) {
    const near = nearestName(atom.name, values);
    unit.fail(
      `${owner}: \`:${atom.name}\` is not one of ${atomList(values)}${near ? `; did you mean \`:${near}\`?` : ""}`,
      { at: atom.span, code: "mesh_syntax_invalid" },
    );
  }
  if (pattern !== undefined && !new RegExp(pattern).test(atom.name)) {
    unit.fail(
      `${owner}: \`:${atom.name}\` does not match the pattern /${pattern}/`,
      { at: atom.span, code: "mesh_syntax_invalid" },
    );
  }
  if (ref === undefined) return;
  const kinds = asList(ref);
  const chain = call.ancestors.map((ancestor) => ancestor.scope);
  const visible = visibleNames(scopes, chain, kinds);
  if (visible.some((candidate) => candidate.name === atom.name)) return;
  const candidates = acceptedNames(contractOf(declaration), visible);
  const near = nearestName(atom.name, candidates);
  const listed = candidates.length
    ? `one of ${atomList(candidates)}`
    : "none declared";
  unit.fail(
    `${owner}: \`:${atom.name}\` is not a declared ${kinds.join(" or ")} here (${listed})${near ? `; did you mean \`:${near}\`?` : ""}`,
    { at: atom.span, code: "mesh_syntax_invalid" },
  );
}

/**
 * A plain string where a `ref` atom is expected: the type error, raised once
 * the file's declarations exist so it can list the names the author may mean.
 */
function checkStringForRef(
  unit: LoweredUnit,
  call: ContractCall,
  scopes: Scopes,
  label: string,
  attr: Exclude<ContractAttr, { spread: true }>,
  declaration: AtomDeclaration,
  text: string,
): void {
  const chain = call.ancestors.map((ancestor) => ancestor.scope);
  const names = acceptedNames(
    contractOf(declaration),
    visibleNames(scopes, chain, asList(declaration.ref)),
  );
  const listed = names.length ? `one of ${atomList(names)}` : "none declared";
  const at = attr.value?.span ?? attr.nameSpan;
  unit.fail(
    `${label}: option ${attr.label} must be atom, got string (${listed}); write it as \`:${text}\``,
    at ? { at, code: "mesh_syntax_invalid" } : { code: "mesh_syntax_invalid" },
  );
}

/** Queues a check for every atom of every contract attribute in `attrs`. */
function queueAttrs(
  unit: LoweredUnit,
  call: ContractCall,
  scopes: Scopes,
  refs: Array<() => void>,
  label: string,
  attributes: ContractData["attributes"],
  attrs: readonly ContractAttr[],
): void {
  if (!attributes) return;
  for (const attr of attrs) {
    if ("spread" in attr || !Object.hasOwn(attributes, attr.name)) {
      continue;
    }
    const declaration = attributes[attr.name] as AtomDeclaration | undefined;
    if (!declaration || !isAtomSlot(declaration)) continue;
    if (
      declaration.values === undefined &&
      declaration.pattern === undefined &&
      declaration.ref === undefined
    ) {
      continue;
    }
    const text =
      declaration.ref === undefined ? undefined : plainStringOf(attr);
    if (text !== undefined) {
      refs.push(() =>
        checkStringForRef(unit, call, scopes, label, attr, declaration, text),
      );
      continue;
    }
    for (const atom of atomsOf(attr)) {
      refs.push(() =>
        checkAtom(unit, call, scopes, label, attr.name, declaration, atom),
      );
    }
  }
}

/** The same, for every attribute tag at any depth, labelled `box`: `@row`: .... */
function queueAttributeTags(
  unit: LoweredUnit,
  call: ContractCall,
  scopes: Scopes,
  refs: Array<() => void>,
  label: string,
  tags: readonly ContractAttributeTag[],
): void {
  for (const tag of tags) {
    if (!tag.contract) continue;
    const nested = `${label}: ${tagLabel(tag.name, "attributeTag")}`;
    queueAttrs(
      unit,
      call,
      scopes,
      refs,
      nested,
      tag.contract.attributes,
      tag.attrs,
    );
    queueAttributeTags(unit, call, scopes, refs, nested, tag.attributeTags);
  }
}

/** The module's `afterLower`: register, declare every name of the unit, then check every atom against them. */
function checkAtomContracts(unit: LoweredUnit): void {
  const { calls, declared } = unit;
  if (calls.length === 0 && declared.length === 0) return;
  const scopes = declare(unit);
  const refs: Array<() => void> = [];
  for (const call of calls) {
    const label = tagLabel(call.tag);
    queueAttrs(
      unit,
      call,
      scopes,
      refs,
      label,
      call.contract.attributes,
      call.attrs,
    );
    queueAttributeTags(unit, call, scopes, refs, label, call.attributeTags);
  }
  for (const check of refs) check();
}

/** A host expression node, as far as `checkAtomSlots` reads one: its type, an identifier's name, a list's items and the source offsets MX keeps on it. */
export interface HostNode {
  readonly type?: string;
  readonly name?: unknown;
  readonly value?: unknown;
  readonly start?: number | null;
  readonly end?: number | null;
  readonly elements?: ReadonlyArray<HostNode | null>;
}

/**
 * The fix for an identifier where an atom is required: `read` is written `:read`. Only when the slot takes that atom
 * (its `values` and `pattern`), so the fix never names an atom the next check refuses, and never for a global value
 * (`undefined`, `NaN`, `Infinity`), which nobody means as a name.
 */
const GLOBAL_VALUES: ReadonlySet<string> = new Set(["undefined", "NaN", "Infinity"]);
function atomFix(node: HostNode | null, declaration: AtomDeclaration): string {
  // A string item of a list the contract leaves open (`fields=[:a, "b"]`, `itemNotAtom`) gets the same fix: core never
  // passes a string here, since it refuses one in an atom slot itself.
  const name = node?.type === "Identifier" ? node.name : node?.type === "StringLiteral" ? node.value : undefined;
  if (typeof name !== "string") return "";
  const { values, pattern } = declaration;
  if (GLOBAL_VALUES.has(name) || !new RegExp(`^${NAME}$`).test(name)) return "";
  if (values && !values.includes(name)) return "";
  if (pattern !== undefined && !new RegExp(pattern).test(name)) return "";
  return `; write it as \`:${name}\``;
}

/**
 * The text for an option's value, or one item of its list, that is no atom: `option fields item 1 must be atom, got
 * expression; write it as \`:a\``. `checkAtomSlots` prints it for an atom slot, and a contract hook prints it for a list
 * its contract leaves open (`expose`'s `fields=`, which also takes `:all`), so one mistake reads the same in both.
 */
export function itemNotAtom(option: string, index: number | undefined, node: HostNode | null, declaration: AtomDeclaration = {}): string {
  const got = !node ? "nothing" : node.type === "StringLiteral" ? "string" : "expression";
  return `option ${option}${index === undefined ? "" : ` item ${index + 1}`} must be atom, got ${got}${describeAttribute(declaration as Readonly<Record<string, unknown>>)}${atomFix(node, declaration)}`;
}

/**
 * An atom slot (`inverse=:owner`, `on=:create`, `after=:write`) takes one atom and nothing else, and a list of atoms
 * (`auto=[:read]`, `types=[:update]`, `values=[:a, :b]`) takes atoms only. Core's node-type check refuses what it can
 * type (a string, a number, a list, a function, a member) and passes an expression with no type it can know
 * (`inverse=other`, `on=create`, `auto=[read]`), which the builder read as no atom at all. This hook refuses those
 * where they are written: a single slot's value is the atom node itself, or an expression that is exactly one
 * `mesh:Atom`'s forward (`Expr.nodes`), and every item of a list is one. An identifier whose atom the slot takes gets
 * the fix in the message.
 *
 * Two values stay with their own error. A plain string is core's (`must be atom, got string`), which core holds
 * until this hook has run when the slot states `values`, `pattern` or `ref`. A value that is no list where a list is
 * required is the contract's (`mesh_option_atom_list`, its `analyze`).
 *
 * Run from Mesh's `afterLower`, after the atom contract checks, so a wrong atom inside the expression
 * (`on=(c ? :create : :bogus)`) is still reported first.
 */
export function checkAtomSlots(unit: LoweredUnit): void {
  for (const call of unit.calls) {
    const attributes = call.contract.attributes;
    if (!attributes) continue;
    for (const attr of call.attrs) {
      if ("spread" in attr || attr.value?.type !== "mx:Expression" || !Object.hasOwn(attributes, attr.name)) continue;
      const declaration = attributes[attr.name] as AtomDeclaration | undefined;
      if (!declaration || !isAtomSlot(declaration)) continue;
      const expression = attr.value as ContractExpression;
      const atoms = new Set<unknown>();
      for (const each of expression.nodes ?? []) if (each.type === "mesh:Atom") atoms.add(each.forward);
      const whole = unwrapped(expression.node) as HostNode | null;
      const refuse = (index: number | undefined, node: HostNode | null, at: SourceSpan | undefined): never =>
        unit.fail(
          `${tagLabel(call.tag)}: ${itemNotAtom(attr.label, index, node, declaration)}`,
          { code: "mesh_option_value", ...(at ? { at } : {}) },
        );
      if (declaration.type === "mesh:Atom") {
        if (expression.nodes?.length === 1 && atoms.has(whole)) continue;
        if (whole?.type === "StringLiteral" && !atoms.has(whole)) continue;
        // A whole value that is no atom: an expression (a string returned above), whatever its node is.
        refuse(undefined, whole ?? {}, expression.span);
      }
      if (whole?.type !== "ArrayExpression") continue;
      for (const [index, element] of (whole.elements ?? []).entries()) {
        const item = unwrapped(element) as HostNode | null;
        if (item && atoms.has(item)) continue;
        // The first item that is no atom is the one reported: a string by core, after this hook.
        if (item?.type === "StringLiteral") break;
        // An empty item (`[:a, , :b]`) has no place of its own: the list is where it is.
        const at = typeof item?.start === "number" && typeof item.end === "number" ? { sourceStart: item.start, sourceEnd: item.end } : expression.span;
        refuse(index, item, at);
      }
    }
  }
}

/** The hooks Mesh's dialect (`mesh.ts`) takes from this module. */
export const atomsHooks = {
  /** Lowers the `atom` and `name` rows. */
  lowerTrigger(_id: string, text: string, span: SourceSpan, ctx: TriggerContext): TriggerResult {
    return nameSugar(text.slice(1), ctx, span);
  },
  contractFields: CONTRACT_FIELDS,
  checkContract,
  describeAttribute,
  afterLower: checkAtomContracts,
};
