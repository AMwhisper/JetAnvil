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

type Manifest = readonly { readonly path: string; readonly size: number }[];

const relative = (folder: string, name: string) => validateRemotePath(folder ? folder + "/" + name : name);

/** Only the host supplies the deployment identity, release and local paths.
 * A selection or release switch invalidates even an in-flight directory read. */
export class RemoteFiles {
  private current?: RemoteFilesView;
  private connection?: Channel;
  private location?: Location;
  private reading?: AbortController;
  private pending: Promise<unknown> = Promise.resolve();
  private readonly manifests = new Map<string, { releaseId: string; files: Manifest }>();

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
    this.reading?.abort();
    this.reading = undefined;
    this.current = undefined;
    this.location = undefined;
    this.connection = undefined;
  }

  /** Settles when no folder listing holds the project's lock on the device. */
  get idle() {
    return this.pending;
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

  /** Keep the file list of a release that matched the local files. Later edits do not change that release. */
  remember(key: string, releaseId: string, files: Manifest) {
    if (this.manifests.get(key)?.releaseId !== releaseId) this.manifests.set(key, { releaseId, files });
  }

  /** A published release cannot change, so its remembered file list answers at once. On a slow link every
   * folder would otherwise cost a new SSH session. Asking for the folder on screen again reads the device. */
  browse(client: Channel, { key, integrity, releaseId }: ExplorerRow, { target }: FileAction) {
    const shown = this.current;
    const manifest = this.manifests.get(key);
    if (
      integrity !== "verified" ||
      !manifest ||
      manifest.releaseId !== releaseId ||
      target.root !== "current" ||
      (shown?.entries && shown.root === "current" && shown.path === target.path)
    )
      return;
    const prefix = target.path ? target.path + "/" : "";
    const entries = new Map<string, NonNullable<RemoteFilesView["entries"]>[number]>();
    for (const file of manifest.files) {
      if (!file.path.startsWith(prefix)) continue;
      const [name, below] = file.path.slice(prefix.length).split("/", 2);
      // Hidden names stay out of the list, exactly as when the device answers.
      if (!name || name.startsWith(".")) continue;
      entries.set(
        name,
        below === undefined ? { kind: "file", name, size: file.size } : { kind: "directory", name, size: 0 },
      );
    }
    if (!entries.size) return;
    this.connection = client;
    this.location = target;
    this.current = {
      key,
      root: "current",
      path: target.path,
      exists: true,
      entries: [...entries.values()].sort((a, b) =>
        a.kind === b.kind ? (a.name < b.name ? -1 : 1) : a.kind === "directory" ? -1 : 1,
      ),
    };
    return { count: entries.size, exists: true };
  }

  /** Read a folder in the background. The Files tab loads itself, so it must never swallow the next click. */
  read(client: Channel, key: string, request: FileAction, update: () => void) {
    const reading = (this.reading = new AbortController());
    // An earlier listing may still be closing its channel. The same project has only one.
    const work = this.perform(client, key, request, reading.signal, update, this.pending).finally(() => {
      if (this.reading === reading) this.reading = undefined;
      update();
    });
    this.pending = work;
    return work;
  }

  async perform(
    client: Channel,
    key: string,
    request: FileAction,
    signal: AbortSignal,
    update: () => void,
    ready?: Promise<unknown>,
  ) {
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
      await ready;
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
