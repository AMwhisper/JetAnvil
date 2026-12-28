import { setup } from "./ssh-peer.ts";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileTransport, type ArtifactSource, type EngineRequest } from "../src/index.ts";

export const hash = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");
export const build: EngineRequest = {
  projectKey: "a".repeat(32),
  environment: "orin-nano-dev",
  sha256: hash("dev"),
  operation: "build",
  mode: "simulation",
  fingerprint: hash("recipe"),
  files: [
    { role: "model", size: 4, sha256: hash("onnx") },
    { role: "application", size: 3, sha256: hash("app") },
  ],
};

export async function engineWorkspace() {
  const signal = new AbortController().signal;
  const { connection, dir } = setup();
  await connection.connect();
  const transport = new FileTransport(connection, dir);
  writeFileSync(join(dir, "model.onnx"), "onnx");
  writeFileSync(join(dir, "app"), "app");
  writeFileSync(join(dir, "external.engine"), "independent binary");
  const model: ArtifactSource = { role: "model", path: "model.onnx" };
  const app: ArtifactSource = { role: "application", path: "app" };
  const external: ArtifactSource = { role: "engine", path: "external.engine" };
  const prepare = async (engine: "build" | "existing") => {
    const environment = engine === "build" ? build.environment : "orin-nano-release";
    const config = JSON.stringify({
      version: 1,
      project: "yolov8",
      environment,
      configuration: {
        environment: { target: { architecture: "arm64" } },
        model: { path: model.path, format: "onnx", inputShape: [1, 3, 640, 640] },
        inference: { engine, backend: "tensorrt", precision: "fp16", plugins: false },
      },
    });
    const target = { projectKey: build.projectKey, environment, sha256: hash(config) };
    await connection.workspace("workspace.prepare", { ...target, config });
    return target;
  };
  const dev = await prepare("build");
  const release = await prepare("existing");
  const sync = async (target: typeof dev, sources: ArtifactSource[]) => {
    const preview = await transport.preview(target, sources, signal);
    return (await transport.sync(target, sources, preview, signal)).files;
  };
  const files = await sync(dev, [model, app]);
  const request = { ...build, ...dev, files };
  const output = (env: string, path: string) =>
    readFileSync(join(dir, ".jetanvil", "workspaces", build.projectKey, env, path));
  return { connection, request, dev, release, output, existing: () => sync(release, [app, external]) };
}
