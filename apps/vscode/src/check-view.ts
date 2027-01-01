/** Turns the result of an adaptation check into the sentences, rows and buttons of its page. */
import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { Dependencies, EnvironmentPatchV2, PackageRequirement } from "@jetanvil/contracts";
import { normalizeName, type PlannedPackage } from "@jetanvil/core";
import type { Inventory } from "@jetanvil/discovery/desktop";
import { covers, type Fit, type HandInstalled } from "@jetanvil/discovery/fit";
import type { CheckAction, CheckItemView, CheckView } from "./protocol.ts";

const plural = (count: number, one: string, many = one + "s") => count + " " + (count === 1 ? one : many);
const place = ({ path, line }: { path: string; line: number }) => path + ":" + line;
const architecture = (machine: string) => ({ aarch64: "ARM64", x86_64: "x86-64" })[machine] ?? machine;

export type CheckContext = {
  host: string;
  project: string;
  /** Name of the Python that runs the project on this computer. */
  python?: string;
  settings: EnvironmentPatchV2;
  /** Items that the user set aside. */
  dismissed: readonly string[];
  /** Download addresses that the user entered and has not saved yet. */
  pages?: Readonly<Record<string, string>>;
  /** Items that were tried again after the first check. */
  tried?: boolean;
  draft?: "list" | "project";
  /** The list was written from this page. */
  created?: boolean;
  /** The home folder, to shorten paths. */
  home?: string;
};

const button = (action: CheckAction, label: string) => ({ action, label });

/** Known makers. Every other address is entered once and then belongs to the project. */
export const sdkPages: Record<string, string> = {
  gxipy: "https://en.daheng-imaging.com/list-58-1.html",
  pyzed: "https://www.stereolabs.com/developers/release",
  mvimport: "https://www.hikrobotics.com/en/machinevision/service/download/",
};
export function sdkPage(name: string, { settings, pages }: Pick<CheckContext, "settings" | "pages">) {
  const saved = Object.values(settings.dependencies ?? {})
    .flat()
    .find((item) => item.kind === "sdk" && normalizeName(item.name) === name);
  return pages?.[name] ?? saved?.page ?? sdkPages[name];
}

function sdkItem(sdk: HandInstalled, fit: Fit, context: CheckContext): CheckItemView {
  const { host } = context;
  const id = "sdk:" + sdk.name;
  const at = sdk.at && place(sdk.at);
  if (sdk.status === "ready")
    return {
      id,
      tone: "ok",
      done: true,
      title: `${[sdk.name, sdk.there].filter(Boolean).join(" ")} works on ${host}`,
    };
  if (context.dismissed.includes(id))
    return {
      id,
      tone: "muted",
      done: true,
      title: `${sdk.name} is skipped`,
      text: at && `The program stops at ${at} when it loads this module.`,
      actions: [button("restore", "Undo")],
    };
  const { library } = sdk;
  const page = sdkPage(sdk.name, context);
  const failed = sdk.status === "failed";
  return {
    id,
    tone: "warning",
    title: failed
      ? `${sdk.name} is on ${host}, but it does not load`
      : `${sdk.name} has to be installed by hand`,
    text: [
      sdk.origin
        ? `On this computer it came from ${sdk.origin}.`
        : "It is not on PyPI. Such packages usually belong to the SDK of a camera or sensor.",
      library?.machine &&
        library.machine !== "arm64" &&
        fit.device.machine === "aarch64" &&
        `The copy on this computer uses ${basename(library.file)}, which is compiled for ${library.machine}` +
          (library.owner ? "." : " and comes from no system package."),
    ]
      .filter(Boolean)
      .join(" "),
    ...(at && { rows: [{ name: "import " + sdk.module, at }] }),
    steps: [
      {
        text: `Download the version for ${architecture(fit.device.machine)}.`,
        actions: page
          ? [button("page", "Open Download Page"), button("address", "Change Address…")]
          : [button("address", "Add Download Address…")],
      },
      { text: `Install it on ${host}.`, actions: [button("terminal", "Open Remote Terminal")] },
      { text: `Let JetAnvil try "import ${sdk.module}" there.`, actions: [button("run", "Check Again")] },
    ],
    ...((failed || context.tried) && sdk.error && { tried: sdk.error }),
    actions: [button("leaveOut", "Continue without It")],
  };
}

