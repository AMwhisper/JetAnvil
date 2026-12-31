import type { ProjectPlan, PythonSetupPlan } from "@jetanvil/controller";
import { expect, it } from "vitest";
import { setupProgress, setupReview } from "../src/setup-review.ts";

const projectId = "0194c12a-2d17-4c88-b827-93a0c93bb840";
const lockDigest = "4".repeat(64);
const packages = [
  { name: "demo-pkg", version: "1.2", sha256: "1".repeat(64) },
  { name: "helper", version: "2.0", sha256: "2".repeat(64) },
];
const pythonEnvironment = {
  mode: "isolated" as const,
  source: "pypi" as const,
  requirements: ["demo-pkg>=1"],
  lock: { pythonVersion: "3.12.3", platform: "linux-aarch64", packages },
};
const setup: PythonSetupPlan = {
  request: { projectId, environment: "web", ...pythonEnvironment },
  target: { machine: "aarch64", python: "3.12.3", glibc: [2, 39] },
  wheels: packages.map((pkg) => {
    const filename = pkg.name.replace("-", "_") + "-" + pkg.version + "-py3-none-any.whl";
    return { ...pkg, size: 1500, filename, url: "https://files.pythonhosted.org/packages/ab/" + filename };
  }),
  imports: ["demo_pkg"],
  downloadBytes: 3000,
  freeBytes: 1_500_000_000,
};
const plan: ProjectPlan = {
  projectId,
  environment: "web",
  directory: ".jetanvil/projects/" + projectId + "/web",
  binding: { kind: "locked", pythonEnvironment, lockDigest },
  current: false,
  previous: null,
  needed: [0],
  removed: [],
  files: ["start.py", "data.txt"].map((path) => ({
    path,
    size: 80,
    executable: false,
    sha256: "3".repeat(64),
  })),
};
const input: Parameters<typeof setupReview>[0] = {
  name: "Autoaim_2026",
  host: "orin-nano",
  plan,
  setup,
  fit: { packages: [{ name: "demo-pkg", here: "1.0", there: "1.2" }], sdks: [] },
  entry: "start.py",
  args: ["--verbose", "--token", "abc123"],
  env: { MODE: "private" },
  pages: [{ name: "Replay", open: "vscode", port: 5000 }],
};

it("reviews the exact target, file changes, packages, imports and launch in one approval", () => {
  const review = setupReview(input);
  expect(review.title).toContain("Autoaim_2026 · web on orin-nano");
  expect(review.option).toMatchObject({ act: "start", label: "Set Up and Run" });
  expect(review.actions).toEqual([]);
  expect(review.option.description).toContain("Install 2 packages · 3 KB download");
  expect(review.details.every((row) => !row.act)).toBe(true);
  const text = JSON.stringify(review);
  for (const field of [
    "~/" + plan.directory + "/current",
    "First deployment",
    "1 upload (80 B) · 1 reused",
    "Upload",
    "start.py",
    "Reuse file",
    "data.txt",
    "Python 3.12.3",
    "linux-aarch64 · glibc 2.39",
    "PyPI",
    "Download",
    "3 KB",
    "Estimated unpacked size · Unknown",
    "Available space · 1.5 GB",
    "jetanvil.lock",
    lockDigest,
    "Direct · demo-pkg",
    "1.0 → 1.2",
    "Transitive · helper",
    "2.0",
    ...setup.wheels.flatMap((wheel) => [wheel.sha256, wheel.filename]),
    "Import checks",
    "demo_pkg",
    "python -B -u start.py --verbose --token •••",
    "MODE",
    "Forward on run",
    "Replay · Device port 5000",
    "Open in VS Code",
  ])
    expect(text).toContain(field);
  expect(text).not.toMatch(/abc123|private|pythonhosted/);
});

it("requires an explicit choice for missing SDKs and calls out pinned yanked wheels", () => {
  const review = setupReview({
    ...input,
    originalLock: "a".repeat(64),
    launch: { source: "default", args: [] },
    running: { pid: 73, mode: "debug", releaseId: "e".repeat(64) },
    setup: { ...setup, wheels: setup.wheels.map((w) => ({ ...w, yanked: true })) },
    fit: {
      ...input.fit,
      sdks: [{ name: "Galaxy", module: "gxipy", status: "missing", at: { path: "camera.py", line: 3 } }],
    },
  });
  expect(review.option.act).toBeUndefined();
  expect(review.option.description).toContain("Install 2 packages · 3 KB download");
  expect(review.actions).toMatchObject([
    { act: "start", label: "Run Anyway" },
    { act: "arguments", label: "Arguments", description: "None" },
  ]);
  const text = JSON.stringify(review);
  for (const field of [
    "Galaxy · import gxipy",
    "camera.py:3",
    "prevent startup",
    "Yanked wheel",
    "Update pins",
    "Debug session · PID 73 · Release eeeeeeeeeeee",
    "Stop after verification",
  ])
    expect(text).toContain(field);
});

