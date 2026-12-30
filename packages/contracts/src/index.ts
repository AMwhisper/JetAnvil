import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import formats from "ajv-formats";
import projectV2Schema from "../../../contracts/project/v2.schema.json" with { type: "json" };
import workspaceSchema from "../../../contracts/workspace/v1.schema.json" with { type: "json" };
import localSchema from "../../../contracts/local/v1.schema.json" with { type: "json" };
import lockSchema from "../../../contracts/lock/v1.schema.json" with { type: "json" };
import type { ProjectV2, WebOptions } from "./project-v2.generated.js";
import type { WorkspaceV1 } from "./workspace.generated.js";
import type { LocalSettingsV1 } from "./local.generated.js";
import type { LockV1 } from "./lock.generated.js";
import projectSchema from "../../../contracts/project/v1.schema.json" with { type: "json" };
import schema from "../../../contracts/registry/v2.schema.json" with { type: "json" };
import type { ProjectV1 } from "./project.generated.js";
import type { RegistryV2 } from "./registry.generated.js";

export type * from "./project.generated.js";
export type {
  ProjectV2,
  ProjectMetadataV2,
  SingleProjectV2,
  MultiProjectV2,
  Adapters,
  ProjectInterfaces,
  InterfaceSpec,
  EnvironmentPatchV2,
  NamedEnvironmentV2,
  TargetV2,
  FileSelection,
  FileGroup,
  Dependencies,
  PackageRequirement,
  ModelMap,
  ModelResource,
  InferenceV2,
  BuildOptions,
  DeploymentOptions,
  RuntimeOptions,
  WebOptions,
  WebApp,
  DebugOptions,
  ProjectTasks,
  ProjectTask,
  IsolationPolicy,
  LockPolicy,
} from "./project-v2.generated.js";
export type {
  WorkspaceV1,
  WorkspaceMember,
  DeviceSlot,
  WorkspaceProfile,
  WorkspaceService,
  WorkspaceServiceHealth,
  InterfaceBinding,
} from "./workspace.generated.js";
export type * from "./local.generated.js";
export type * from "./lock.generated.js";
export type * from "./registry.generated.js";

const ajv = new Ajv2020({ strict: true, allErrors: true, ownProperties: true });
formats.default(ajv, ["date-time"]);
const check = ajv.compile<RegistryV2>(schema);
ajv.addSchema(projectSchema);
const single = ajv.compile<ProjectV1>({ $ref: projectSchema.$id + "#/$defs/SingleProject" });
const multiple = ajv.compile<ProjectV1>({ $ref: projectSchema.$id + "#/$defs/MultiProject" });

export type ProjectCheck =
  { ok: true; value: ProjectV1 } | { ok: false; issues: { path: string; message: string }[] };

export type RegistryCheck =
  { ok: true; value: RegistryV2 } | { ok: false; issues: { path: string; message: string }[] };

// The producer hashes canonical JSON. Reject values that cannot round-trip
// through both languages, including values in the untyped raw evidence.
function canonicalInput(value: unknown): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") return value.isWellFormed();
  if (typeof value === "number") {
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  }
  if (typeof value !== "object") return false;
  return Object.entries(value).every(([key, child]) => key.isWellFormed() && canonicalInput(child));
}

/** Structural check for decoded JSON. Evidence and graph checks run in Python. */
export function validateRegistryStructure(input: unknown): RegistryCheck {
  if (check(input)) {
    if (canonicalInput(input)) return { ok: true, value: input };
    return { ok: false, issues: [{ path: "", message: "Invalid canonical JSON input" }] };
  }
  return {
    ok: false,
    issues: (check.errors ?? []).map(({ instancePath, message, keyword }) => ({
      path: instancePath,
      message: message ?? keyword,
    })),
  };
}