/** Similar findings share one item when there are many, so that the page stays readable. */
function grouped<T>(
  items: readonly T[],
  limit: number,
  one: (item: T) => CheckItemView,
  all: (items: readonly T[]) => CheckItemView,
) {
  return items.length > limit ? [all(items)] : items.map(one);
}

/** The title of a group only has a number. */
function asideNames({ rows = [] }: CheckItemView) {
  const names = rows.slice(0, 4).map((row) => row.name);
  const more = rows.length - names.length;
  return names.length ? ": " + names.join(", ") + (more ? " and " + more + " more" : "") : "";
}
const words = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names.at(-1);

type Settings = EnvironmentPatchV2;
const askedRos = (settings: Settings) => settings.target?.rosDistribution ?? "humble";
/** The distribution that the project gets on this device. A device without one can install the one of its Ubuntu. */
export function rosTarget({ ros, device }: Fit, settings: Settings) {
  if (!ros) return;
  const asked = askedRos(settings);
  if (ros.there.includes(asked)) return asked;
  // The names follow the alphabet. "rolling" is no release.
  const newest = ros.there.filter((name) => name !== "rolling").at(-1) ?? ros.there.at(-1);
  const minor = device.python.split(".").slice(0, 2).join(".");
  return newest ?? { "3.8": "foxy", "3.10": "humble", "3.12": "jazzy" }[minor] ?? asked;
}

/** Ubuntu names the Python packages of ROS 2 this way. Two modules belong to the system instead. */
const aptName = (module: string, distribution: string) =>
  ({ yaml: "python3-yaml", numpy: "python3-numpy" })[module] ??
  "ros-" + distribution + "-" + module.replaceAll("_", "-");

function rosItems(fit: Fit, context: CheckContext): (CheckItemView | { add: CheckItemView })[] {
  const { ros } = fit;
  if (!ros?.required) return [];
  const { host, settings, home } = context;
  const { there, here, own, lacks } = ros;
  const short = (path: string) =>
    home && path.startsWith(home + "/") ? "~" + path.slice(home.length) : path;
  const target = rosTarget(fit, settings)!;
  const result: ReturnType<typeof rosItems> = [];
  const first = ros.names[0] ?? own[0]?.name;
  if (there.length)
    result.push({
      id: "ros",
      tone: "ok",
      done: true,
      title: `${host} has ROS 2 ${target}`,
      ...(here.length &&
        !here.includes(target) && {
          text: `This computer has ${words(here)}. On ${host} the project uses ${target}.`,
        }),
    });
  else
    result.push({
      add: {
        id: "ros",
        tone: "warning",
        title: `${host} has no ROS 2`,
        text:
          `The program stops when it loads ${first}.` +
          (target === "jazzy"
            ? " Save the result first. Then Device → ROS 2 can install Jazzy."
            : ` Install ${target} in /opt/ros/${target}.`),
        ...(first && { rows: [{ name: "import " + first, at: place(ros.at) }] }),
        actions: [button("terminal", "Open Remote Terminal"), button("leaveOut", "Not Needed")],
      },
    });
  const absent = lacks[target] ?? [];
  if (absent.length)
    result.push({
      add: {
        id: "ros:packages",
        tone: "warning",
        title: `ROS 2 ${target} on ${host} lacks ${plural(absent.length, "module")} that the program needs`,
        text: `Many distributions are installed in parts. Install the missing ones there, for example ${aptName(absent[0]!.name, target)} with apt.${here.length ? "" : " A package of your own has to be built there."}`,
        rows: absent.map((item) => ({ name: item.name, at: place(item) })),
        actions: [button("terminal", "Open Remote Terminal"), button("leaveOut", "Not Needed")],
      },
    });
  // A provider is another project of this workspace. It builds these packages.
  if (settings.runtime?.ros2?.provider || settings.build?.system === "colcon") return result;
  for (const item of own)
    result.push({
      add: {
        id: "ros:" + item.name,
        tone: "warning",
        title: `${item.name} is not part of ROS 2, so it has to be built on ${host}`,
        text:
          (item.folder ? `Its source is in ${short(item.folder)}. ` : "") +
          "Import the folder that contains it as a second project, let that one build on the device, and name it under runtime.ros2.provider here.",
        rows: [{ name: "import " + item.name, at: place(item) }],
        actions: [button("rosGuide", "Open Guide"), button("leaveOut", "Continue without It")],
      },
    });
  return result;
}

