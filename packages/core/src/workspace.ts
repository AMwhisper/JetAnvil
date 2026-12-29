/** Pure workspace analysis. Only the host may authorize and read a project directory. */
import {
  type DeviceSlot,
  type InterfaceSpec,
  type LocalSettingsV1,
  type WorkspaceProfile,
  type WorkspaceServiceHealth,
  type WorkspaceV1,
  validateLocalSettingsStructure,
  validateWorkspaceStructure,
} from "@jetanvil/contracts";
import { freeze } from "./immutable.ts";
import { isolationPlan } from "./isolation.ts";
import { canonicalL4T } from "./jetpack-version.ts";
import type { ExpandedEnvironment, ProjectDocument } from "./project-document.ts";
import { ProjectConfigError, type ProjectIssue, readYaml } from "./yaml.ts";

export interface WorkspaceSelection {
  name?: string;
  device?: string;
  /** Undefined selects that project's default only when the workspace has no profiles. */
  members: Record<string, string | undefined>;
  services?: WorkspaceServicePlan[];
}
export interface ServiceHealthCheck extends WorkspaceServiceHealth {
  intervalSeconds: number;
  timeoutSeconds: number;
  retries: number;
}
export interface WorkspaceServicePlan {
  alias: string;
  dependsOn: string[];
  health: ServiceHealthCheck;
}
export interface WorkspaceBindingResult {
  consumer: string;
  provider?: string;
  status: "resolved" | "candidate" | "ambiguous" | "missing" | "incompatible" | "disabled";
  candidates: string[];
}
export interface WorkspaceResolution {
  /** Static membership and interface checks only. This does not establish deployability. */
  ok: boolean;
  profile?: string;
  device?: string;
  deviceId?: string;
  target?: DeviceSlot["target"];
  members: { alias: string; project: ProjectDocument; environment: ExpandedEnvironment }[];
  /** Selected services in startup order. Omitted for profiles without orchestration. */
  services?: WorkspaceServicePlan[];
  bindings: WorkspaceBindingResult[];
  issues: ProjectIssue[];
}

const owner = (endpoint: string) => endpoint.slice(0, endpoint.indexOf("."));

/** Explicit services only. Interface bindings never imply startup dependencies. */
function planServices(
  name: string,
  { services, members }: WorkspaceProfile,
  locate?: ReturnType<typeof readYaml>["locate"],
) {
  if (!services) return;
  const root = "/profiles/" + name + "/services";
  const fail = (path: string, code: string, message: string): never => {
    throw new ProjectConfigError([{ path, code, message, ...locate?.(path) }]);
  };
  const aliases = Object.keys(services).sort();
  const pending = new Map<string, WorkspaceServicePlan>();
  for (const alias of aliases) {
    const path = root + "/" + alias;
    if (!Object.hasOwn(members, alias))
      fail(
        path,
        "unknown-service-member",
        "Select " + alias + " in this profile before declaring its service",
      );
    const { dependsOn = [], health } = services[alias]!;
    for (const [index, dependency] of dependsOn.entries()) {
      const edge = path + "/dependsOn/" + index;
      if (dependency === alias) fail(edge, "self-dependency", "A service cannot depend on itself");
      if (!Object.hasOwn(services, dependency))
        fail(edge, "unknown-service", "Declare " + dependency + " as a service in this profile");
    }
    pending.set(alias, {
      alias,
      dependsOn: dependsOn.toSorted(),
      health: {
        type: "process",
        intervalSeconds: 2,
        timeoutSeconds: 20,
        retries: 3,
        ...(health?.type === "http" && { path: "/health", jsonField: "status", expected: "ok" }),
        ...(health?.type === "heartbeat" && { maxAgeSeconds: 10 }),
        ...health,
      },
    });
  }
  // Always choose the first ready alias, independently of YAML key order.
  const ordered: WorkspaceServicePlan[] = [];
  while (pending.size) {
    const next = aliases.find((alias) => pending.get(alias)?.dependsOn.every((dep) => !pending.has(dep)));
    if (next === undefined)
      return fail(root, "service-cycle", "Service dependency cycle blocks " + [...pending.keys()].join(", "));
    ordered.push(pending.get(next)!);
    pending.delete(next);
  }
  freeze(ordered);
  return ordered;
}

