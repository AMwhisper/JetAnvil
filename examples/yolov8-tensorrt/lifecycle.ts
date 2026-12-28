/** Task preview only. Local reads are restricted to fixtures and explicit command-line paths. */
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  parseDevice,
  parseLifecycleInputs,
  planLifecycle,
  selectEnvironment,
  taskNames,
  type LifecycleInputs,
  type LifecyclePlan,
  type TaskStep,
} from "@jetanvil/core";
import { scenarios, simulate } from "./scenarios.ts";
import { readProject, readResolver } from "./workspace.ts";

function options() {
  const { values } = parseArgs({
    options: {
      project: { type: "string" },
      env: { type: "string" },
      all: { type: "boolean" },
      plugins: { type: "boolean" },
      task: { type: "string", multiple: true },
      scenario: { type: "string" },
      json: { type: "boolean" },
      device: { type: "string" },
      facts: { type: "string" },
      inputs: { type: "string" },
      "device-id": { type: "string" },
      model: { type: "string" },
      engine: { type: "string" },
      app: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`npm run plan -- [--project PATH] [--env NAME | --all] [--plugins] [--json]
  --task ${taskNames.join("|")}   可重复，默认 deploy
  --scenario ${scenarios.join("|")}   默认 first
  --device PATH [--facts PATH] [--inputs PATH] [--device-id ID] [--model PATH] [--engine PATH] [--app PATH]
仅预览。指定 --device 时停用模拟输入。详见 docs/core/lifecycle.md`);
    process.exit(0);
  }
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "string" && !value.trim()) throw new Error("Missing value for --" + key);
  }
  if (values.all && values.env) throw new Error("--all and --env are mutually exclusive");
  if (values.device && values.scenario) throw new Error("--device and --scenario are mutually exclusive");
  if (
    !values.device &&
    (values.facts || values.inputs || values["device-id"] || values.model || values.engine || values.app)
  ) {
    throw new Error("Explicit facts and artifact inputs require --device");
  }
  const scenario = scenarios.find((s) => s === (values.scenario ?? "first"));
  if (!scenario) throw new Error("Unknown scenario " + values.scenario);
  const tasks = (values.task ?? ["deploy"]).map((name) => {
    const id = taskNames.find((id) => id === name);
    if (!id) throw new Error("Unknown task " + name);
    return id;
  });
  const configureOnly = tasks.every((id) => id === "configure");
  if (configureOnly && (values.scenario || values.device))
    throw new Error("configure does not use a device or scenario");
  return { ...values, scenario, tasks, configureOnly };
}

const jsonFile = (file: string) => JSON.parse(readFileSync(file, "utf8"));

async function readInputs(values: ReturnType<typeof options>) {
  const inputs: LifecycleInputs = values.inputs ? parseLifecycleInputs(jsonFile(values.inputs)) : {};
  const id = values["device-id"];
  if (id) {
    if (inputs.deviceId && inputs.deviceId !== id) throw new Error("Conflicting device IDs");
    inputs.deviceId = id;
  }
  // Hash large binaries as streams. YAML model.path never authorizes reading a file.
  for (const [field, file] of [
    ["modelSha256", values.model],
    ["applicationSha256", values.app],
    ["engineSha256", values.engine],
  ] as const) {
    if (!file) continue;
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(file)) hash.update(bytes);
    const sha256 = hash.digest("hex");
    if (inputs[field] && inputs[field] !== sha256) throw new Error("Digest mismatch: " + field);
    inputs[field] = sha256;
  }
  return parseLifecycleInputs(inputs);
}

const reasons: Record<TaskStep["reason"], string> = {
  configure: "展开配置与目标",
  install: "准备新增依赖",
  installed: "已具备所需包",
  "resolution-failed": "环境未通过求解",
  "missing-input": "缺少输入",
  "dependency-blocked": "前置任务受阻",
  "no-receipt": "没有匹配的成功记录",
  "inputs-changed": "输入指纹已变化",
  "output-missing": "缺少产物观测",
  "output-changed": "产物摘要已变化",
  "engine-rejected": "设备未确认 Engine 兼容",
  "verified-output": "指纹与产物摘要均匹配",
  "awaiting-build": "等待新 Engine 的实际摘要",
  "explicit-request": "按请求执行，不使用缓存",
};
const statuses = { planned: "计划", "up-to-date": "跳过", blocked: "阻塞" };

function print(plan: LifecyclePlan) {
  const {
    environment: { target },
    model,
    inference,
  } = plan.configuration;
  console.log("\n" + plan.environment + " · " + plan.requested.join(" + "));
  console.log(
    [target.hardwareRef, target.releaseRef, target.platformRef, target.architecture, target.mode].join(" · "),
  );
  if (inference)
    console.log(
      [model?.path, inference.backend, inference.precision, "engine=" + inference.engine]
        .filter(Boolean)
        .join(" · "),
    );
  if (plan.resolution?.ok) {
    console.log(`新增 ${plan.resolution.install.length}，复用 ${plan.resolution.reuse.length}`);
    const builder = plan.resolution.capabilities.find(
      (c) => c.phase === "build" && c.capability === "tensorrt.engine.build",
    );
    if (builder) console.log("目标端构建工具 " + builder.filePath + " · " + builder.packageVersion);
  }
  for (const step of plan.steps) {
    const parents = step.dependsOn.length ? " ← " + step.dependsOn.join(", ") : "";
    const key = step.fingerprint ? " · " + step.fingerprint.slice(0, 12) : "";
    console.log(`  [${statuses[step.status]}] ${step.id}${parents}  ${reasons[step.reason]}${key}`);
  }
  for (const d of plan.diagnostics) console.error("  " + d.code + " · " + d.message);
  if (plan.resolution?.ok) {
    for (const warning of plan.resolution.warnings) console.log("  提示 · " + warning);
  }
}

async function main() {
  const values = options();
  const project = readProject(values.project ?? new URL("./jetanvil.yaml", import.meta.url), values.plugins);
  const selected = values.all ? [...project.environments.values()] : [selectEnvironment(project, values.env)];
  const device = values.device ? parseDevice(jsonFile(values.device)) : undefined;
  const inputs = device ? await readInputs(values) : undefined;
  const resolver = values.configureOnly ? undefined : readResolver(values.facts);
  const plans = Object.fromEntries(
    selected.map((entry) => {
      const environment = entry.environment.name;
      const context = !resolver
        ? undefined
        : device
          ? { resolver, device, inputs }
          : simulate(resolver, project, entry, values.scenario);
      return [environment, planLifecycle(project, { environment, tasks: values.tasks }, context)];
    }),
  );
  const scenario = values.configureOnly || device ? undefined : values.scenario;
  if (values.json) {
    console.log(JSON.stringify({ preview: true, scenario, plans }, null, 2));
  } else {
    console.log(project.name + " · 仅预览，未安装、构建、部署或运行");
    if (scenario) console.log("模拟场景 " + scenario + " · 使用模拟清单、兼容性判断和示例摘要");
    for (const plan of Object.values(plans)) print(plan);
  }
  if (Object.values(plans).some((plan) => !plan.ok)) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
