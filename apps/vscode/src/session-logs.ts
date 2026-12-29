import type { ProcessView } from "./protocol.ts";

const maxProjects = 128;
const maxEvents = 50;
const maxLines = 100;
const maxLength = 512;

// PTY chunks can split CSI and control strings (OSC, DCS, SOS, PM and APC).
// Keep parser state across reads, never buffer control payloads or replay escapes.
class PlainOutput {
  private state: "text" | "esc" | "intermediate" | "csi" | "string" | "end" = "text";
  private readonly lines: string[] = [];
  private line = "";
  private carriage = false;
  private osc = false;

  append(data: string) {
    for (const c of data) {
      if (this.state === "string" || this.state === "end") {
        if ((c === "\x07" && this.osc) || c === "\x9c" || (c === "\\" && this.state === "end"))
          this.state = "text";
        else this.state = c === "\x1b" ? "end" : "string";
      } else if (c === "\x1b") this.state = "esc";
      else if (c === "\x9b" || (this.state === "esc" && c === "[")) this.state = "csi";
      else if ("\x90\x98\x9d\x9e\x9f".includes(c) || (this.state === "esc" && "PX]^_".includes(c))) {
        this.osc = c === "]" || c === "\x9d";
        this.state = "string";
      } else if (this.state !== "text") {
        const final = this.state === "csi" ? "@" : "0";
        if (c >= final && c <= "~") this.state = "text";
        else if (this.state === "esc") this.state = "intermediate";
      } else if (c === "\r") this.carriage = true;
      else if (c === "\n") {
        if (this.line) {
          this.lines.push(this.line);
          if (this.lines.length > maxLines) this.lines.shift();
        }
        this.line = "";
        this.carriage = false;
      } else if (!/[\x00-\x08\x0a-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(c)) {
        // CRLF is one line break. A bare CR replaces a progress line.
        if (this.carriage) this.line = "";
        this.carriage = false;
        if (this.line.length + c.length <= maxLength) this.line += c === "\t" ? " " : c;
      }
    }
  }

  read() {
    return this.line ? [...this.lines.slice(1 - maxLines), this.line] : [...this.lines];
  }
}

/** One connection owns its event history and at most one explicitly followed application. */
export class SessionLogs {
  private readonly history = new Map<string, string[]>();
  private followed?: { key: string; view: ProcessView; output: PlainOutput };
  private timer?: NodeJS.Timeout;

  constructor(private readonly changed?: () => void) {}

  private schedule() {
    if (!this.changed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.changed?.();
    }, 200);
  }

  /** Only host-generated messages belong here. Raw PTY data goes through append(). */
  event(key: string, message: string) {
    const events = this.history.get(key) ?? [];
    events.push(new Date().toISOString() + " · " + message.slice(0, maxLength));
    if (events.length > maxEvents) events.shift();
    this.history.delete(key);
    this.history.set(key, events);
    if (this.history.size > maxProjects) this.history.delete(this.history.keys().next().value!);
    this.schedule();
  }

  lifecycle(key: string, view: ProcessView) {
    if (this.followed?.view === view && view.status !== "running") this.unfollow();
    const mode = { run: "Application", debug: "Debugger", shell: "Shell" }[view.mode];
    this.event(
      key,
      [
        mode + " " + (view.paused ? "paused" : view.status),
        view.pid && (view.native ? "Adapter PID " : "PID ") + view.pid,
        view.exitCode !== undefined && "Exit code " + view.exitCode,
        "Release " + view.releaseId.slice(0, 12),
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }

  follow(key: string, view: ProcessView, sessionId: string) {
    if (view.mode !== "run" || view.status !== "running" || !sessionId || view.sessionId !== sessionId)
      return false;
    this.followed = { key, view, output: new PlainOutput() };
    this.schedule();
    return true;
  }

  unfollow() {
    if (!this.followed) return;
    this.followed = undefined;
    this.schedule();
  }

  append(view: ProcessView, text: string) {
    if (this.followed?.view !== view || view.status !== "running" || view.mode !== "run") return;
    this.followed.output.append(text);
    this.schedule();
  }

  read(key: string): { events: string[]; output?: string[] } {
    return {
      events: [...(this.history.get(key) ?? [])],
      ...(this.followed?.key === key && { output: this.followed.output.read() }),
    };
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.followed = undefined;
    this.history.clear();
  }
}
