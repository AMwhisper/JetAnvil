/** Offline workstation demo. The independent APT simulation is only used in tests. */
import { readProject, readResolver } from "./workspace.ts";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  explain,
  parseDevice,
  selectEnvironment,
  type Device,
  type Project,
  type ProjectEnvironment,
  type Resolution,
} from "@jetanvil/core";
import { empty, snapshotId } from "./project.ts";

function readOptions() {
  try {
    const { values } = parseArgs({
      options: {
        project: { type: "string" },
        env: { type: "string" },
        all: { type: "boolean" },
        "show-config": { type: "boolean" },
        plugins: { type: "boolean" },
        json: { type: "boolean" },
        why: { type: "string" },
        device: { type: "string" },
        facts: { type: "string" },
      },
    });
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === "string" && !value.trim()) throw new Error(`Missing value for --${key}`);
    }
    if (values.all && values.env !== undefined) throw new Error("--all and --env are mutually exclusive");
    if (values["show-config"] && (values.why || values.device || values.facts)) {
      throw new Error("--show-config does not use --why, --device or --facts");
    }
    return values;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
const values = readOptions();

function selected(project: Project): ProjectEnvironment[] {
  if (values.all) return [...project.environments.values()];
  return [selectEnvironment(project, values.env)];
}

function solve(project: Project): Record<string, Resolution> {
  if (values.facts && !values.device) throw new Error("--facts requires --device");
  const resolver = readResolver(values.facts);
  const device = values.device ? parseDevice(JSON.parse(readFileSync(values.device, "utf8"))) : undefined;
  const withEngine: Device = { ...empty, engine: "compatible" };
  if (values.project !== undefined || values.env !== undefined || values.all) {
    return Object.fromEntries(
      selected(project).map(({ environment }) => {
        const inventory = device ?? (environment.requireExistingEngine ? withEngine : empty);
        return [environment.name, resolver.resolve(environment, inventory)];
      }),
    );
  }

  // Retain the P2.4 demonstration matrix. Both environment definitions now come from YAML.
  const dev = selectEnvironment(project, "orin-nano-dev").environment;
  const release = selectEnvironment(project, "orin-nano-release").environment;
  if (device) return { dev: resolver.resolve(dev, device), release: resolver.resolve(release, device) };
  const plans: Record<string, Resolution> = {
    dev: resolver.resolve(dev, empty),
    release: resolver.resolve(release, withEngine),
  };
  if (plans.release?.ok) {
    // Feed only package coordinates into a new solve. Never pass a previous solution as a constraint.
    const installed = plans.release.install.map(({ packageName, packageVersion, architecture }) => ({
      packageName,
      packageVersion,
      architecture,
    }));
    plans.devAfterRelease = resolver.resolve(dev, { ...empty, installed });
    plans.releaseAfterRelease = resolver.resolve(release, { ...withEngine, installed });
  }
  return plans;
}

function print(project: Project, plans: Record<string, Resolution>) {
  const why = values.why;
  const explanations = why
    ? Object.fromEntries(
        Object.entries(plans).map(([id, plan]) => [id, plan.ok ? (explain(plan, why) ?? null) : null]),
      )
    : undefined;
  if (values.json) {
    console.log(JSON.stringify({ snapshotId, plans, explanations }, null, 2));
    return;
  }
  console.log(project.name + " · JetAnvil");
  console.log(
    values.device
      ? "按输入的设备清单离线求解。未安装或运行目标软件。"
      : "使用模拟的 JetPack 6.2.1 Orin Nano 8GB 清单，复用 Engine 时假定兼容。未执行安装或推理。",
  );
  for (const [id, plan] of Object.entries(plans)) {
    const label = values.device
      ? "输入清单"
      : id === "devAfterRelease" || id === "releaseAfterRelease"
        ? "已有发布依赖"
        : "空包清单";
    console.log("\n" + plan.environment + " · " + label);
    if (!plan.ok) {
      for (const problem of plan.diagnostics) console.error(problem.code, problem.message);
      continue;
    }
    const mib = (bytes: number | null) => (bytes === null ? "未知" : (bytes / 1048576).toFixed(2) + " MiB");
    console.log(
      `新增 ${plan.install.length}，复用 ${plan.reuse.length}，下载 ${mib(plan.cost.downloadBytes)}，安装占用 ${mib(plan.cost.installedSizeBytes)}`,
    );
    if (why) {
      const reason = explanations?.[id];
      console.log(
        reason
          ? (reason.action === "reuse" ? "复用 " : "新增 ") + reason.chain.join(" → ")
          : why + " 未被选中",
      );
    } else if (id === "devAfterRelease" || values.device) {
      for (const pkg of plan.install) console.log("  " + explain(plan, pkg.packageName)?.chain.join(" → "));
    }
    if (values.device) for (const warning of plan.warnings) console.log("  " + warning);
  }
}

const file = values.project ?? new URL("./jetanvil.yaml", import.meta.url);
try {
  const project = readProject(file, values.plugins);
  if (values["show-config"]) {
    const environments = Object.fromEntries(
      selected(project).map((entry) => [entry.environment.name, entry]),
    );
    console.log(
      JSON.stringify(
        {
          version: project.version,
          name: project.name,
          defaultEnvironment: project.defaultEnvironment,
          environments,
        },
        null,
        2,
      ),
    );
  } else {
    const plans = solve(project);
    print(project, plans);
    if (Object.values(plans).some((p) => !p.ok)) process.exitCode = 1;
  }
} catch (error) {
  console.error(String(file), error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
