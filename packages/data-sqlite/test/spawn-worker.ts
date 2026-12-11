// Start a worker script of the multi-process group as a second OS process, and resolve once it prints READY: what the
// `multiProcess.spawn` member of a bus conformance fixture does. data-sqlite, data-postgres and bus-local share this file.
import type { MultiProcessWorker } from "@meshfw/runtime/testing";

export async function spawnWorker(script: string, file: string, scenario: string, args: readonly string[]): Promise<MultiProcessWorker> {
  const child = Bun.spawn([process.execPath, script, file, scenario, ...args], { stdout: "pipe", stderr: "inherit", env: { ...process.env } });
  let text = "";
  let ready!: () => void;
  let failed!: (error: Error) => void;
  const started = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject; });
  const reading = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      text += decoder.decode(chunk, { stream: true });
      if (text.includes("READY ")) ready();
    }
  })();
  const done = (async () => { await child.exited; await reading; return text; })();
  void done.then(() => failed(new Error(`the worker ${scenario} exited before READY:\n${text}`)));
  await started;
  return {
    pid: child.pid,
    // process.kill, not child.kill: Bun's subprocess.kill maps SIGSTOP and SIGCONT to Linux's numbers on macOS (1.4.2).
    kill: (signal) => { try { process.kill(child.pid, signal); } catch { /* exited already */ } },
    // State T in `ps`: kill(SIGSTOP) returns once the signal is queued, not once the process stopped. `ps` runs without
    // blocking this process: a `spawnSync` froze it for as long as `ps` took, and a freeze past the claim's lapse during
    // the group's pause lost this process's own claim (mesh-0n90; the same defect PR #270 fixed in Hyper's harness).
    stopped: async () => {
      const ps = Bun.spawn(["ps", "-o", "stat=", "-p", String(child.pid)], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      const text = await new Response(ps.stdout).text();
      await ps.exited;
      return text.trim().startsWith("T");
    },
    output: () => text,
    done,
  };
}
