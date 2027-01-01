import * as vscode from "vscode";
import type { ReviewAct, ReviewRow } from "./review-prompts.ts";

type Row = vscode.QuickPickItem & { act?: ReviewAct | "cancel" };
const icons: Record<ReviewAct, string> = {
  copy: "copy",
  start: "vm-running",
  arguments: "symbol-variable",
  compare: "diff",
  changes: "list-tree",
  deployOnly: "cloud-upload",
  without: "debug-step-over",
};

/** One question. Rows that only inform keep the box open, so reading them never cancels anything. */
export function askReview({
  title,
  placeholder,
  icon,
  option,
  actions = [],
  details,
}: {
  title: string;
  placeholder: string;
  icon?: string;
  option: ReviewRow;
  actions?: ReviewRow[];
  details: ReviewRow[];
}): Promise<ReviewAct | undefined> {
  return new Promise((resolve) => {
    const picker = vscode.window.createQuickPick<Row>();
    const finish = (act?: ReviewAct) => {
      resolve(act);
      picker.dispose();
    };
    const row = (item: ReviewRow): Row =>
      item.act
        ? { ...item, label: "$(" + ((item === option && icon) || icons[item.act]) + ") " + item.label }
        : item;
    picker.title = title;
    picker.placeholder = placeholder;
    picker.matchOnDescription = true;
    picker.items = [
      row(option),
      ...actions.map(row),
      { label: "$(close) Cancel", act: "cancel" },
      { label: "Details", kind: vscode.QuickPickItemKind.Separator },
      ...details.map(row),
    ];
    picker.onDidAccept(() => {
      const act = picker.selectedItems[0]?.act;
      if (act) finish(act === "cancel" ? undefined : act);
    });
    picker.onDidHide(() => finish());
    picker.show();
  });
}
