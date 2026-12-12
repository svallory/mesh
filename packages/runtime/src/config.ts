import type { DataAdapter } from "./data-adapter.ts";
import type { Seams } from "./seams.ts";
import type { EventsConfig } from "./events.ts";

/**
 * An ECMAScript edition a project compiles against: what `typescript.target` in `mesh.config.ts` names. ES2022 is the
 * oldest, because the code Mesh generates calls `Object.hasOwn` (rulings D78, D80).
 */
export type EsTarget = "ES2022" | "ES2023" | "ES2024" | "ES2025" | "ESNext";

/** What Mesh reads of the project's TypeScript setup. */
export interface TypeScriptConfig {
  /**
   * The ECMAScript edition the project compiles against: the globals an authored body may read, and the `target` and
   * `lib` of the `tsconfig.json` `mesh build` writes when the project has none. Defaults to the target `tsc` uses when a
   * tsconfig sets none (ES2025 for TypeScript 7.0). Written in any case (`"es2024"`).
   */
  target?: EsTarget;
  /**
   * Write a standard source map (version 3) beside each generated file that holds code written in an entity file
   * (`<file>.ts.map`, and a last line `//# sourceMappingURL=<file>.ts.map`), for debuggers and other tools that read
   * source maps. Off by default: the run time's stack traces and `tsc` do not read them, and they add files to `.mesh/`.
   */
  sourceMaps?: boolean;
  /** Make `mesh build` run `mesh check` after it writes, and fail on a type error (`mesh build --typecheck` does it once). Off by default. */
  typecheck?: boolean;
}

/**
 * A casing Mesh can give a name it generates (rulings D79, D80): `camelCase` (`invoiceLine`), `PascalCase`
 * (`InvoiceLine`), `snake_case` (`invoice_line`), `kebab-case` (`invoice-line`) or `SCREAMING_SNAKE_CASE`
 * (`INVOICE_LINE`). Each style is spelled as it looks.
 */
export type CaseStyle = "camelCase" | "PascalCase" | "snake_case" | "kebab-case" | "SCREAMING_SNAKE_CASE";

/** A style a TypeScript identifier or an entity member can take: every style but kebab-case, since `-` ends an identifier. */
export type IdentifierCaseStyle = Exclude<CaseStyle, "kebab-case">;

/**
 * The casing of each kind of name Mesh generates (rulings D79, D80). A field left out keeps Mesh's own rule for that
 * kind, the one the configuration page lists; a field set applies its style to the name's words.
 */
export interface CasingConfig {
  /** Generated file names (`task.actions.ts`). Default: the class name with its leading capitals lowered (`task`, `urlImport`). */
  files?: CaseStyle;
  /** Generated module and surface folders under the output folder, and so the `#mesh/domain/...` specifiers. Default: as written. */
  folders?: CaseStyle;
  /** The class of an entity, event, command and service, and so its FQN and import name. Default: PascalCase. */
  classes?: IdentifierCaseStyle;
  /** Every other generated type: action and service inputs, filters, sorts, load types. Default: PascalCase parts (`ArchiveItemInput`). */
  types?: IdentifierCaseStyle;
  /** Generated functions: `bindTask`, `bindTaskReads`, `loadTaskFields`. Default: as shown. */
  functions?: IdentifierCaseStyle;
  /** Validators (Zod schemas): `createTaskInputSchema`, `taskFilterSchema`. Default: as shown. */
  schemas?: IdentifierCaseStyle;
  /** The SQL table of an entity that writes no `table=`. Default: snake_case of the class name. */
  tables?: CaseStyle;
  /** The SQL column of each attribute and key column; the record property keeps the member's name. Default: the member name. */
  columns?: CaseStyle;
  /** The action an unnamed `on=` names after its command. Default: the command's class name with its leading capitals lowered (`payInvoice`). */
  actions?: IdentifierCaseStyle;
  /** The `belongs-to` Mesh picks or suggests as an inverse, named after the entity. Default: as `actions` (`collaborator`). */
  inverses?: IdentifierCaseStyle;
  /** The key member of a `belongs-to`. Default: the relationship's name and `Id` (`authorId`). */
  foreignKeys?: IdentifierCaseStyle;
  /** The derived input of `lock &member`. Default: `expected` and the member (`expectedVersion`). */
  lockInputs?: IdentifierCaseStyle;
}

/** Only the extension's identity is understood before M6. */
export interface ExtensionDescriptor { readonly name: string }

/**
 * What `mesh.config.ts` default-exports. It lives in the runtime, not the compiler,
 * so that a program importing its configuration at run time loads no build code (ADR-0033).
 */
export interface MeshConfig {
  /** Entity folder (recursive entity file discovery), glob or file list. */
  domain: string | string[];
  /** Output folder relative to mesh.config.ts, conventionally .mesh. */
  output: string;
  /**
   * The folder holding the project's surface files (`surface :name`, one per audience), relative to the project root,
   * conventionally `src/surfaces`. Absent: the project has no surfaces, and a `surface` file anywhere is an error.
   */
  surfaces?: string;
  /** Globs, relative to the project root, of entity files Mesh must skip. */
  ignore?: string | string[];
  data: DataAdapter;
  /** Code the application runs before a transaction, after each write and after a commit (ADR-0075); `connect()` binds them. */
  seams?: Seams;
  /** Events (M6): `load`, the events module loaded at run time, and `keep`, how long the outbox keeps a row. */
  events?: EventsConfig;
  /** The project's TypeScript setup: `target`, the ECMAScript edition it compiles against, `sourceMaps` and `typecheck`. */
  typescript?: TypeScriptConfig;
  /** The casing of each kind of generated name; see `CasingConfig`. */
  casing?: CasingConfig;
  /** Kept opaque beyond identity; extensions are not activated here. */
  extensions?: readonly ExtensionDescriptor[];
}

/** Type the configuration object; returns it unchanged. */
export function defineConfig(config: MeshConfig): MeshConfig { return config; }
