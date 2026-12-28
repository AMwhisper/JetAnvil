// Generated from contracts/registry/v2.schema.json by npm run generate.

export type Time = string;
export type Text = string;
export type Key = string;
/**
 * @minItems 1
 */
export type EvidenceRefs = [string, ...string[]];
export type VersionScheme = "debian" | "pep440" | "semver" | "nvidia" | "opaque";
export type ReleaseChannel = "ga" | "dp" | "beta" | "rc" | "unknown";
export type Id = string;
export type Artifact = DebArtifact | WheelArtifact | OciArtifact;
export type Sha256 = string;
export type DebFilePath = string;
export type ParseStatus = "parsed" | "partial" | "unparsed" | "invalid";

export interface RegistryV2 {
  schemaVersion: 2;
  metadata: Metadata;
  hardware: Hardware[];
  platforms: Platform[];
  releases: Release[];
  stacks: Stack[];
  software: Software[];
  builds: Build[];
  distributions: Distribution[];
  artifacts: Artifact[];
  repositories: Repository[];
  repositoryIndexes: RepositoryIndex[];
  capabilities: Capability[];
  providers: Provider[];
  relations: Relation[];
  sources: Source[];
  sourceSnapshots: SourceSnapshot[];
  evidence: Evidence[];
  verifications: Verification[];
}
export interface Metadata {
  snapshotId: string;
  generatedAt: Time;
  generatorVersion: Text;
  normalizationVersion: Text;
  parentSnapshotId?: string;
  description?: Text;
}
export interface Hardware {
  id: string;
  name: Text;
  vendor: Key;
  key: Key;
  kind: "soc" | "series" | "module" | "devkit" | "carrier";
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
}
export interface Platform {
  id: string;
  name: Text;
  vendor: Key;
  kind: Key;
  version: Text;
  versionScheme: VersionScheme;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
}
export interface Release {
  id: string;
  name: Text;
  vendor: Key;
  product: Key;
  version: Text;
  channel: ReleaseChannel;
  channelBasis: "explicit" | "normalized" | "unknown";
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
}
export interface Stack {
  id: string;
  name: Text;
  vendor: Key;
  key: Key;
  version: Text;
  profile: "full" | "dev" | "runtime" | "custom";
  definition: RootPackage | ComponentSet;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
}
export interface RootPackage {
  kind: "metapackage";
  root: DebCoordinate;
}
export interface DebCoordinate {
  packageName: string;
  architecture: string;
  packageVersion: Text;
}
export interface ComponentSet {
  kind: "componentSet";
  /**
   * @minItems 1
   */
  componentRefs: [Id, ...Id[]];
}
export interface Software {
  id: string;
  name: Text;
  vendor: Key;
  key: Key;
  category: Key;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
}
export interface Build {
  id: string;
  name: Text;
  softwareRef: string;
  versionRaw: Text;
  versionScheme: VersionScheme;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
  versionNormalized?: Text;
  buildIdentifier?: Text;
  variant?: Text;
}
export interface Distribution {
  id: string;
  name: Text;
  softwareRef: string;
  publisher: Key;
  channel: "wheel" | "container" | "deb" | "archive";
  releaseLabel: Text;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
  buildRef?: string;
  scope?: Scope;
}
export interface Scope {
  /**
   * @minItems 1
   */
  hardwareRefs?: [string, ...string[]];
  /**
   * @minItems 1
   */
  platformRefs?: [string, ...string[]];
  /**
   * @minItems 1
   */
  releaseRefs?: [string, ...string[]];
  /**
   * @minItems 1
   */
  architectures?: [string, ...string[]];
  /**
   * @minItems 1
   */
  modes?: ["native" | "container", ...("native" | "container")[]];
}
export interface DebArtifact {
  id: string;
  name: Text;
  format: "deb";
  digests: {
    sha256: Sha256;
  };
  integrityStatus: "declared" | "verified" | "failed";
  packageName: string;
  architecture: string;
  packageVersion: Text;
  filename: Text;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
  sizeBytes?: number;
  distributionRef?: string;
  /**
   * @minItems 1
   */
  verificationRefs?: [string, ...string[]];
  installedSizeBytes?: number;
  multiArch?: "same" | "foreign" | "allowed" | "no";
  debProvides?: Text;
  debReplaces?: Text;
  /**
   * @minItems 1
   */
  files?: [DebFile, ...DebFile[]];
}
export interface DebFile {
  path: DebFilePath;
  member: DebFilePath;
  sha256: Sha256;
  sizeBytes: number;
  machine: "AArch64";
  executable: boolean;
  needed: Text[];
  soname: Text | null;
  evidenceRef: string;
  embeddedOptions?: Text[];
}
export interface WheelArtifact {
  id: string;
  name: Text;
  format: "wheel";
  digests: {
    sha256: Sha256;
  };
  integrityStatus: "declared" | "verified" | "failed";
  filename: Text;
  pythonTag: Text;
  abiTag: Text;
  platformTag: Text;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
  sizeBytes?: number;
  distributionRef?: string;
  /**
   * @minItems 1
   */
  verificationRefs?: [string, ...string[]];
}
export interface OciArtifact {
  id: string;
  name: Text;
  format: "oci";
  digests: {
    sha256: Sha256;
  };
  integrityStatus: "declared" | "verified" | "failed";
  image: Text;
  architecture: string;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
  sizeBytes?: number;
  distributionRef?: string;
  /**
   * @minItems 1
   */
  verificationRefs?: [string, ...string[]];
  tag?: Text;
}
export interface Repository {
  id: string;
  name: Text;
  vendor: Key;
  family: Key;
  component: Key;
  baseUrl: string;
  kind: "apt" | "wheel" | "oci";
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
}
export interface RepositoryIndex {
  id: string;
  name: Text;
  repositoryRef: string;
  snapshotRef: string;
  suite: Key;
  component: Key;
  architecture: string;
  coverage: "partial" | "complete" | "unknown";
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
}
export interface Capability {
  id: string;
  name: Text;
  description: Text;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
}
export interface Provider {
  id: string;
  name: Text;
  vendor: Key;
  key: Key;
  kind: "executable" | "library" | "package" | "container" | "project";
  adapter: Key;
  evidenceRefs: EvidenceRefs;
  /**
   * @minItems 1
   */
  aliases?: [Text, ...Text[]];
  externalIds?: {
    [k: string]: Text;
  };
  attributes?: {
    [k: string]: unknown;
  };
  artifactRef?: Id;
  buildRef?: string;
  filePath?: DebFilePath;
}
export interface Relation {
  id: string;
  subject: Id;
  predicate:
    | "member_of"
    | "uses_soc"
    | "targets_platform"
    | "supports"
    | "has_stack"
    | "published_as"
    | "listed_in"
    | "provides"
    | "requires"
    | "depends_on"
    | "conflicts_with"
    | "pre_depends_on"
    | "breaks";
  object: EntityReference | ReleaseSelector | DebExpression;
  basis: "declared" | "observed" | "verified";
  parseStatus: "parsed" | "partial";
  evidenceRefs: EvidenceRefs;
  scope?: Scope;
  constraints?: Constraints;
  /**
   * @minItems 1
   */
  verificationRefs?: [string, ...string[]];
}
export interface EntityReference {
  ref: Id;
}
export interface ReleaseSelector {
  kind: "releaseSelector";
  vendor: Key;
  product: Key;
  match: "exact" | "series";
  version: Text;
  channel: ReleaseChannel;
}
export interface DebExpression {
  kind: "deb";
  raw: Text;
  /**
   * @minItems 1
   */
  groups: [DependencyGroup, ...DependencyGroup[]];
}
export interface DependencyGroup {
  /**
   * @minItems 1
   */
  anyOf: [PackageSelector, ...PackageSelector[]];
}
export interface PackageSelector {
  packageName: string;
  architecture?: string;
  operator?: "=" | "<<" | "<=" | ">=" | ">>";
  version?: Text;
}
export interface Constraints {
  /**
   * @minItems 1
   */
  pythonTags?: [Text, ...Text[]];
  /**
   * @minItems 1
   */
  abiTags?: [Text, ...Text[]];
  /**
   * @minItems 1
   */
  platformTags?: [Text, ...Text[]];
  /**
   * @minItems 1
   */
  precisions?: [Key, ...Key[]];
  /**
   * @minItems 1
   */
  phases?: ["build" | "deploy" | "run" | "verify", ...("build" | "deploy" | "run" | "verify")[]];
}
export interface Source {
  id: string;
  name: Text;
  kind: "archive" | "compatibility" | "apt" | "manifest" | "baseline" | "catalog" | "measurement";
  url: string;
}
export interface SourceSnapshot {
  id: string;
  sourceRef: string;
  sha256: Sha256;
  signatureStatus: "unknown" | "unverified" | "verified" | "failed";
  capturedAt?: Time;
}
export interface Evidence {
  id: string;
  snapshotRef: string;
  locator: JsonLocator | TextLocator;
  raw: unknown;
  parseStatus: ParseStatus;
  upstreamSnapshotRef?: string;
  /**
   * @minItems 1
   */
  unparsedFragments?: [Text, ...Text[]];
  note?: Text;
}
export interface JsonLocator {
  kind: "jsonPointer";
  pointer: string;
}
export interface TextLocator {
  kind: "html" | "deb822" | "text";
  selector: Text;
}
export interface Verification {
  id: string;
  subjectRef: Id;
  method: "digest" | "signature" | "installation" | "execution" | "inspection";
  result: "pass" | "fail" | "inconclusive";
  checkedAt: Time;
  evidenceRefs: EvidenceRefs;
  scope?: Scope;
  note?: Text;
}