export function parseLocalSettings(text: string): LocalSettingsV1 {
  // Retain the same duplicate-key checks, size limits and error positions as project files.
  const { locate } = readYaml(text);
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new ProjectConfigError([{ path: "", code: "local-json", message: "Expected JSON settings" }]);
  }
  const checked = validateLocalSettingsStructure(input);
  if (!checked.ok)
    throw new ProjectConfigError(checked.issues.map((i) => ({ ...i, code: "schema", ...locate(i.path) })));
  for (const [workspace, local] of Object.entries(checked.value.workspaces ?? {})) {
    for (const [project, uri] of Object.entries(local.projects ?? {})) {
      const path = "/workspaces/" + workspace + "/projects/" + project;
      try {
        if (!/%(?:2f|5c)/i.test(uri) && !/[\u0000-\u001f\u007f]/.test(decodeURIComponent(uri))) continue;
      } catch {
        /* malformed UTF-8 escape */
      }
      throw new ProjectConfigError([
        { path, code: "invalid-uri", message: "Invalid directory URI", ...locate(path) },
      ]);
    }
  }
  freeze(checked.value);
  return checked.value;
}

export function parseWorkspace(text: string): WorkspaceV1 {
  const { value, locate } = readYaml(text);
  const checked = validateWorkspaceStructure(value);
  if (!checked.ok)
    throw new ProjectConfigError(checked.issues.map((i) => ({ ...i, code: "schema", ...locate(i.path) })));
  const workspace = checked.value;
  const { projects, profiles = {}, defaultProfile, bindings = [] } = workspace;
  const fail = (path: string, code: string, message: string): never => {
    throw new ProjectConfigError([{ path, code, message, ...locate(path) }]);
  };
  const ids = new Set<string>();
  for (const [alias, { projectId }] of Object.entries(projects)) {
    if (ids.has(projectId))
      fail(`/projects/${alias}/projectId`, "duplicate-project", "Choose one local copy of each project");
    ids.add(projectId);
  }
  if (defaultProfile ? !Object.hasOwn(profiles, defaultProfile) : Object.keys(profiles).length > 1)
    fail("/defaultProfile", "default-profile", "Choose an existing default profile");
  for (const [name, profile] of Object.entries(profiles)) {
    const { members, device } = profile;
    const path = "/profiles/" + name;
    if (device && !Object.hasOwn(workspace.devices ?? {}, device))
      fail(path + "/device", "unknown-device", "Unknown device slot " + device);
    for (const alias of Object.keys(members)) {
      const key = path + "/members/" + alias;
      if (!Object.hasOwn(projects, alias)) fail(key, "unknown-member", "Unknown project " + alias);
      if (projects[alias]?.enabled === false) fail(key, "disabled-member", "Disabled project " + alias);
    }
    planServices(name, profile, locate);
  }
  const consumers = new Set<string>();
  for (const [i, binding] of bindings.entries()) {
    const path = "/bindings/" + i;
    for (const field of ["consumer", "provider"] as const) {
      const alias = owner(binding[field]);
      if (!Object.hasOwn(projects, alias))
        fail(path + "/" + field, "unknown-member", "Unknown project " + alias);
    }
    if (owner(binding.consumer) === owner(binding.provider))
      fail(path, "self-binding", "Select an interface from a different project");
    if (consumers.has(binding.consumer))
      fail(path + "/consumer", "duplicate-binding", "Choose one provider per consumer");
    consumers.add(binding.consumer);
  }
  freeze(workspace);
  return workspace;
}

export function selectWorkspaceProfile(workspace: WorkspaceV1, name?: string): WorkspaceSelection {
  const profiles = workspace.profiles ?? {};
  const id = name ?? workspace.defaultProfile ?? Object.keys(profiles)[0];
  if (id === undefined) {
    const enabled = Object.keys(workspace.projects).filter(
      (alias) => workspace.projects[alias]!.enabled !== false,
    );
    return { members: Object.fromEntries(enabled.map((alias) => [alias, undefined])) };
  }
  if (!Object.hasOwn(profiles, id))
    throw new ProjectConfigError([
      { path: "/profiles", code: "unknown-profile", message: "Unknown profile " + id },
    ]);
  const profile = profiles[id]!;
  const selection: WorkspaceSelection = { name: id, device: profile.device, members: { ...profile.members } };
  if (profile.services) selection.services = planServices(id, profile);
  return selection;
}

