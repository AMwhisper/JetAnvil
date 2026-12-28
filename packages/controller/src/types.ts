import type { TaskName } from "@jetanvil/core";

export type ExecutionStatus = "running" | "canceling" | "succeeded" | "failed" | "canceled";
export type TaskStatus = "pending" | "running" | "succeeded" | "failed" | "skipped" | "blocked" | "canceled";
export type TaskExecution = {
  id: TaskName;
  status: TaskStatus;
  startedAt?: number;
  finishedAt?: number;
  exitCode?: number | null;
  signal?: string | null;
  reason?: string;
};
export type LogLine = {
  sequence: number;
  timestamp: number;
  task?: TaskName;
  stream: "stdout" | "stderr" | "system";
  text: string;
};
export type Execution = {
  id: string;
  project: string;
  environment: string;
  requested: readonly TaskName[];
  status: ExecutionStatus;
  startedAt: number;
  finishedAt?: number;
  tasks: readonly TaskExecution[];
  logs: readonly LogLine[];
  droppedLogs: number;
  error?: string;
};
