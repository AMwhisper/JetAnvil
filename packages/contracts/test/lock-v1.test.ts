import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";
import schema from "../../../contracts/lock/v1.schema.json" with { type: "json" };
import { validateLockStructure, type LockV1 } from "../src/index.js";

const check = new Ajv2020({ strict: true, ownProperties: true }).compile(schema);
const sha = "f".repeat(64);

// Structural fixture only. Core validates graph references and recomputes digests.
const lock = {
  lockVersion: 1,
  projectId: "12345678-1234-4234-8234-123456789abc",
  generator: { name: "jetanvil", version: "1.0", resolverVersion: "1", normalizationVersion: 1 },
  sources: {
    registry: { kind: "registry", snapshotId: "registry:sha256:" + sha },
    python: { kind: "python", url: "https://example.org/simple/" },
  },
  targets: {
    orin: {
      hardware: "jetson-orin-nano-series",
      architecture: "arm64",
      jetpack: "6.2.1",
      l4t: "36.4.4",
      executionMode: "native",
      pythonAbi: "cp310",
      rosDistribution: "humble",
    },
  },
  packages: {
    hello: {
      ecosystem: "python",
      name: "hello",
      version: "1.0",
      sourceRef: "python",
      artifactRefs: ["wheel"],
    },
    data: {
      ecosystem: "deb",
      name: "data",
      version: "1:1.2+dfsg-1",
      sourceRef: "registry",
      artifactRefs: ["deb"],
    },
  },
  artifacts: {
    wheel: {
      filename: "hello-1.0-py3-none-any.whl",
      type: "wheel",
      sourceRef: "python",
      sha256: sha,
      size: 12,
    },
    deb: {
      filename: "data_1.2+dfsg-1_arm64.deb",
      type: "deb",
      sourceRef: "registry",
      sha256: "1".repeat(64),
      size: 42,
    },
  },
  resolutions: {
    dev: {
      environment: "dev",
      targetRef: "orin",
      requirementsDigest: sha,
      isolation: { strategy: "native", python: "isolated" },
      roots: { run: ["hello", "data"] },
      providers: [],
      packageRefs: ["hello", "data"],
      dependencies: [],
      digest: sha,
    },
  },
  integrity: { algorithm: "sha256", digest: sha },
} satisfies LockV1;

it("accepts the published lock contract without mutating the document", () => {
  const input = structuredClone(lock);
  expect(check(input)).toBe(true);
  const result = validateLockStructure(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  const typed: LockV1 = result.value;
  expect(typed).toStrictEqual(lock);
});

const invalid = [
  { ...lock, lockVersion: 2 },
  { ...lock, projectId: "local-folder" },
  { ...lock, deviceId: "local" },
  { ...lock, sources: { a: { kind: "sdk" } } },
  { ...lock, sources: { a: { kind: "python", url: "https://user:pass@example.org/" } } },
  { ...lock, sources: { a: { kind: "python", url: "https://example.org/?token=abc" } } },
  { ...lock, targets: { orin: { ...lock.targets.orin, sshHost: "host" } } },
  { ...lock, targets: { orin: { ...lock.targets.orin, jetpack: 6.2 } } },
  { ...lock, packages: { prototype: lock.packages.hello } },
  { ...lock, packages: { hello: { ...lock.packages.hello, version: ">=1.0" } } },
  { ...lock, packages: { hello: { ...lock.packages.hello, installed: true } } },
  { ...lock, packages: { hello: { ...lock.packages.hello, artifactRefs: [] } } },
  { ...lock, artifacts: { wheel: { ...lock.artifacts.wheel, filename: "../data" } } },
  { ...lock, artifacts: { wheel: { ...lock.artifacts.wheel, size: 2 ** 53 } } },
  { ...lock, artifacts: { wheel: { ...lock.artifacts.wheel, sha256: "x".repeat(64) } } },
  { ...lock, resolutions: {} },
  { ...lock, resolutions: { dev: { ...lock.resolutions.dev, packageRefs: ["hello", "hello"] } } },
  { ...lock, resolutions: { dev: { ...lock.resolutions.dev, isolation: { strategy: "auto" } } } },
  { ...lock, resolutions: { dev: { ...lock.resolutions.dev, roots: { install: ["hello"] } } } },
  { ...lock, integrity: { algorithm: "sha256", digest: "" } },
];

it.each(invalid)("rejects malformed or device-specific lock data %#", (value) => {
  expect(check(value)).toBe(false);
  const result = validateLockStructure(value);
  if (result.ok) throw new Error("Unexpected valid lock");
  expect(result.issues.length).toBeGreaterThan(0);
});
