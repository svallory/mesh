import type { CasingConfig, CaseStyle, IdentifierCaseStyle } from "@meshfw/runtime";
import { CASE_STYLES, lowerLeadingCapitals, pascalCase, snakeCase, toCase, toCaseKeepingUnderscores } from "./casing.ts";

/**
 * The casing of every kind of name Mesh generates, one target per `casing` field of `mesh.config.ts` (rulings D79, D80;
 * `notes/architecture/casing-design.md`). Each method is the one place its kind of name is derived: unset, it is Mesh's
 * own rule, byte for byte what the build wrote before the target existed; set, it applies the style to the name's words
 * (`words` in `casing.ts`).
 *
 * The derivations sit in leaf helpers with hundreds of callers, so the project's casing is not passed down every chain:
 * `withNaming(casing, fn)` runs a synchronous function with it in force and `naming()` reads it. `buildModel` and the
 * views of each generator (`renderGenerator`) run inside one. Since a scope is synchronous, two builds in one process never
 * see each other's; outside any scope `naming()` is the defaults.
 */
export interface Naming {
  readonly casing: Readonly<CasingConfig>;
  /** A generated file's base name from a declaration's name (`task` of `Task`). */
  file(name: string): string;
  /** A generated folder from a source folder or a surface name. */
  folder(segment: string): string;
  /** The class an entity, event, command or service declared as `written` makes (`InvoiceLine` of `invoice_line`). */
  className(written: string): string;
  /** A generated type, from its name in today's PascalCase parts (`ArchiveItemInput`). */
  type(pascal: string): string;
  /** A generated function, from its name in today's form (`bindTask`, `loadTaskFields`). */
  func(name: string): string;
  /** The validator of a generated type, from the type's name in today's PascalCase parts (`createTaskInputSchema` of `CreateTaskInput`). */
  schema(pascalType: string): string;
  /** The default SQL table of an entity, from its class name. */
  table(className: string): string;
  /** The SQL column of a member. */
  column(member: string): string;
  /** The action an unnamed `on=` names after its command, from the command's class name. */
  action(commandClass: string): string;
  /** The `belongs-to` named after an entity, from its class name. */
  inverse(className: string): string;
  /** The key member of `belongs-to :relationship`. */
  foreignKey(relationship: string): string;
  /** The derived input of `lock &member`. */
  lockInput(member: string): string;
}

/** Each target, the styles it accepts, and what its names are, for `mesh_config_invalid`'s message. */
export const CASING_TARGETS = {
  files: { styles: CASE_STYLES, noun: "file names" },
  folders: { styles: CASE_STYLES, noun: "folder names" },
  classes: { styles: identifierStyles(), noun: "class names" },
  types: { styles: identifierStyles(), noun: "type names" },
  functions: { styles: identifierStyles(), noun: "function names" },
  schemas: { styles: identifierStyles(), noun: "validator names" },
  tables: { styles: CASE_STYLES, noun: "table names" },
  columns: { styles: CASE_STYLES, noun: "column names" },
  actions: { styles: identifierStyles(), noun: "action names" },
  inverses: { styles: identifierStyles(), noun: "inverse relationship names" },
  foreignKeys: { styles: identifierStyles(), noun: "key member names" },
  lockInputs: { styles: identifierStyles(), noun: "lock input names" },
} as const satisfies Record<keyof CasingConfig, { styles: readonly CaseStyle[]; noun: string }>;

function identifierStyles(): readonly IdentifierCaseStyle[] {
  return CASE_STYLES.filter((style): style is IdentifierCaseStyle => style !== "kebab-case");
}

/** The naming of a project whose `casing` is `casing` (every target unset when undefined). */
export function namingOf(casing: Readonly<CasingConfig> = {}): Naming {
  const known = NAMINGS.get(casing);
  if (known) return known;
  /** Today's rule when the target is unset, else `style` applied by `convert`. */
  const by = <T extends CaseStyle>(style: T | undefined, today: (name: string) => string, convert = toCase) =>
    style === undefined ? today : (name: string) => convert(name, style);
  const naming: Naming = {
    casing,
    file: by(casing.files, lowerLeadingCapitals),
    folder: by(casing.folders, (segment) => segment),
    className: by(casing.classes, pascalCase),
    type: by(casing.types, (name) => name, toCaseKeepingUnderscores),
    func: by(casing.functions, (name) => name, toCaseKeepingUnderscores),
    schema: casing.schemas === undefined
      ? (type) => { const leading = /^_*/.exec(type)![0].length; return `${type.slice(0, leading)}${lowerLeadingCapitals(type.slice(leading))}Schema`; }
      : (type) => toCaseKeepingUnderscores(`${type} schema`, casing.schemas!),
    table: by(casing.tables, snakeCase),
    column: by(casing.columns, (member) => member),
    action: by(casing.actions, lowerLeadingCapitals),
    inverse: by(casing.inverses, lowerLeadingCapitals),
    foreignKey: casing.foreignKeys === undefined ? (relationship) => `${relationship}Id` : (relationship) => toCase(`${relationship} id`, casing.foreignKeys!),
    lockInput: casing.lockInputs === undefined
      ? (member) => `expected${member[0]!.toUpperCase()}${member.slice(1)}`
      : (member) => toCase(`expected ${member}`, casing.lockInputs!),
  };
  NAMINGS.set(casing, naming);
  return naming;
}

const NAMINGS = new WeakMap<object, Naming>();
const DEFAULT_NAMING = namingOf({});
let current: Naming = DEFAULT_NAMING;

/** The naming in force: the innermost `withNaming`, else the defaults. */
export const naming = (): Naming => current;

/**
 * Runs `fn` with `casing` in force and returns what it returns. `fn` must be synchronous: a scope that awaited could be
 * seen by another build running meanwhile, so a promise returned from `fn` is refused.
 */
export function withNaming<T>(casing: Readonly<CasingConfig> | undefined, fn: () => T): T {
  const previous = current;
  current = casing === undefined ? DEFAULT_NAMING : namingOf(casing);
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error("withNaming runs synchronous functions only");
    return result;
  } finally {
    current = previous;
  }
}
