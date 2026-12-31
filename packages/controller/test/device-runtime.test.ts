import assert from "node:assert/strict";
import { test } from "vitest";
import { deviceRuntime } from "../src/device-runtime.ts";

const request = { imports: ["gxipy", "cv2"], packages: ["libopencv-dev"] };
const answer = {
  python: "3.12.3",
  machine: "aarch64",
  glibc: "2.39",
  l4t: "39.2.0",
  freeBytes: 5,
  ros: { humble: [], jazzy: ["cv_bridge", "rclpy"] },
  imports: [
    { name: "gxipy", status: "missing", error: "No module named 'gxipy'" },
    { name: "cv2", status: "ready", version: "4.10.0" },
  ],
  packages: [{ name: "libopencv-dev", candidate: "4.8.0-4-g18251aa" }],
};

test("accepts what the Runner reports about the asked names", () => {
  assert.deepEqual(deviceRuntime(answer, request), answer);
  assert.deepEqual(
    deviceRuntime(
      { python: "3.8.10", machine: "aarch64", imports: [], packages: [], aptUnavailable: true },
      request,
    ),
    {
      python: "3.8.10",
      machine: "aarch64",
      imports: [],
      packages: [],
      aptUnavailable: true,
      ros: {},
    },
  );
  const strange = { jazzy: ["rclpy", "../x", 4], "../x": ["a"], Humble: ["b"], iron: "rclpy" };
  assert.deepEqual(deviceRuntime({ ...answer, ros: strange }, request).ros, { jazzy: ["rclpy"] });
  assert.deepEqual(deviceRuntime({ ...answer, ros: ["jazzy"] }, request).ros, {});
});

test("rejects names that were not asked for and malformed values", () => {
  for (const change of [
    { python: "2.7" },
    { machine: "" },
    { imports: [{ name: "os", status: "ready" }] },
    { imports: [{ name: "cv2", status: "maybe" }] },
    { imports: [{ name: "cv2", status: "failed", error: "a\nb" }] },
    { packages: [{ name: "other" }] },
    { packages: [{ name: "libopencv-dev", candidate: 4 }] },
    { packages: undefined },
  ])
    assert.throws(
      () => deviceRuntime({ ...answer, ...change }, request),
      /Unexpected SSH Runner answer/,
      JSON.stringify(change),
    );
  assert.throws(() => deviceRuntime(null, request), /Unexpected/);
});
