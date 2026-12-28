// Generated from contracts/local/v1.schema.json by npm run generate.

export type DirectoryURI = string;
export type DeviceId = string;

/**
 * Machine-local bindings keyed by workspace UUID. Store outside the repository.
 */
export interface LocalSettingsV1 {
  version: 1;
  workspaces?: {
    [k: string]: LocalBindings;
  };
}
export interface LocalBindings {
  /**
   * Project UUID to a directory URI on the workspace host.
   */
  projects?: {
    [k: string]: DirectoryURI;
  };
  /**
   * Logical slot to a local device inventory ID. Credentials remain outside these settings.
   */
  devices?: {
    [k: string]: DeviceId;
  };
}
