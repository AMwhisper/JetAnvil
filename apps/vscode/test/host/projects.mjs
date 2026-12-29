/** Build an ephemeral import from two roots. Never modify them or inherit deployment endpoints. */
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { draftProject, discoverProject } from "@jetanvil/discovery";
import { projectInputs } from "@jetanvil/discovery/deployment";

export async function prepareProjects(
  workspace,
  remote,
  roots,
  processes,
  serviceIds,
  groupPort,
  diagnostics,
) {
  if (roots.length !== 2 || !/\/jetanvil-loopback-[^/]+\/remote-home$/.test(remote))
    throw Error("Use the isolated SSH test with exactly two project roots.");
  const projects = {};
  const counts = {};
  for (const [index, root] of roots.entries()) {
    const key = index ? "second" : "first";
    const dir = join(workspace, key);
    const report = await discoverProject(root);
    const config = draftProject(report, serviceIds?.[index] ?? randomUUID());
    config.environment = "orin-nano-dev";
    config.target = {
      hardware: "jetson-orin-nano-series",
      jetpack: "6.2.1",
      l4t: "36.4.4",
      architecture: "arm64",
    };
    config.deployment = index
      ? { mode: "direct", directory: join(remote, "custom projects", "second") }
      : { mode: "managed" };
    projects[key] = { projectId: config.project.id, path: key };
    const selected = await projectInputs(root, config);
    counts[key] = selected.length;
    for (const { source, path } of selected) {
      const from = join(root, source);
      const info = lstatSync(from);
      if (!info.isFile() || info.nlink !== 1) throw Error("Choose regular project sources.");
      const file = join(dir, path);
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync(from, file);
    }
    if (processes) {
      // Never install the user's packages. Preserve non-Python evidence and force
      // a real conflict across two private prefixes using only the local test wheels.
      config.dependencies ??= {};
      for (const [phase, items] of Object.entries(config.dependencies))
        config.dependencies[phase] = items.filter((item) => item.kind !== "python");
      (config.dependencies.run ??= []).push({
        kind: "python",
        name: "ja_fixture",
        version: index ? "==2.0" : ">=1.0,<2",
      });
      // A fresh subdirectory prevents project modules or pdb startup files from shadowing the probe.
      mkdirSync(join(dir, "ja-probe"));
      copyFileSync(
        new URL(
          groupPort ? "./orchestration-probe.py" : serviceIds ? "./service-probe.py" : "./probe.py",
          import.meta.url,
        ),
        join(dir, "ja-probe/check.py"),
      );
      counts[key]++;
      config.runtime = {
        type: "python",
        entry: "ja-probe/check.py",
        cwd: "ja-probe",
        args: groupPort ? [key, String(groupPort)] : [key],
        env: { JA_MEMBER: key, ...(diagnostics && { JA_DIAGNOSTICS: "1" }) },
        terminal: !serviceIds,
        restart: serviceIds ? "on-failure" : "never",
      };
      config.debug = { type: "pdb", mode: "launch", terminal: true };
    }
    writeFileSync(join(dir, "jetanvil.yaml"), JSON.stringify(config));
  }
  const checks = { intervalSeconds: 1, timeoutSeconds: 20, retries: 2 };
  const services = diagnostics
    ? {
        first: { dependsOn: ["second"], health: { type: "heartbeat", maxAgeSeconds: 2, ...checks } },
        second: { health: { type: "http", port: groupPort, ...checks, retries: 10 } },
      }
    : groupPort
      ? {
          first: { dependsOn: ["second"], health: { type: "process", ...checks } },
          second: { health: { type: "tcp", port: groupPort, ...checks } },
        }
      : undefined;
  writeFileSync(
    join(workspace, "jetanvil.workspace.yaml"),
    JSON.stringify({
      version: 1,
      workspace: { id: randomUUID(), name: "project-check" },
      projects,
      devices: { edge: { target: { hardware: "jetson-orin-nano-series", minMemoryMiB: 8192 } } },
      profiles: {
        development: {
          device: "edge",
          services,
          members: { first: "orin-nano-dev", second: "orin-nano-dev" },
        },
      },
    }),
  );
  return counts;
}