// Keep a dismissal tied to one SDK directory even if another project file changes the scan order.
export function visualizationId(site: { language: string; root: string }) {
  return (
    "visualization:" +
    createHash("sha256")
      .update(site.language + "/" + site.root)
      .digest("hex")
      .slice(0, 24)
  );
}

function items(fit: Fit, context: CheckContext): CheckItemView[] {
  const { host, python, dismissed, draft } = context;
  const result: CheckItemView[] = [];
  const device = `Python ${fit.device.python.split(".").slice(0, 2).join(".")} on ${architecture(fit.device.machine)}`;
  /** Everything except an SDK can be set aside with one click and taken back the same way. */
  const add = (item: CheckItemView) => {
    if (!dismissed.includes(item.id)) result.push(item);
    else
      result.push({
        id: item.id,
        tone: "muted",
        done: true,
        title: item.title,
        text: "You set this aside" + asideNames(item) + ".",
        actions: [button("restore", "Undo")],
      });
  };
  if (fit.visualization) {
    // Old cached checks only have the combined list.
    const sites: NonNullable<typeof fit.visualization.sites> = fit.visualization.sites ?? [
      {
        language: "python" as const,
        root: "jetanvil_viz",
        scope: "deployment" as const,
        absent: fit.visualization.missing,
        excluded: [],
        setup: undefined,
      },
    ];
    sites.forEach((site) => {
      const { language, scope, root, absent, excluded, setup } = site;
      const count = absent.length + excluded.length;
      const name = (language === "cpp" ? "C++" : "Python") + " visualization SDK";
      const flat = language === "python" && context.settings.deployment?.layout === "flat";
      const needsReview = count > 0 || !!site.reviewSetup || flat;
      const hint =
        language === "cpp"
          ? (scope === "local"
              ? "Local builds outside JetAnvil use the SDK on this computer."
              : "Both local and device builds need the SDK in File Selection.") +
            " The build host needs libjsoncpp-dev."
          : setup && !needsReview
            ? "Found SDK and package_data declarations in " + setup + "."
            : setup
              ? "In " +
                setup +
                ", include jetanvil_viz in packages and its HTML, CSS and JS files in package_data. Rebuild with colcon."
              : !count
                ? "Image previews require NumPy and OpenCV with JPEG support. Values and charts work without them."
                : "";
      const summary = [
        absent.length && plural(absent.length, "missing file"),
        excluded.length && plural(excluded.length, "file") + " not selected",
        site.reviewSetup && "Check setup.py for SDK packaging",
        flat && "Preserve the package directory",
      ]
        .filter(Boolean)
        .join(" · ");
      const identified = !!fit.visualization?.sites;
      const put = needsReview ? add : (item: CheckItemView) => result.push(item);
      put({
        id: identified ? visualizationId(site) : "visualization",
        tone: needsReview ? "warning" : "ok",
        ...(!needsReview && { done: true }),
        title: needsReview ? name + " · " + summary : name + " files found",
        text: [
          absent.length ? "Put the complete SDK in " + root + "." : "Found SDK files in " + root + ".",
          site.otherCopy &&
            "Another copy is in " +
              site.otherCopy +
              ". If your program changes sys.path, check that it can import that copy.",
          excluded.length && "Check File Selection, ignored files and deployment groups.",
          flat && "Use the preserve deployment layout so Python can import the package.",
          hint,
        ]
          .filter(Boolean)
          .join(" "),
        ...(identified &&
          needsReview && {
            actions: [
              ...(absent.length ? [button("addVisualizationSdk", "Add Visualization SDK…")] : []),
              ...(excluded.length ? [button("fileSelection", "File Selection")] : []),
              ...(setup && site.reviewSetup ? [button("openSetup", "Open setup.py")] : []),
              button("leaveOut", "Not Needed"),
            ],
          }),
        ...(count && {
          rows: [
            ...absent.map((name) => ({ name, ...(fit.visualization?.sites && { note: "Missing locally" }) })),
            ...excluded.map((name) => ({ name, note: "Not selected" })),
          ].slice(0, 24),
        }),
      });
    });
  }
  const list = fit.list?.[0] && basename(fit.list[0]);
  if (context.created && list && !fit.omitted.length)
    result.push({
      id: "created",
      tone: "ok",
      done: true,
      title: `${list} is the dependency list of this project now`,
      actions: [button("openList", "Open")],
    });
  const others = [...new Set(fit.unknown.flatMap((item) => item.others ?? []))];
  const addUnknown = () => {
    const many = fit.unknown.length > 1;
    const them = many ? "them" : "it";
    add({
      id: "unknown",
      tone: "warning",
      title: `${python ?? "This Python"} does not have ${plural(fit.unknown.length, "module")} that the code imports`,
      text: others.length
        ? `${words(others.slice(0, 3))} ${others.length === 1 ? "has" : "have"} ${many ? "some of them" : "it"}. Choose the Python that runs this project, or add the package to the list yourself.`
        : `No Python on this computer has ${them}. ${
            list
              ? `Add the package behind ${many ? "each module" : "it"} to ${list}.`
              : `If the program needs ${them}, write a requirements.txt with the ${many ? "packages" : "package"}.`
          } JetAnvil does not guess its name.`,
      rows: fit.unknown.map((item) => ({
        name: item.module,
        at: place(item),
        ...(item.others && { note: "in " + words(item.others.slice(0, 3)) }),
      })),
      actions: [
        ...(others.length
          ? [button("python", "Choose Another Python…")]
          : list
            ? [button("openList", "Open " + list)]
            : []),
        button("leaveOut", "Not Needed"),
      ],
    });
  };
  // The wrong Python would make everything below less reliable. If there is no better one, the list comes first.
  if (fit.unknown.length && others.length) addUnknown();
  if (fit.omitted.some((item) => !item.present)) {
    const many = fit.omitted.length > 1;
    const file = list === "requirements.txt" ? "Add to requirements.txt…" : "Create requirements.txt…";
    const names = fit.omitted.map((item) => ({
      name: item.name,
      at: place(item),
      note: [
        normalizeName(item.module.split(".")[0]!) !== item.name && "import " + item.module,
        item.version && item.version + " on this computer",
        item.present && (item.present.version ?? "a version") + " on " + host,
      ]
        .filter(Boolean)
        .join(" · "),
    }));
    add({
      id: "omitted",
      tone: "warning",
      title: fit.list
        ? `Your code uses ${plural(names.length, "package")} that ${list} does not list`
        : `${context.project} has no dependency list`,
      text: fit.list
        ? `${many ? "They are" : "It is"} installed on this computer, so nothing fails here. On the device the program would stop at the import.`
        : `The code imports ${plural(names.length, "package")}. JetAnvil can write the list from ${python ?? "your Python"}, with the names and versions that work here.`,
      rows: names,
      actions:
        draft === "list"
          ? [button("saveList", "Save File"), button("discard", "Discard")]
          : [
              button("list", file),
              ...(fit.list ? [button("leaveOut", many ? "They Are Not Needed" : "It Is Not Needed")] : []),
            ],
    });
  }
  if (fit.unknown.length && !others.length) addUnknown();
  result.push(...fit.sdks.map((sdk) => sdkItem(sdk, fit, context)));
  for (const item of rosItems(fit, context))
    if ("add" in item) add(item.add);
    else result.push(item);
  for (const item of fit.packages.filter((p) => p.there === undefined))
    add({
      id: "package:" + item.name,
      tone: "error",
      title: `${item.name} has no package for this device`,
      text:
        item.why?.kind === "source"
          ? `Only the source of ${item.why.version} is published, and JetAnvil does not build Python packages.`
          : item.why?.kind === "platform"
            ? `PyPI has ${item.why.version}, but nothing for ${device}.`
            : `PyPI has nothing for ${device} within the limits of the list.`,
      actions: [button("leaveOut", "It Is Not Needed")],
    });
  // A package that is left out is no longer part of the result. Keep the way back.
  for (const id of dismissed)
    if (id.startsWith("package:") && !fit.packages.some((p) => "package:" + p.name === id))
      result.push({
        id,
        tone: "muted",
        done: true,
        title: `${id.slice(8)} is left out`,
        text: "You set this aside.",
        actions: [button("restore", "Undo")],
      });
  if (fit.conflict)
    add({
      id: "conflict",
      tone: "warning",
      title: "Some packages do not fit together on this device",
      text: fit.conflict,
      actions: [...(list ? [button("openList", "Open " + list)] : []), button("leaveOut", "Continue Anyway")],
    });
  for (const item of fit.elsewhere)
    add({
      id: "elsewhere:" + item.text,
      tone: "warning",
      title: `${item.name ?? basename(item.text)} does not come from PyPI`,
      text: `The list takes it from ${item.text}. Install it on ${host} yourself, or replace it with a published package.`,
      rows: [{ name: item.name ?? item.text, at: place(item) }],
      actions: [button("terminal", "Open Remote Terminal"), button("leaveOut", "Continue without It")],
    });
  if (fit.unread.length)
    add({
      id: "unread",
      tone: "warning",
      title: `${plural(fit.unread.length, "line")} of the list could not be read`,
      rows: fit.unread.map((item) => ({ name: item.text, at: place(item) })),
      actions: [button("leaveOut", "Ignore")],
    });
  const binary =
    "Compiled files cannot be converted. Ask the maker for the ARM64 version, which often ships in the same SDK.";
  const select =
    " CMakeLists.txt can choose the right file by CMAKE_SYSTEM_PROCESSOR, so that both computers keep working.";
  for (const item of grouped(
    fit.binaries,
    3,
    (file) => ({
      id: "binary:" + file.path,
      tone: "error" as const,
      title: `${basename(file.path)} is compiled for ${file.machine}`,
      text: binary + (file.at ? select : ""),
      rows: [{ name: file.path, ...(file.at && { at: file.at }) }],
      actions: [
        ...(file.at ? [button("open", "Open " + basename(file.at).replace(/:\d+$/, ""))] : []),
        button("leaveOut", "It Is Not Needed"),
      ],
    }),
    (files) => ({
      id: "binaries",
      tone: "error" as const,
      title: `${files.length} files are compiled for x86`,
      text: binary + (files.some((file) => file.at) ? select : ""),
      rows: files.slice(0, 40).map((file) => ({ name: file.path, ...(file.at && { at: file.at }) })),
      actions: [button("leaveOut", "They Are Not Needed")],
    }),
  ))
    add(item);
  const code =
    "SSE and AVX do not exist on Jetson, so this needs a change in your code. JetAnvil does not touch it.";
  const lines = (numbers: readonly number[]) =>
    (numbers.length === 1 ? "line " : "lines ") +
    numbers.slice(0, 6).join(", ") +
    (numbers.length > 6 ? " and more" : "");
  for (const item of grouped(
    fit.instructions,
    3,
    (file) => ({
      id: "x86:" + file.path,
      tone: "error" as const,
      title: `${basename(file.path)} uses instructions that only x86 processors have`,
      text: code,
      rows: [{ name: file.path, at: file.path + ":" + file.lines[0], note: lines(file.lines) }],
      actions: [button("open", "Open " + basename(file.path)), button("leaveOut", "It Is Not Needed")],
    }),
    (files) => ({
      id: "x86",
      tone: "error" as const,
      title: `${files.length} source files use instructions that only x86 processors have`,
      text: code,
      rows: files
        .slice(0, 40)
        .map((file) => ({ name: file.path, at: file.path + ":" + file.lines[0], note: lines(file.lines) })),
      actions: [button("leaveOut", "They Are Not Needed")],
    }),
  ))
    add(item);
  for (const library of fit.libraries) {
    if (library.there !== undefined || (library.package && fit.aptUnavailable)) continue;
    const { file } = library;
    add({
      id: "library:" + library.name,
      tone: library.required ? "warning" : "info",
      title: library.package
        ? `${host} does not offer ${library.package}`
        : file
          ? `${library.name} has to be installed by hand`
          : `${library.name} was not found on this computer`,
      text: library.package
        ? `${library.name} comes from this system package here. The device needs it under another name or from another source.`
        : file
          ? `The build uses ${file}, which comes from no system package${library.machine && library.machine !== "arm64" && fit.device.machine === "aarch64" ? " and is compiled for " + library.machine : ""}.`
          : "Without a copy here, JetAnvil cannot tell which system package provides it.",
      rows: [{ name: library.name, at: place(library.at) }],
      actions: [
        button("terminal", "Open Remote Terminal"),
        button("leaveOut", file ? "I Installed It" : "Not Needed"),
      ],
    });
  }
  const engines = fit.models.filter((model) => model.format === "tensorrt");
  if (engines.length && fit.device.machine === "aarch64")
    add({
      id: "engines",
      tone: "warning",
      title: `${plural(engines.length, "TensorRT engine")} only ${engines.length === 1 ? "fits" : "fit"} the kind of GPU that made ${engines.length === 1 ? "it" : "them"}`,
      text: `Make ${engines.length === 1 ? "it" : "them"} again on ${host} before the program loads ${engines.length === 1 ? "it" : "them"}.`,
      rows: engines.slice(0, 40).map((model) => ({
        name: basename(model.path),
        note: model.from ? "from " + basename(model.from) : "its original model is not in the project",
      })),
      actions: [button("leaveOut", "I Will Do That")],
    });
  return result;
}

