/** Offline workstation CLI. Only --create-lock writes a file and never replaces a previous result. */
import { parseArgs } from "node:util";
import { realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectFolder, readManifest } from "@jetanvil/discovery/import";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import { inspectRosWorkspace, previewFiles } from "@jetanvil/discovery";
import { projectInputs } from "@jetanvil/discovery/deployment";
import {
  analyzeDependencies,
  planAptEnvironment,
  checkJetPack,
  parseObservation,
  checkLock,
  generateLock,
  isolationPlan,
  parseDevice,
  parseLocalSettings,
  parseLock,
  parseProjectDocument,
  Resolver,
  type ExpandedEnvironment,
  type ProjectDocument,
} from "@jetanvil/core";
import { empty } from "../yolov8-tensorrt/project.ts";
import { readRegistry, readFacts } from "../yolov8-tensorrt/workspace.ts";

function summary(project: ProjectDocument, entry: ExpandedEnvironment) {
  return {
    project: project.name,
    projectId: project.id,
    version: project.version,
    environment: entry.name,
    lineage: entry.lineage,
    adapters: project.source.version === 2 ? Object.keys(project.source.adapters ?? {}) : [],
    pending: entry.pending,
    isolation: isolationPlan(entry.settings),
  };
}

async function inspectFiles(root: string, { settings }: ExpandedEnvironment) {
  const files = await previewFiles(root, settings.files);
  const provider = settings.runtime?.ros2?.provider;
  const result = { files, ...(provider && { rosProvider: provider }) };
  if (settings.build?.system !== "colcon") return result;
  try {
    const inputs = await projectInputs(root, settings);
    const rosWorkspace = await inspectRosWorkspace(root, inputs, settings.build.source ?? "src");
    return { ...result, rosWorkspace };
  } catch (error) {
    process.exitCode = 1;
    return { ...result, rosIssue: error instanceof Error ? error.message : String(error) };
  }
}

