import { parseArgs } from "node:util";
import { join } from "node:path";
import { EmitError, explainAction, RESERVED_COMMAND_WORDS, buildEmitters, generatedImportDiagnostics, generateFiles, loadAdapterBuild, loadConfig, loadProject, resolveName, stableJsonStringify, writeGeneratedFiles, writeProjectTsconfig, DEFAULT_TARGET, type AdapterBuild, type ResolvedConfig } from "@meshfw/compiler";
import type { Diagnostic } from "@meshfw/model";
import { compareText, diagnostic, printDiagnostics, type CliCode } from "./diagnostics.ts";
import { runEvents } from "./events.ts";
import { runTsc } from "./check.ts";
import { exportGenerators } from "./export.ts";
import { checkGeneratedFiles, projectPath } from "./guard.ts";

const HELP = `Usage: mesh <command> [options]

Run from the project root containing mesh.config.ts.

Commands:
  build               Read entity files and write .mesh/, and a
                      tsconfig.json when the project has none
  build --check       Rebuild in memory; write nothing; fail on any difference
  build --typecheck   Build, then run mesh check; fail on a type error
                      (typescript.typecheck in mesh.config.ts does it always)
  check               Run tsc over the project; an error in generated code
                      written from a .mesh.mx function is reported there
  inspect [entity]    Print the model as JSON with source positions
  explain <entity> <action>
                      Print the plan the action's handler follows
  export generators   Copy Mesh's generator templates into .mesh-generators/
  events forget <name>
                      Drop the progress row of a removed handler, or the row
                      of a subscription that is not coming back
  events adopt <handler> [--drop <event>]...
                      Shrink a handler's registered union when it is delivered
                      from several processes: drop the events named
  events keep <until-delivered|all>
                      Set the keep recorded for several processes

The data adapter can add its own commands; they are listed below
when mesh.config.ts names one.

Options:
  --help              Show this help
`;

interface Command { kind: "build" | "check" | "inspect" | "explain" | "export" | "help"; check: boolean; typecheck?: boolean; entity?: string; action?: string }
function parseCommand(args: string[]): Command {
  const [first] = args;
  const pending: Record<string, string> = { init: "not scheduled", migrate: "M9" };
  if (first && Object.hasOwn(pending, first)) {
    throw new Error(`mesh ${first} is not available yet (${pending[first]})`);
  }
  const { values, positionals } = parseArgs({ args, strict: true, allowPositionals: true,
    options: { help: { type: "boolean" }, check: { type: "boolean" }, typecheck: { type: "boolean" } } });
  const [command, entity, action] = positionals;
  if (command === undefined && values.help && !values.check && !values.typecheck) return { kind: "help", check: false };
  if (command !== "build" && command !== "check" && command !== "inspect" && command !== "explain" && command !== "export") throw new Error(command ? `Unknown command "${command}"; use mesh --help` : "Missing command; use mesh --help");
  if (command === "export" && entity !== "generators") throw new Error(entity === undefined ? "Missing what to export; use mesh export generators" : `Cannot export "${entity}"; use mesh export generators`);
  if (command === "explain" && (entity === undefined || action === undefined) && !values.help) throw new Error("Missing argument for mesh explain; use mesh explain <entity> <action>");
  if (positionals.length > (command === "build" || command === "check" ? 1 : command === "explain" ? 3 : 2)) throw new Error(`Extra argument for mesh ${command}; use mesh --help`);
  if (values.check && command !== "build") throw new Error("--check is only valid for mesh build");
  if (values.typecheck && command !== "build") throw new Error("--typecheck is only valid for mesh build");
  if (values.help) return { kind: "help", check: false };
  if (command === "export") return { kind: "export", check: false };
  return { kind: command, check: values.check ?? false, ...(values.typecheck ? { typecheck: true } : {}), ...(entity === undefined ? {} : { entity }), ...(action === undefined ? {} : { action }) };
}

