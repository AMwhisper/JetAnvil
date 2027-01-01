/** Turn the full scanner result into a publication tree, independently of the UI's display limit. */
import { realpath } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { checkDeploymentDirectory, type ProjectDocument } from "@jetanvil/core";
import type { EnvironmentPatchV2 } from "@jetanvil/contracts";
import { previewFiles, type FilePreview } from "./files.ts";
export { binaryMachine } from "./native.ts";

export function destination(project: ProjectDocument, environment: string, override?: string) {
  const entry = project.environments.get(environment);
  if (!entry || !project.id || project.version !== 2) throw Error("Select a Project v2 environment.");
  const settings = entry.settings;
  const deployment = settings.deployment;
  if (
    deployment?.mode === "container" ||
    settings.target?.mode === "container" ||
    settings.isolation?.strategy === "container"
  )
    throw Error("Container deployments are unavailable. Choose a native environment.");
  if (deployment?.retention !== undefined)
    throw Error(
      "Automatic release cleanup is unavailable. Remove deployment.retention to keep all releases.",
    );
  const direct = override !== undefined || deployment?.mode === "direct";
  const directory = override ?? deployment?.directory;
  if (direct && !directory) throw Error("Choose a dedicated direct deployment directory.");
  if (directory !== undefined) checkDeploymentDirectory(directory);
  const base = ".jetanvil/projects/" + project.id + "/" + environment;
  const location = direct ? directory! : base + (directory ? "/" + directory : "");
  checkDeploymentDirectory(location, { projectId: project.id, environment });
  return {
    projectId: project.id,
    environment,
    directory: location,
    mode: direct ? ("direct" as const) : ("managed" as const),
  };
}

/** Group filters narrow the scan. Re-including an ignored or protected path is never allowed. */
export function deploymentFiles(files: FilePreview, settings: EnvironmentPatchV2) {
  const { groups, layout } = settings.deployment ?? {};
  const selected = files.selected.filter((file) => !groups || file.groups.some((g) => groups.includes(g)));
  if (files.issues.length) throw Error(files.issues.map((i) => i.path + " · " + i.message).join("\n"));
  if (!selected.length) throw Error("No files selected for deployment. Check file groups and exclusions.");
  if (selected.length > 2000) throw Error("Select at most 2,000 deployment files.");
  const mapped = selected.map(({ path }) => ({
    source: path,
    path: layout === "flat" ? basename(path) : path,
  }));
  const used = new Set<string>();
  for (const { path } of mapped) {
    if (used.has(path)) throw Error("Duplicate deployment path: " + path + ". Use the preserve layout.");
    used.add(path);
  }
  return mapped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export async function projectInputs(root: string, settings: EnvironmentPatchV2) {
  const files = await previewFiles(root, settings.files);
  const sources = deploymentFiles(files, settings);
  if (settings.files?.followSymlinks) {
    // Materialize an opted-in, already selected regular file. Never send or recreate a link.
    const eligible = new Set(sources.map((item) => item.source));
    const base = await realpath(root);
    for (const item of sources) {
      const path = relative(base, await realpath(join(base, item.source)));
      if (!eligible.has(path))
        throw Error("Symbolic link target changed or is outside the deployment groups: " + item.source);
      item.source = path;
    }
  }
  return sources;
}
