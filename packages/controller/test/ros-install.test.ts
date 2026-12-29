import { expect, it } from "vitest";
import { rosInstallResult } from "../src/ros-install.ts";
const request = { action: "plan", distribution: "jazzy" } as const;
const report = {
  status: "planned",
  architecture: "arm64",
  distribution: "jazzy",
  managed: false,
  packages: ["libfmt9=9.1.0+ds1-2", "ros-jazzy-rclpy=1:7.1.1-1noble"],
  digest: "e".repeat(64),
  bytes: 320,
};
it("requires exactly the approved receipt and rejects an unrelated ready response", () => {
  expect(rosInstallResult(request, report)).toEqual(report);
  const receipt = { ...report, status: "ready", managed: true };
  const install = { ...request, action: "install", digest: report.digest } as const;
  expect(rosInstallResult(install, receipt)).toEqual(receipt);
  expect(() => rosInstallResult(install, { ...receipt, digest: "f".repeat(64) })).toThrow(/Invalid/);
  expect(() => rosInstallResult(install, { ...receipt, managed: false })).toThrow(/Invalid/);
});
it.each([
  { architecture: "amd64" },
  { distribution: "humble" },
  { packages: [] },
  { packages: ["one=1", "one=2"] },
  { packages: ["unsafe=1\nset"] },
  { bytes: -1 },
  { bytes: 2 ** 30 },
  { managed: true },
])("discards malformed or incompatible package plans", (patch) => {
  expect(() => rosInstallResult(request, { ...report, ...patch })).toThrow(/Invalid/);
});