/** The shell owns argument/stream policy; the compiler owns the build. */
export async function runCli(args: string[], root = process.cwd(), io = {
  stdout: (text: string) => { process.stdout.write(text); },
  stderr: (text: string) => { process.stderr.write(text); },
}): Promise<number> {
  // A first word that is not a core command or flag may be one the data adapter adds.
  const [first] = args;
  if (first === "events") return runEvents(args, root, io);
  if (first !== undefined && !first.startsWith("-") && !RESERVED_COMMAND_WORDS.includes(first)) {
    return runAdapterCommand(args, root, io);
  }
  let command: Command;
  try { command = parseCommand(args); }
  catch (cause) {
    io.stderr(`${cause instanceof Error ? cause.message : String(cause)}\n`);
    return 2;
  }
  if (command.kind === "help") { io.stdout(HELP + await adapterHelp(root)); return 0; }
  if (command.kind === "export") return runExport(root, io);
  const diagnostics: Diagnostic[] = [];
  let errorFile = "mesh.config.ts";
  let json: string | undefined;
  /** The target of the tsconfig.json the build wrote, when it wrote one. */
  let wroteTsconfig: string | undefined;
  try {
    const loaded = await loadConfig(root);
    diagnostics.push(...loaded.diagnostics);
    if (loaded.config && !diagnostics.some((d) => d.severity === "error")) {
      const config = loaded.config;
      const adapter = await loadAdapterBuild(config);
      diagnostics.push(...adapter.diagnostics);
      const built = await loadProject(config);
      diagnostics.push(...built.diagnostics);
      if (adapter.build && built.document && !diagnostics.some((d) => d.severity === "error")) {
        if (command.kind === "build" && !command.check) {
          diagnostics.push(...generatedImportDiagnostics(config.root, buildEmitters(adapter.build)));
          if (diagnostics.some((d) => d.severity === "error")) {
            printDiagnostics(diagnostics, io.stderr);
            return 1;
          }
        }
        const files = await generateFiles({ config, document: built.document }, adapter.build);
        if (command.kind === "explain") {
          const resolved = resolveName(built.document, command.entity!);
          if (resolved.kind !== "found") diagnostics.push(diagnostic(unresolved(resolved.kind), "mesh.config.ts", resolved.message));
          else {
            const entity = resolved.entity;
            const plan = explainAction(entity, command.action!, built.document, config.data.capabilities?.capabilities ?? []);
            if (plan) json = `${plan.join("\n")}\n`;
            else diagnostics.push(diagnostic("mesh_cli_unknown_action", "mesh.config.ts", `Unknown action "${command.action}" of ${entity.fqn}; known actions: ${effectiveNames(entity).join(", ")}`));
          }
        } else if (command.kind === "check") {
          // tsc reads `.mesh/` from disk, and the origins describe the tree just built in memory: they must be the same.
          const stale = await checkGeneratedFiles(files, config);
          if (stale.length) {
            io.stderr("the generated tree is out of date: run mesh build first\n");
            printDiagnostics(stale, io.stderr);
            return 1;
          }
          diagnostics.push(...await runTsc(config.root, files));
        } else if (command.kind === "inspect") {
          if (command.entity === undefined) {
            const modelPath = projectPath(root, join(config.output, "model.json"));
            const modelFile = files.find((file) => file.path === modelPath);
            if (!modelFile) throw new Error("The compiler did not produce model.json; report this emitter bug");
            json = modelFile.contents;
          } else {
            const resolved = resolveName(built.document, command.entity);
            if (resolved.kind === "found") json = `${stableJsonStringify(resolved.entity)}\n`;
            else diagnostics.push(diagnostic(unresolved(resolved.kind), "mesh.config.ts", resolved.message));
          }
        } else {
          errorFile = projectPath(root, config.output);
          if (!command.check) await writeGeneratedFiles(files, config);
          // A successful build must establish the same readable-byte invariant
          // as --check, not just the absence of stray files.
          diagnostics.push(...await checkGeneratedFiles(files, config));
          // A project without a tsconfig.json gets one with its target once the build succeeded (rulings D78, D80); an
          // existing file is never touched, and `--check` writes nothing.
          if (!command.check && !diagnostics.some((d) => d.severity === "error") && await writeProjectTsconfig(config))
            wroteTsconfig = config.target ?? DEFAULT_TARGET;
          // `--typecheck` or `typescript.typecheck` (bead mesh-62hx): `mesh check` after the tree is on disk and checked, so
          // tsc reads the files the origins describe. Under `--check` the guard has just shown disk and memory agree.
          if ((command.typecheck || config.typecheck) && !diagnostics.some((d) => d.severity === "error"))
            diagnostics.push(...await runTsc(config.root, files));
        }
      }
    }
  } catch (cause) {
    if (cause instanceof EmitError) diagnostics.push(cause.diagnostic);
    else if (cause instanceof Error && "path" in cause && typeof cause.path === "string" && "code" in cause) {
      // Filesystem exception prose embeds absolute paths. Use its structured
      // identity and code, not that prose, for Mesh's own output diagnostics.
      diagnostics.push(diagnostic("mesh_cli_generated_access", projectPath(root, cause.path),
        `Cannot access generated path (${String(cause.code)}); fix the output path or permissions and rebuild`));
    } else diagnostics.push(diagnostic("mesh_cli_build_threw", errorFile,
      `Build failed: ${cause instanceof Error ? cause.message : String(cause)}`));
  }
  printDiagnostics(diagnostics, io.stderr);
  if (diagnostics.some((d) => d.severity === "error")) return 1;
  if (json !== undefined) io.stdout(json);
  if (wroteTsconfig !== undefined) io.stdout(`wrote tsconfig.json (target ${wroteTsconfig})\n`);
  return 0;
}