const majorOf = (version: string) => version.split(".", 1)[0];
/** One row for each package of the list. */
function packageRow(item: PlannedPackage, fit: Fit): CheckView["packages"][number] {
  const { name, here, there, why } = item;
  const row = (tone: CheckItemView["tone"], state: string, reason?: string) => ({
    name,
    ...(here !== undefined && { here }),
    there: there!,
    tone,
    state,
    ...(reason && { why: reason }),
  });
  const short = here?.split("+", 1)[0];
  // Nobody listed it, so the page says why it is there.
  const ros = fit.ros?.python.includes(name) ? "ROS 2 needs it" : undefined;
  if (why?.kind === "cpu")
    return row("warning", "Runs on the CPU", "PyPI has no version with GPU support for this device");
  if (short === there) return row("ok", "Same version", ros);
  const reason =
    why?.kind === "gpu"
      ? `${why.version} for ARM64 has no GPU support`
      : why?.kind === "source"
        ? `Only the source of ${why.version} is published`
        : why?.kind === "platform"
          ? `${why.version} has no package for Python ${fit.device.python.split(".").slice(0, 2).join(".")} on ${architecture(fit.device.machine)}`
          : why?.kind === "unpublished"
            ? `PyPI has no ${why.version}`
            : why?.kind === "needs"
              ? `${why.name} ${why.version} needs it`
              : undefined;
  if (short === undefined) return row("info", why ? "Other version" : "Newest version", reason ?? ros);
  if (majorOf(short) !== majorOf(there!))
    return row("warning", "New major version", reason ?? ros ?? "The list allows it");
  return row("info", "Other version", reason ?? ros ?? "The list asks for it");
}

