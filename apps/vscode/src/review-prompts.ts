import type { ProjectPlan, RemoteProcessRequest } from "@jetanvil/controller";
import { displayArguments, formatArguments, type LaunchArguments } from "./arguments.ts";

export type ReviewAct = "copy" | "start" | "arguments" | "compare" | "changes" | "deployOnly" | "without";
/** Rows with an act do something. The others only inform, so choosing one never approves anything. */
export type ReviewRow = { label: string; description?: string; detail?: string; act?: ReviewAct };
type Page = { name: string; port: number; open?: string };

const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");
const folder = (directory: string, link?: string) =>
  link ? "~/JetAnvil/" + link : (directory.startsWith("/") ? "" : "~/") + directory + "/current";
export const uploadSize = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1024 ** 2
      ? (bytes / 1024).toFixed(1) + " KiB"
      : (bytes / 1024 ** 2).toFixed(1) + " MiB";
const opens = { vscode: " · Opens in VS Code", browser: " · Opens in the browser" } as Record<string, string>;
const uploadBytes = (plan: Pick<ProjectPlan, "files" | "needed">) =>
  plan.needed.reduce((total, index) => total + plan.files[index]!.size, 0);

/** Name the project, device and versions first. Long paths and digests follow as plain rows. */
export function launchReview({
  mode,
  restart,
  name,
  host,
  request,
  from,
  label,
  link,
  pages,
  ros,
  python,
  unseen,
  waiting,
  launch,
  running,
}: {
  mode: "run" | "debug" | "native" | "shell";
  restart: boolean;
  name: string;
  host: string;
  request: Pick<RemoteProcessRequest, "directory" | "releaseId" | "runtime">;
  /** The release of the running program that ends first. */
  from?: string;
  label: (releaseId: string) => string;
  link?: string;
  pages: Page[];
  ros?: string;
  python?: string;
  /** What lets a ROS 2 node see the packages of its project. */
  unseen?: string;
  /** Files to deploy before the start. The request names the release they replace. */
  waiting?: Pick<ProjectPlan, "files" | "needed" | "removed" | "binding">;
  launch?: LaunchArguments;
  /** The arguments of the running program. */
  running?: readonly string[];
}) {
  const { runtime, releaseId, directory } = request;
  const debug = mode === "debug" || mode === "native";
  const verb = restart ? "Restart" : debug ? "Debug" : "Run";
  const action = waiting
    ? "Deploy and " + verb
    : restart
      ? "Restart Project"
      : {
          run: "Run Project",
          debug: "Debug with pdb",
          native: "Debug in VS Code",
          shell: "Open Project Shell",
        }[mode];
  const variables = Object.keys(runtime?.env ?? {});
  const changed = waiting?.needed.map((index) => waiting.files[index]!.path) ?? [];
  const only = waiting && changed.length === 1 && !waiting.removed.length ? changed[0] : undefined;
  // The Runner compares text up to this size. A model or a video has no useful comparison anyway.
  const comparable = waiting && only && uploadBytes(waiting) <= 256 * 1024;
  return {
    title:
      (mode === "shell" ? "Open a shell for " : restart ? "Restart " : mode === "run" ? "Run " : "Debug ") +
      name +
      " on " +
      host,
    option: {
      act: "start",
      label: action,
      description: waiting
        ? (only ?? (changed.length ? count(changed.length, "file") : "Reuses every file")) +
          (changed.length ? " · " + uploadSize(uploadBytes(waiting)) : "")
        : from && from !== releaseId
          ? label(from) + " → " + label(releaseId)
          : "Release " + label(releaseId),
      detail: [
        waiting
          ? from
            ? label(from) + " keeps running until the new files are verified."
            : "Replaces " + label(releaseId) + " and runs " + runtime?.entry + "."
          : runtime
            ? "Runs " + runtime.entry + "."
            : "Interactive Bash. Commands run as the SSH user.",
        !waiting && from && "Ends the running program first.",
        waiting?.removed.length && "Leaves out " + count(waiting.removed.length, "file") + ".",
        pages.length && "Forwards " + pages.map((page) => page.name).join(", ") + ".",
      ]
        .filter(Boolean)
        .join(" "),
    } as ReviewRow,
    actions: [
      ...(launch
        ? [
            {
              act: "arguments",
              label: "Arguments",
              description: displayArguments(launch.args) || "None",
              detail:
                (launch.source === "preset"
                  ? "Preset " + launch.preset
                  : launch.source === "own"
                    ? "Your own arguments"
                    : "Project default") +
                (!running
                  ? ""
                  : formatArguments(running) === formatArguments(launch.args)
                    ? ", as it runs now"
                    : ", changed for this run") +
                ". Select this row to edit them.",
            } satisfies ReviewRow,
          ]
        : []),
      ...(waiting
        ? ([
            comparable
              ? {
                  act: "compare",
                  label: "Compare " + only.split("/").at(-1),
                  description: "Your file against " + label(releaseId),
                }
              : { act: "changes", label: "Review Changes", description: "Opens the file list" },
            {
              act: "deployOnly",
              label: "Deploy without " + (from ? "Restarting" : debug ? "Debugging" : "Running"),
            },
          ] satisfies ReviewRow[])
        : []),
    ] as ReviewRow[],
    details: [
      { label: "Folder", description: folder(directory, link) },
      ...(waiting ? [] : [{ label: "Release ID", description: releaseId }]),
      ...(waiting?.binding?.kind === "unlocked"
        ? [{ label: "Rollback", description: "Unavailable without a Python lock" }]
        : []),
      ...(variables.length ? [{ label: "Environment variables", description: variables.join(", ") }] : []),
      ...pages.map((page) => ({
        label: "Web page",
        description: page.name + " · Device port " + page.port + (opens[page.open ?? ""] ?? ""),
      })),
      ...(python ? [{ label: "Python", description: python }] : []),
      ...(unseen
        ? [{ label: "Python", description: "Starts without the packages of this project", detail: unseen }]
        : []),
      ...(ros ? [{ label: "ROS 2", description: ros }] : []),
    ] satisfies ReviewRow[] as ReviewRow[],
  };
}

