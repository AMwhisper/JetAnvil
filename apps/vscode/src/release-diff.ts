import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import * as vscode from "vscode";
import type { ReleaseFileComparison } from "@jetanvil/controller";

const scheme = "jetanvil-release";

/** Read-only, in-memory documents. A URI never authorizes an SSH read. */
export class ReleaseDiffDocuments implements vscode.TextDocumentContentProvider {
  private readonly documents = new Map<string, string>();

  constructor(context: vscode.ExtensionContext) {
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(scheme, this),
      vscode.workspace.onDidCloseTextDocument(({ uri }) => {
        if (uri.scheme === scheme) this.documents.delete(uri.toString());
      }),
      { dispose: () => this.clear() },
    );
  }

  clear() {
    this.documents.clear();
  }

  provideTextDocumentContent(uri: vscode.Uri) {
    const text = this.documents.get(uri.toString());
    if (text === undefined) throw Error("Comparison expired. Open a new preview.");
    return text;
  }

  async open(
    result: Pick<ReleaseFileComparison, "path" | "before" | "after">,
    title: string,
    destination: "restore" | "preview" = "restore",
  ) {
    const key = randomUUID();
    const file = basename(result.path).replace(/[^a-zA-Z0-9._-]/g, "_");
    const side = (id: string, text: string | null) => {
      const uri = vscode.Uri.from({ scheme, path: "/" + key + "/" + id + "/" + file });
      this.documents.set(uri.toString(), text ?? "");
      return uri;
    };
    const before = side("current", result.before);
    const after = side(destination, result.after);
    try {
      await vscode.commands.executeCommand("vscode.diff", before, after, result.path + " · " + title, {
        preview: true,
      });
    } catch (error) {
      this.documents.delete(before.toString());
      this.documents.delete(after.toString());
      throw error;
    }
  }
}
