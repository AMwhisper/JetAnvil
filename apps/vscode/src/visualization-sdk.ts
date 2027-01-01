/** Plan a local SDK copy without touching project files. Only the extension can supply the source tree. */
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  realpath,
  link,
  lstat,
  mkdir,
  unlink,
  open,
  readFile,
  readlink,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sdkSources, type SdkLanguage } from "@jetanvil/discovery/needs";

export type SdkCopy = {
  root: string;
  parent: string;
  language: SdkLanguage;
  source: string;
  directories: Map<string, string>;
  files: { path: string; sha256: string; action: "create" | "keep" | "conflict" }[];
};

const dirFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fileFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY;
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const changed = () => Error("The project or SDK changed. Review the files again.");
function writeFailure(error: unknown, place: string) {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (!code) return error;
  if (code === "EEXIST") return changed();
  if (code === "ENOSPC" || code === "EDQUOT") return Error("No space left for " + place + ".");
  if (code === "EACCES" || code === "EROFS")
    return Error("Cannot write to " + place + ". Check its permissions.");
  return Error("Cannot create " + place + " (" + code + "). Check permissions and hard link support.");
}
const fd = (handle: FileHandle) => "/proc/self/fd/" + handle.fd;
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

// Canonicalize only the project the user opened. Descendants must be real directories.
export const sdkRoot = (project: string) => realpath(project);

export function sdkParent(root: string, folder: string) {
  if (
    process.platform !== "linux" ||
    root === "/" ||
    root !== resolve(root) ||
    folder.length > 1024 ||
    (folder !== "." &&
      folder
        .split("/")
        .some(
          (part) => !part || part.startsWith(".") || part.trim() !== part || /[:\\\x00-\x1f\x7f]/.test(part),
        ))
  )
    throw Error("Choose an existing source directory inside this Linux project.");
  return join(root, folder, "jetanvil_viz");
}

async function exists(path: string) {
  return lstat(path).then(
    () => true,
    (error) => {
      if (absent(error)) return false;
      throw error;
    },
  );
}

// Resolve each component against a pinned parent. Never follow a project symlink or cross into another project.
async function inDirectory<T>(
  root: string,
  path: string,
  identity: Map<string, string>,
  create: boolean,
  guard: () => boolean,
  use: (dir: FileHandle) => Promise<T>,
): Promise<T | undefined> {
  let directory = await open(root, dirFlags);
  let here = root;
  try {
    const verify = async (fresh: boolean) => {
      const stat = await directory.stat({ bigint: true });
      const id = stat.dev + "/" + stat.ino;
      const expected = identity.get(here);
      if (
        (expected !== undefined && expected !== id) ||
        (!fresh && create && !expected) ||
        (await readlink(fd(directory))) !== here
      )
        throw changed();
      identity.set(here, id);
      if (
        here !== root &&
        ((await exists(fd(directory) + "/.git")) || (await exists(fd(directory) + "/jetanvil.yaml")))
      )
        throw Error("Cannot add files inside a nested project.");
    };
    await verify(false);
    if (path !== root)
      for (const part of path.slice(root.length + 1).split("/")) {
        const child = fd(directory) + "/" + part;
        const next = join(here, part);
        let fresh = false;
        if (create && !identity.has(next)) {
          if ((await readlink(fd(directory))) !== here || !guard()) throw changed();
          await mkdir(child, { mode: 0o755 }).catch((error) => {
            throw writeFailure(error, next);
          });
          fresh = true;
        }
        let handle: FileHandle;
        try {
          handle = await open(child, dirFlags);
        } catch (error) {
          if (!create && absent(error)) return;
          throw Error("Cannot use " + next + ". Check permissions, links and folder types.");
        }
        await directory.close();
        directory = handle;
        here = next;
        await verify(fresh);
      }
    if ((await readlink(fd(directory))) !== here || !guard()) throw changed();
    return await use(directory);
  } finally {
    await directory.close();
  }
}

