import {
  buildProject,
  type SSHConnection,
  type BuiltProject,
  type ProjectSource,
} from "@jetanvil/controller";
import { projectBuildPlan, type ProjectBuildPlan, type ExpandedEnvironment } from "@jetanvil/core";
import { isDeepStrictEqual } from "node:util";
import { inspectRosWorkspace } from "@jetanvil/discovery";
import type { ProjectBuildView, RosView } from "./protocol.ts";

type Settings = ExpandedEnvironment["settings"];
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A successful build belongs to the saved configuration of exactly one member and environment.
 * Keep its private files across SSH reconnects. Never cache a deployment approval here. */
export class WorkspaceBuilds {
  private readonly members = new Map<string, ProjectBuild>();

  select(root: string, key: string, yaml: string, settings: Settings, ros?: RosView) {
    const id = JSON.stringify([root, key]);
    const current = this.members.get(id);
    if (
      current?.yaml === yaml &&
      (settings.build?.system !== "colcon" ||
        (current.plan && !ros?.issue && isDeepStrictEqual(current.workspace, ros?.workspace)))
    )
      return current;
    if (current) {
      this.members.delete(id);
      void current.dispose();
    }
    if (!settings.build?.system || settings.build.system === "none") return;
    const build = new ProjectBuild(root, yaml, settings, ros);
    this.members.set(id, build);
    return build;
  }

  async disconnect() {
    await Promise.all(
      [...this.members.values()].filter((b) => b.plan?.location === "target").map((b) => b.resetTarget()),
    );
  }

  async clear() {
    const entries = [...this.members.values()];
    this.members.clear();
    await Promise.allSettled(entries.map((entry) => entry.dispose()));
  }
}

export class ProjectBuild {
  readonly view: ProjectBuildView;
  readonly plan?: ProjectBuildPlan;
  private result?: BuiltProject;
  private builtOn?: SSHConnection;
  readonly workspace?: RosView["workspace"];

  constructor(
    private readonly root: string,
    readonly yaml: string,
    settings: Settings,
    ros?: RosView,
  ) {
    const build = settings.build!;
    this.view = {
      system: build.system!,
      host: build.location === "target" ? "SSH · Linux/arm64" : process.platform + "/" + process.arch,
      location: build.location ?? "local",
      source: build.source ?? ".",
      directory: build.directory ?? "artifacts",
      commands: [],
      log: [],
      status: "ready",
    };
    try {
      if (build.system === "colcon") {
        if (!ros?.workspace) throw Error(ros?.issue ?? "Inspect the ROS 2 workspace before building.");
        this.workspace = ros.workspace;
        this.view.source = this.workspace.source;
      }
      this.plan = projectBuildPlan(settings, this.workspace);
      this.view.commands = this.plan!.commands.map(({ argv }) => [...argv]);
      this.view.outputs = [...this.plan!.outputs];
    } catch (error) {
      this.view.status = "failed";
      this.view.error = message(error);
    }
  }

  /** Published programs of the last build whose first line names Python. */
  get scripts(): readonly string[] {
    return this.result?.scripts ?? [];
  }

  async resetTarget() {
    this.view.status = "ready";
    this.view.log = [];
    delete this.view.error;
    await this.dispose();
  }

  async dispose() {
    this.builtOn = undefined;
    const result = this.result;
    this.result = undefined;
    delete this.view.fingerprint;
    delete this.view.artifacts;
    await result?.dispose();
  }

  async fail(reason: string) {
    this.view.status = "failed";
    this.view.error = reason;
    await this.dispose();
  }

  async run(
    sources: ProjectSource[],
    signal: AbortSignal,
    onLog: (line: string) => void,
    target?: SSHConnection,
  ) {
    if (!this.plan) throw Error(this.view.error);
    this.view.status = "building";
    this.view.log = [];
    delete this.view.error;
    await this.dispose();
    try {
      if (this.workspace) {
        const latest = await inspectRosWorkspace(this.root, sources, this.workspace.source);
        if (!isDeepStrictEqual(latest, this.workspace))
          throw Error("The ROS 2 package graph changed. Refresh the project and review the build order.");
      }
      const result = await buildProject(
        this.root,
        sources,
        this.plan,
        signal,
        (line) => {
          this.view.log.push(line.slice(0, 2048));
          if (this.view.log.length > 100) this.view.log.shift();
          onLog(line);
        },
        target,
      );
      this.builtOn = this.plan.location === "target" ? target : undefined;
      this.result = result;
      signal.throwIfAborted();
      this.view.status = "built";
      this.view.artifacts = structuredClone(result.artifacts);
      this.view.fingerprint = result.fingerprint;
    } catch (error) {
      await this.fail(signal.aborted ? "Project build canceled." : message(error));
      throw error;
    }
  }

  async verified(
    sources: ProjectSource[],
    signal: AbortSignal,
    architecture?: string,
    client?: SSHConnection,
  ) {
    if (this.builtOn && (client !== this.builtOn || !client.connected))
      throw Error("The SSH build device changed. Build the project again.");
    const result = this.result;
    if (!result || this.view.status !== "built")
      throw Error("Build the project successfully before previewing or deploying files.");
    try {
      await result.verify(sources, signal);
    } catch (error) {
      if (!signal.aborted) await this.fail(message(error));
      throw error;
    }
    if (architecture === "amd64" || architecture === "arm64") {
      const mismatch = result.architectures.find((a) => a !== architecture);
      if (mismatch)
        throw Error(
          "The build includes " +
            mismatch +
            " ELF files, but this SSH host is " +
            architecture +
            ". Select a matching toolchain and rebuild.",
        );
    }
    return result;
  }
}
