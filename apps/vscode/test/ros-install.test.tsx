import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { RosInstallResult } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import type { ProjectDelivery } from "../src/project-delivery.ts";
import { RosInstallation } from "../src/ros-install.ts";
import { RosInstallation as Panel } from "../webview-ui/ros-install.tsx";

const digest = "d".repeat(64);
const plan: RosInstallResult = {
  status: "planned",
  architecture: "arm64",
  distribution: "jazzy",
  managed: false,
  digest,
  packages: ["ros-jazzy-rclpy=7.1.1"],
  bytes: 256,
};
const project = (settings: object = {}) =>
  ({
    ros: { view: { distribution: "jazzy" } },
    settings: { isolation: { system: { allowChanges: true } }, ...settings },
  }) as unknown as ProjectDelivery;
const intent = { type: "rosInstall", action: "plan" } as const;
const install = { type: "rosInstall", action: "install", digest } as const;
const signal = new AbortController().signal;
const client = () => ({ manageRos: vi.fn(async () => plan) });

it("accepts only current actions and takes the distribution from the saved project", () => {
  expect(parseMessage({ ...install, revision: 4, distribution: "other", command: "ignored" }, 4)).toEqual(
    install,
  );
  expect(parseMessage({ ...install, revision: 3 }, 4)).toBeUndefined();
  expect(parseMessage({ ...install, revision: 4, digest: "stale" }, 4)).toBeUndefined();
  expect(parseMessage({ ...install, revision: 4, action: "remove" }, 4)).toBeUndefined();
});
it("binds the plan to a live connection and project, and discards it on change", async () => {
  const ros = new RosInstallation(),
    device = client(),
    delivery = project();
  ros.view(delivery, device, "provider");
  await ros.run(delivery, device, intent, signal, vi.fn());
  expect(ros.review(delivery, device, digest)).toEqual(plan);
  expect(() => ros.review(delivery, client(), digest)).toThrow(/Preview/);
  expect(() => ros.review(project(), device, digest)).toThrow(/Preview/);
  expect(() => ros.review(delivery, device, "e".repeat(64))).toThrow(/Preview/);
  const pending = ros.run(delivery, device, install, signal, vi.fn());
  expect(() => ros.review(delivery, device, digest)).toThrow(/Preview/);
  ros.clear();
  await expect(pending).rejects.toThrow(/changed/);
  expect(ros.view(delivery, device, "provider")?.result).toBeUndefined();
});
it.each([
  { lock: { mode: "frozen" } },
  { isolation: { strategy: "container" } },
  { isolation: { system: { allowChanges: false } } },
])("shows preview network use and enforces restricted policies in the host", async (settings) => {
  const ros = new RosInstallation(),
    device = client(),
    delivery = project(settings);
  ros.view(delivery, device, "provider");
  await ros.run(delivery, device, intent, signal, vi.fn());
  const view = ros.view(delivery, device, "provider")!;
  expect(view.blocked).toBeTruthy();
  const html = renderToStaticMarkup(<Panel view={view} busy={false} disabled={false} send={() => {}} />);
  expect(html).toContain("Preview contacts GitHub");
  expect(html).toContain("ros-jazzy-rclpy=7.1.1");
  expect(html).toMatch(/disabled=""[^>]*>Install ROS 2/);
  await expect(ros.run(delivery, device, install, signal, vi.fn())).rejects.toThrow(/Preview/);
  expect(device.manageRos).toHaveBeenCalledTimes(1);
});