function matchInterfaces(
  workspace: WorkspaceV1,
  { members }: WorkspaceSelection,
  result: WorkspaceResolution,
) {
  const selected = new Set<string>();
  const offers = new Map<string, InterfaceSpec>();
  const needs = new Map<string, InterfaceSpec>();
  for (const { alias, project } of result.members) {
    selected.add(alias);
    if (project.source.version !== 2) continue;
    const interfaces = project.source.interfaces;
    for (const [key, spec] of Object.entries(interfaces?.provides ?? {})) offers.set(alias + "." + key, spec);
    for (const [key, spec] of Object.entries(interfaces?.requires ?? {})) needs.set(alias + "." + key, spec);
  }
  const explicit = new Map<string, { provider: string; path: string }>();
  for (const [i, { consumer, provider }] of (workspace.bindings ?? []).entries()) {
    if (!selected.has(owner(consumer))) continue;
    const path = "/bindings/" + i;
    if (!needs.has(consumer))
      result.issues.push({
        path: path + "/consumer",
        code: "unknown-interface",
        message: "Unknown required interface " + consumer,
      });
    explicit.set(consumer, { provider, path });
  }

  // Exact versions only. No inferred control flow, transitive activation or implicit binding.
  const identity = (spec: InterfaceSpec) => JSON.stringify([spec.kind, spec.name]);
  const index = Map.groupBy(Array.from(offers.keys()).sort(), (key) => identity(offers.get(key)!));
  const unresolved = new Set<string>();
  for (const [consumer, need] of needs) {
    const choice = explicit.get(consumer);
    const provider = choice?.provider;
    const related = (index.get(identity(need)) ?? []).filter((key) => owner(key) !== owner(consumer));
    const candidates = related.filter((key) => !need.version || need.version === offers.get(key)!.version);
    let status: WorkspaceBindingResult["status"];
    if (provider) {
      if (!Object.hasOwn(members, owner(provider))) status = "disabled";
      else if (!offers.has(provider)) status = "missing";
      else status = candidates.includes(provider) ? "resolved" : "incompatible";
    } else {
      if (candidates.length) status = candidates.length > 1 ? "ambiguous" : "candidate";
      else status = related.length ? "incompatible" : "missing";
    }
    result.bindings.push({ consumer, provider, status, candidates });
    if (status !== "resolved") {
      unresolved.add(owner(consumer));
      const path = choice ? choice.path + "/provider" : "/projects/" + owner(consumer);
      result.issues.push({
        path,
        code: "interface-" + status,
        message: `Interface ${consumer} is ${status}` + (provider ? " with " + provider : ""),
      });
    }
  }
  // Binding does not edit the standalone document or its environment settings.
  for (const member of result.members) {
    const { alias, environment } = member;
    if (!unresolved.has(alias) && environment.pending.includes("Interface binding required")) {
      member.environment = {
        ...environment,
        pending: environment.pending.filter((note) => note !== "Interface binding required"),
      };
      freeze(member.environment);
    }
  }
}

/** Resolve only the explicitly selected overlay. Interface bindings and service edges
 * neither select a provider nor forward a provider's own ROS dependencies. */
export function resolveRosProvider(
  settings: ExpandedEnvironment["settings"],
  projectId: string,
  members: WorkspaceResolution["members"],
): WorkspaceResolution["members"][number] | undefined {
  const alias = settings.runtime?.ros2?.provider;
  if (!alias) return;
  const member = members.find((item) => item.alias === alias);
  if (!member || member.project.id === projectId)
    throw Error("Choose a different active workspace member as the ROS 2 provider: " + alias + ".");
  const config = member.environment.settings;
  if (config.build?.system !== "colcon" || config.build.location === "target")
    throw Error("The ROS 2 provider must publish a local colcon build: " + alias + ".");
  if ((config.target?.rosDistribution ?? "humble") !== (settings.target?.rosDistribution ?? "humble"))
    throw Error("The ROS 2 distribution must match the provider " + alias + ".");
  return member;
}

