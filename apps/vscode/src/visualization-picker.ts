import * as vscode from "vscode";
import { dirname, join } from "node:path";
import { previewFiles } from "@jetanvil/discovery";
import { projectNeeds, type SdkSite, type SdkLanguage } from "@jetanvil/discovery/needs";
import type { EnvironmentPatchV2 } from "@jetanvil/contracts";
import { stat } from "node:fs/promises";
import { askReview } from "./review-box.ts";
import { sdkParent, sdkRoot, previewSdk, sdkConflict, type SdkCopy } from "./visualization-sdk.ts";

const { window } = vscode;
const names = { python: "Python", cpp: "C++" } as const;
const changed = () => Error("The project changed. Check again before adding the SDK.");

export function sdkExample(language: SdkLanguage) {
  return vscode.Uri.parse("jetanvil-example:/visualization/dashboard." + (language === "cpp" ? "cpp" : "py"));
}

export async function chooseSdk(
  extension: string,
  project: string,
  root: string,
  settings: EnvironmentPatchV2,
  guard: () => boolean,
  requested?: SdkSite,
) {
  const title = "JetAnvil · Add Visualization SDK · " + project;
  const { runtime, build } = settings;
  const language =
    requested?.language ??
    (
      await window.showQuickPick(
        [
          {
            label: "Python",
            description: "Python 3.10+ · beside the entry or ROS 2 setup.py",
            language: "python" as const,
          },
          {
            label: "C++",
            description: "C++17 · CMake · JsonCpp · in-process dashboard",
            language: "cpp" as const,
          },
        ],
        { title, placeHolder: "Choose the SDK to copy into the active project" },
      )
    )?.language;
  if (!language) return;
  if (!guard()) throw changed();

  const { visualization, cmakeEntries } = await projectNeeds(root, settings.files, settings);
  const sites = visualization?.sites?.filter((s) => s.language === language) ?? [];
  const folders = new Map<string, string>();
  if (requested && !sites.some((s) => s.root === requested.root && s.absent.length)) throw changed();
  for (const site of sites) folders.set(dirname(site.root), site.setup ?? "Detected in project");
  if (language === "python") {
    if (runtime?.type === "python" && runtime.entry) folders.set(dirname(runtime.entry), "Entry script");
    else {
      const paths = new Set((await previewFiles(root)).selected.map((f) => f.path));
      for (const path of paths)
        if (path.endsWith("/setup.py") || path === "setup.py") {
          const parent = dirname(path);
          if (paths.has(join(parent, "package.xml"))) folders.set(parent, path);
        }
    }
  } else {
    for (const path of cmakeEntries ?? []) folders.set(dirname(path), path);
    if (build?.system === "cmake" && !folders.has(build.source ?? "."))
      folders.set(build.source ?? ".", "CMake source");
  }
  if (!folders.size) folders.set(".", "Project root");
  const placement = requested
    ? dirname(requested.root)
    : (
        await window.showQuickPick(
          [
            ...Array.from(folders, ([parent, description]) => ({
              label: join(parent, "jetanvil_viz"),
              description,
              parent,
            })),
            {
              label: "Choose Parent Directory…",
              description: "Enter an existing project-relative folder",
              parent: "",
            },
          ],
          { title, placeHolder: "Destination inside " + root },
        )
      )?.parent;
  if (placement === undefined) return;
  const parent =
    placement ||
    (await window.showInputBox({
      title,
      prompt: "Parent inside " + root + " · JetAnvil adds jetanvil_viz here",
      value: ".",
      async validateInput(folder) {
        try {
          const path = dirname(sdkParent(root, folder));
          if ((await sdkRoot(path)) === path && (await stat(path)).isDirectory()) return;
        } catch {
          /* Keep the picker open while the user corrects the folder. */
        }
        return "Enter an existing directory in the project, without links or '..'.";
      },
    }));
  if (!parent) return;
  if (!guard()) throw changed();
  const plan = await previewSdk(root, parent, language, join(extension, "dist", "sdk", language));
  if (!guard()) throw changed();
  const conflicts = sdkConflict(plan);
  if (conflicts.length)
    throw Error(
      "Conflicting SDK files in " +
        join(parent, "jetanvil_viz") +
        ": " +
        conflicts.join(", ") +
        ". Nothing copied. Back up or rename the old SDK before trying again.",
    );
  const setup =
    language === "python" && folders.get(parent)?.endsWith("setup.py") ? join(parent, "setup.py") : undefined;
  const count = plan.files.filter((f) => f.action === "create").length;
  const first = plan.files.every((f) => f.path === "LICENSE" || f.action === "create");
  if (count) {
    const answer = await askReview({
      title,
      placeholder: "Review local files · " + join(root, parent, "jetanvil_viz"),
      option: {
        act: "copy",
        label: "Copy " + count + (count === 1 ? " File" : " Files") + (first ? " and Show Example" : ""),
        description: names[language] + " · " + join(parent, "jetanvil_viz"),
        detail: "Only missing files will be added. Project configuration stays unchanged.",
      },
      details: plan.files.map((f) => ({
        label: f.path,
        description: f.action === "create" ? "Create" : "Keep",
      })),
    });
    if (answer !== "copy") return;
  }
  return { plan, setup, count, first };
}

export async function sdkAdded(plan: SdkCopy, count: number, first: boolean, setup?: string) {
  const next =
    plan.language === "cpp"
      ? "Add the SDK to CMake, link JetAnvil::viz and add your device port manually with Add Web Application."
      : setup
        ? "In " +
          setup +
          ", add 'jetanvil_viz' to packages and 'jetanvil_viz': ['*.html', '*.css', '*.js'] to package_data. Rebuild with colcon."
        : "Import jetanvil_viz from your entry script and add its device port with Add Web Application.";
  const notice =
    names[plan.language] +
    " SDK · " +
    join(plan.parent, "jetanvil_viz") +
    " · " +
    (count ? count + " added. " : "Already up to date. ") +
    next +
    " Review File Selection.";
  const show = () => window.showTextDocument(sdkExample(plan.language), { preview: true });
  if (first) {
    void window.showInformationMessage(notice);
    await show();
  } else {
    void window.showInformationMessage(notice, "Show Example").then((action) => {
      if (action === "Show Example") return show();
    });
  }
}
