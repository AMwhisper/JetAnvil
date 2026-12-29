import { basename } from "node:path";
import {
  validateRemotePath,
  type RemoteFileProgress,
  type RemoteFileTarget,
  type SSHConnection,
} from "@jetanvil/controller";
import type { ExplorerRow, RemoteFilesMessage, RemoteFilesView } from "./protocol.ts";

type Channel = Pick<SSHConnection, "listFiles" | "downloadFile" | "uploadFile">;
type Location = Pick<RemoteFileTarget, "directory" | "projectId" | "environment" | "releaseId">;
export type FileAction = {
  action: RemoteFilesMessage["action"];
  target: RemoteFileTarget;
  local?: string;
};

const relative = (folder: string, name: string) => validateRemotePath(folder ? folder + "/" + name : name);

/** Only the host supplies the deployment identity, release and local paths.
 * A selection or release switch invalidates even an in-flight directory read. */
export class RemoteFiles {
  private current?: RemoteFilesView;
  private connection?: Channel;
  private location?: Location;

  view(client: Channel | undefined, row: ExplorerRow | undefined) {
    if (
      !client ||
      client !== this.connection ||
      !row?.member ||
      this.current?.key !== row.key ||
      row.releaseId !== this.location?.releaseId ||
      row.directory !== this.location?.directory
    )
      this.clear();
    return this.current && { ...this.current };
  }

  clear() {
    this.current = undefined;
    this.location = undefined;
    this.connection = undefined;
  }

  prepare(
    client: Channel,
    row: ExplorerRow,
    intent: RemoteFilesMessage,
    local?: string,
  ): FileAction | undefined {
    const { key, projectId, environment, directory, releaseId } = row;
    if (!row.member || !directory || !releaseId || key !== intent.key) return;
    const { action } = intent;
    const target = { projectId, environment, directory, releaseId };
    const view = this.view(client, row);
    if (view?.busy) return;
    if (action === "list") {
      const { root, path } = intent;
      if (
        path &&
        (!view ||
          view.root !== root ||
          (view.path !== path &&
            !view.path.startsWith(path + "/") &&
            !view.entries?.some((e) => e.kind === "directory" && relative(view.path, e.name) === path)))
      )
        return;
      return { action, target: { ...target, root, path: validateRemotePath(path, true) } };
    }
    if (!view?.entries || !local) return;
    if (action === "upload" && view.root !== "shared") return;
    const name = action === "upload" ? basename(local) : intent.name;
    if (action === "download" && !view.entries.some((e) => e.name === name && e.kind === "file")) return;
    return { action, local, target: { ...target, root: view.root, path: relative(view.path, name) } };
  }

  async perform(client: Channel, key: string, request: FileAction, signal: AbortSignal, update: () => void) {
    const { target, action, local } = request;
    const folder = action === "list" ? target.path : this.current!.path;
    const view: RemoteFilesView = {
      key,
      root: target.root,
      path: folder,
      busy: action,
      entries: action === "list" ? undefined : this.current?.entries,
      exists: action === "list" ? undefined : this.current?.exists,
    };
    this.connection = client;
    this.location = target;
    this.current = view;
    const check = () => {
      signal.throwIfAborted();
      if (this.current !== view) throw new Error("The selected deployment changed.");
    };
    let next = 0;
    const progress = ({ bytes, total, phase }: RemoteFileProgress) => {
      if (this.current !== view || signal.aborted || (phase !== "upload" && phase !== "download")) return;
      view.progress = { done: bytes, total };
      if (Date.now() >= next) {
        next = Date.now() + 200;
        update();
      }
    };
    const list = async () => {
      const result = await client.listFiles({ ...target, path: folder }, signal);
      check();
      view.entries = result.entries;
      view.exists = result.exists;
      return { count: result.entries.length, exists: result.exists };
    };
    try {
      update();
      check();
      if (action === "list") return await list();
      const file =
        action === "upload"
          ? await client.uploadFile(target, local!, signal, progress)
          : await client.downloadFile(target, local!, signal, progress);
      check();
      view.message =
        (action === "upload" ? "Uploaded" : "Downloaded") + " · " + file.size + " bytes · SHA-256 verified";
      if (action === "upload") {
        // A failed refresh must not report that a committed upload failed.
        view.entries = undefined;
        try {
          await list();
        } catch {
          view.error = "Upload verified. Refresh to reload the directory.";
        }
      }
      return { size: file.size, sha256: file.sha256 };
    } catch (error) {
      view.error = signal.aborted
        ? "Transfer interrupted. Check the destination before retrying."
        : error instanceof Error && !("code" in error)
          ? error.message
          : "Remote file request failed. Check local file permissions and free space.";
      return;
    } finally {
      delete view.busy;
      delete view.progress;
    }
  }
}
