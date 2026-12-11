// Type-checks every TypeScript sample on the Docs pages against samples/mesh-api.d.ts,
// the declarations of the API those pages describe.
//
// Mesh has no installable runtime yet, so this is not a claim that any sample ran. It
// is a claim that every sample is complete: it declares what it uses, its calls match
// the documented signatures, and it would compile. A sample that references an
// identifier it never declares, or passes a field the entity does not accept, fails
// here instead of in a reader's editor.
import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, dirname } from "node:path";
import { promisify } from "node:util";

const docs = new URL("../docs/docs/", import.meta.url).pathname;
const app = new URL("../", import.meta.url).pathname;
const root = new URL("../../../", import.meta.url).pathname;
const tsc = join(root, "node_modules/.bin/tsc");

// The context a project's own `src/context.ts` would declare: `actor` is the one
// key Mesh reads, and a project adds whatever else its calls need. Keys that the
// pages pass optionally (a tenant, a locale) are declared optional here, so a
// sample that passes them and one that does not both compile, exactly as they do
// in a real project.
const actorModule = `import "@meshfw/runtime";

declare module "@meshfw/runtime" {
  interface ActionContext {
    actor: { id: string; role?: string };
    tenantId?: string;
    locale?: string;
  }
}

export const alice = { id: "00000000-0000-4000-8000-000000000001" };
export const bob = { id: "00000000-0000-4000-8000-000000000002" };
`;

/** The events module a config sample's `events.load` names: one listen handler, typed as a project's would be. */
const eventsModule = `import { Mesh } from "meshfw";
import { InvoicePaid } from "#mesh/domain/billing";

export const handlers = {
  listen: {
    log: Mesh.handler({ events: [InvoicePaid], run: async (event) => { console.log(event.position); } }),
  },
};
`;

/** The `mesh.config.ts` a sample in `src/` imports to bind with the project's own configuration. */
const configModule = `import { localBus } from "@meshfw/bus-local";
import { sqlite } from "@meshfw/data-sqlite";
import { defineConfig } from "@meshfw/runtime";

export default defineConfig({
  domain: "src/domain",
  output: ".mesh",
  data: sqlite({ file: "app.db" }),
  events: { bus: localBus(), keep: "until-delivered" },
});
`;

const tsconfig = {
  compilerOptions: {
    strict: true,
    target: "esnext",
    module: "esnext",
    moduleResolution: "bundler",
    noEmit: true,
    // A config sample loads its events module as `import("./src/events.ts")`, as a Bun project writes it.
    allowImportingTsExtensions: true,
    noUncheckedIndexedAccess: true,
    noUnusedLocals: true,
    skipLibCheck: true,
    types: ["bun"],
    typeRoots: ["../../../../node_modules/@types"],
    paths: {
      "#mesh": ["../../samples/mesh-api.d.ts"],
      "#mesh/domain": ["../../samples/mesh-api.d.ts"],
      "#mesh/domain/*": ["../../samples/mesh-api.d.ts"],
      "#mesh/surfaces/*": ["../../samples/mesh-api.d.ts"],
      "@meshfw/runtime": ["../../samples/mesh-api.d.ts"],
      "@meshfw/data-sqlite": ["../../samples/mesh-api.d.ts"],
      "@meshfw/data-postgres": ["../../samples/mesh-api.d.ts"],
      "@meshfw/bus-local": ["../../samples/mesh-api.d.ts"],
      "@meshfw/event-sourcing": ["../../samples/mesh-api.d.ts"],
      "@meshfw/redis-outlet": ["../../samples/mesh-api.d.ts"],
      "@meshfw/jsonrpc": ["../../samples/mesh-api.d.ts"],
      "meshfw": ["../../samples/mesh-api.d.ts"],
      // Every Mesh project depends on zod (its generated validators import it), so a sample may use it for its own
      // schemas. The docs app does not install it; the compiler's own dependency, the same version, supplies the types.
      "zod": ["../../../../packages/compiler/node_modules/zod"],
    },
  },
  files: [] as string[],
};

interface Sample {
  page: string;
  line: number;
  title: string;
  code: string;
}

