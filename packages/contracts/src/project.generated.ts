// Generated from contracts/project/v1.schema.json by npm run generate.

export type ProjectV1 = SingleProject | MultiProject;
export type NonBlank = string;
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

export interface SingleProject {
  version: 1;
  project: ProjectMetadata;
  environment?: EnvironmentName;
  target: TargetPatch;
  model?: ModelPatch;
  inference?: InferencePatch;
  capabilities?: PhaseCapabilities;
}
export interface ProjectMetadata {
  name: NonBlank;
}
export interface TargetPatch {
  hardware?: ProjectKey;
  jetpack?: TargetVersion;
  l4t?: TargetVersion;
  channel?: "ga" | "dp" | "beta" | "rc";
  architecture?: "arm64";
  mode?: "native" | "container";
  minMemoryMiB?: PositiveInteger;
}
export interface ModelPatch {
  path?: NonBlank;
  format?: "onnx";
  opset?: PositiveInteger;
  /**
   * @minItems 1
   */
  inputShape?: [PositiveInteger, ...PositiveInteger[]];
}
export interface InferencePatch {
  backend?: "tensorrt";
  precision?: "fp16" | "fp32" | "int8";
  engine?: "build" | "existing";
  plugins?: boolean;
}
export interface PhaseCapabilities {
  build?: CapabilityList;
  deploy?: CapabilityList;
  run?: CapabilityList;
  verify?: CapabilityList;
}
export interface MultiProject {
  version: 1;
  project: ProjectMetadata;
  defaultEnvironment?: EnvironmentName;
  defaults?: EnvironmentPatch;
  environments: {
    [k: string]: NamedEnvironment;
  };
}
export interface EnvironmentPatch {
  target?: TargetPatch;
  model?: ModelPatch;
  inference?: InferencePatch;
  capabilities?: PhaseCapabilities;
}
export interface NamedEnvironment {
  extends?: EnvironmentName;
  target?: TargetPatch;
  model?: ModelPatch;
  inference?: InferencePatch;
  capabilities?: PhaseCapabilities;
}
