/** Build an ephemeral import from two roots. Never modify them or inherit deployment endpoints. */
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  lstatSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { parseProjectDocument, parseWorkspace, resolveWorkspace } from "@jetanvil/core";
import { draftProject, discoverProject } from "@jetanvil/discovery";
import { projectInputs } from "@jetanvil/discovery/deployment";
import { visualizationFiles } from "@jetanvil/discovery/needs";

export async function prepareProjects(
  workspace,
  remote,
  roots,
  processes,
  serviceIds,
  groupPort,
  diagnostics,
  builds,
  ros2,
  apt,
  registry,
  debug,
  web,
  run,
  jetson,
) {
  if (roots.length !== 2 || !/\/jetanvil-loopback-[^/]+\/remote-home$/.test(remote))
    throw Error("Use the isolated SSH test with exactly two project roots.");
  const visualization = web && process.env.JETANVIL_VIZ_TEST === "1";
  if (visualization) {
    const generated = join(dirname(workspace), "visualization");
    const prepare = fileURLToPath(new URL("../../../../examples/visualization/prepare.py", import.meta.url));
    execFileSync("/usr/bin/python3", ["-I", "-B", prepare, generated, "--controls", "--ports", ...web.map(String)]);
    const source = parseWorkspace(readFileSync(join(generated, "jetanvil.workspace.yaml"), "utf8"));
    const projects = new Map();
    for (const [alias, member] of Object.entries(source.projects)) {
      const path = join(generated, member.path, "jetanvil.yaml");
      projects.set(alias, parseProjectDocument(readFileSync(path, "utf8")));
    }
    const resolved = resolveWorkspace(source, projects);
    if (!resolved.ok || resolved.members.length !== 2) throw Error("Invalid visualization demo workspace");
    roots = ["replay", "receiver"].map((name) => join(generated, name));
  }
  const projects = {};
  const counts = {};
  const target = registry
    ? { hardware: "jetson-orin-nano-series", architecture: "arm64", minMemoryMiB: 8192 }
    : { architecture: process.arch === "arm64" ? "arm64" : "amd64" };
  for (const [index, root] of roots.entries()) {
    const key = index ? "second" : "first";
    const dir = join(workspace, key);
    const report = await discoverProject(root);
    let config = visualization
      ? JSON.parse(readFileSync(join(root, "jetanvil.yaml"), "utf8"))
      : draftProject(report, serviceIds?.[index] ?? randomUUID());
    config.environment = "orin-nano-dev";
    config.target = { ...target };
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
    // Discovery can now recommend colcon. Only the explicit ROS test may execute it.
    if (!ros2) delete config.build;
    if (ros2) {
      config.target.rosDistribution = "humble";
      if (index) {
        if (config.build?.system !== "colcon" || !report.rosWorkspace)
          throw Error("Choose a ROS 2 workspace with at least two dependent packages.");
        config.build = { ...config.build, directory: "ros", options: { BUILD_TESTING: false } };
        const message = report.interfaces.find((i) => i.role === "provides" && i.name.includes(".msg."));
        if (!message) throw Error("The second project must provide a message.");
        counts.message = message.name.replaceAll(".", "/");
        const source = config.build.source ?? config.adapters?.ros2?.sourceDirectory ?? "src";
        counts[key] += addRosNode(join(dir, source, "ja_node"));
      } else config.build = { system: "python", directory: "wheels", env: { PATH: "/usr/bin:/bin" } };
      // The probe imports only the generated message and the installed ROS libraries.
      // Do not resolve business dependencies, run nodes or access hardware.
      delete config.dependencies;
      mkdirSync(join(dir, "ja-ros-probe"));
      copyFileSync(new URL("./ros-probe.py", import.meta.url), join(dir, "ja-ros-probe/check.py"));
      counts[key]++;
      config.runtime = {
        type: "python",
        entry: "ja-ros-probe/check.py",
        cwd: "ja-ros-probe",
        args: [key],
        ros2: { domainId: 42, ...(!index && { provider: "second" }) },
      };
    } else if (builds) config = configureBuilds(config, index, selected);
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
    if (apt) config = configureApt(config, index, apt);
    if (registry) config = configureRegistry(config, index);
    if (debug) {
      configureDebug(config, dir, index);
      counts[key] += index ? 3 : 1;
    }
    if (web && !visualization) {
      configureWeb(config, dir, key, web[index]);
      counts[key]++;
    }
    if (run) {
      configureRun(config, dir, key);
      counts[key]++;
    }
    if (jetson) configureJetson(config, dir, key);
    writeFileSync(join(dir, "jetanvil.yaml"), jetson ? stringify(config) : JSON.stringify(config));
    if (processes && !serviceIds && !index) {
      // Only this disposable copy has a repository. Never stage the imported project files.
      const git = (...args) =>
        execFileSync("/usr/bin/git", args, {
          cwd: dir,
          env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
          encoding: "utf8",
        }).trim();
      git("init", "-q", "--template=");
      git("add", "-f", "--", "ja-probe/check.py");
      git("-c", "user.name=JetAnvil Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Probe");
      counts.commit = git("rev-parse", "HEAD");
    }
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
      devices: { edge: { target } },
      defaultProfile: "development",
      profiles: {
        ...(registry && {
          legacy: { device: "edge", members: { first: "legacy", second: "legacy" } },
          conflict: { device: "edge", members: { first: "orin-nano-dev", second: "conflict" } },
        }),
        ...(apt === "private" &&
          Object.fromEntries(
            ["conflict", "readonly", "base"].map((name) => [
              name,
              { device: "edge", members: { first: name, second: name } },
            ]),
          )),
        ...(builds &&
          !ros2 && {
            archive: { device: "edge", members: { first: "orin-nano-dev", second: "archive" } },
          }),
        ...(web && { solo: { device: "edge", members: { second: "orin-nano-dev" } } }),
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

// A package as ros2 pkg create makes it. colcon writes its launcher, which names the system Python.
function addRosNode(dir) {
  const files = {
    "package.xml":
      '<package format="3"><name>ja_node</name><version>1.0.0</version><description>Probe</description>' +
      '<maintainer email="test@example.invalid">Test</maintainer><license>MIT</license>' +
      "<exec_depend>rclpy</exec_depend><export><build_type>ament_python</build_type></export></package>",
    "setup.cfg": "[develop]\nscript_dir=$base/lib/ja_node\n[install]\ninstall_scripts=$base/lib/ja_node\n",
    "setup.py": [
      "from setuptools import setup",
      'setup(name="ja_node", version="1.0.0", packages=["ja_node"], install_requires=["setuptools"],',
      '      data_files=[("share/ament_index/resource_index/packages", ["resource/ja_node"]),',
      '                  ("share/ja_node", ["package.xml"])],',
      '      entry_points={"console_scripts": ["probe=ja_node.probe:main"]})',
      "",
    ].join("\n"),
    "resource/ja_node": "",
    "ja_node/__init__.py": "",
    "ja_node/probe.py": readFileSync(new URL("./ros-probe.py", import.meta.url), "utf8"),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return Object.keys(files).length;
}

// Only the two fixed probes run. Keep the compiler, interpreter and working directory
// independent of the imported projects' toolchains, Python modules and startup files.
function configureDebug(config, dir, index) {
  const cwd = "ja-debug";
  const probe = join(dir, cwd);
  mkdirSync(probe);
  delete config.dependencies;
  const example = new URL("../../../../examples/debug/", import.meta.url);
  config.debug = { type: index ? "lldb" : "debugpy", mode: "launch" };
  if (!index) {
    const presets = { night: ["--source", "night run.mp4"] };
    config.runtime = { type: "python", entry: "ja-debug/probe.py", cwd, presets };
    copyFileSync(new URL("sensor/probe.py", example), join(probe, "probe.py"));
    return;
  }
  // Run only the fixed example's CMakeLists. Exercise DWARF paths pointing at
  // the temporary build tree after the build directory has been removed.
  for (const path of ["probe.cpp", "CMakeLists.txt"])
    copyFileSync(new URL("worker/src/" + path, example), join(probe, path));
  config.build = { system: "cmake", source: cwd, profile: "Debug", outputs: ["bin/probe"] };
  config.runtime = { type: "binary", entry: "artifacts/bin/probe", cwd };
}

// One fixed standard-library page per project. Never start a server from the imported sources.
function configureWeb(config, dir, key, port) {
  delete config.dependencies;
  mkdirSync(join(dir, "ja-web"));
  copyFileSync(new URL("./web-probe.py", import.meta.url), join(dir, "ja-web/server.py"));
  config.runtime = {
    type: "python",
    entry: "ja-web/server.py",
    args: [key, String(port)],
    restart: "never",
  };
  config.web = {
    apps: {
      page: {
        name: key + " page",
        port,
        readiness: "http",
        forward: "onRun",
        routes: { status: "/status" },
      },
    },
  };
}

// A program that only records its starts and stops, with arguments to choose from.
function configureRun(config, dir, key) {
  delete config.dependencies;
  mkdirSync(join(dir, "ja-run"));
  copyFileSync(new URL("./run-probe.py", import.meta.url), join(dir, "ja-run/app.py"));
  config.runtime = {
    type: "python",
    entry: "ja-run/app.py",
    args: ["--conf", "0.5"],
    presets: { night: ["--source", "night run.mp4"] },
    env: { JA_MEMBER: key },
    restart: "never",
  };
}

// A program from this computer: one package is missing in its list, and the camera SDK is on no index.
function configureJetson(config, dir, key) {
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true });
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  delete config.dependencies;
  delete config.interfaces;
  config.adapters = { python: {} };
  let packages;
  if (key === "second") {
    // Only the second member runs. Its Python probe and wheels are local fixtures.
    const port = Number(process.env.JETANVIL_SETUP_PORT);
    const sdk = new URL("../../../../python/visualization/jetanvil_viz/", import.meta.url);
    const destination = join(dir, "ja-probe/jetanvil_viz");
    mkdirSync(destination, { recursive: true });
    for (const file of visualizationFiles) copyFileSync(new URL(file, sdk), join(destination, file));
    copyFileSync(new URL("./probe.py", import.meta.url), join(dir, "ja-probe/check.py"));
    config.web = {
      apps: {
        dashboard: { name: "Setup probe", port, readiness: "http", forward: "onRun", open: "vscode" },
      },
    };
    config.runtime = {
      type: "python",
      entry: "ja-probe/check.py",
      cwd: "ja-probe",
      args: [key],
      presets: { replay: [key, "--video", "night run.mp4"] },
      env: { JA_MEMBER: key, JA_SETUP_PORT: String(port) },
      terminal: true,
    };
    config.dependencies = {
      run: ["ja-fixture", "ja-leaf"].map((name) => ({ kind: "python", name, version: "==1.0" })),
    };
    packages = [
      ["ja_fixture", "1.0", "ja_fixture"],
      ["ja_leaf", "1.0", "ja_leaf"],
    ];
  } else {
    write(
      "setup.py",
      "from setuptools import setup\n\nsetup(\n    install_requires=['numpy', 'gxipy'],\n)\n",
    );
    write("main.py", "import gxipy\nimport numpy\nimport torch\n\nprint('ready')\n");
    config.runtime = { type: "python", entry: "main.py" };
    packages = [
      ["numpy", "1.26.4", "numpy"],
      ["torch", "2.7.1+cu128", "torch"],
      ["gxipy", "2.0.2412.9191", "gxipy"],
    ];
  }
  // Only the records of this desktop environment are read.
  write(".venv/bin/python", "");
  write(".venv/pyvenv.cfg", "version = 3.10.12\n");
  for (const [name, version, module] of packages) {
    const site = ".venv/lib/python3.10/site-packages/";
    write(site + module + "/__init__.py", "raise SystemExit('This must never run')\n");
    write(
      site + name + "-" + version + ".dist-info/METADATA",
      "Name: " + name + "\nVersion: " + version + "\n\n",
    );
    write(site + name + "-" + version + ".dist-info/RECORD", module + "/__init__.py,,\n");
  }
}

// Review-only SDK declarations for the copied sources. Never run project code.
function configureRegistry(config, index) {
  const { version, project, adapters, interfaces, files, deployment, target, environment } = config;
  const scenario = (jetpack, l4t, range) => ({
    target: { jetpack, l4t },
    dependencies: { run: [{ kind: "sdk", name: "cuda", version: range }] },
  });
  return {
    version,
    project,
    adapters,
    interfaces,
    defaults: { files, deployment, target },
    defaultEnvironment: environment,
    environments: {
      [environment]: scenario("6.2.1", "36.4.4", index ? "<13" : ">=12.6"),
      legacy: scenario("6.0", "36.3", index ? "<12.3" : ">=12.2"),
      ...(index && { conflict: scenario("6.2.1", "36.4.4", "<12.6") }),
    },
  };
}

// --builds explicitly opts into running the supplied setup and CMake code.
// Use the workstation's toolchain. No inherited commands or deployment paths.
function configureBuilds(config, index, selected) {
  const env = { PATH: "/usr/bin:/bin" };
  if (!index) {
    return { ...config, build: { system: "python", directory: "wheels", env } };
  }
  const cmake = selected.filter(({ path }) => /^(src\/[^/]+\/)?CMakeLists\.txt$/.test(path));
  if (cmake.length !== 1) throw Error("Expected a single CMake package at the root or under src/.");
  const source = dirname(cmake[0].path);
  const build = { system: "cmake", source, env, options: { BUILD_TESTING: false } };
  if (selected.some(({ path }) => path === join(source, "package.xml"))) {
    // The optional Ubuntu 22.04 fixture builds one interface package with an
    // existing ROS Humble installation. It never sources a workspace overlay.
    const prefix = "/opt/ros/humble";
    Object.assign(env, {
      PATH: prefix + "/bin:/usr/bin:/bin",
      AMENT_PREFIX_PATH: prefix,
      CMAKE_PREFIX_PATH: prefix,
      PYTHONPATH: prefix + "/lib/python3.10/site-packages:" + prefix + "/local/lib/python3.10/dist-packages",
      LD_LIBRARY_PATH: prefix + "/lib:" + prefix + "/lib/x86_64-linux-gnu",
    });
    build.options.Python3_EXECUTABLE = "/usr/bin/python3";
  }
  const script =
    "import os, shutil; shutil.make_archive(os.path.join(os.environ['JETANVIL_OUTPUT_DIR'], 'sources'), 'zip', 'src')";
  const { environment, files, target, dependencies, deployment, ...project } = config;
  return {
    ...project,
    defaults: { files, target, dependencies },
    defaultEnvironment: environment,
    environments: {
      [environment]: { deployment, build },
      archive: {
        build: {
          system: "custom",
          command: ["/usr/bin/python3", "-I", "-c", script],
          outputs: ["sources.zip"],
        },
      },
    },
  };
}

// Reviewed APT requirements for disposable copies. Never map imports to system packages by guesswork.
function configureApt(config, index, mode) {
  const { version, project, adapters, interfaces, files, deployment, target, environment } = config;
  const requirement = (name, version) => ({ kind: "apt", name, version });
  const defaults = { target, files, deployment };
  const scenario = (name) => {
    if (mode === "host")
      return {
        dependencies: {
          run: [
            requirement("python3", ">=3.10"),
            requirement("ros-humble-rclpy", ">=3"),
            ...(index ? [requirement("ros-humble-geometry-msgs", ">=4")] : []),
          ],
        },
      };
    const constraint = index ? (name === "conflict" ? "<<1.0" : "<<2.0") : ">=1.0";
    return {
      isolation: { system: { allowChanges: !(index && name === "readonly") } },
      dependencies: {
        build: [requirement("test-build-only")],
        run: [requirement("ja-shared", constraint)],
        ...(!index && name === environment && { deploy: [requirement("ja-camera", "=1.2-1")] }),
      },
    };
  };
  const names = mode === "host" ? [environment] : [environment, "base", "readonly", "conflict"];
  return {
    version,
    project,
    adapters,
    interfaces,
    defaults,
    defaultEnvironment: environment,
    environments: Object.fromEntries(names.map((name) => [name, scenario(name)])),
  };
}
