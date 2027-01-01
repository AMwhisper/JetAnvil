import { expect, it } from "vitest";
import { argumentsIntro, deployReview, installReview, launchReview } from "../src/review-prompts.ts";

const [old, next] = ["a".repeat(64), "b".repeat(64)];
const label = (id: string) => (id === old ? "#001" : id === next ? "#002" : id.slice(0, 12));
const request = {
  directory: ".jetanvil/projects/6f1c/web",
  releaseId: next,
  runtime: { type: "python" as const, entry: "src/web.py", args: [] as string[], env: {} },
};
const base = { restart: false, name: "comm_node", host: "orin-nano", request, label };
const pages = [{ name: "Replay Receipts", port: 5001, open: "vscode" }];

it("names the project, device and versions before anything a narrow picker could cut", () => {
  const review = launchReview({
    ...base,
    mode: "run",
    restart: true,
    from: old,
    link: "comm_node-web",
    pages,
  });
  expect(review.title).toBe("Restart comm_node on orin-nano");
  expect(review.option).toEqual({
    act: "start",
    label: "Restart Project",
    description: "#001 → #002",
    detail: "Runs src/web.py. Ends the running program first. Forwards Replay Receipts.",
  });
  // Paths and digests stay available as rows that cannot approve anything.
  expect(review.details).toEqual([
    { label: "Folder", description: "~/JetAnvil/comm_node-web" },
    { label: "Release ID", description: next },
    { label: "Web page", description: "Replay Receipts · Device port 5001 · Opens in VS Code" },
  ]);
  const same = launchReview({ ...base, mode: "run", restart: true, from: next, pages: [] });
  expect(same.option.description).toBe("Release #002");
  expect(same.details[0]!.description).toBe("~/.jetanvil/projects/6f1c/web/current");
});

it("states variables and interpreters only when a launch has them", () => {
  const plain = launchReview({ ...base, mode: "run", pages: [] });
  expect(plain.title).toBe("Run comm_node on orin-nano");
  expect(plain.option.detail).toBe("Runs src/web.py.");
  expect(plain.actions).toEqual([]);
  const runtime = { ...request.runtime, env: { MODE: "secret-value", LEVEL: "2" } };
  const full = launchReview({
    ...base,
    mode: "run",
    request: { ...request, runtime },
    pages: [],
    python: "Isolated venv · PyPI",
    ros: "jazzy · Domain 42",
  });
  expect(full.details).toEqual(
    expect.arrayContaining([
      { label: "Environment variables", description: "MODE, LEVEL" },
      { label: "Python", description: "Isolated venv · PyPI" },
      { label: "ROS 2", description: "jazzy · Domain 42" },
    ]),
  );
  const unseen = "Choose Check for updates in Compare Projects.";
  expect(launchReview({ ...base, mode: "run", pages: [], unseen }).details.at(-1)).toEqual({
    label: "Python",
    description: "Starts without the packages of this project",
    detail: unseen,
  });
  // Values may be credentials. A prompt shows the names only.
  expect(JSON.stringify(full)).not.toContain("secret-value");
});

it("keeps debugging and shells recognizable", () => {
  expect(launchReview({ ...base, mode: "native", pages: [] })).toMatchObject({
    title: "Debug comm_node on orin-nano",
    option: { label: "Debug in VS Code" },
  });
  expect(launchReview({ ...base, mode: "debug", pages: [] }).option.label).toBe("Debug with pdb");
  const shell = launchReview({
    ...base,
    mode: "shell",
    request: { ...request, runtime: undefined },
    pages: [],
  });
  expect(shell).toMatchObject({
    title: "Open a shell for comm_node on orin-nano",
    option: { label: "Open Project Shell", detail: "Interactive Bash. Commands run as the SSH user." },
  });
});

it("tells what a deployment replaces, leaves out and cannot undo", () => {
  const file = (path: string, size: number) => ({ path, size, sha256: "0".repeat(64), executable: false });
  const plan: Parameters<typeof deployReview>[0] = {
    files: [file("src/web.py", 3500), file("src/check.py", 1900)],
    needed: [0],
    removed: [],
    previous: old,
    directory: request.directory,
    linkName: "comm_node-web",
  };
  const target = { name: "comm_node", host: "orin-nano", label };
  const update = deployReview(plan, target);
  expect(update.title).toBe("Deploy comm_node to orin-nano");
  expect(update.option).toEqual({
    label: "Deploy Files",
    description: "1 file to upload · 3.4 KiB",
    detail:
      "Replaces #001 in ~/JetAnvil/comm_node-web. A running program keeps its release until it restarts.",
  });
  expect(update.details).toEqual([{ label: "Reuse", description: "1 file already on the device" }]);
  const first = deployReview({ ...plan, previous: null, needed: [0, 1] }, target);
  expect(first.option.detail).toBe("First deployment to ~/JetAnvil/comm_node-web.");
  const smaller = deployReview({ ...plan, needed: [], removed: ["old.py", "older.py"] }, target);
  expect(smaller.option).toMatchObject({ description: "Reuses every file" });
  expect(smaller.option.detail).toContain("Leaves out 2 files.");
  expect(deployReview({ ...plan, binding: { kind: "unlocked" } }, target).option.detail).toContain(
    "rollback is unavailable",
  );
});

const file = (path: string, size: number) => ({ path, size, sha256: "0".repeat(64), executable: false });
const waiting: NonNullable<Parameters<typeof launchReview>[0]["waiting"]> = {
  files: [file("src/web.py", 3500), file("src/check.py", 1900), file("model.onnx", 4 * 1024 ** 2)],
  needed: [0],
  removed: [],
};
const acts = (review: ReturnType<typeof launchReview>) =>
  [review.option, ...review.actions].map((r) => r.act);