/** The code of an entity name that `resolveName` did not resolve. */
const unresolved = (kind: "unknown" | "ambiguous"): CliCode => kind === "ambiguous" ? "mesh_cli_ambiguous_entity" : "mesh_cli_unknown_entity";

function effectiveNames(entity: { actions: { name: string }[]; auto: string[] }): string[] {
  return [...entity.actions.map((action) => action.name), ...entity.auto].sort(compareText);
}

async function runExport(root: string, io: { stdout: (text: string) => void; stderr: (text: string) => void }): Promise<number> {
  const diagnostics: Diagnostic[] = [];
  let written: readonly string[] = [];
  try {
    const loaded = await loadConfig(root);
    diagnostics.push(...loaded.diagnostics);
    if (loaded.config && !diagnostics.some((d) => d.severity === "error")) {
      const adapter = await loadAdapterBuild(loaded.config);
      diagnostics.push(...adapter.diagnostics);
      if (adapter.build) {
        const result = await exportGenerators(loaded.config.root, adapter.build.generators);
        diagnostics.push(...result.diagnostics);
        written = result.written;
      }
    }
  } catch (cause) {
    const code = typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : null;
    diagnostics.push(code
      ? diagnostic("mesh_cli_export_access", ".mesh-generators", `Export failed (${code}); fix the permissions of .mesh-generators/ and export again`)
      : diagnostic("mesh_cli_export_threw", ".mesh-generators", `Export failed: ${cause instanceof Error ? cause.message : String(cause)}`));
  }
  printDiagnostics(diagnostics, io.stderr);
  if (diagnostics.some((d) => d.severity === "error")) return 1;
  if (written.length === 0) io.stdout("nothing to export: .mesh-generators/ already holds Mesh's templates\n");
  for (const path of written) io.stdout(`wrote ${path}\n`);
  return 0;
}

type Io = { stdout: (text: string) => void; stderr: (text: string) => void };