/** One row for a package that the device has by itself. */
function presentRow({ name, version, present }: Fit["omitted"][number]): CheckView["packages"][number] {
  const there = present!.version;
  const here = version?.split("+", 1)[0];
  const same = there !== undefined && here !== undefined && (there === here || here.startsWith(there + "."));
  return {
    name,
    ...(version !== undefined && { here: version }),
    there: there ?? "Installed",
    tone: same ? "ok" : "info",
    state: same ? "Same version" : there === undefined ? "Unknown version" : "Other version",
  };
}

/** 1:4.5.4+dfsg-9ubuntu4 is OpenCV 4.5.4. */
const upstream = (version: string) => version.replace(/^\d+:/, "").replace(/[-+~].*$/, "");
function libraryRow(library: Fit["libraries"][number]): CheckView["libraries"][number] {
  const here = library.here && upstream(library.here);
  const there = library.there && upstream(library.there);
  return {
    name: library.name,
    package: library.package!,
    ...(here && { here }),
    ...(there && { there }),
    tone: library.installed ? "ok" : "info",
    state: library.installed
      ? "Already installed"
      : here === there
        ? "Same version"
        : here
          ? "Other version"
          : "Available",
  };
}

/** The version as pip and jetanvil.yaml accept it. Releases such as 2.9.0.post0 need a range. */
export function pin(version: string) {
  const release = /^\d+(?:\.\d+)*/.exec(version)?.[0] ?? version;
  if (release === version) return "==" + version;
  const parts = release.split(".").map(Number);
  return `>=${release},<${[...parts.slice(0, -1), parts.at(-1)! + 1].join(".")}`;
}

