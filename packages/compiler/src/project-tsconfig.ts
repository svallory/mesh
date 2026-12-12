import { writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { ResolvedConfig } from "./config.ts";
import { DEFAULT_TARGET } from "./project-lib.ts";
import { errorCode } from "./paths.ts";

/**
 * The `tsconfig.json` `mesh build` writes at the project root when the project has none (rulings D78, D80; bead
 * mesh-yh69): `target` and `lib` are the project's `typescript.target`, so `tsc` loads exactly the globals the build let an
 * authored body read; Bun's types (`"types": ["bun"]`, from `@types/bun`), since a Mesh project runs on Bun; strict mode;
 * and the module settings the generated code is written for (`.ts` extensions in its imports, `import type`). `#mesh` needs
 * no `paths`: the project's `package.json` maps it under `imports`, which `"moduleResolution": "bundler"` reads.
 *
 * `include` names the output folder on its own: a `**` pattern does not enter a folder whose name starts with a dot
 * (`.mesh`).
 */
export function projectTsconfig(config: Pick<ResolvedConfig, "root" | "output" | "target">): string {
  const target = config.target ?? DEFAULT_TARGET;
  const output = relative(config.root, config.output).replace(/\\/g, "/");
  const tsconfig = {
    compilerOptions: {
      target,
      lib: [target],
      module: "ESNext",
      moduleResolution: "bundler",
      types: ["bun"],
      strict: true,
      noUncheckedIndexedAccess: true,
      noImplicitOverride: true,
      verbatimModuleSyntax: true,
      allowImportingTsExtensions: true,
      isolatedModules: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ["**/*.ts", `${output}/**/*.ts`],
  };
  return `${JSON.stringify(tsconfig, null, 2)}\n`;
}

/**
 * Writes `projectTsconfig(config)` to `<root>/tsconfig.json` when no file is there, and says whether it did. It never
 * replaces one: the file is created exclusively (`wx`), so an existing file, a folder or a link of that name, even a
 * dangling one, is left as it is. Any other failure is thrown.
 */
export async function writeProjectTsconfig(config: Pick<ResolvedConfig, "root" | "output" | "target">): Promise<boolean> {
  try {
    await writeFile(join(config.root, "tsconfig.json"), projectTsconfig(config), { flag: "wx" });
    return true;
  } catch (cause) {
    if (errorCode(cause) === "EEXIST") return false;
    throw cause;
  }
}
