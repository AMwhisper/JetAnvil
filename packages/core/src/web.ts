import { validateWebOptions, type EnvironmentPatchV2, type WebApp } from "@jetanvil/contracts";
import { ProjectConfigError } from "./yaml.ts";

export type ResolvedWebApp = Required<Omit<WebApp, "description" | "enabled">> & {
  id: string;
  description?: string;
};

function invalid(path: string, message: string): never {
  throw new ProjectConfigError([{ code: "invalid-web", path: "/web" + path, message }]);
}

/** Resolve after inheritance. Local additions must pass the same checks as project YAML. */
export function webApps(settings: EnvironmentPatchV2): ResolvedWebApp[] {
  if (settings.web === undefined) return [];
  const result = validateWebOptions(settings.web);
  if (!result.ok) {
    const issue = result.issues[0]!;
    invalid(issue.path, issue.message);
  }
  const ports = new Map<number, string>();
  const apps: ResolvedWebApp[] = [];
  for (const [id, app] of Object.entries(result.value.apps)) {
    if (app.enabled === false) continue;
    const { port } = app;
    if (port === undefined)
      invalid("/apps/" + id + "/port", "An enabled web application needs a device port.");
    if (ports.has(port))
      invalid(
        "/apps/" + id + "/port",
        "Port " + port + " is already used by " + ports.get(port) + ". Add a route instead.",
      );
    ports.set(port, id);
    apps.push({
      id,
      name: app.name ?? id,
      type: "existing",
      protocol: app.protocol ?? "http",
      port,
      path: app.path ?? "/",
      routes: { ...app.routes },
      forward: app.forward ?? "manual",
      open: app.open ?? "manual",
      readiness: app.readiness ?? "tcp",
      ...(app.description ? { description: app.description } : {}),
    });
  }
  return apps;
}