/** What jetanvil.yaml should ask for on the device. The dependency list of the project stays as it is. */
export function deviceDependencies(
  fit: Fit,
  context: Pick<CheckContext, "settings" | "pages" | "dismissed">,
) {
  const { settings, dismissed } = context;
  const current = settings.dependencies ?? {};
  const packages = [
    ...fit.packages,
    ...fit.extras.map((item) => ({ name: item.name, there: item.version })),
  ].filter((item) => item.there !== undefined && !dismissed.includes("package:" + item.name));
  const sdks = new Set(fit.sdks.map((sdk) => sdk.name));
  const elsewhere = new Set(
    (["build", "deploy", "verify"] as const).flatMap((phase) =>
      (current[phase] ?? []).flatMap((item) => (item.kind === "python" ? normalizeName(item.name) : [])),
    ),
  );
  const wanted = new Map<string, PackageRequirement>();
  for (const item of packages.sort((a, b) => (a.name < b.name ? -1 : 1)))
    if (!elsewhere.has(item.name))
      wanted.set(item.name, { kind: "python", name: item.name, version: pin(item.there!) });
  for (const sdk of fit.sdks) {
    const page = sdkPage(sdk.name, context);
    wanted.set(sdk.name, { kind: "sdk", name: sdk.name, import: sdk.module, ...(page && { page }) });
  }
  // Entries keep their place and the spelling of their name, so that the preview shows only real changes.
  const kept = (current.run ?? []).flatMap((item): PackageRequirement[] => {
    if (item.kind !== "python" && !(item.kind === "sdk" && sdks.has(normalizeName(item.name)))) return [item];
    const name = normalizeName(item.name);
    const next = wanted.get(name);
    wanted.delete(name);
    return next
      ? [{ ...(next.kind === item.kind && item.kind === "sdk" && item), ...next, name: item.name }]
      : [];
  });
  const run = [...kept, ...wanted.values()];
  const { run: _, ...rest } = current;
  return { ...rest, ...(run.length && { run }) } satisfies Dependencies;
}
/** The order in the file means nothing. */
export function sameDependencies(a: Dependencies | undefined, b: Dependencies | undefined) {
  const text = (value: Dependencies | undefined) =>
    JSON.stringify(
      (["build", "deploy", "run", "verify"] as const).map((phase) =>
        (value?.[phase] ?? [])
          .map((item) =>
            JSON.stringify([
              item.kind,
              item.kind === "python" || item.kind === "sdk" ? normalizeName(item.name) : item.name,
              item.version?.replace(/\s+/g, ""),
              item.import,
              item.page,
              item.note,
            ]),
          )
          .sort(),
      ),
    );
  return text(a) === text(b);
}

