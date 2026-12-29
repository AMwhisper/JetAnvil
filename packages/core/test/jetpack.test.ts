import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { EnvironmentPatchV2, TargetV2 } from "@jetanvil/contracts";
import {
  analyzeDependencies,
  checkJetPack,
  jetPackReleases,
  parseObservation,
  type ExpandedEnvironment,
  type Observation,
} from "../src/index.ts";

const sample = parseObservation(
  JSON.parse(
    readFileSync(new URL("../../../examples/yolov8-tensorrt/orin-sample.json", import.meta.url), "utf8"),
  ),
  "orin-sample",
);
const nano = { hardware: "jetson-orin-nano-series", minMemoryMiB: 8192 };
function member(alias: string, settings: EnvironmentPatchV2) {
  const environment: ExpandedEnvironment = { name: "dev", settings, lineage: [], pending: [], origins: {} };
  return { alias, environment };
}
const sdk = (name: string, version?: string) => ({ kind: "sdk" as const, name, version });
const project = (version: string, target: TargetV2 = nano, alias = "main") =>
  member(alias, { target, dependencies: { run: [sdk("CUDA", version)] } });
const pkg = (packageName: string, packageVersion: string) => ({
  packageName,
  packageVersion,
  architecture: "arm64",
});
function device(l4t: string, installed: Observation["installed"] = []): Observation {
  return {
    ...sample,
    deviceId: "local",
    l4t,
    os: undefined,
    installed: [
      pkg("nvidia-l4t-core", (l4t.split(".").length === 2 ? l4t + ".0" : l4t) + "-20250101"),
      ...installed,
    ],
  };
}

it("retains separate BSPs, preview channels and immutable release lines", () => {
  expect(jetPackReleases).toHaveLength(19);
  expect(new Set(jetPackReleases.map((r) => r.jetpack)).size).toBe(17);
  expect(jetPackReleases.filter((r) => r.jetpack === "5.1.5").map((r) => r.l4t)).toEqual([
    "35.6.1",
    "35.6.2",
  ]);
  expect(jetPackReleases.some((r) => ["7.0", "7.1"].includes(r.jetpack))).toBe(false);
  expect(() => jetPackReleases[0]!.hardware.pop()).toThrow();
});

it.each(jetPackReleases)("recognizes $jetpack $channel on $l4t without inventing packages", (release) => {
  const { jetpack, l4t, channel, ubuntu } = release;
  const target = { ...nano, jetpack, channel, l4t, os: "ubuntu", osVersion: ubuntu };
  const members = [member("a", { target })];
  const report = checkJetPack(members, { ...device(l4t), os: "Ubuntu " + ubuntu + ".1 LTS" });
  expect(report).toMatchObject({
    status: "compatible",
    candidates: [release],
    device: { source: "observed", nominalMemoryMiB: 8192, inferred: true, release },
  });
  expect(report.diagnostics.join(" ")).toMatch(/inferred/);
  expect(report.checks[0]).not.toHaveProperty("observed");
  expect(report.device).not.toHaveProperty("installed");
});

it("distinguishes explicit DP, GA and a device-wide channel default", () => {
  const dp = member("second", { target: { jetpack: "6.0", channel: "dp" } });
  const broad = member("first", { target: nano });
  const observed = device("36.2", [pkg("nvidia-jetpack", "6.0+b52")]);
  expect(checkJetPack([broad, dp], observed, nano)).toMatchObject({
    status: "compatible",
    device: { inferred: false, release: { channel: "dp" } },
  });
  expect(checkJetPack([broad], observed, { ...nano, channel: "dp" }).status).toBe("compatible");
  expect(checkJetPack([broad], observed).status).toBe("incompatible");
  expect(checkJetPack([dp], observed, { ...nano, channel: "ga" }).status).toBe("incompatible");
  expect(checkJetPack([broad], undefined, { ...nano, jetpack: "6.0" }).candidates.map((r) => r.l4t)).toEqual([
    "36.3",
  ]);
});

it("intersects stock requirements offline across phases and preserves observed runtime evidence", () => {
  const pair = [
    project(">=12.6, <<13"),
    member("tools", {
      target: nano,
      dependencies: {
        build: [sdk("cuda", "<12")],
        deploy: [sdk("l4t", ">=36.4")],
        run: [{ kind: "library", name: "TensorRT", version: "10.3" }],
        verify: [sdk("cuDNN", "<=9.3"), sdk("jetpack", "6.2.1")],
      },
    }),
  ];
  const offline = checkJetPack(pair);
  expect(offline.status).toBe("offline");
  expect(offline.candidates.map((r) => r.jetpack)).toEqual(["6.2.1"]);
  expect(offline.checks.some((r) => r.phase === "build")).toBe(false);
  expect(offline.checks.every((r) => !r.observed)).toBe(true);
  const missing = checkJetPack(pair, sample);
  expect(missing.status).toBe("unverified");
  expect(missing.checks.filter((r) => r.status === "unverified").map((r) => r.name)).toEqual([
    "cudnn",
    "jetpack",
  ]);
  const observed = checkJetPack(pair, {
    ...sample,
    jetpack: "6.2.1+b38",
    installed: [
      ...sample.installed,
      pkg("libcudnn9-cuda-12", "9.3.0.75-1"),
      pkg("nvidia-jetpack", "6.2.1+b38"),
    ],
  });
  expect(observed.status).toBe("compatible");
  expect(observed.device).toMatchObject({ inferred: false, source: "simulated" });
  expect(observed.checks.filter((c) => c.phase !== "target").map((c) => c.observed)).toEqual([
    "12.6",
    "36.4.4",
    "10.3",
    "9.3",
    "6.2.1",
  ]);
});

