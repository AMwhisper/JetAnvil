export { Registry, registrySnapshotId } from "./registry.ts";
export type { Target, Need, Offer } from "./registry.ts";
export { DebianIndex } from "./debian.ts";
export type { DebianFacts, PackageInfo } from "./debian.ts";
export { matchDevice, parseDevice } from "./device.ts";
export type { Device, InstalledPackage, Environment, Diagnostic } from "./device.ts";
export type { PackageAction, Cost, PackageReason } from "./packages.ts";
export { Resolver } from "./resolver.ts";
export type { Plan, CapabilityChoice, Resolution } from "./resolver.ts";
export { explain, type Explanation } from "./explain.ts";
export { parseProject, selectEnvironment, type Project, type ProjectEnvironment } from "./project.ts";
export { ProjectConfigError, readYaml, type ProjectIssue } from "./yaml.ts";
export { taskNames, TaskGraph, lifecycleGraph, type TaskName, type TaskNode } from "./task-graph.ts";
export { buildFingerprint, deployFingerprint } from "./fingerprint.ts";
export { projectBuildPlan, rosDistributionName, type ProjectBuildPlan } from "./build.ts";
export { webApps, type ResolvedWebApp } from "./web.ts";
export { isWebPath } from "@jetanvil/contracts";
export { parseLifecycleInputs, type LifecycleInputs, type LifecycleState } from "./lifecycle-inputs.ts";
export {
  planLifecycle,
  type LifecycleContext,
  type LifecycleDiagnostic,
  type LifecyclePlan,
  type LifecycleRequest,
  type TaskStep,
} from "./lifecycle.ts";
export type { Observation, ProviderObservation, DeviceReport } from "./observation.ts";
export { parseObservation, assessObservation, sameJetsonProfile } from "./observation.ts";
export {
  parseProjectDocument,
  parseProjectV2,
  upgradeProjectV1,
  environmentKey,
  type ProjectDocument,
  type ExpandedEnvironment,
} from "./project-document.ts";
export {
  analyzeDependencies,
  isolationPlan,
  needsPackages,
  pythonMode,
  lockModes,
  environmentFingerprint,
  planRevision,
  type EnvironmentRequest,
  type DependencyAssessment,
  type EnvironmentEvidence,
  type ReleaseRevision,
  type RevisionCheck,
} from "./isolation.ts";
export {
  generateLock,
  parseLock,
  checkLock,
  checkPythonLock,
  withPythonLock,
  type PythonLockInput,
} from "./lock.ts";
export type { LockV1, PythonLockEntry } from "@jetanvil/contracts";
export {
  parseWorkspace,
  parseLocalSettings,
  selectWorkspaceProfile,
  resolveRosProvider,
  resolveWorkspace,
  type ServiceHealthCheck,
  type WorkspaceServicePlan,
  type WorkspaceResolution,
  type WorkspaceSelection,
} from "./workspace.ts";
export { checkDeploymentDirectory } from "./deployment-path.ts";
export {
  namesPython,
  planPythonEnvironment,
  programHead,
  type PythonEnvironmentPlan,
} from "./python-environment.ts";
export {
  isAptPackageName,
  isDebianVersion,
  compareDebianVersions,
  parseAptConstraints,
  aptConstraintsCompatible,
} from "./apt-version.ts";
export { planAptEnvironment, type AptEnvironmentPlan } from "./apt.ts";
export {
  checkJetPack,
  jetPackReleases,
  type JetPackRelease,
  type JetPackReport,
  type JetPackCheck,
} from "./jetpack.ts";
export {
  fitsTarget,
  markerEnvironment,
  matchesMarker,
  normalizeName,
  parseRequirement,
  parseSpecifiers,
  parseVersion,
  satisfies,
  type PythonRequirement,
  type PythonTarget,
} from "./python-release.ts";
export {
  cudaRelease,
  planPackages,
  resolvePythonWheels,
  type PackagePlan,
  type PlanReason,
  type PlannedPackage,
  type PythonFile,
  type PythonIndex,
  type ResolvedWheel,
  type WantedPackage,
} from "./python-packages.ts";
