// Generated from contracts/project/v2.schema.json by npm run generate.

export type ProjectV2 = SingleProjectV2 | MultiProjectV2;
export type TextValue = string;
export type RelativePath = string;
export type EnvironmentName = string;
export type ProjectKey = string;
export type TargetVersion = string;
export type PositiveInteger = number;
export type CapabilitySpec =
  | CapabilityKey
  | {
      capability: CapabilityKey;
      precision?: ProjectKey;
    };
export type CapabilityKey = string;
export type CapabilityList = CapabilitySpec[];
export type BuildValue = string;
export type DeploymentPath = string;
/**
 * Origin-relative entry path without traversal, host, query, fragment or escapes.
 */
export type WebPath = string;

export interface SingleProjectV2 {
  version: 2;
  project: ProjectMetadataV2;
  adapters?: Adapters;
  interfaces?: ProjectInterfaces;
  environment?: EnvironmentName;
  target?: TargetV2;
  files?: FileSelection;
  dependencies?: Dependencies;
  capabilities?: PhaseCapabilities;
  models?: ModelMap;
  inference?: InferenceV2;
  build?: BuildOptions;
  deployment?: DeploymentOptions;
  runtime?: RuntimeOptions;
  web?: WebOptions;
  debug?: DebugOptions;
  tasks?: ProjectTasks;
  isolation?: IsolationPolicy;
  lock?: LockPolicy;
}
export interface ProjectMetadataV2 {
  id: string;
  name: TextValue;
  displayName?: TextValue;
  version?: TextValue;
  description?: TextValue;
  tags?: TextValue[];
}
export interface Adapters {
  generic?: {};
  python?: {
    packaging?: "setuptools" | "pyproject" | "pip";
    discovery?: "enabled" | "disabled";
  };
  ros2?: {
    mode?: "client" | "workspace";
    sourceDirectory?: RelativePath;
  };
  cmake?: {
    discovery?: "enabled" | "disabled";
  };
  cuda?: {};
  ai?: {};
}
export interface ProjectInterfaces {
  provides?: {
    [k: string]: InterfaceSpec;
  };
  requires?: {
    [k: string]: InterfaceSpec;
  };
}
export interface InterfaceSpec {
  kind: TextValue;
  name: TextValue;
  version?: TextValue;
}
export interface TargetV2 {
  hardware?: ProjectKey;
  jetpack?: TargetVersion;
  l4t?: TargetVersion;
  channel?: "ga" | "dp" | "beta" | "rc";
  architecture?: "arm64" | "amd64";
  mode?: "native" | "container";
  minMemoryMiB?: PositiveInteger;
  os?: TextValue;
  osVersion?: TextValue;
  rosDistribution?: EnvironmentName;
}
export interface FileSelection {
  groups?: {
    [k: string]: FileGroup;
  };
  exclude?: RelativePath[];
  followSymlinks?: boolean;
  useGitIgnore?: boolean;
}
export interface FileGroup {
  /**
   * @minItems 1
   */
  include: [RelativePath, ...RelativePath[]];
  exclude?: RelativePath[];
  required?: boolean;
}
export interface Dependencies {
  build?: PackageRequirement[];
  deploy?: PackageRequirement[];
  run?: PackageRequirement[];
  verify?: PackageRequirement[];
}
export interface PackageRequirement {
  kind: "python" | "apt" | "library" | "ros2" | "tool" | "sdk";
  name: TextValue;
  version?: TextValue;
  /**
   * Only for sdk. The Python module that shows whether the SDK is installed on the device.
   */
  import?: string;
  /**
   * Only for sdk. Where the SDK can be downloaded.
   */
  page?: string;
  /**
   * Only for sdk. What to choose or enter during the installation.
   */
  note?: string;
}
export interface PhaseCapabilities {
  build?: CapabilityList;
  deploy?: CapabilityList;
  run?: CapabilityList;
  verify?: CapabilityList;
}
export interface ModelMap {
  [k: string]: ModelResource;
}
export interface ModelResource {
  path?: RelativePath;
  format?: "onnx" | "pytorch" | "tensorrt" | "tflite" | "gguf" | "safetensors" | "custom";
  opset?: PositiveInteger;
  /**
   * @minItems 1
   */
  inputShape?: [PositiveInteger, ...PositiveInteger[]];
}
export interface InferenceV2 {
  backend?: TextValue;
  precision?: "fp16" | "fp32" | "int8";
  engine?: "build" | "existing";
  plugins?: boolean;
  model?: EnvironmentName;
}
export interface BuildOptions {
  system?: "none" | "python" | "cmake" | "colcon" | "custom";
  location?: "local" | "target";
  source?: "." | RelativePath;
  directory?: RelativePath;
  profile?: TextValue;
  /**
   * @minItems 1
   * @maxItems 128
   */
  command?: [BuildValue, ...BuildValue[]];
  /**
   * @maxItems 1024
   */
  outputs?: RelativePath[];
  timeoutSeconds?: number;
  env?: {
    [k: string]: BuildValue;
  };
  options?: {
    [k: string]: BuildValue | boolean | number;
  };
}
export interface DeploymentOptions {
  mode?: "managed" | "direct" | "container";
  directory?: DeploymentPath;
  layout?: "preserve" | "flat";
  groups?: EnvironmentName[];
  retention?: PositiveInteger;
}
export interface RuntimeOptions {
  type?: "python" | "binary" | "ros2" | "service" | "custom";
  entry?: TextValue;
  /**
   * Arguments of a plain start. Each item is passed as is, without a shell.
   */
  args?: string[];
  /**
   * Named argument lists. Choosing one for a start replaces args for that run.
   */
  presets?: {
    [k: string]: string[];
  };
  cwd?: RelativePath;
  env?: {
    [k: string]: string;
  };
  ros2?: {
    domainId?: number;
    provider?: EnvironmentName;
  };
  terminal?: boolean;
  restart?: "never" | "on-failure" | "always";
}
export interface WebOptions {
  apps: {
    [k: string]: WebApp;
  };
}
export interface WebApp {
  enabled?: boolean;
  name?: TextValue;
  description?: TextValue;
  type?: "existing";
  protocol?: "http" | "https";
  /**
   * Device port. Required for enabled applications after inheritance.
   */
  port?: number;
  path?: WebPath;
  routes?: {
    [k: string]: WebPath;
  };
  forward?: "manual" | "onRun";
  open?: "manual" | "browser" | "vscode";
  readiness?: "tcp" | "http";
}
export interface DebugOptions {
  type?: TextValue;
  mode?: "launch" | "attach";
  terminal?: boolean;
  sourceMap?: {
    [k: string]: TextValue;
  };
  web?: boolean;
  desktop?: boolean;
}
export interface ProjectTasks {
  [k: string]: ProjectTask;
}
export interface ProjectTask {
  description?: TextValue;
  type?: TextValue;
  dependsOn?: EnvironmentName[];
  inputs?: RelativePath[];
  outputs?: RelativePath[];
  location?: "local" | "target";
  enabled?: boolean;
}
export interface IsolationPolicy {
  strategy?: "auto" | "native" | "container";
  python?: {
    mode?: "auto" | "isolated" | "system-site" | "system";
    interpreter?: TextValue;
  };
  native?: {
    mode?: "auto" | "shared" | "private";
  };
  ros2?: {
    mode?: "auto" | "overlay" | "system";
  };
  container?: {
    policy?: "disabled" | "suggest" | "allowed";
  };
  system?: {
    allowChanges?: boolean;
  };
}
export interface LockPolicy {
  mode?: "automatic" | "frozen" | "update";
}
export interface MultiProjectV2 {
  version: 2;
  project: ProjectMetadataV2;
  adapters?: Adapters;
  interfaces?: ProjectInterfaces;
  defaultEnvironment?: EnvironmentName;
  defaults?: EnvironmentPatchV2;
  environments: {
    [k: string]: NamedEnvironmentV2;
  };
}
export interface EnvironmentPatchV2 {
  target?: TargetV2;
  files?: FileSelection;
  dependencies?: Dependencies;
  capabilities?: PhaseCapabilities;
  models?: ModelMap;
  inference?: InferenceV2;
  build?: BuildOptions;
  deployment?: DeploymentOptions;
  runtime?: RuntimeOptions;
  web?: WebOptions;
  debug?: DebugOptions;
  tasks?: ProjectTasks;
  isolation?: IsolationPolicy;
  lock?: LockPolicy;
}
export interface NamedEnvironmentV2 {
  extends?: EnvironmentName;
  target?: TargetV2;
  files?: FileSelection;
  dependencies?: Dependencies;
  capabilities?: PhaseCapabilities;
  models?: ModelMap;
  inference?: InferenceV2;
  build?: BuildOptions;
  deployment?: DeploymentOptions;
  runtime?: RuntimeOptions;
  web?: WebOptions;
  debug?: DebugOptions;
  tasks?: ProjectTasks;
  isolation?: IsolationPolicy;
  lock?: LockPolicy;
}