it("rejects a shared runtime contradiction offline and identifies the incompatible sibling", () => {
  const pair = [project(">=12.6"), project("<<12.6", nano, "tools")];
  expect(checkJetPack(pair)).toMatchObject({ status: "incompatible", candidates: [] });
  const latest = checkJetPack(pair, sample);
  expect(latest.status).toBe("incompatible");
  expect(latest.checks.find((c) => c.alias === "tools" && c.phase === "run")).toMatchObject({
    observed: "12.6",
    stock: "12.6",
    status: "incompatible",
  });
  expect(
    checkJetPack([project(">=12.6"), project(">=12.6", { hardware: "jetson-orin-nx-series" })]),
  ).toMatchObject({
    status: "incompatible",
    candidates: [],
  });
});

it("keeps independent compute upgrades separate from stock release defaults", () => {
  const project6 = [project(">=12.6", { ...nano, jetpack: "6.0", l4t: "36.3.0" })];
  expect(checkJetPack(project6).status).toBe("incompatible");
  const actual = checkJetPack(project6, device("36.3", [pkg("cuda-cudart-12-6", "12.6.68-1")]));
  expect(actual).toMatchObject({ status: "compatible", candidates: [] });
  expect(actual.checks.at(-1)).toMatchObject({ observed: "12.6", stock: "12.2" });
  expect(actual.checks.at(-1)?.message).toMatch(/differs/);
});

it.each([
  { architecture: "amd64" },
  { mode: "container" as const },
  { compatible: ["nvidia,p3767-0004"] },
  { l4t: "36.3" },
  { jetpack: "6.2" },
  { jetpack: "6.2", installed: [...sample.installed, pkg("nvidia-jetpack", "6.2.1+b38")] },
  { installed: [...sample.installed, sample.installed[0]!] },
  { installed: [...sample.installed, { ...pkg("foreign", "1"), architecture: "amd64" }] },
])("rejects contradictions or insufficient device capacity %#", (change) => {
  expect(checkJetPack([project(">=12")], { ...sample, ...change }).status).toBe("incompatible");
});

it.each([
  { inventory: "partial" as const },
  { compatible: ["nvidia,p3767-0004", "nvidia,p3767-0005"] },
  { compatible: ["nvidia,p3768-0000"], model: "Unknown", memoryMiB: undefined },
  { installed: sample.installed.filter((p) => p.packageName !== "nvidia-l4t-core") },
  { installed: [...sample.installed, pkg("cuda-cudart-12-2", "12.2.140-1")] },
  { os: "Ubuntu 24.04 LTS" },
  device("99.1.1"),
])("requires unambiguous observed evidence %#", (change) => {
  expect(checkJetPack([project(">=12")], { ...sample, ...change }).status).toBe("unverified");
});

it.each(["~=12.6", "12.6.68", ">=x", "12.6.*"])(
  "avoids inferring unsupported component precision %s",
  (version) => {
    expect(checkJetPack([project(version)], sample).status).toBe("unverified");
  },
);

it("does not use ordinary drivers or isolated libraries as shared runtime evidence", () => {
  const unmeasured = device("36.4.4", [
    pkg("nvidia-l4t-cuda", "36.4.4-1"),
    pkg("cuda-toolkit-12-6", "12.6.68-1"),
  ]);
  expect(checkJetPack([project("12.6")], unmeasured).checks.at(-1)).toMatchObject({
    status: "unverified",
    stock: "12.6",
    observed: undefined,
  });
  const local = member("local", {
    target: nano,
    isolation: { native: { mode: "private" } },
    dependencies: {
      run: [{ kind: "library", name: "cuda", version: "12.6" }],
    },
  });
  expect(checkJetPack([local], sample).status).toBe("unverified");
});

it("ignores workstation-only dependencies and includes target builds", () => {
  const amd = member("app", {
    target: { architecture: "amd64" },
    dependencies: { run: [sdk("CUDA", ">=11")] },
  });
  expect(checkJetPack([amd], sample).status).toBe("not-applicable");
  expect(checkJetPack([member("generic", { dependencies: { build: [sdk("CUDA")] } })]).status).toBe(
    "not-applicable",
  );
  const builder = member("builder", {
    build: { location: "target" },
    dependencies: { build: [sdk("CUDA", ">=13")] },
  });
  expect(checkJetPack([builder], sample).status).toBe("incompatible");
});

it("normalizes BSP zero patches before comparing a shared system", () => {
  const plans = ["36.3", "36.3.0"].map((l4t, i) => ({
    projectId: String(i),
    environment: "dev",
    settings: { target: { l4t } },
  }));
  expect(analyzeDependencies(plans)).toEqual([]);
});
