import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { offsetOf, originAt, type GeneratedFile } from "@meshfw/compiler";
import type { Diagnostic } from "@meshfw/model";
import type { CliCode } from "./diagnostics.ts";

/**
 * `mesh check`: `tsc` over the project, its errors as Mesh diagnostics (bead mesh-k34s; design
 * `notes/architecture/tsc-error-mapping-design.md` in the space). An error at a position of a generated file that came
 * from an authored function (`GeneratedFile.origins`) is reported at the `.mesh.mx` position instead; every other error
 * is reported where `tsc` put it.
 */

/** The `tsc` entry of the `typescript` the project installs, else the one beside this package; undefined when neither. */
export function findTsc(root: string): string | undefined {
  for (const from of [join(root, "package.json"), import.meta.path]) {
    try {
      return join(dirname(Bun.resolveSync("typescript/package.json", dirname(from))), "bin/tsc");
    } catch { /* not resolvable from here */ }
  }
  return undefined;
}

const CODE: CliCode = "mesh_cli_typecheck";
const typecheck = (position: Diagnostic["position"], message: string): Diagnostic =>
  ({ severity: "error", code: CODE, message, position, hint: null });

/** A `tsc --pretty false` line: `path(line,column): error TS2322: message`. */
const LINE = /^(.+?)\((\d+),(\d+)\): (error|warning|message) (TS\d+): (.*)$/;

/**
 * The diagnostics of `tsc`'s plain output, `generated` the files the build made (project-relative paths). A message's
 * continuation lines (indented) join its first with a space. A line that names no position (`error TS5083: ...`) is
 * reported at `tsconfig.json`.
 */
export function tscDiagnostics(output: string, generated: readonly GeneratedFile[]): Diagnostic[] {
  const files = new Map(generated.map((file) => [file.path, file]));
  const found: { file: string; line: number; column: number; code: string; message: string }[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    const match = LINE.exec(line);
    if (match) {
      found.push({ file: match[1]!.replace(/\\/g, "/"), line: Number(match[2]), column: Number(match[3]), code: match[5]!, message: match[6]! });
      continue;
    }
    const last = found[found.length - 1];
    if (/^\s/.test(line) && last) last.message += ` ${line.trim()}`;
    else {
      const general = /^(?:error|warning|message) (TS\d+): (.*)$/.exec(line);
      found.push({ file: "tsconfig.json", line: 1, column: 1, code: general?.[1] ?? "", message: general?.[2] ?? line });
    }
  }
  return found.map(({ file, line, column, code, message }) => {
    const text = code ? `${code}: ${message}` : message;
    const generatedFile = files.get(file);
    const origin = generatedFile?.origins ? originAt(generatedFile.origins, offsetOf(generatedFile.contents, line, column)) : undefined;
    if (origin) return typecheck(origin, `${text} (in ${file}:${line}:${column})`);
    return typecheck({ file, line, column: column - 1, offset: 0 }, text);
  });
}

/** Runs `tsc --noEmit -p tsconfig.json --pretty false` in `root` and returns its diagnostics. */
export async function runTsc(root: string, generated: readonly GeneratedFile[]): Promise<Diagnostic[]> {
  if (!existsSync(join(root, "tsconfig.json")))
    return [{ ...typecheck({ file: "tsconfig.json", line: 1, column: 0, offset: 0 }, "the project has no tsconfig.json for tsc to check"), hint: "run mesh build, which writes one" }];
  const tsc = findTsc(root);
  if (tsc === undefined)
    return [{ ...typecheck({ file: "package.json", line: 1, column: 0, offset: 0 }, "TypeScript is not installed, so tsc cannot run"), hint: "bun add -d typescript" }];
  const child = Bun.spawn([process.execPath, tsc, "--noEmit", "-p", "tsconfig.json", "--pretty", "false"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const diagnostics = tscDiagnostics(`${stdout}\n${stderr}`, generated);
  if (code !== 0 && diagnostics.length === 0)
    diagnostics.push(typecheck({ file: "tsconfig.json", line: 1, column: 0, offset: 0 }, `tsc exited with code ${code} and reported nothing`));
  return diagnostics;
}