/** Every ```ts block on the Docs pages, with the file title the page gave it. */
function samples(): Sample[] {
  const found: Sample[] = [];
  for (const name of readdirSync(docs).filter((name) => name.endsWith(".md")).sort()) {
    const file = join(docs, name);
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const opening = /^ {0,3}(`{3,})(.*)$/.exec(lines[i]!);
      if (!opening || !opening[2]!.trimStart().startsWith("ts")) continue;
      const block: string[] = [];
      while (++i < lines.length && !/^ {0,3}`{3,}\s*$/.test(lines[i]!)) block.push(lines[i]!);
      const title = opening[2]!.trim().replace(/^ts\s*/, "").replaceAll('"', "").trim();
      found.push({
        page: name,
        line: i - block.length,
        title: title || "(untitled)",
        code: block.join("\n") + "\n",
      });
    }
  }
  return found;
}

test("every TypeScript sample on the Docs pages type-checks against the proposed API", async () => {
  const found = samples();
  expect(found.length).toBeGreaterThan(15);
  const dir = mkdtempSync(join(app, ".scratch-samples-"));
  const failures: string[] = [];
  // One tsc per sample (each is its own project: a sample may bring its own `declare module` context), run several at a time.
  const checks: { sample: Sample; caseDir: string }[] = [];
  let excerpts = 0;
  try {
    for (const [index, sample] of found.entries()) {
      // Excerpts are fragments or framework integrations, not standalone samples.
      // Count them rather than claiming they compiled against Mesh's declarations.
      if (sample.title.endsWith("(excerpt)")) {
        excerpts++;
        continue;
      }
      const caseDir = join(dir, String(index));
      mkdirSync(caseDir);
      const samplePath = /^[a-z0-9._-]+\/[a-z0-9._-]+\.ts$/.test(sample.title) ? sample.title : "sample.ts";
      const files = [samplePath];
      mkdirSync(dirname(join(caseDir, samplePath)), { recursive: true });
      writeFileSync(join(caseDir, samplePath), sample.code);
      // A sample that imports a context module gets the one a project would have,
      // written beside it at `src/context.ts`. A sample that is itself
      // `src/context.ts` declares the type, so it brings its own.
      if (/from "\.{1,2}(\/src)?\/context"/.test(sample.code) && samplePath !== "src/context.ts") {
        mkdirSync(join(caseDir, "src"), { recursive: true });
        writeFileSync(join(caseDir, "src/context.ts"), actorModule);
        files.push("src/context.ts");
      }
      // A config sample that loads the events module gets a small one beside it at `src/events.ts`, as it gets a
      // context module; the page's own `src/events.ts` samples are checked on their own.
      if (/import\("\.\/src\/events\.ts"\)/.test(sample.code) && samplePath !== "src/events.ts") {
        mkdirSync(join(caseDir, "src"), { recursive: true });
        writeFileSync(join(caseDir, "src/events.ts"), eventsModule);
        files.push("src/events.ts");
      }
      // A sample in `src/` that binds with the project's own config gets one at the project root, as it gets a context
      // module; the page's own `mesh.config.ts` samples are checked on their own.
      if (/from "\.\.\/mesh\.config\.ts"/.test(sample.code)) {
        writeFileSync(join(caseDir, "mesh.config.ts"), configModule);
        files.push("mesh.config.ts");
      }
      writeFileSync(join(caseDir, "tsconfig.json"), JSON.stringify({ ...tsconfig, files: [...files, "../../samples/mesh-api.d.ts"] }));
      checks.push({ sample, caseDir });
    }
    const run = promisify(execFile);
    const outputs = new Array<string>(checks.length).fill("");
    let next = 0;
    const worker = async () => {
      for (let at = next++; at < checks.length; at = next++) {
        try {
          await run(tsc, ["-p", checks[at]!.caseDir], { encoding: "utf8" });
        } catch (error) {
          outputs[at] = `${(error as { stdout?: string }).stdout ?? ""}${(error as { stderr?: string }).stderr ?? ""}`.trim() || String(error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(availableParallelism(), checks.length) }, worker));
    checks.forEach(({ sample }, at) => { if (outputs[at]) failures.push(`${sample.page}:${sample.line} (${sample.title})\n${outputs[at]}`); });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`Docs TypeScript samples: ${found.length - failures.length - excerpts}/${found.length} compile (${excerpts} excerpts skipped)`);
  expect(failures).toEqual([]);
}, 300_000);