import { isDeepStrictEqual } from "node:util";
import type { ProjectPlan, PythonSetupPlan, PythonSetupProgress } from "@jetanvil/controller";
import type { Fit } from "@jetanvil/discovery/fit";
import { displayArguments, formatArguments, type LaunchArguments } from "./arguments.ts";
import { fileSize } from "./check-view.ts";
import { deliveryReview } from "./project-delivery.ts";
import { plainLabel } from "./release-metadata.ts";
import type { ReviewRow } from "./review-prompts.ts";

type SetupReview = {
  name: string;
  host: string;
  plan: ProjectPlan;
  setup: PythonSetupPlan;
  fit: Pick<Fit, "sdks" | "packages">;
  entry: string;
  args?: readonly string[];
  launch?: LaunchArguments;
  ros2?: { distribution: string; domainId?: number };
  cwd?: string;
  env?: Record<string, string>;
  pages: readonly { name: string; port: number; open?: string }[];
  running?: { pid?: number; releaseId?: string; mode?: string; native?: string };
  originalLock?: string;
};

const size = (bytes?: number) => (bytes === undefined ? "Unknown" : fileSize(bytes));
const sourceName = (source: string) => (source === "pypi" ? "PyPI" : "~/.jetanvil/wheels (offline)");
const count = (n: number, unit: string) => n + " " + unit + (n === 1 ? "" : "s");

export function setupProgress(event: PythonSetupProgress, setup: PythonSetupPlan) {
  if (event.phase === "install") {
    const action = event.total ? "Installing verified packages" : "Checking the installed environment";
    return action + (event.imports.length ? " and testing imports" : "");
  }
  const step =
    event.phase === "verified"
      ? event.reused
        ? "Reused"
        : "Verified"
      : setup.request.source === "pypi"
        ? "Downloading"
        : "Reading";
  const bytes = event.phase === "verified" ? event.bytes : setup.wheels[event.index]?.size;
  return `${step} ${event.index + 1} of ${event.total} · ${event.name} · ${size(bytes)}`;
}

/** The cache and the environment may be on different filesystems. Only the Runner knows which
 * previously downloaded wheels it can verify and reuse, so these estimates are advisory. */
function spaceWarning({
  wheels,
  downloadBytes,
  expandedBytes,
  freeBytes,
}: PythonSetupPlan): ReviewRow | undefined {
  if (!wheels.length || freeBytes === undefined) return;
  const cache = wheels.reduce((sum, wheel) => sum + (wheel.size ?? 0), 0);
  const download = downloadBytes ?? 0;
  const expanded = expandedBytes ?? 0;
  let reason: string;
  if (expanded > freeBytes) reason = "Unpacking alone may need " + size(expanded) + ".";
  else if (download > freeBytes) reason = "A full download exceeds the reported free space.";
  else if (cache + expanded > freeBytes) reason = "The cache and unpacked files may not fit on one disk.";
  else if (download * 3 > freeBytes)
    reason = "Less than three times the download size is available for setup.";
  else return;
  return {
    label: "Low disk space",
    description: size(freeBytes) + " available · " + reason,
    detail:
      "Verified cached wheels can reduce the space needed. Check the cache and installation disks before continuing.",
  };
}

