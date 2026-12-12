import { formatDiagnostic, type Diagnostic } from "@meshfw/model";

export const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

export function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) =>
    compareText(a.position.file, b.position.file) ||
    a.position.line - b.position.line ||
    a.position.column - b.position.column ||
    compareText(a.message, b.message));
}

/**
 * The codes the CLI raises itself, one per kind of failure (rulings D76 and D80; spec, error catalogue, section 11). Every one
 * is an error at line 1 of the file it names, but `mesh_cli_typecheck`, which is where tsc's error is. A usage mistake (an unknown command, a missing or extra argument) is no
 * diagnostic: it prints one line and exits 2.
 */
export const CLI_CODES = Object.freeze({
  /** `mesh build --check`, or the guard before an adapter command: a generated file's bytes differ from the build's. */
  mesh_cli_generated_stale: "a generated file's bytes differ from what the build produces",
  /** The guard: a file the build produces is not in the output tree. */
  mesh_cli_generated_missing: "a file the build produces is missing from the output tree",
  /** The guard: a file in the output tree that the build does not produce. */
  mesh_cli_generated_extra: "a file in the output tree that the build does not produce",
  /** The guard: a symlink, a directory where a generated file belongs, or an entry that is neither file nor directory. */
  mesh_cli_generated_entry_kind: "an entry of the output tree is not a regular file or directory where one belongs",
  /** The guard or the build: a path of the output tree that cannot be inspected, listed, read or written. */
  mesh_cli_generated_access: "a path of the output tree cannot be accessed (permissions, I/O)",
  /** `mesh build`, `mesh inspect` or `mesh explain` threw an error the build does not report itself. */
  mesh_cli_build_threw: "the build threw an unexpected error",
  /** `mesh inspect <entity>` or `mesh explain <entity> <action>`: the name matches no entity. */
  mesh_cli_unknown_entity: "the entity name matches no entity",
  /** `mesh inspect <entity>` or `mesh explain <entity> <action>`: the name matches several entities. */
  mesh_cli_ambiguous_entity: "the entity name matches several entities",
  /** `mesh explain <entity> <action>`: the entity has no action of that name. */
  mesh_cli_unknown_action: "the entity has no action of that name",
  /** `mesh export generators`: `.mesh-generators/` or a template in it is a symlink or not a regular file or directory. */
  mesh_cli_export_entry_kind: "an export target is a symlink or not a regular file or directory",
  /** `mesh export generators`: a template in `.mesh-generators/` differs from Mesh's, so nothing is written. */
  mesh_cli_export_conflict: "a project template differs from Mesh's, so nothing was exported",
  /** `mesh export generators`: a template cannot be read or created. */
  mesh_cli_export_access: "an export target cannot be read or created (permissions, I/O)",
  /** `mesh export generators` threw an error with no file-system code. */
  mesh_cli_export_threw: "the export threw an unexpected error",
  /** A command the data adapter could add (`mesh db reset`) that the configured adapter does not provide. */
  mesh_cli_adapter_command_unknown: "the data adapter does not provide the command",
  /** A command the data adapter adds threw. */
  mesh_cli_adapter_command_threw: "the data adapter's command threw an error",
  /** `mesh events <verb>`: the configured data adapter is not a data layer the command can open. */
  mesh_cli_events_no_data_layer: "the data adapter is not a data layer the command can open",
  /** `mesh events adopt` or `mesh events keep` in a project whose bus does not declare `multi-process`. */
  mesh_cli_events_single_process: "the command applies only to a bus that declares multi-process",
  /** `mesh events <verb>` threw: the runtime refused the change, or the database failed. */
  mesh_cli_events_threw: "the events command threw an error",
  /**
   * `mesh check`: tsc reported an error, or could not run (no `tsconfig.json`, no `typescript`). Unlike the others it is
   * placed where tsc put it, or at the `.mesh.mx` position an error in generated code came from (bead mesh-k34s).
   */
  mesh_cli_typecheck: "tsc reported a type error, or could not run",
} as const);
export type CliCode = keyof typeof CLI_CODES;

export function diagnostic(code: CliCode, file: string, message: string): Diagnostic {
  return { severity: "error", code, message,
    position: { file, line: 1, column: 0, offset: 0 }, hint: null };
}

export function printDiagnostics(diagnostics: readonly Diagnostic[], write: (text: string) => void): void {
  for (const entry of sortDiagnostics(diagnostics)) write(`${formatDiagnostic(entry)}\n`);
  const errors = diagnostics.filter((entry) => entry.severity === "error").length;
  const warnings = diagnostics.length - errors;
  write(`${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}\n`);
}