async function compare(path: string, data: Buffer): Promise<"keep" | "conflict" | "create"> {
  const file = await open(path, fileFlags).catch((error) => {
    if (absent(error)) return;
    throw Error("Cannot check " + basename(path) + ". Check links and file permissions.");
  });
  if (!file) return "create";
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.size !== BigInt(data.length)) return "conflict";
    const buffer = Buffer.alloc(data.length);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return bytesRead === data.length &&
      buffer.equals(data) &&
      (await file.stat({ bigint: true })).ctimeNs === info.ctimeNs
      ? "keep"
      : "conflict";
  } finally {
    await file.close();
  }
}

export async function previewSdk(
  root: string,
  parent: string,
  language: SdkLanguage,
  source: string,
): Promise<SdkCopy> {
  const target = sdkParent(root, parent);
  const plan: SdkCopy = { root, parent, language, source, directories: new Map(), files: [] };
  const inspect = <T>(dir: string, use: (dir: FileHandle) => Promise<T>) =>
    inDirectory(root, dir, plan.directories, false, () => true, use);
  if (
    !(await inspect(dirname(target), async (dir) => {
      if (language === "python" && (await exists(fd(dir) + "/jetanvil_viz.py")))
        throw Error("A jetanvil_viz.py module already exists here. Choose another directory.");
      return true;
    }))
  )
    throw Error("Choose an existing source directory.");
  for (const path of [...sdkSources[language], "LICENSE"]) {
    const data = await readFile(join(source, path));
    const dest = join(target, path);
    const action = await inspect(dirname(dest), (dir) => compare(fd(dir) + "/" + basename(path), data));
    plan.files.push({ path, sha256: hash(data), action: action ?? "create" });
  }
  return plan;
}

export function sdkConflict(plan: SdkCopy) {
  return plan.files.filter((f) => f.action === "conflict").map((f) => f.path);
}

export async function applySdk(plan: SdkCopy, guard: () => boolean) {
  const { root, parent, language, source } = plan;
  const target = sdkParent(root, parent);
  const conflicts = sdkConflict(plan);
  if (conflicts.length)
    throw Error(
      "Conflicting SDK files: " +
        conflicts.join(", ") +
        ". Back up or rename the old SDK before trying again.",
    );
  const created: string[] = [];
  try {
    if (!guard() || !isDeepStrictEqual(plan, await previewSdk(root, parent, language, source)))
      throw changed();
    const directories = new Map(plan.directories);
    for (const item of plan.files) {
      if (item.action !== "create") continue;
      const data = await readFile(join(source, item.path));
      if (hash(data) !== item.sha256) throw changed();
      const dest = join(target, item.path);
      await inDirectory(root, dirname(dest), directories, true, guard, async (dir) => {
        // Publish a complete file without replacing a concurrent creation. A failed write
        // must not leave a partial SDK source that prevents the next attempt from repairing it.
        const name = ".jetanvil-" + randomUUID() + ".tmp";
        const temporary = fd(dir) + "/" + name;
        const file = await open(temporary, "wx", 0o644).catch((error) => {
          throw writeFailure(error, dest);
        });
        try {
          const location = join(dirname(dest), name);
          if ((await readlink(fd(file))) !== location || !guard()) throw changed();
          await file.writeFile(data);
          await file.sync();
          if ((await readlink(fd(file))) !== location || !guard()) throw changed();
          await link(temporary, fd(dir) + "/" + basename(dest));
          created.push(item.path);
        } catch (error) {
          throw writeFailure(error, dest);
        } finally {
          try {
            // Only clean up our scratch name. Never unlink an SDK destination.
            const ours = await file.stat({ bigint: true });
            const current = await lstat(temporary, { bigint: true }).catch(() => undefined);
            if (current && current.dev === ours.dev && current.ino === ours.ino)
              await unlink(temporary).catch((error) => {
                throw writeFailure(error, join(dirname(dest), name));
              });
          } finally {
            await file.close();
          }
        }
      });
    }
    if (!guard() || (await previewSdk(root, parent, language, source)).files.some((f) => f.action !== "keep"))
      throw changed();
    return created;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "SDK copy failed.";
    throw Error(
      reason +
        " " +
        (created.length
          ? "New files: " + created.join(", ") + ". Run this again to add the rest."
          : "No SDK files written."),
    );
  }
}
