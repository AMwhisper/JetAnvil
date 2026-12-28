import { it, expect } from "vitest";
import {
  analyzeDependencies,
  environmentFingerprint,
  isolationPlan,
  planRevision,
  type EnvironmentRequest,
  type RevisionCheck,
} from "../src/index.ts";
function python(
  projectId: string,
  version: string,
  mode: "system" | "isolated" | "system-site" = "isolated",
  name = "Demo_pkg",
): EnvironmentRequest {
  return {
    projectId,
    environment: "dev",
    settings: { dependencies: { run: [{ kind: "python", name, version }] }, isolation: { python: { mode } } },
  };
}
const status = (...args: EnvironmentRequest[]) => analyzeDependencies(args)[0]?.status;
it("isolates disjoint normalized names only when scopes permit", () => {
  expect(status(python("a", ">=1.24,<2.0"), python("b", ">=2", "isolated", "demo.pkg"))).toBe("Isolated");
  expect(status(python("a", ">=1.24,<2.0"), python("a", ">=2"))).toBe("Conflict");
  expect(status(python("a", ">=2,<2"))).toBe("Conflict");
  expect(status(python("a", "<=1"), python("a", "==1.0"))).toBe("Unresolved");
  expect(status(python("a", "<1.9"), python("b", ">=1.10"))).toBe("Isolated");
  expect(status(python("a", ">=2", "system-site"), python("b", "<2"))).toBe("Needs review");
  expect(status(python("a", "~=1.4"))).toBe("Needs review");
  expect(status({ ...python("a", "<2", "system"), protected: true }, python("b", ">=2", "system"))).toBe(
    "Blocked",
  );
  expect(isolationPlan({})).toMatchObject({ python: "isolated", allowSystemChanges: false });
});
it("checks shared platform constraints across profiles and retained installations", () => {
  const a = python("a", "==1"),
    b = python("b", "==1");
  a.settings.target = { jetpack: "6.2.1" };
  b.settings.target = { jetpack: "6.1" };
  expect(status(a, { ...b, protected: true })).toBe("Blocked");
});
const evidence = {
  resolutionDigest: "a",
  sharedLibraries: { a: "1", b: "2" },
  interfaces: {},
  builderVersion: "1",
};
const fp = environmentFingerprint(evidence);
it("hashes only relevant evidence and distinguishes changes in ABI, not ordering", () => {
  expect(environmentFingerprint({ ...evidence, sharedLibraries: { b: "2", a: "1" } })).toBe(fp);
  expect(environmentFingerprint({ ...evidence, interpreter: { identity: "python", abi: "cp310" } })).not.toBe(
    fp,
  );
});
const active = {
  releaseId: "R2",
  environment: "dev",
  deviceId: "edge",
  projectId: "a",
  source: "simulated" as const,
  environmentFingerprint: fp,
  manifestDigest: "b",
};
const candidate = { ...active, releaseId: "R1", manifestDigest: "a" };
const check: RevisionCheck = {
  active,
  candidate,
  runningReleaseId: "R2",
  verifiedManifestDigest: "a",
  observedEnvironmentFingerprint: fp,
  sharedState: "compatible",
  data: "compatible",
};
it("separates release, environment, running process and peak space", () => {
  expect(planRevision("rollback", check)).toMatchObject({
    status: "Ready",
    restartRequired: true,
    retain: "R2",
    environmentAction: "Verify and reuse",
  });
  expect(planRevision("update", { ...check, freeBytes: 10, additionalBytes: 11 }).status).toBe("Blocked");
  expect(planRevision("update", check).status).toBe("Needs review");
  expect(planRevision("rollback", { ...check, observedEnvironmentFingerprint: undefined }).status).toBe(
    "Needs review",
  );
});
const invalid: Partial<RevisionCheck>[] = [
  { sharedState: "conflict" },
  { data: "irreversible" },
  { verifiedManifestDigest: "changed" },
  { candidate: { ...candidate, source: "observed" } },
  { candidate: { ...candidate, deviceId: "other" } },
  { candidate: { ...candidate, environmentFingerprint: "different" } },
];
it.each(invalid)("blocks unsafe rollback %#", (change) =>
  expect(planRevision("rollback", { ...check, ...change }).status).toBe("Blocked"),
);