function projectIssues(errors: ErrorObject[], kind = "project") {
  // Only capability entries have a union inside either project form. Retain
  // field errors from the relevant branch instead of generic oneOf failures.
  const unions = new Map<string, number>();
  for (const error of errors) {
    if (error.keyword === "oneOf") unions.set(error.instancePath, 0);
  }
  for (const { keyword, instancePath } of errors) {
    if (keyword === "type" && unions.has(instancePath)) {
      unions.set(instancePath, unions.get(instancePath)! + 1);
    }
  }
  const reported = new Set<string>();
  return errors.flatMap(({ keyword, instancePath, message, params, propertyName, schemaPath }) => {
    if (keyword === "propertyNames" || (keyword === "type" && unions.has(instancePath))) return [];
    if (keyword === "oneOf") {
      if (unions.get(instancePath) !== 2) return [];
      message = "Expected a capability ID or a capability object";
    }
    const member: string | undefined = propertyName ?? params.missingProperty ?? params.additionalProperty;
    const path =
      member === undefined
        ? instancePath
        : instancePath + "/" + member.replaceAll("~", "~0").replaceAll("/", "~1");
    if (reported.has(path)) return [];
    reported.add(path);
    if (keyword === "additionalProperties") message = `Unknown ${kind} field`;
    if (keyword === "const") message = "Expected " + JSON.stringify(params.allowedValue);
    if (keyword === "enum") message = "Expected one of " + params.allowedValues.join(", ");
    if (schemaPath.includes("/EnvironmentName/"))
      message = kind === "web" || instancePath.includes("/web/apps")
        ? "Invalid or reserved web application or route ID"
        : "Invalid or reserved environment name";
    if (schemaPath.includes("/WebPath/"))
      message = "Use a path such as / or /dashboard without a host, query or fragment";
    if (schemaPath.includes("/CapabilityKey/")) message = "Expected a dot-separated capability ID";
    if (schemaPath.includes("/TargetVersion/")) message = "Expected a quoted dotted version string";
    if (schemaPath.includes("/NonBlank/")) message = "Expected a non-blank string";
    if (schemaPath.includes("/ProjectKey/")) message = "Expected a lowercase key";
    if (schemaPath.includes("/PositiveInteger/")) message = "Expected a positive safe integer";
    return [{ path, message: message ?? keyword }];
  });
}

/** Check the decoded document before inheritance. Both schema branches are closed. */
export function validateProjectStructure(input: unknown): ProjectCheck {
  const multi =
    input !== null &&
    typeof input === "object" &&
    ["environments", "defaults", "defaultEnvironment"].some((key) => Object.hasOwn(input, key));
  const validate = multi ? multiple : single;
  if (!validate(input)) return { ok: false, issues: projectIssues(validate.errors ?? []) };
  if (!canonicalInput(input))
    return { ok: false, issues: [{ path: "", message: "Invalid canonical JSON input" }] };
  return { ok: true, value: input };
}

/** Closed, independent contracts. Never infer the document kind from version alone. */
export type StructureCheck<T> =
  { ok: true; value: T } | { ok: false; issues: { path: string; message: string }[] };
function validator<T>(schema: object, kind: string) {
  const check = ajv.compile<T>(schema);
  return (input: unknown): StructureCheck<T> => {
    if (!check(input)) return { ok: false, issues: projectIssues(check.errors ?? [], kind) };
    if (!canonicalInput(input))
      return { ok: false, issues: [{ path: "", message: "Invalid canonical JSON input" }] };
    return { ok: true, value: input };
  };
}

ajv.addSchema(projectV2Schema);
export const validateWebOptions = validator<WebOptions>(
  { $ref: projectV2Schema.$id + "#/$defs/WebOptions" },
  "web",
);
export const isWebPath = ajv.compile<string>({ $ref: projectV2Schema.$id + "#/$defs/WebPath" });
const singleV2 = validator<ProjectV2>({ $ref: projectV2Schema.$id + "#/$defs/SingleProjectV2" }, "project");
const multiV2 = validator<ProjectV2>({ $ref: projectV2Schema.$id + "#/$defs/MultiProjectV2" }, "project");
export function validateProjectV2Structure(input: unknown): StructureCheck<ProjectV2> {
  return (
    input !== null &&
      typeof input === "object" &&
      ["environments", "defaults", "defaultEnvironment"].some((key) => Object.hasOwn(input, key))
      ? multiV2
      : singleV2
  )(input);
}
export const validateWorkspaceStructure = validator<WorkspaceV1>(workspaceSchema, "workspace");
export const validateLocalSettingsStructure = validator<LocalSettingsV1>(localSchema, "local settings");
export const validateLockStructure = validator<LockV1>(lockSchema, "lock");