/** Everything that the result changes in jetanvil.yaml. Empty when the file already says it. */
export function deviceChanges(
  fit: Fit,
  context: Pick<CheckContext, "settings" | "pages" | "dismissed">,
): (readonly [path: string[], value: unknown])[] {
  const { settings, dismissed } = context;
  const { runtime } = settings;
  const dependencies = deviceDependencies(fit, context);
  const changes: ReturnType<typeof deviceChanges> = [];
  if (!sameDependencies(settings.dependencies, dependencies)) changes.push([["dependencies"], dependencies]);
  if (fit.ros?.required && !dismissed.includes("ros")) {
    const target = rosTarget(fit, settings)!;
    if (target !== askedRos(settings)) changes.push([["target", "rosDistribution"], target]);
    // Python and binaries see ROS 2 only when the project asks for it.
    if (
      fit.ros.there.length &&
      runtime?.entry &&
      (runtime.type === "python" || runtime.type === "binary") &&
      !runtime.ros2 &&
      settings.build?.system !== "colcon"
    )
      changes.push([["runtime", "ros2"], {}]);
  }
  return changes;
}

/** A new or longer requirements.txt. Existing lines stay as they are. */
export function listDraft(fit: Fit, python: string | undefined, before?: string) {
  const line = (name: string, version?: string) => name + (version ? "==" + version.split("+", 1)[0] : "");
  const added = fit.omitted.map((item) => line(item.name, item.version));
  if (before !== undefined) {
    const eol = before.includes("\r\n") ? "\r\n" : "\n";
    return before + (before && !before.endsWith("\n") ? eol : "") + added.join(eol) + eol;
  }
  const listed = fit.packages.map((item) => line(item.name, item.here));
  const all = [...new Set([...listed, ...added])].sort((a, b) =>
    a.toLowerCase() < b.toLowerCase() ? -1 : 1,
  );
  return [
    python ? `# Versions of "${python}" on this computer` : "# Python packages of this project",
    ...all,
    ...fit.sdks.map((sdk) => `# ${sdk.name} is installed by hand, see jetanvil.yaml.`),
    "",
  ].join("\n");
}

