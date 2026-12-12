import { defineConfig, type MeshConfig, type ResolvedConfig } from "../src/index.ts";
import type { DataAdapter } from "@meshfw/runtime";

const data: DataAdapter = { kind: "data-adapter", name: "sqlite", build: "@meshfw/data-sqlite/build", capabilities: { adapter: "sqlite", capabilities: [] }, options: { file: ":memory:" } };
const extensions = [{ name: "audit", future: true }] as const;
const config: MeshConfig = { domain: "src/domain", output: ".mesh", data, extensions };
defineConfig(config);
const resolved: ResolvedConfig = { root: "/project", domainRoot: "/project/src/domain", configFile: "/project/mesh.config.ts", entityFiles: [], output: "/project/.mesh", data, extensions };
void resolved;

// @ts-expect-error data is required
defineConfig({ domain: "src/domain", output: ".mesh" });
// @ts-expect-error data must be a descriptor
defineConfig({ ...config, data: null });
// @ts-expect-error extension elements require names
defineConfig({ ...config, extensions: [{}] });
// @ts-expect-error extensions must be an array, not a scalar string
defineConfig({ ...config, extensions: "opaque" });
// @ts-expect-error extensions must be an array, not null
defineConfig({ ...config, extensions: null });
// @ts-expect-error the resolved configuration retains the same array boundary
const invalidResolved: ResolvedConfig = { ...resolved, extensions: false };
void invalidResolved;

// The target is one of the editions Mesh compiles against, spelled as Mesh spells it.
defineConfig({ ...config, typescript: { target: "ES2024" } });
defineConfig({ ...config, typescript: {} });
// @ts-expect-error ES5 is no target Mesh compiles against
defineConfig({ ...config, typescript: { target: "ES5" } });
// @ts-expect-error typescript takes only target
defineConfig({ ...config, typescript: { lib: ["ES2025"] } });
