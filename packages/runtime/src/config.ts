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
  /** The project's TypeScript setup: `target`, the ECMAScript edition it compiles against. */
  typescript?: TypeScriptConfig;
  /** Kept opaque beyond identity; extensions are not activated here. */
  extensions?: readonly ExtensionDescriptor[];
}

/** Type the configuration object; returns it unchanged. */
export function defineConfig(config: MeshConfig): MeshConfig { return config; }
