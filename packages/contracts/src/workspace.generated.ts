// Generated from contracts/workspace/v1.schema.json by npm run generate.

export type UUID = string;
export type NonBlank = string;
export type Key = string;
export type TargetVersion = string;
/**
 * Member alias and interface key joined by a dot.
 */
export type Endpoint = string;

export interface WorkspaceV1 {
  version: 1;
  workspace: {
    id: UUID;
    name: NonBlank;
    displayName?: NonBlank;
    description?: NonBlank;
  };
  projects: {
    [k: string]: WorkspaceMember;
  };
  devices?: {
    [k: string]: DeviceSlot;
  };
  profiles?: {
    [k: string]: WorkspaceProfile;
  };
  defaultProfile?: Key;
  bindings?: InterfaceBinding[];
}
export interface WorkspaceMember {
  projectId: UUID;
  /**
   * Project directory relative to the workspace document. Confirm external roots before reading them.
   */
  path?: string;
  displayName?: NonBlank;
  enabled?: boolean;
}
export interface DeviceSlot {
  displayName?: NonBlank;
  target?: {
    hardware?: Key;
    jetpack?: TargetVersion;
    l4t?: TargetVersion;
    channel?: "ga" | "dp" | "beta" | "rc";
    architecture?: "arm64" | "amd64";
    mode?: "native" | "container";
    minMemoryMiB?: number;
  };
}
export interface WorkspaceProfile {
  displayName?: NonBlank;
  device?: Key;
  /**
   * Only these project aliases take part. Each value names an environment in that project.
   */
  members: {
    [k: string]: Key;
  };
  /**
   * Opt in selected member aliases to service orchestration for this profile only.
   */
  services?: {
    [k: string]: WorkspaceService;
  };
}
export interface WorkspaceService {
  /**
   * Other services in this profile that must become healthy first.
   *
   * @maxItems 16
   */
  dependsOn?: Key[];
  health?: WorkspaceServiceHealth;
}
export interface WorkspaceServiceHealth {
  type: "process" | "tcp" | "http" | "heartbeat";
  /**
   * TCP and HTTP checks connect only to this port on 127.0.0.1 on the device.
   */
  port?: number;
  /**
   * HTTP path without query parameters or a fragment.
   */
  path?: string;
  /**
   * Top-level JSON field returned by the HTTP endpoint.
   */
  jsonField?: string;
  /**
   * Exact string value required in the selected JSON field.
   */
  expected?: string;
  /**
   * Maximum age of the most recent application heartbeat.
   */
  maxAgeSeconds?: number;
  intervalSeconds?: number;
  /**
   * Startup deadline in seconds.
   */
  timeoutSeconds?: number;
  /**
   * Number of consecutive failures that make a ready service unhealthy.
   */
  retries?: number;
}
export interface InterfaceBinding {
  consumer: Endpoint;
  provider: Endpoint;
}