/** Analyze just the selected members. Lookup by alias, authorize by UUID. */
export function resolveWorkspace(
  workspace: WorkspaceV1,
  projectsByAlias: ReadonlyMap<string, ProjectDocument>,
  options: {
    profile?: string;
    local?: LocalSettingsV1;
    /** Manual environment choices by project UUID, only in workspaces without profiles. */
    environments?: ReadonlyMap<string, string>;
  } = {},
): WorkspaceResolution {
  const profile = selectWorkspaceProfile(workspace, options.profile);
  const { name, device, members } = profile;
  const local = options.local?.workspaces?.[workspace.workspace.id];
  const result: WorkspaceResolution = {
    ok: false,
    profile: name,
    device,
    deviceId: device ? local?.devices?.[device] : undefined,
    members: [],
    bindings: [],
    issues: [],
  };
  if (profile.services) result.services = profile.services;
  const target = device ? { ...workspace.devices![device]!.target } : undefined;
  if (target?.l4t) target.l4t = canonicalL4T(target.l4t);
  for (const alias of Object.keys(members).sort()) {
    const project = projectsByAlias.get(alias);
    const path = "/projects/" + alias;
    if (!project) {
      result.issues.push({ path, code: "missing-project", message: "Locate project " + alias });
      continue;
    }
    if (project.version === 1 || project.id !== workspace.projects[alias]!.projectId) {
      const legacy = project.version === 1;
      result.issues.push({
        path: path + "/projectId",
        code: legacy ? "upgrade-required" : "identity-mismatch",
        message: legacy ? "Review the v2 upgrade for " + alias : "Project UUID mismatch for " + alias,
      });
      continue;
    }
    const manual = name ? undefined : options.environments?.get(workspace.projects[alias]!.projectId);
    const envName = members[alias] ?? manual ?? project.defaultEnvironment;
    const environment = project.environments.get(envName);
    const selection = name ? "/profiles/" + name + "/members/" + alias : path;
    if (!environment) {
      result.issues.push({
        path: selection,
        code: "unknown-environment",
        message: `Unknown environment ${envName} in ${alias}`,
      });
      continue;
    }
    if (target) {
      const required = environment.settings.target;
      for (const key of ["architecture", "hardware", "l4t", "jetpack", "channel"] as const) {
        const raw = required?.[key] ?? (key === "architecture" ? "arm64" : undefined);
        if (!raw) continue;
        const value = key === "l4t" ? canonicalL4T(raw) : raw;
        if (target[key] && target[key] !== value)
          result.issues.push({
            path: selection,
            code: "target-conflict",
            message: alias + " conflicts with " + device + " on " + key,
          });
        else Object.assign(target, { [key]: value });
      }
      if (target.mode && target.mode !== isolationPlan(environment.settings).strategy)
        result.issues.push({
          path: selection,
          code: "target-conflict",
          message: alias + " conflicts with the selected device mode",
        });
      if (required?.minMemoryMiB)
        target.minMemoryMiB = Math.max(target.minMemoryMiB ?? 0, required.minMemoryMiB);
    }
    result.members.push({ alias, project, environment });
  }
  if (!Object.keys(members).length)
    result.issues.push({
      path: "/projects",
      code: "empty-selection",
      message: "Enable at least one project",
    });
  // Apply GA only after collecting explicit channels, independent of member order.
  if (target) result.target = { ...target, channel: target.channel ?? "ga" };
  for (const { alias, project, environment } of result.members) {
    try {
      resolveRosProvider(environment.settings, project.id!, result.members);
    } catch (error) {
      result.issues.push({
        path: name ? "/profiles/" + name + "/members/" + alias : "/projects/" + alias,
        code: "invalid-ros-provider",
        message: alias + " · " + (error instanceof Error ? error.message : String(error)),
      });
    }
  }
  matchInterfaces(workspace, profile, result);
  result.ok = result.issues.length === 0;
  return result;
}
