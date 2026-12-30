/** The last thing a program printed. For Python that is the exception, for a shell tool the usage error. */
export function lastLine(output: string) {
  const line = output
    .split(/[\r\n]+/)
    .map((text) => text.trim())
    .findLast((text) => text);
  return line && line.length > 200 ? line.slice(0, 199) + "…" : line;
}

/** Frames of a Python traceback that may belong to the deployed files, the deepest first. The Runner starts a
 * program through an open folder, so its paths begin with /proc/self/fd. Libraries can look the same, which is
 * why the caller still has to find the file among the sources. */
export function tracebackFrames(output: string, releaseId: string) {
  const frames: { path: string; line: number }[] = [];
  for (const [, path, line] of output.matchAll(/File "([^"\r\n]+)", line (\d+)/g)) {
    const inside =
      path!.split("/" + releaseId + "/files/")[1] ??
      path!.match(/^\/proc\/self\/fd\/\d+\/(.+)$/)?.[1] ??
      (path!.startsWith("/") || path!.startsWith("<") ? undefined : path);
    if (inside) frames.unshift({ path: inside, line: Number(line) });
  }
  return frames;
}
