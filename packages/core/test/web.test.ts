import { expect, it } from "vitest";
import { isWebPath, parseProjectV2, webApps } from "../src/index.ts";

const parse = (config: object) =>
  parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { id: "0194c12a-2d17-4c88-b827-93a0c93bb840", name: "Video replay" },
      ...config,
    }),
  ).environments;

it("provides opt-in defaults without turning legacy debug settings into forwarded ports", () => {
  expect(webApps({ debug: { web: true } })).toEqual([]);
  const project = parse({ web: { apps: { replay: { port: 5000 } } } });
  expect(webApps(project.get("default")!.settings)).toEqual([
    {
      id: "replay",
      type: "existing",
      name: "replay",
      port: 5000,
      protocol: "http",
      path: "/",
      routes: {},
      forward: "manual",
      open: "manual",
      readiness: "tcp",
    },
  ]);
});

it("merges routes, overrides individual fields and preserves explicit disabling", () => {
  const defaults = { web: { apps: { replay: { port: 5000, routes: { feed: "/video_feed" } } } } };
  const environments = {
    dev: { web: { apps: { replay: { routes: { info: "/status" }, forward: "onRun", open: "vscode" } } } },
    prod: { extends: "dev", web: { apps: { replay: { enabled: false }, dashboard: { port: 5000 } } } },
  };
  const project = parse({ defaults, environments, defaultEnvironment: "dev" });
  expect(webApps(project.get("dev")!.settings)).toMatchObject([
    { port: 5000, forward: "onRun", open: "vscode", routes: { feed: "/video_feed", info: "/status" } },
  ]);
  expect(webApps(project.get("prod")!.settings)).toMatchObject([{ id: "dashboard", port: 5000 }]);
  expect(project.get("dev")!.origins["/web/apps/replay/port"]).toBe("/defaults/web/apps/replay/port");
});

it("rejects missing or duplicated ports after inheritance and validates local data", () => {
  expect(() => parse({ web: { apps: { missing: {} } } })).toThrow("/web/apps/missing/port");
  expect(() =>
    parse({
      defaults: { web: { apps: { first: { port: 5000 } } } },
      environments: { dev: { web: { apps: { second: { port: 5000 } } } } },
    }),
  ).toThrow("/environments/dev/web/apps/second/port");
  expect(() => webApps({ web: { apps: { local: { port: -10 } } } })).toThrow("/web/apps/local/port");
});

it("keeps all entry points on the forwarded origin", () => {
  for (const path of ["/", "/docs/", "/.well-known/status.json", "/a/~user/v1-2"])
    expect(isWebPath(path)).toBe(true);
  for (const path of [
    "",
    "//host",
    "/a//b",
    "/../x",
    "/x/.",
    "/abc/../example",
    "/%2e%2e",
    "/%2Fhost",
    "/?q=1",
    "/#fragment",
    "/x\r\ny",
    "/x\n",
    "/\\host",
    "https://example.org",
  ]) {
    expect(isWebPath(path)).toBe(false);
    expect(() => webApps({ web: { apps: { test: { port: 5000, path } } } })).toThrow("/web/apps/test/path");
  }
});
