import { expect, it } from "vitest";
import { deployReview, launchReview } from "../src/review-prompts.ts";

const [old, next] = ["a".repeat(64), "b".repeat(64)];
const label = (id: string) => (id === old ? "#001" : id === next ? "#002" : id.slice(0, 12));
const request = {
  directory: ".jetanvil/projects/6f1c/web",
  releaseId: next,
  runtime: { type: "python" as const, entry: "src/web.py", args: [] as string[], env: {} },
};
const base = { restart: false, install: false, name: "comm_node", host: "orin-nano", request, label };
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

it("states arguments, variables, packages and interpreters only when a launch has them", () => {
  const plain = launchReview({ ...base, mode: "run", pages: [] });
  expect(plain.title).toBe("Run comm_node on orin-nano");
  expect(plain.option.detail).toBe("Runs src/web.py.");
  const runtime = { ...request.runtime, args: ["--fast"], env: { MODE: "secret-value", LEVEL: "2" } };
  const full = launchReview({
    ...base,
    mode: "run",
    install: true,
    request: { ...request, runtime },
    pages: [],
    python: "Isolated venv · PyPI",
    ros: "jazzy · Domain 42",
  });
  expect(full.option.label).toBe("Install dependencies & Run Project");
  expect(full.option.detail).toBe("Runs src/web.py with 1 argument and 2 environment variables.");
  expect(full.details).toEqual(
    expect.arrayContaining([
      { label: "Environment variables", description: "MODE, LEVEL" },
      { label: "Python", description: "Isolated venv · PyPI" },
      { label: "ROS 2", description: "jazzy · Domain 42" },
    ]),
  );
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
