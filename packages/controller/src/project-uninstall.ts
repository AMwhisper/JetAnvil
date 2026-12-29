import { digest, fields } from "./jobs.ts";
import { destination, projectIdentity, validProjectId, type ProjectTarget } from "./project.ts";

export const uninstallMethods = ["project.uninstallPreview", "project.uninstall"] as const;
export type ProjectUninstallMethod = (typeof uninstallMethods)[number];
export type ProjectUninstallRequest = {
  projectId: string;
  targets: Omit<ProjectTarget, "projectId">[];
};

export type ProjectUninstallItem = {
  environment: string;
  path: string;
  files: number;
  bytes: number;
} & (
  | { kind: "deployment"; releaseIds: string[]; stableIds: string[]; current: string | null }
  | { kind: "shared" | "link" | "python" | "logs" | "process" }
);

export type ProjectUninstallPlan = {
  projectId: string;
  digest: string;
  items: ProjectUninstallItem[];
  blockers: string[];
};

export type ProjectUninstallResult = { projectId: string; digest: string; removed: true };

export function uninstallRequest(input: ProjectUninstallRequest): ProjectUninstallRequest {
  const invalid = () => Error("Invalid project uninstall request. Refresh the project configuration.");
  if (!fields(input, ["projectId", "targets"])) throw invalid();
  const { projectId, targets } = input;
  if (!validProjectId(projectId) || !Array.isArray(targets) || targets.length > 256) throw invalid();
  const seen = new Set<string>();
  const result: ProjectUninstallRequest = { projectId, targets: [] };
  for (const target of targets) {
    if (!fields(target, ["environment", "directory"])) throw invalid();
    const { environment, directory } = destination({ ...target, projectId });
    const key = environment + "/" + directory;
    if (seen.has(key)) throw invalid();
    seen.add(key);
    result.targets.push({ environment, directory });
  }
  return result;
}

const itemKeys = ["kind", "environment", "path", "files", "bytes"];
const deploymentKeys = [...itemKeys, "releaseIds", "stableIds", "current"];
const roots = { python: "environments", logs: "services", process: "processes" };
const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const releaseIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.length <= 8192 && ids.every(digest) && new Set(ids).size === ids.length;
const reason = (message: unknown): message is string =>
  typeof message === "string" && !!message.trim() && message.length <= 512 && /^[ -~]+$/.test(message);
const invalidPlan = () => Error("Unexpected SSH Runner project uninstall preview.");

function uninstallItem(projectId: string, input: unknown): ProjectUninstallItem {
  if (!fields(input, deploymentKeys)) throw invalidPlan();
  const { kind, environment, path, files, bytes } = input;
  if (typeof environment !== "string" || typeof path !== "string" || !count(files) || !count(bytes))
    throw invalidPlan();
  projectIdentity({ projectId, environment });
  const base = { environment, path, files, bytes };
  if (kind === "deployment") {
    destination({ projectId, environment, directory: path });
    const { releaseIds: ids, stableIds, current } = input;
    if (!releaseIds(ids) || !releaseIds(stableIds)) throw invalidPlan();
    const all = new Set(ids);
    if ((current !== null && (!digest(current) || !all.has(current))) || stableIds.some((id) => !all.has(id)))
      throw invalidPlan();
    return { ...base, kind, releaseIds: [...ids], stableIds: [...stableIds], current };
  }
  if (!fields(input, itemKeys)) throw invalidPlan();
  if (kind === "shared") {
    if (!path.endsWith("/shared")) throw invalidPlan();
  } else if (kind === "link") {
    if (!/^JetAnvil\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(path)) throw invalidPlan();
  } else if (kind === "python" || kind === "logs" || kind === "process") {
    if (path !== ".jetanvil/" + roots[kind] + "/" + projectId + "/" + environment) throw invalidPlan();
  } else throw invalidPlan();
  return { ...base, kind };
}

export function uninstallPreview(request: ProjectUninstallRequest, value: unknown): ProjectUninstallPlan {
  if (!fields(value, ["projectId", "digest", "items", "blockers"])) throw invalidPlan();
  const { projectId, digest: fingerprint, items, blockers } = value;
  if (
    projectId !== request.projectId ||
    !digest(fingerprint) ||
    !Array.isArray(items) ||
    items.length > 2048 ||
    !Array.isArray(blockers) ||
    blockers.length > 2048 ||
    !blockers.every(reason)
  )
    throw invalidPlan();
  const inventory = new Map<string, ProjectUninstallItem>();
  const deployments = new Set<string>();
  const links = new Set<string>();
  const releases = new Set<string>();
  let files = 0,
    bytes = 0;
  for (const raw of items) {
    const item = uninstallItem(projectId, raw);
    if (inventory.has(item.path)) throw invalidPlan();
    inventory.set(item.path, item);
    if (item.kind === "link") links.add(item.environment);
    if (item.kind === "deployment") {
      deployments.add(item.environment);
      for (const id of item.releaseIds) {
        if (releases.has(id) || releases.size >= 8192) throw invalidPlan();
        releases.add(id);
      }
    }
    files += item.files;
    bytes += item.bytes;
  }
  if (!count(files) || !count(bytes)) throw invalidPlan();
  for (const { kind, environment, path } of inventory.values()) {
    if (kind === "shared") {
      const owner = inventory.get(path.slice(0, -"/shared".length));
      if (owner?.kind !== "deployment" || owner.environment !== environment) throw invalidPlan();
    }
    if (kind === "link" && !deployments.has(environment)) throw invalidPlan();
    // Direct deployments can only be discovered via a configured directory or a
    // verified project link. Managed paths already passed destination() above.
    if (
      kind === "deployment" &&
      !path.startsWith(".jetanvil/") &&
      !links.has(environment) &&
      !request.targets.some((target) => target.environment === environment && target.directory === path)
    )
      throw invalidPlan();
  }
  return { projectId, digest: fingerprint, items: [...inventory.values()], blockers: [...blockers] };
}

export function uninstallResult(projectId: string, expected: string, value: unknown): ProjectUninstallResult {
  if (
    !fields(value, ["projectId", "digest", "removed"]) ||
    value.projectId !== projectId ||
    value.digest !== expected ||
    value.removed !== true
  )
    throw Error("Unexpected SSH Runner project uninstall result.");
  return { projectId, digest: expected, removed: true };
}