it("covers changed files, the running program and the start in one review", () => {
  const update = {
    ...base,
    mode: "run" as const,
    request: { ...request, releaseId: old },
    pages: [],
    waiting,
  };
  const restart = launchReview({ ...update, restart: true, from: old });
  expect(restart.title).toBe("Restart comm_node on orin-nano");
  expect(restart.option).toMatchObject({
    act: "start",
    label: "Deploy and Restart",
    description: "src/web.py · 3.4 KiB",
    detail: "#001 keeps running until the new files are verified.",
  });
  expect(acts(restart)).toEqual(["start", "compare", "deployOnly"]);
  expect(restart.actions.map((r) => r.label)).toEqual(["Compare web.py", "Deploy without Restarting"]);
  // The device assigns the next number, so the review never promises one.
  expect(JSON.stringify(restart)).not.toContain("#002");
  expect(restart.details.map((r) => r.label)).toEqual(["Folder"]);

  const start = launchReview({ ...update, waiting: { ...waiting, needed: [0, 1], removed: ["old.py"] } });
  expect(start.option).toMatchObject({
    label: "Deploy and Run",
    description: "2 files · 5.3 KiB",
    detail: "Replaces #001 and runs src/web.py. Leaves out 1 file.",
  });
  expect(start.actions.map((r) => r.label)).toEqual(["Review Changes", "Deploy without Running"]);
  // A large file has no useful text comparison. A changed lock alone uploads nothing.
  expect(acts(launchReview({ ...update, waiting: { ...waiting, needed: [2] } }))[1]).toBe("changes");
  const reused = launchReview({
    ...update,
    waiting: { ...waiting, needed: [], binding: { kind: "unlocked" } },
  });
  expect(reused.option.description).toBe("Reuses every file");
  expect(reused.details).toContainEqual({
    label: "Rollback",
    description: "Unavailable without a Python lock",
  });
});

it("starts the debugger in place of a running program", () => {
  const debug = launchReview({ ...base, mode: "native", from: next, pages: [] });
  expect(debug.title).toBe("Debug comm_node on orin-nano");
  expect(debug.option).toMatchObject({
    label: "Debug in VS Code",
    detail: "Runs src/web.py. Ends the running program first.",
  });
  expect(launchReview({ ...base, mode: "native", from: old, pages: [], waiting }).option.label).toBe(
    "Deploy and Debug",
  );
});

it("shows the arguments of this start and what the running program uses", () => {
  const row = (launch: Parameters<typeof launchReview>[0]["launch"], running?: string[]) =>
    launchReview({ ...base, mode: "run", pages: [], launch, running }).actions[0];
  expect(row({ args: [], source: "default" })).toEqual({
    act: "arguments",
    label: "Arguments",
    description: "None",
    detail: "Project default. Select this row to edit them.",
  });
  const night = ["--source", "night run.mp4"];
  expect(row({ args: night, source: "preset", preset: "night" }, night)).toMatchObject({
    description: "--source 'night run.mp4'",
    detail: "Preset night, as it runs now. Select this row to edit them.",
  });
  expect(row({ args: ["--token", "abc"], source: "own" }, night)).toMatchObject({
    description: "--token •••",
    detail: "Your own arguments, changed for this run. Select this row to edit them.",
  });
});

it("asks for package installations on their own", () => {
  const install = installReview({
    name: "comm_node",
    host: "orin-nano",
    packages: ["flask==3.1.0", "pyserial>=3.5", "numpy", "opencv-python"],
    source: "PyPI",
    running: true,
  });
  expect(install.title).toBe("Install Python packages for comm_node on orin-nano");
  expect(install.option).toEqual({
    act: "start",
    label: "Install 4 packages",
    description: "flask==3.1.0, pyserial>=3.5, numpy and more",
    detail: "Prepares a separate environment from PyPI. The running program keeps the one it uses.",
  });
  expect(install.details).toHaveLength(4);
  // Only a ROS 2 node also starts without its packages, for example where there is no network.
  expect(install.actions).toEqual([]);
  const node = {
    name: "comm_node",
    host: "orin-nano",
    packages: ["pyserial"],
    source: "PyPI",
    optional: true,
  };
  expect(installReview(node).actions).toMatchObject([{ act: "without", label: "Start Without Them" }]);
});

it("says everything that Enter does when arguments are chosen first", () => {
  const plain = { name: "worker", host: "orin-nano", debug: false, restart: false, ends: false };
  expect(argumentsIntro(plain)).toEqual({
    title: "Run worker on orin-nano with…",
    prompt: "Enter runs worker. Escape cancels.",
    verb: "Run with",
  });
  expect(argumentsIntro({ ...plain, restart: true, waiting: { needed: [0] } })).toEqual({
    title: "Deploy and restart worker on orin-nano with…",
    prompt: "Enter deploys 1 file and restarts worker. Escape cancels.",
    verb: "Deploy and restart with",
  });
  expect(argumentsIntro({ ...plain, debug: true, ends: true, waiting: { needed: [] } }).prompt).toBe(
    "Enter deploys the new version, ends the running program and starts the debugger. Escape cancels.",
  );
  expect(argumentsIntro({ ...plain, debug: true, restart: true }).prompt).toBe(
    "Enter restarts the debugger. Escape cancels.",
  );
});