export function fileSize(bytes: number) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  while (value >= 999.5 && units.length > 1) {
    value /= 1000;
    units.shift();
  }
  return (units.length > 1 || value >= 10 ? Math.round(value) : value.toFixed(1)) + " " + units[0];
}

export function checkView(fit: Fit, context: CheckContext): CheckView {
  const { device } = fit;
  const list = fit.list?.[0] && basename(fit.list[0]);
  const packages = fit.packages
    .filter((item) => item.there !== undefined)
    .map((item) => packageRow(item, fit));
  const present =
    fit.omitted.length > 0 && fit.omitted.every((item) => item.present) && fit.omitted.map(presentRow);
  return {
    host: context.host,
    facts: [
      device.jetpack && "JetPack " + device.jetpack,
      "Python " + device.python.split(".").slice(0, 2).join("."),
      device.cuda && "CUDA " + device.cuda,
      !device.jetpack && architecture(device.machine),
    ].filter((item) => typeof item === "string"),
    ...(context.python && { python: context.python }),
    ...(list && { list }),
    items: items(fit, context),
    packages,
    libraries: fit.libraries.filter((library) => library.package && library.there).map(libraryRow),
    ...(present && { present }),
    ...(fit.skipped.length && { skipped: fit.skipped }),
    ...(fit.count &&
      packages.length && { download: { count: fit.count, size: fileSize(fit.downloadBytes) } }),
    ...(context.draft && { draft: context.draft }),
    saved: !deviceChanges(fit, context).length,
  };
}

/** Tells how well one Python of this computer fits the project. */
export function pythonDetail(
  inventory: Inventory,
  names: readonly string[],
  modules: readonly string[],
  list?: string,
) {
  const absent = inventory.absent.filter(
    (module) => modules.includes(module) && !names.some((name) => covers(name, module)),
  );
  const missing = [...names.filter((name) => inventory.packages[name] === undefined), ...absent];
  const shown =
    missing.slice(0, 4).join(", ") + (missing.length > 4 ? " and " + (missing.length - 4) + " more" : "");
  return {
    missing: missing.length,
    detail: missing.length
      ? `Missing ${missing.length}: ${shown}`
      : list
        ? `Has every package of ${list}`
        : `Has every package that the code imports`,
  };
}
