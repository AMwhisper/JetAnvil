import * as vscode from "vscode";
import { localPath } from "./local-paths.ts";
import { parseDevice, parseLifecycleInputs, type ProjectIssue } from "@jetanvil/core";
import { scenarioLabels, type Binding, type Scenario } from "./protocol.ts";

export const example = vscode.Uri.parse("jetanvil-example:/yolov8-onnx/jetanvil.yaml");
export const same = (a: vscode.Uri | undefined, b: vscode.Uri) =>
  a?.toString() === b.toString() ||
  (a?.scheme === "file" && b.scheme === "file" && localPath(a.fsPath) === localPath(b.fsPath));

export async function textFile(uri: vscode.Uri, limit: number) {
  if ((await vscode.workspace.fs.stat(uri)).size > limit)
    throw new Error("The file exceeds the limit of " + limit + " bytes.");
  return new TextDecoder("utf-8", { fatal: true }).decode(await vscode.workspace.fs.readFile(uri));
}

export async function findProjects() {
  const files = await vscode.workspace.findFiles("**/jetanvil.yaml", "**/{.git,.venv,node_modules,dist,build,install,log}/**");
  return files.sort(
    (a, b) => a.path.split("/").length - b.path.split("/").length || a.toString().localeCompare(b.toString()),
  );
}

export async function pickProject() {
  const files = await findProjects();
  const items = files.map((uri) => ({ label: vscode.workspace.asRelativePath(uri, true), uri }));
  const picked = await vscode.window.showQuickPick(
    [...items, { label: "$(folder-opened) Browse for jetanvil.yaml…", uri: undefined }],
    { title: "JetAnvil · Select Project" },
  );
  if (!picked) return;
  if (picked.uri) return picked.uri;
  const [file] =
    (await vscode.window.showOpenDialog({
      title: "Select Project Configuration",
      canSelectMany: false,
      filters: { YAML: ["yaml"] },
    })) ?? [];
  return file;
}

export function markIssue(issue: ProjectIssue) {
  const start = new vscode.Position(Math.max(0, (issue.line ?? 1) - 1), Math.max(0, (issue.column ?? 1) - 1));
  const diagnostic = new vscode.Diagnostic(
    new vscode.Range(start, start.translate(0, 1)),
    [issue.path, issue.message].filter(Boolean).join(" · "),
    vscode.DiagnosticSeverity.Error,
  );
  diagnostic.source = "JetAnvil";
  diagnostic.code = issue.code;
  return diagnostic;
}

type SourceItem = vscode.QuickPickItem & { choice: Scenario | "none" | "device" | "inputs" | "facts" };

export async function pickSource(current: Binding): Promise<Binding | undefined> {
  const items: SourceItem[] = Object.entries(scenarioLabels).map(([s, title]) => ({
    label: "$(beaker) " + title,
    description: "Simulated inventory and digests",
    choice: s as Scenario,
  }));
  if (vscode.workspace.isTrusted) {
    items.push({
      choice: "device",
      label: "$(database) Import Device Inventory…",
      description: "device.json",
    });
    if (current.kind === "imported") {
      items.push(
        { choice: "inputs", label: "Import Artifact Digests and Receipts…", description: "inputs.json" },
        { choice: "facts", label: "Import Debian Package Facts…", description: "facts.json" },
      );
    }
  }
  items.push({
    choice: "none",
    label: "Clear Inputs for This Environment",
    description: "Configuration only",
  });
  const picked = await vscode.window.showQuickPick(items, {
    title: "JetAnvil · Select Inputs",
    placeHolder: vscode.workspace.isTrusted
      ? "Choose a simulation or import a local inventory for this environment"
      : "In Restricted Mode, choose a simulation or inspect the configuration",
  });
  if (!picked) return;
  const { choice } = picked;
  if (choice === "none") return { kind: "none" };
  if (choice !== "device" && choice !== "inputs" && choice !== "facts")
    return { kind: "simulation", scenario: choice };
  if (!vscode.workspace.isTrusted) return;
  const [file] =
    (await vscode.window.showOpenDialog({
      title: picked.label.replace(/^\$\(database\) /, ""),
      filters: { JSON: ["json"] },
      canSelectMany: false,
    })) ?? [];
  if (!file) return;
  const value: unknown = JSON.parse(await textFile(file, 16 * 1024 * 1024));
  if (choice === "device")
    return { kind: "imported", label: file.path.split("/").at(-1)!, device: parseDevice(value) };
  if (current.kind !== "imported") return;
  if (choice === "inputs") return { ...current, inputs: parseLifecycleInputs(value) };
  return { ...current, facts: value };
}
