import { fields, id } from "./jobs.ts";

export const managerMethods = ["session.status", "session.control"] as const;
export type ManagerControl = { action: "start" | "stop"; expected: string };
export type ManagerStatus = {
  state: "available" | "missing" | "temporary" | "blocked";
  reason:
    "standard" | "no-manager" | "temporary" | "occupied" | "busy" | "unsupported" | "foreign" | "unverified";
  change: "start" | "stop" | null;
  token: string | null;
  remainingSeconds: number | null;
};

export function managerControl(value: unknown): ManagerControl {
  if (
    !fields(value, ["action", "expected"]) ||
    (value.action !== "start" && value.action !== "stop") ||
    !id(value.expected)
  )
    throw Error("Refresh the SSH user session before changing it.");
  return { action: value.action, expected: value.expected };
}

export function managerStatus(value: unknown): ManagerStatus {
  const invalid = () => Error("Invalid SSH user session observation.");
  if (!fields(value, ["state", "reason", "change", "token", "remainingSeconds"])) throw invalid();
  const { state, reason, change, token, remainingSeconds } = value;
  if (state === "temporary") {
    if (
      !id(token) ||
      typeof remainingSeconds !== "number" ||
      !Number.isInteger(remainingSeconds) ||
      remainingSeconds < 0 ||
      remainingSeconds > 1500 ||
      (reason !== "temporary" && reason !== "occupied" && reason !== "busy") ||
      change !== (reason === "temporary" ? "stop" : null)
    )
      throw invalid();
    return { state, reason, change: reason === "temporary" ? "stop" : null, token, remainingSeconds };
  }
  if (remainingSeconds !== null) throw invalid();
  if (state === "missing" && reason === "no-manager" && change === "start" && id(token))
    return { state, reason, change, token, remainingSeconds };
  if (token !== null || change !== null) throw invalid();
  if (
    (state === "available" && reason === "standard") ||
    (state === "blocked" &&
      (reason === "unsupported" || reason === "foreign" || reason === "occupied" || reason === "unverified"))
  )
    return { state, reason, change, token, remainingSeconds };
  throw invalid();
}
