import type { ProjectPlan, RemoteProcessRequest } from "@jetanvil/controller";

/** The first row of a review acts. The others only inform, so choosing one never approves anything. */
type ReviewRow = { label: string; description?: string; detail?: string };
type Page = { name: string; port: number; open?: string };

const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");
const folder = (directory: string, link?: string) =>
  link ? "~/JetAnvil/" + link : (directory.startsWith("/") ? "" : "~/") + directory + "/current";
const size = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1024 ** 2
      ? (bytes / 1024).toFixed(1) + " KiB"
      : (bytes / 1024 ** 2).toFixed(1) + " MiB";
const opens = { vscode: " · Opens in VS Code", browser: " · Opens in the browser" } as Record<string, string>;

/** Name the project, device and versions first. Long paths and digests follow as plain rows. */
export function launchReview({
  mode,
  restart,
  install,
  name,
  host,
  request,
  from,
  label,
  link,
  pages,
  ros,
  python,
}: {
  mode: "run" | "debug" | "native" | "shell";
  restart: boolean;
  install: boolean;
  name: string;
  host: string;
  request: Pick<RemoteProcessRequest, "directory" | "releaseId" | "runtime">;
  /** The release of the running session that a restart replaces. */
  from?: string;
  label: (releaseId: string) => string;
  link?: string;
  pages: Page[];
  ros?: string;
  python?: string;
}) {
  const { runtime, releaseId, directory } = request;
  const action = restart
    ? "Restart Project"
    : {
        run: "Run Project",
        debug: "Debug with pdb",
        native: "Debug in VS Code",
        shell: "Open Project Shell",
      }[mode];
  const variables = Object.keys(runtime?.env ?? {});
  const extras = [
    runtime?.args.length && count(runtime.args.length, "argument"),
    variables.length && count(variables.length, "environment variable"),
  ].filter(Boolean);
  return {
    title:
      (mode === "shell" ? "Open a shell for " : restart ? "Restart " : mode === "run" ? "Run " : "Debug ") +
      name +
      " on " +
      host,
    option: {
      label: (install ? "Install dependencies & " : "") + action,
      description:
        from && from !== releaseId ? label(from) + " → " + label(releaseId) : "Release " + label(releaseId),
      detail: [
        runtime
          ? "Runs " + runtime.entry + (extras.length ? " with " + extras.join(" and ") : "") + "."
          : "Interactive Bash. Commands run as the SSH user.",
        restart && "Ends the running program first.",
        pages.length && "Forwards " + pages.map((page) => page.name).join(", ") + ".",
      ]
        .filter(Boolean)
        .join(" "),
    } satisfies ReviewRow,
    details: [
      { label: "Folder", description: folder(directory, link) },
      { label: "Release ID", description: releaseId },
      ...(variables.length ? [{ label: "Environment variables", description: variables.join(", ") }] : []),
      ...pages.map((page) => ({
        label: "Web page",
        description: page.name + " · Device port " + page.port + (opens[page.open ?? ""] ?? ""),
      })),
      ...(python ? [{ label: "Python", description: python }] : []),
      ...(ros ? [{ label: "ROS 2", description: ros }] : []),
    ] satisfies ReviewRow[],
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
  const bytes = plan.needed.reduce((total, index) => total + plan.files[index]!.size, 0);
  const reused = plan.files.length - plan.needed.length;
  return {
    title: "Deploy " + name + " to " + host,
    option: {
      label: "Deploy Files",
      description: plan.needed.length
        ? count(plan.needed.length, "file") + " to upload · " + size(bytes)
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