/** Run with Arguments starts from the first box, so its lines say everything that Enter does. */
export function argumentsIntro({
  name,
  host,
  debug,
  restart,
  ends,
  waiting,
}: {
  name: string;
  host: string;
  debug: boolean;
  restart: boolean;
  /** A program of another kind has to end first. */
  ends: boolean;
  waiting?: Pick<ProjectPlan, "needed">;
}) {
  const action = restart ? "restart" : debug ? "debug" : "run";
  const verb = waiting ? "Deploy and " + action : action[0]!.toUpperCase() + action.slice(1);
  const steps = [
    waiting &&
      "deploys " + (waiting.needed.length ? count(waiting.needed.length, "file") : "the new version"),
    ends && "ends the running program",
    debug ? (restart ? "restarts" : "starts") + " the debugger" : action + "s " + name,
  ].filter((step) => !!step);
  const last = steps.pop();
  return {
    title: verb + " " + name + " on " + host + " with…",
    prompt: "Enter " + (steps.length ? steps.join(", ") + " and " : "") + last + ". Escape cancels.",
    verb: verb + " with",
  };
}

/** Package code can run as the SSH user, so an installation is never part of another confirmation. */
export function installReview({
  name,
  host,
  packages,
  source,
  running,
  optional,
}: {
  name: string;
  host: string;
  packages: readonly string[];
  source: string;
  /** A program that keeps its own environment while the new one is prepared. */
  running?: boolean;
  /** A ROS 2 node also starts with the Python of the system, perhaps without a network at hand. */
  optional?: boolean;
}) {
  const shown = packages.slice(0, 3).join(", ") + (packages.length > 3 ? " and more" : "");
  return {
    title: "Install Python packages for " + name + " on " + host,
    option: {
      act: "start",
      label: "Install " + count(packages.length, "package"),
      description: shown,
      detail:
        "Prepares a separate environment from " +
        source +
        "." +
        (running ? " The running program keeps the one it uses." : ""),
    } as ReviewRow,
    actions: (optional
      ? [
          {
            act: "without",
            label: "Start Without Them",
            description: "System Python",
            detail: "Starts this node with what the device already has. Installs nothing.",
          },
        ]
      : []) as ReviewRow[],
    details: packages.map((item) => ({ label: "Package", description: item })) as ReviewRow[],
  };
}

/** What a deployment changes on the device. The file list and digests stay in the rows below it. */
export function deployReview(
  plan: Pick<
    ProjectPlan,
    "files" | "needed" | "removed" | "previous" | "directory" | "linkName" | "binding" | "untracked"
  >,
  { name, host, label }: { name: string; host: string; label: (releaseId: string) => string },
) {
  const reused = plan.files.length - plan.needed.length;
  return {
    title: "Deploy " + name + " to " + host,
    option: {
      label: "Deploy Files",
      description: plan.needed.length
        ? count(plan.needed.length, "file") + " to upload · " + uploadSize(uploadBytes(plan))
        : "Reuses every file",
      detail: [
        (plan.previous ? "Replaces " + label(plan.previous) + " in " : "First deployment to ") +
          folder(plan.directory, plan.linkName) +
          ".",
        plan.removed.length && "Leaves out " + count(plan.removed.length, "file") + ".",
        plan.binding?.kind === "unlocked" && "Unlocked Python, so rollback is unavailable.",
        plan.previous && "A running program keeps its release until it restarts.",
      ]
        .filter(Boolean)
        .join(" "),
    } satisfies ReviewRow,
    details: [
      ...(plan.binding?.kind === "locked"
        ? [
            {
              label: "Python lock",
              description:
                plan.binding.lockDigest.slice(0, 12) +
                " · " +
                (plan.binding.pythonEnvironment.source === "pypi" ? "PyPI" : "Offline wheels"),
            },
          ]
        : []),
      ...(reused && plan.needed.length
        ? [{ label: "Reuse", description: count(reused, "file") + " already on the device" }]
        : []),
    ] satisfies ReviewRow[],
  };
}