/** One host-side approval. Neither the launch arguments nor wheel URLs are sent to the Webview. */
export function setupReview(input: SetupReview) {
  const { name, host, plan, setup, entry, env, cwd, running, originalLock, fit, launch, ros2 } = input;
  const args = launch?.args ?? input.args ?? [];
  const { request, wheels, imports } = setup;
  const { lock, source } = request;
  const binding = plan.binding;
  if (
    binding?.kind !== "locked" ||
    plan.projectId !== request.projectId ||
    plan.environment !== request.environment ||
    request.mode !== "isolated" ||
    !isDeepStrictEqual(binding.pythonEnvironment, {
      mode: request.mode,
      source,
      requirements: request.requirements,
      lock,
    })
  )
    throw Error("Review setup again for the current project and environment.");

  const pinned = new Map(wheels.map((w) => [w.name, w]));
  const direct = new Set(request.requirements.map((line) => line.split(/[<>=]/, 1)[0]!));
  const yanked = wheels.filter((w) => w.yanked);
  const risks = fit.sdks.filter((item) => item.status !== "ready");
  const reuse = !wheels.length;
  const needed = new Set(plan.needed);
  const uploaded = plan.needed.reduce((total, i) => total + plan.files[i]!.size, 0);
  const folder = (plan.directory.startsWith("/") ? "" : "~/") + plan.directory + "/current";
  const files = [
    count(needed.size, "upload") + " (" + size(uploaded) + ")",
    plan.files.length - needed.size + " reused",
    plan.removed.length + " omitted",
  ].join(" · ");
  const version = plan.previous?.slice(0, 12);
  const variables = Object.keys(env ?? {});
  const command = ["python -B -u", formatArguments([entry]), displayArguments(args)]
    .filter(Boolean)
    .join(" ");
  const space = spaceWarning(setup);
  const details: ReviewRow[] = space ? [space] : [];
  for (const wheel of yanked)
    details.push({
      label: "Yanked wheel",
      description: wheel.name + " " + wheel.version,
      detail: "The index withdrew this file. Your lock pins its exact digest.",
    });
  for (const sdk of risks)
    details.push({
      label: "Manual SDK · " + sdk.status,
      description: sdk.name + " · import " + sdk.module,
      detail:
        (sdk.at ? sdk.at.path + ":" + sdk.at.line + " · " : "") +
        "Features that need this module may fail or prevent startup.",
    });
  if (running)
    details.push({
      label: "Stop after verification",
      description: [
        running.native || running.mode === "debug" ? "Debug session" : "Running program",
        running.pid && "PID " + running.pid,
        running.releaseId && "Release " + running.releaseId.slice(0, 12),
      ]
        .filter(Boolean)
        .join(" · "),
      detail: "The current session stays up while packages and files are prepared.",
    });
  details.push(
    {
      label: "Run",
      description: plainLabel(command),
      detail: "Isolated Python · paths relative to the release · working directory " + (cwd || "."),
    },
    {
      label: "Deployment folder",
      description: folder,
      detail: plan.current
        ? "Reuse release " + version
        : version
          ? "Replace release " + version
          : "First deployment",
    },
    { label: "Files", description: files },
    {
      label: "Python " + lock.pythonVersion,
      description: lock.platform + " · glibc " + setup.target.glibc.join(".") + " · " + sourceName(source),
      detail: reuse
        ? "Recheck the installed environment without downloading packages."
        : "Install only the reviewed wheels in this project's isolated environment.",
    },
    {
      label: "Download",
      description: size(setup.downloadBytes),
      detail:
        "Estimated unpacked size · " +
        size(setup.expandedBytes) +
        " · Available space · " +
        size(setup.freeBytes),
    },
    { label: "Import checks", description: imports.join(", ") || "None" },
    {
      label: "jetanvil.lock",
      description:
        originalLock === binding.lockDigest
          ? "Keep current pins"
          : originalLock
            ? "Update pins after deployment"
            : "Save pins after deployment",
      detail: sourceName(binding.lockSource ?? source) + " · " + binding.lockDigest,
    },
  );
  if (ros2)
    details.push({
      label: "ROS 2",
      description: ros2.distribution + (ros2.domainId !== undefined ? " · Domain ID " + ros2.domainId : ""),
      detail: "Use the ROS 2 environment installed on this device.",
    });
  if (variables.length) details.push({ label: "Environment variables", description: variables.join(", ") });
  for (const page of input.pages)
    details.push({
      label: "Forward on run",
      description: page.name + " · Device port " + page.port,
      detail:
        page.open === "vscode" ? "Open in VS Code" : page.open === "browser" ? "Open in browser" : undefined,
    });
  for (const pkg of lock.packages) {
    const before = fit.packages.find((item) => item.name === pkg.name);
    const wheel = pinned.get(pkg.name);
    const change = before?.here && before.here !== pkg.version ? before.here + " → " : "";
    details.push({
      label: (direct.has(pkg.name) ? "Direct" : "Transitive") + " · " + pkg.name,
      description:
        (change ? "Local → device · " : "") +
        change +
        pkg.version +
        (before?.why?.kind === "cpu" ? " · CPU only" : ""),
      detail: (wheel ? wheel.filename + " · " + size(wheel.size) + " · " : "") + "SHA-256 " + pkg.sha256,
    });
  }
  details.push(...deliveryReview(plan));
  for (const [index, file] of plan.files.entries())
    if (!needed.has(index)) details.push({ label: "Reuse file", description: file.path });

  const download =
    setup.downloadBytes === undefined
      ? "Download size unknown"
      : setup.downloadBytes
        ? size(setup.downloadBytes) + " download"
        : "No download";
  const summary =
    (reuse ? "Reuse environment" : "Install " + count(lock.packages.length, "package")) + " · " + download;
  const start: ReviewRow = {
    act: "start",
    label: risks.length ? "Run Anyway" : "Set Up and Run",
    description: [summary, !plan.current && "deploy", running ? "restart" : "run"]
      .filter(Boolean)
      .join(" · "),
    detail: [
      space && "Low disk space.",
      running && "Stops the current program.",
      yanked.length && "Includes a yanked wheel.",
      risks.length ? "Continue despite missing or unverified SDKs." : files,
    ]
      .filter(Boolean)
      .join(" "),
  };
  const actions: ReviewRow[] = risks.length ? [start] : [];
  if (launch)
    actions.push({
      act: "arguments",
      label: "Arguments",
      description: plainLabel(displayArguments(args)) || "None",
      detail:
        (launch.source === "preset"
          ? "Preset " + launch.preset
          : launch.source === "own"
            ? "Your own arguments"
            : "Project default") + ". Select this row to edit them.",
    });
  return {
    title: "Set Up and Run " + name + " · " + plan.environment + " on " + host,
    placeholder: "Packages and project code can run as the SSH user. Review the details before continuing.",
    // Enter on the initial warning is inert. The user has to choose the risk explicitly.
    option: risks.length
      ? ({
          label: "Manual SDKs need attention",
          description: summary + " · " + risks.map((sdk) => sdk.name).join(", "),
          detail:
            (space ? "Low disk space. " : "") +
            "Startup may fail. Install these SDKs separately or select Run Anyway.",
        } as ReviewRow)
      : start,
    actions,
    details,
  };
}
