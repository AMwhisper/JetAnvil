import type { Execution } from "@jetanvil/controller";
import type { Explanation, LifecyclePlan, TaskName, ProjectIssue, Device } from "@jetanvil/core";
import type { DeviceReport } from "@jetanvil/core";
export type { DeviceReport };

export type DeviceId = "local" | "orin-sample";
export type Discovery = {
  busy?: "discover" | "inspect";
  devices: { id: DeviceId; label: string; architecture: string; model?: string }[];
  error?: string;
  allowed: boolean;
};

export type Scenario = "first" | "after-release" | "repeat" | "model-changed";
export type Source =
  | { kind: "none" }
  | { kind: "simulation"; scenario: Scenario }
  | { kind: "imported"; label: string }
  | { kind: "runner"; deviceId: DeviceId };
export type Binding =
  | Exclude<Source, { kind: "imported" | "runner" }>
  | { kind: "runner"; deviceId: DeviceId; observation: unknown; facts?: unknown }
  | {
      kind: "imported";
      label: string;
      device: unknown;
      inputs?: unknown;
      facts?: unknown;
    };
export type Tab = "plan" | "dependencies" | "configuration" | "execution" | "device";
export type Field = { path: string; value: string; origin?: string; line?: number; column?: number };
export type Preview = {
  plan: LifecyclePlan;
  report?: DeviceReport;
  explanations: Record<string, Explanation>;
  fields: Field[];
  lineage: readonly string[];
  device?: { source: Device["source"]; engine?: Device["engine"]; deviceId?: string };
};
export type PreviewRequest = {
  id: number;
  yaml: string;
  environment: string;
  tasks: TaskName[];
  binding: Binding;
};
export type PreviewReply = { id: number; result: Preview } | { id: number; error: string };

export type ViewState = {
  revision: number;
  project: string;
  environment: string;
  environments: string[];
  environmentDetails?: Record<string, string>;
  available: TaskName[];
  requested: TaskName[];
  source: Source;
  discovery?: Discovery;
  tab: Tab;
  dirty: boolean;
  loading: boolean;
  error?: string;
  issues?: readonly ProjectIssue[];
  preview?: Preview;
  execution?: Execution;
  canExecute?: boolean;
  executionHint?: string;
};
export type HostMessage =
  | { type: "state"; state: ViewState }
  | { type: "progress"; state: Pick<ViewState, "revision" | "execution" | "canExecute" | "executionHint"> };
export type ViewMessage =
  | { type: "ready" }
  | { type: "execute" }
  | { type: "cancel"; id: string }
  | { type: "showLogs" }
  | { type: "environment"; name?: string }
  | { type: "discover" }
  | { type: "inspect"; deviceId: DeviceId }
  | { type: "cancelProbe" }
  | { type: "source" }
  | { type: "scenario"; scenario: Scenario }
  | { type: "tasks"; tasks: TaskName[] }
  | { type: "tab"; tab: Tab }
  | { type: "refresh" }
  | { type: "openYaml"; path?: string; revision: number };

export const scenarioLabels: Record<Scenario, string> = {
  first: "First deployment",
  "after-release": "Release packages installed",
  repeat: "Repeat deployment",
  "model-changed": "Model changed",
};