async function inspect() {
  const { values: v } = parseArgs({
    options: {
      discover: { type: "string" },
      project: { type: "string" },
      workspace: { type: "string" },
      env: { type: "string" },
      profile: { type: "string" },
      local: { type: "string" },
      device: { type: "string" },
      observation: { type: "string" },
      "allow-root": { type: "string", multiple: true },
      "create-lock": { type: "boolean" },
      "check-lock": { type: "boolean" },
    },
  });
  const locking = v["create-lock"] || v["check-lock"];
  if (
    [v.project, v.discover, v.workspace].filter((x) => x !== undefined).length > 1 ||
    (!v.project && (locking || v.env || v.device)) ||
    (v.observation !== undefined && (v.discover !== undefined || v.device !== undefined || locking)) ||
    ((v.project || v.discover) && (v.profile || v.local || v["allow-root"])) ||
    (locking && v.env) ||
    (v["create-lock"] && v["check-lock"])
  )
    throw Error(
      "Choose --discover DIR, --project FILE [--env NAME | --check-lock | --create-lock] or --workspace FILE [--profile NAME]. Use --observation FILE only for read-only project or workspace checks.",
    );
  if (v.discover !== undefined) {
    const { mode, yaml, report } = await inspectFolder(v.discover);
    return { mode, draft: yaml, report };
  }
  // An exported Runner observation is for offline comparison only. It cannot authorize an SSH operation.
  const raw =
    v.observation === undefined ? undefined : JSON.parse(await readManifest(v.observation, 16 * 1024 * 1024));
  const observation =
    raw === undefined
      ? undefined
      : parseObservation(raw, raw?.deviceId === "orin-sample" ? "orin-sample" : "local");
  if (v.project !== undefined) {
    const path = resolve(v.project);
    const project = parseProjectDocument(await readManifest(path));
    const entries = [...project.environments.values()].filter((e) => v.env === undefined || e.name === v.env);
    if (!entries.length) throw Error("Unknown environment " + v.env);
    const registry = readRegistry(),
      resolver = new Resolver(registry, readFacts());
    const device = v.device ? parseDevice(JSON.parse(await readManifest(v.device, 16 * 1024 * 1024))) : empty;
    const lockFile = join(dirname(path), "jetanvil.lock");
    const plans = entries.map((e) =>
      e.resolverInput ? resolver.resolve(e.resolverInput.environment, device) : undefined,
    );
    if (locking) {
      const expected = generateLock(
        registry,
        project,
        plans.map((p, i) => {
          if (!p?.ok)
            throw Error(
              "Cannot lock " +
                entries[i]!.name +
                ": " +
                (p ? p.diagnostics.map((d) => d.message).join(", ") : entries[i]!.pending.join(", ")),
            );
          return p;
        }),
      );
      // parseLock bounds the exact UTF-8 payload, including indentation and the final newline.
      // Do all validation before exclusively creating a file the reader must be able to reopen.
      const payload = v["create-lock"]
        ? JSON.stringify(expected, null, 2) + "\n"
        : await readManifest(lockFile, 8 * 1024 * 1024);
      const stored = parseLock(payload);
      for (const entry of entries) checkLock(stored, project, entry.name, expected);
      if (v["create-lock"]) await writeFile(lockFile, payload, { flag: "wx" });
      return {
        action: v["create-lock"] ? "created" : "verified",
        source: device.source,
        partitions: entries.map((e) => e.name),
        packages: Object.keys(expected.packages).length,
        digest: stored.integrity.digest,
      };
    }
    const environments = [];
    for (const [i, entry] of entries.entries()) {
      const plan = plans[i];
      const requests = [
        { projectId: project.id ?? project.name, environment: entry.name, settings: entry.settings },
      ];
      const assessment = analyzeDependencies(requests);
      const apt = planAptEnvironment(requests);
      if (apt.blocked) process.exitCode = 1;
      const jetpack = checkJetPack([{ alias: project.name, environment: entry }], observation);
      if (jetpack.status === "incompatible" || jetpack.status === "unverified") process.exitCode = 1;
      environments.push({
        ...summary(project, entry),
        dependencies: assessment,
        ...(apt.declarations.length && { apt }),
        ...(jetpack.status !== "not-applicable" && { jetpack }),
        origins: entry.origins,
        registry: plan?.ok
          ? { install: plan.install.length, reuse: plan.reuse.length, warnings: plan.warnings }
          : plan?.diagnostics,
        ...(await inspectFiles(dirname(path), entry)),
      });
    }
    return { source: device.source, defaultEnvironment: project.defaultEnvironment, environments };
  }
  const path = v.workspace
    ? resolve(v.workspace)
    : fileURLToPath(new URL("jetanvil.workspace.yaml", import.meta.url));
  const allowed = await Promise.all((v["allow-root"] ?? []).map((p) => realpath(p)));
  const { config, plan, roots, dependencies } = await inspectWorkspace(path, {
    profile: v.profile,
    confirmExternal: async (root) => allowed.includes(root),
    local: v.local ? parseLocalSettings(await readManifest(v.local)) : undefined,
  });
  if (!plan.ok || dependencies.some((d) => d.status === "Blocked" || d.status === "Conflict"))
    process.exitCode = 1;
  const members = [];
  const issues = [...plan.issues];
  const jetpack = checkJetPack(plan.members, observation, plan.target);
  if (jetpack.status === "incompatible" || jetpack.status === "unverified") {
    process.exitCode = 1;
    issues.push({
      path: "/projects",
      code: "jetpack",
      message: "JetPack compatibility " + jetpack.status + ". Review jetpack.checks and jetpack.diagnostics.",
    });
  }
  const apt = planAptEnvironment(
    plan.members.map(({ project, environment }) => ({
      projectId: project.id!,
      environment: environment.name,
      settings: environment.settings,
    })),
  );
  if (apt.blocked) {
    process.exitCode = 1;
    issues.push({ path: "/projects", code: "apt", message: apt.blocked });
  }
  for (const { alias, project, environment } of plan.members) {
    const inspection = await inspectFiles(roots.get(alias)!, environment);
    if ("rosIssue" in inspection)
      issues.push({ path: "/projects/" + alias, code: "ros-workspace", message: inspection.rosIssue });
    members.push({
      alias,
      ...summary(project, environment),
      ...inspection,
    });
  }
  return {
    workspace: config.workspace.name,
    ...plan,
    ok: issues.length === 0,
    issues,
    members,
    dependencies,
    ...(apt.declarations.length && { apt }),
    ...(jetpack.status !== "not-applicable" && { jetpack }),
  };
}

try {
  console.log(JSON.stringify(await inspect(), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
