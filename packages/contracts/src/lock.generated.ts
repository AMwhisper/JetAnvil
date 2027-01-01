// Generated from contracts/lock/v1.schema.json by npm run generate.

export type LockRef = string;
export type LockText = string;
/**
 * Credential-free source URL without query strings or fragments.
 */
export type LockUrl = string;
export type LockVersionString = string;
export type LockRefs = LockRef[];
export type LockDigest = string;
export type LockEnvironment = string;
export type LockPhase = "build" | "deploy" | "run" | "verify";

/**
 * Portable project dependency resolutions. Map keys are IDs. Installation state belongs in device receipts.
 */
export interface LockV1 {
  lockVersion: 1;
  projectId: string;
  generator: LockGenerator;
  sources: {
    [k: string]: LockSource;
  };
  targets: {
    [k: string]: LockTarget;
  };
  packages: {
    [k: string]: LockPackage;
  };
  artifacts: {
    [k: string]: LockArtifact;
  };
  resolutions: {
    [k: string]: LockResolution;
  };
  /**
   * Managed Python wheel closures by environment. The source records provenance and never grants network access.
   */
  python?: {
    [k: string]: PythonLockEntry;
  };
  /**
   * Digest of the canonical document with the entire integrity member omitted.
   */
  integrity: {
    algorithm: "sha256";
    digest: LockDigest;
  };
}
export interface LockGenerator {
  name: LockRef;
  version: LockText;
  resolverVersion: LockText;
  normalizationVersion: 1;
  adapterVersions?: {
    [k: string]: LockText;
  };
}
export interface LockSource {
  kind: "registry" | "deb" | "python" | "ros2" | "sdk";
  url?: LockUrl;
  snapshotId?: LockRef;
}
export interface LockTarget {
  hardware: LockRef;
  architecture: LockRef;
  jetpack: LockVersionString;
  channel?: "ga" | "dp" | "beta" | "rc";
  l4t: LockVersionString;
  executionMode: "native" | "container";
  os?: LockRef;
  osVersion?: LockText;
  pythonImplementation?: LockRef;
  pythonVersion?: LockVersionString;
  pythonAbi?: LockRef;
  rosDistribution?: LockRef;
}
export interface LockPackage {
  ecosystem: "deb" | "python" | "ros2" | "library" | "sdk" | "tool";
  name: LockRef;
  version: string;
  architecture?: LockRef;
  sourceRef: LockRef;
  /**
   * @minItems 1
   */
  artifactRefs: [LockRef, ...LockRef[]];
  provides?: LockRefs;
  conflicts?: LockRefs;
  requiresPython?: LockText;
  abi?: LockRef;
}
export interface LockArtifact {
  filename: string;
  type: "wheel" | "deb" | "archive" | "binary";
  sourceRef: LockRef;
  url?: LockUrl;
  sha256: LockDigest;
  size: number;
  platformTags?: LockRefs;
  signatureRef?: LockRef;
}
/**
 * Selected graph for one environment and target. Dependencies can differ across resolutions of the same package.
 */
export interface LockResolution {
  environment: LockEnvironment;
  targetRef: LockRef;
  requirementsDigest: LockDigest;
  isolation: LockIsolation;
  roots: {
    build?: LockRefs;
    deploy?: LockRefs;
    run?: LockRefs;
    verify?: LockRefs;
  };
  providers: LockProvider[];
  packageRefs: LockRefs;
  dependencies: LockEdge[];
  sharedRequirements?: LockRefs;
  externalRequirements?: LockRefs;
  digest: LockDigest;
}
export interface LockIsolation {
  strategy: "native" | "container";
  python?: "isolated" | "system-site" | "system";
  native?: "private" | "shared";
  ros2?: "overlay" | "system";
  imageDigest?: LockDigest;
}
export interface LockProvider {
  phase: LockPhase;
  capability: LockRef;
  precision?: LockRef;
  providerId: LockRef;
  packageRef: LockRef;
  requested: boolean;
  fileSha256?: LockDigest;
}
export interface LockEdge {
  parentRef: LockRef;
  childRef: LockRef;
  kind: "depends_on" | "pre_depends_on";
  relationId?: LockRef;
  group?: number;
}
export interface PythonLockEntry {
  /**
   * ros2 marks an environment for Python nodes of ROS 2. They also see the packages of the system.
   */
  mode: "isolated" | "system-site" | "ros2";
  source: "wheelhouse" | "pypi";
  /**
   * @minItems 1
   * @maxItems 128
   */
  requirements: [string, ...string[]];
  lock: PythonWheelLock;
  digest: LockDigest;
}
export interface PythonWheelLock {
  pythonVersion: string;
  platform: string;
  /**
   * @minItems 1
   * @maxItems 512
   */
  packages: [LockedWheel, ...LockedWheel[]];
}
export interface LockedWheel {
  name: string;
  version: string;
  sha256: LockDigest;
}
