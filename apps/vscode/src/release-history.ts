import type { ProjectTarget, ReleaseDiff, ReleaseSelection, SSHConnection } from "@jetanvil/controller";
import { releaseLabel, type ReleaseHistoryView } from "./protocol.ts";

type Channel = Pick<SSHConnection, "projectHistory" | "verifyRelease" | "rollbackRelease">;

/** A single observation on one connection. No path, launch settings or lock comes from the Webview. */
export class ReleaseHistory {
  readonly view: ReleaseHistoryView = { current: null, releases: [], skipped: 0 };
  private approval?: ReleaseSelection;
  private comparison?: ReleaseDiff[];
  constructor(readonly target: ProjectTarget) {}

  async read(client: Channel, signal: AbortSignal) {
    this.discard();
    try {
      const { current, releases, skipped } = await client.projectHistory(this.target, signal);
      signal.throwIfAborted();
      Object.assign(this.view, { current, releases, skipped });
    } catch (err) {
      signal.throwIfAborted();
      Object.assign(this.view, { current: null, releases: [], skipped: 0 });
      this.view.error = (err as Error).message;
    }
  }

  select(action: "verify" | "rollback" | "launch", releaseId: string) {
    const { current, releases } = this.view;
    const release = releases.find((item) => item.releaseId === releaseId);
    if (
      !current ||
      !release ||
      !["locked", "source"].includes(release.kind) ||
      (action === "launch") !== (releaseId === current)
    )
      return;
    if (
      action === "rollback" &&
      (this.approval?.releaseId !== releaseId || this.approval.expectedCurrent !== current)
    )
      return;
    return release;
  }

  discard() {
    this.approval = undefined;
    this.comparison = undefined;
    this.view.preview = undefined;
    this.view.message = this.view.error = undefined;
  }

  compare(releaseId: string, index: number) {
    const entry = this.comparison?.[index];
    if (!entry || entry.kind === "mode" || !this.approval || !this.select("rollback", releaseId)) return;
    return { ...this.approval, path: entry.path };
  }

  label(releaseId: string) {
    const item = this.view.releases.find((release) => release.releaseId === releaseId);
    return releaseLabel(releaseId, item);
  }

  async verify(
    client: Channel,
    action: "verify" | "rollback" | "launch",
    releaseId: string,
    signal: AbortSignal,
  ) {
    const release = this.select(action, releaseId);
    if (!release) throw Error("Refresh deployment history and review the release again.");
    const selection = { ...this.target, expectedCurrent: this.view.current!, releaseId };
    this.discard();
    const result =
      action === "rollback"
        ? await client.rollbackRelease(selection, signal)
        : await client.verifyRelease(selection, signal);
    signal.throwIfAborted();
    const { binding, files } = result;
    if (
      release.kind !== binding.kind ||
      release.files !== files.length ||
      release.bytes !== files.reduce((sum, file) => sum + file.size, 0) ||
      (binding.kind === "locked" &&
        (release.lockDigest !== binding.lockDigest ||
          release.pythonVersion !== binding.pythonEnvironment.lock.pythonVersion ||
          release.packageCount !== binding.pythonEnvironment.lock.packages.length))
    )
      throw Error("The release differs from its history. Refresh Compare Projects.");
    if (action === "verify") {
      const python = binding.kind === "locked" ? binding.pythonEnvironment : undefined;
      this.approval = selection;
      this.comparison = result.diff;
      this.view.preview = {
        releaseId,
        ...(result.diff && { diff: structuredClone(result.diff) }),
        paths: files.map((file) => file.path),
        packages: python?.lock.packages.map(({ name, version }) => ({ name, version })) ?? [],
        source: python?.source,
      };
    } else if (action === "rollback") {
      this.view.current = result.current;
      this.view.message =
        "Restored release " + this.label(releaseId) + ". Running sessions have not been restarted.";
    }
    return result;
  }
}