/** The configured adapter's build half, or `null` with the diagnostics that explain why not. */
async function loadAdapter(root: string): Promise<{ config: ResolvedConfig | null; build: AdapterBuild | null; diagnostics: Diagnostic[] }> {
  const loaded = await loadConfig(root);
  if (!loaded.config || loaded.diagnostics.some((d) => d.severity === "error")) return { config: null, build: null, diagnostics: loaded.diagnostics };
  const adapter = await loadAdapterBuild(loaded.config);
  return { config: loaded.config, build: adapter.build, diagnostics: [...loaded.diagnostics, ...adapter.diagnostics] };
}

/** Under `mesh --help`: the configured data adapter's commands. Nothing when there is no valid config. */
async function adapterHelp(root: string): Promise<string> {
  let names: string[] = [];
  let adapter = "";
  try {
    const { config, build } = await loadAdapter(root);
    if (!config || !build) return "";
    names = Object.keys(build.commands ?? {}).sort(compareText);
    adapter = config.data.name;
  } catch { return ""; }
  if (names.length === 0) return "";
  return `\nCommands from the data adapter "${adapter}":\n${names.map((name) => `  ${name}\n`).join("")}`;
}

/**
 * `mesh <words> [args]` for a command the data adapter adds, such as `mesh db push`.
 * The command works from the committed generated tree, so the guard runs first:
 * an out-of-date tree stops it before the adapter is called. The shell holds no
 * adapter-specific code: it matches the longest command name and passes the rest.
 */
async function runAdapterCommand(args: string[], root: string, io: Io): Promise<number> {
  const diagnostics: Diagnostic[] = [];
  try {
    const loaded = await loadAdapter(root);
    if (!loaded.config && loaded.diagnostics.some((d) => d.code === "mesh_config_read") && args[0] !== "db") {
      io.stderr(`Unknown command "${args[0]}"; use mesh --help\n`);
      return 2;
    }
    diagnostics.push(...loaded.diagnostics);
    const { config, build } = loaded;
    if (!config || !build || diagnostics.some((d) => d.severity === "error")) { printDiagnostics(diagnostics, io.stderr); return 1; }
    const names = Object.keys(build.commands ?? {}).sort((a, b) => b.split(" ").length - a.split(" ").length || compareText(a, b));
    const name = names.find((candidate) => candidate.split(" ").every((word, index) => args[index] === word));
    if (name === undefined) {
      const known = names.some((candidate) => candidate.split(" ")[0] === args[0]);
      if (!known && args[0] !== "db") { io.stderr(`Unknown command "${args[0]}"; use mesh --help\n`); return 2; }
      const asked = args.slice(0, 2).filter((word) => !word.startsWith("-")).join(" ");
      printDiagnostics([diagnostic("mesh_cli_adapter_command_unknown", "mesh.config.ts", `the data adapter "${config.data.name}" does not provide "${asked}"`)], io.stderr);
      return 1;
    }
    const built = await loadProject(config);
    diagnostics.push(...built.diagnostics);
    if (!built.document || diagnostics.some((d) => d.severity === "error")) { printDiagnostics(diagnostics, io.stderr); return 1; }
    const stale = await checkGeneratedFiles(await generateFiles({ config, document: built.document }, build), config);
    if (stale.length) {
      io.stderr("the generated tree is out of date: run mesh build first\n");
      printDiagnostics(stale, io.stderr);
      return 1;
    }
    return await build.commands![name]!({ projectRoot: config.root, config, args: args.slice(name.split(" ").length), stdout: io.stdout, stderr: io.stderr });
  } catch (cause) {
    if (cause instanceof EmitError) diagnostics.push(cause.diagnostic);
    else diagnostics.push(diagnostic("mesh_cli_adapter_command_threw", "mesh.config.ts", `${args.slice(0, 2).join(" ")} failed: ${cause instanceof Error ? cause.message : String(cause)}`));
    printDiagnostics(diagnostics, io.stderr);
    return 1;
  }
}