it("distinguishes offline lock provenance, reuse and mismatched deployment targets", () => {
  const review = setupReview({
    ...input,
    plan: {
      ...plan,
      binding: { kind: "locked", pythonEnvironment, lockDigest, lockSource: "wheelhouse" },
      current: true,
      previous: "a".repeat(64),
      needed: [],
    },
    originalLock: lockDigest,
    setup: { ...setup, wheels: [], downloadBytes: 0, expandedBytes: 0 },
  });
  const text = JSON.stringify(review);
  for (const field of [
    "Keep current pins",
    "~/.jetanvil/wheels (offline)",
    "Reuse release",
    "Reuse environment",
    "0 B",
  ])
    expect(text).toContain(field);
  expect(text).not.toContain("Install 2 packages");
  const changed = { ...setup, request: { ...setup.request, source: "wheelhouse" as const } };
  expect(() => setupReview({ ...input, setup: changed })).toThrow(/Review setup again/);
  for (const mismatch of [{ projectId: "other" }, { environment: "dev" }, { binding: undefined }])
    expect(() => setupReview({ ...input, plan: { ...plan, ...mismatch } })).toThrow(/Review setup again/);
});

it("reports package position, measured or unknown size, cache hits and rechecking", () => {
  const wheel = { name: "helper", index: 1, total: 2 };
  expect(setupProgress({ ...wheel, phase: "fetch" }, setup)).toBe("Downloading 2 of 2 · helper · 2 KB");
  const offline: PythonSetupPlan = {
    ...setup,
    request: { ...setup.request, source: "wheelhouse" },
    wheels: setup.wheels.map((w) => ({ ...w, size: undefined, url: "" })),
  };
  expect(setupProgress({ ...wheel, phase: "fetch" }, offline)).toBe("Reading 2 of 2 · helper · Unknown");
  expect(
    setupProgress(
      { ...wheel, phase: "verified", bytes: 512, reused: true, expandedBytes: 900, freeBytes: 99 },
      setup,
    ),
  ).toBe("Reused 2 of 2 · helper · 512 B");
  expect(setupProgress({ phase: "install", total: 0, imports: ["demo_pkg"], expandedBytes: 0 }, setup)).toBe(
    "Checking the installed environment and testing imports",
  );
});

it("offers a host-only argument editor and previews the selected preset with the device ROS environment", () => {
  const review = setupReview({
    ...input,
    launch: { source: "preset", preset: "replay", args: ["--video", "night run.mp4", "--token=abc123"] },
    ros2: { distribution: "jazzy", domainId: 0 },
  });
  expect(review.actions).toMatchObject([
    {
      act: "arguments",
      label: "Arguments",
      description: "--video 'night run.mp4' --token=•••",
      detail: "Preset replay. Select this row to edit them.",
    },
  ]);
  expect(review.details).toContainEqual(
    expect.objectContaining({ label: "ROS 2", description: "jazzy · Domain ID 0" }),
  );
  const text = JSON.stringify(review);
  expect(text).toContain("python -B -u start.py --video 'night run.mp4' --token=•••");
  expect(text).not.toMatch(/--verbose|abc123/);
  const own = setupReview({ ...input, args: undefined, launch: { source: "own", args: ["--loop"] } });
  expect(own.actions[0]?.detail).toContain("Your own arguments");
  expect(own.details.some((row) => row.label === "ROS 2")).toBe(false);
});

it("estimates space conservatively without refusing a potentially cached download", () => {
  const large = { ...setup, downloadBytes: 3_500_000_000, freeBytes: 3_000_000_000 };
  const review = (patch: Partial<PythonSetupPlan>) =>
    setupReview({ ...input, setup: { ...large, ...patch } });
  const small = review({});
  expect(small.option.description).toContain("3.5 GB download");
  expect(small.option.detail).toContain("Low disk space.");
  expect(small.option.act).toBe("start");
  expect(small.details[0]?.description).toContain("full download exceeds");
  expect(small.details[0]?.detail).toContain("cached wheels");
  expect(review({ freeBytes: 10_000_000_000 }).details[0]?.description).toContain("three times");
  expect(review({ freeBytes: 10_500_000_000 }).option.detail).not.toContain("Low disk space.");
  expect(review({ freeBytes: undefined }).option.detail).not.toContain("Low disk space.");
  expect(review({ downloadBytes: undefined }).option.description).toContain("Download size unknown");
  expect(review({ downloadBytes: 0, expandedBytes: 6_300_000_000 }).details[0]?.description).toContain(
    "Unpacking alone",
  );
  expect(
    review({ downloadBytes: 0, expandedBytes: 2_000, freeBytes: 4_000 }).details[0]?.description,
  ).toContain("cache and unpacked");
  const ready = review({ wheels: [], downloadBytes: 0, expandedBytes: 0, freeBytes: 0 });
  expect(ready.option.description).toContain("Reuse environment · No download");
  expect(ready.option.detail).not.toContain("Low disk space.");
});
