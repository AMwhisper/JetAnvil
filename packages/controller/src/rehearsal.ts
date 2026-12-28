import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { TaskDriver } from "./controller.ts";

/** Host-owned script, never resolved relative to the user's workspace. Each run
 * starts with a fresh private directory and is disposed even when canceled. */
export function localRehearsal(taskScript: string, yaml: string): TaskDriver {
  if (!isAbsolute(taskScript)) throw new Error("The bundled task script must be an absolute path.");
  return {
    async open(plan, signal) {
      if (plan.resolution && (!plan.resolution.ok || plan.resolution.source !== "simulated"))
        throw new Error("Local rehearsals require a simulated plan.");
      signal.throwIfAborted();
      const cwd = await mkdtemp(join(tmpdir(), "jetanvil-rehearsal-"));
      const close = () => rm(cwd, { recursive: true, force: true, maxRetries: 3 });
      try {
        await writeFile(join(cwd, "request.json"), JSON.stringify({ plan, yaml }), {
          mode: 0o600,
          flag: "wx",
          signal,
        });
        return {
          command: (step) => ({
            executable: process.execPath,
            args: [taskScript, step.id],
            cwd,
            // A desktop VS Code extension host ships its own Electron runtime.
            env: { ELECTRON_RUN_AS_NODE: "1" },
            timeoutMs: 30_000,
          }),
          close,
        };
      } catch (error) {
        await close();
        throw error;
      }
    },
  };
}
