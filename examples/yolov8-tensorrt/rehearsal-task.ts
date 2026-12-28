/**
 * One process per step. The working directory belongs to a single rehearsal.
 * Read only fixed filenames. All project-supplied strings stay data.
 */
import { strict as assert } from "node:assert";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import {
  buildFingerprint,
  deployFingerprint,
  parseProject,
  selectEnvironment,
  type LifecyclePlan,
  type PackageAction,
  type TaskName,
} from "@jetanvil/core";
import { digest, fixture } from "./fixtures.ts";

const log = (text: string) => writeSync(1, text + "\n");
const read = (name: string) => JSON.parse(readFileSync(name, "utf8"));
const write = (name: string, value: unknown) => writeFileSync(name, JSON.stringify(value));
const sha = (path: string) => digest(readFileSync(path));
const coordinates = (p: PackageAction) => p.packageName + ":" + p.architecture + "=" + p.packageVersion;

function main() {
  const { plan, yaml }: { plan: LifecyclePlan; yaml: string } = read("request.json");
  const task = process.argv[2] as TaskName;
  const step = plan.steps.find((s) => s.id === task);
  assert(plan.ok && step?.status === "planned", "Expected a runnable step");
  const project = parseProject(yaml);
  const entry = selectEnvironment(project, plan.environment);
  const { inference, environment, model } = entry;
  assert.equal(project.name, plan.project);
  assert.deepEqual(
    JSON.parse(JSON.stringify({ environment, model, inference })),
    plan.configuration,
    "Effective configuration changed after preview",
  );
  const solution = plan.resolution?.ok ? plan.resolution : undefined;
  const { modelSha256, applicationSha256, engineSha256, deviceId, deployed } = plan.inputs ?? {};
  const prior = solution?.reuse.map(coordinates) ?? [];
  const added = solution?.install.map(coordinates) ?? [];
  const inventory = [...prior, ...added].sort();
  function stage(source: string, target: string, expected: string) {
    assert.equal(sha(source), expected, "Input digest mismatch: " + source);
    copyFileSync(source, target);
    assert.equal(sha(target), expected, "Staged file digest mismatch: " + target);
  }

  if (task === "configure") {
    log("Local rehearsal · simulated Jetson artifacts and packages. No hardware access.");
    log(
      "Validated " +
        plan.environment +
        " · " +
        environment.target.releaseRef +
        " · " +
        environment.target.architecture,
    );
    write("inventory.json", prior);
    if (modelSha256) {
      const bytes = fixture(modelSha256 === digest(fixture("model")) ? "model" : "model-v2");
      assert.equal(digest(bytes), modelSha256, "Unknown simulated model");
      writeFileSync("model.fixture", bytes);
    }
    if (applicationSha256) writeFileSync("app.fixture", fixture("application"));
    if (engineSha256) {
      assert.equal(digest(fixture("engine")), engineSha256, "Unknown simulated engine");
      writeFileSync("engine.fixture", fixture("engine"));
      log(
        inference?.engine === "existing"
          ? "Using compatible release engine fixture."
          : "Staged previous engine fixture.",
      );
    }
    if (deployed) {
      mkdirSync("deployment");
      stage("app.fixture", "deployment/app", deployed.applicationSha256);
      stage("engine.fixture", "deployment/engine", deployed.engineSha256);
    }
    return;
  }
  assert(solution?.source === "simulated", "Expected simulated package inventory");
  if (task === "prepare") {
    assert.deepEqual(read("inventory.json"), prior);
    log("Simulating package delta · add " + added.length + " · reuse " + prior.length);
    for (const pkg of added) log("+ " + pkg);
    write("inventory.json", inventory);
    assert.deepEqual(read("inventory.json"), inventory);
    log("Checked " + inventory.length + " package coordinates. APT was not invoked.");
    return;
  }
  assert.deepEqual(read("inventory.json").sort(), inventory, "Incomplete prepared inventory");
  assert(deviceId, "Missing device ID");
  const build = plan.steps.find((s) => s.id === "build");
  if (task === "build") {
    assert(inference?.engine === "build" && modelSha256, "ONNX build input required");
    const builder = solution.capabilities.find(
      (c) => c.phase === "build" && c.capability === "tensorrt.engine.build",
    );
    assert(builder, "No builder selected");
    assert.equal(sha("model.fixture"), modelSha256);
    const fingerprint = buildFingerprint(entry, solution, modelSha256, deviceId);
    assert.equal(fingerprint, step.fingerprint, "Build recipe changed");
    log(
      "Simulating " +
        builder.filePath +
        " · " +
        (inference.precision ?? "default") +
        " · " +
        (model?.inputShape?.join("×") ?? "dynamic"),
    );
    write("engine.fixture", { format: "JetAnvil simulated engine", modelSha256, fingerprint });
    write("build.json", { fingerprint, engineSha256: sha("engine.fixture") });
    log("Built fixture SHA-256 " + sha("engine.fixture"));
    return;
  }

  assert(applicationSha256, "Application digest required");
  let engine = engineSha256;
  if (build?.status === "planned") {
    const output = read("build.json");
    assert.equal(output.fingerprint, build.fingerprint, "Wrong build recipe");
    engine = output.engineSha256;
  }
  assert(engine && sha("engine.fixture") === engine, "Missing or changed engine output");
  const key = deployFingerprint(entry, solution, engine, applicationSha256, deviceId);
  const deploy = plan.steps.find((s) => s.id === "deploy");
  assert(deploy, "Missing deployment prerequisite");
  if (deploy.fingerprint) assert.equal(key, deploy.fingerprint, "Deployment inputs changed");
  else assert(build?.status === "planned" && deploy.reason === "awaiting-build", "Missing deployment key");
  if (task === "deploy") {
    mkdirSync("deployment", { recursive: true });
    stage("engine.fixture", "deployment/engine", engine);
    stage("app.fixture", "deployment/app", applicationSha256);
    write("deployment/manifest.json", { fingerprint: key, engine, applicationSha256 });
    log("Staged and checked both files. Deployment fingerprint " + key);
    return;
  }
  assert.equal(sha("deployment/engine"), engine, "Deployed engine mismatch");
  assert.equal(sha("deployment/app"), applicationSha256, "Deployed application mismatch");
  if (deploy.status === "planned")
    assert.deepEqual(read("deployment/manifest.json"), { fingerprint: key, engine, applicationSha256 });
  if (task === "run") {
    // Exercise a bounded, deterministic I/O workload in place of a GPU application.
    const payload = Buffer.concat([readFileSync("deployment/app"), readFileSync("deployment/engine")]);
    log("Local smoke workload · input checksum " + digest(payload));
    log("Application fixture opened successfully. No TensorRT inference was performed.");
    return;
  }
  assert.equal(task, "verify");
  log("Verified deployed engine, application and " + inventory.length + " package coordinates.");
}

try {
  main();
} catch (error) {
  writeSync(2, (error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
}
