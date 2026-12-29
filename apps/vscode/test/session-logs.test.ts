import { afterEach, expect, it, vi } from "vitest";
import type { ProcessView } from "../src/protocol.ts";
import { SessionLogs } from "../src/session-logs.ts";

const app: ProcessView = {
  mode: "run",
  status: "running",
  pid: 43,
  sessionId: "d".repeat(32),
  releaseId: "b".repeat(64),
};
const key = "metrics/dev";

afterEach(() => {
  vi.useRealTimers();
});

it("keeps only the most recent 50 events for up to 128 project environments", () => {
  const logs = new SessionLogs();
  for (let index = 0; index < 128; index++) logs.event("project-" + index, "Published");
  for (let index = 0; index < 55; index++) logs.event("project-0", "Deployment " + index);
  logs.event(key, "Verified");
  const { events } = logs.read("project-0");
  expect(events).toHaveLength(50);
  expect(events[0]).toMatch(/^\d{4}-\d\d-\d\dT.*Z · Deployment 5$/);
  expect(logs.read("project-1")).toEqual({ events: [] });
  events.length = 0;
  expect(logs.read("project-0").events).toHaveLength(50);
});

it("filters split terminal escapes and hidden control strings without dropping ordinary output", () => {
  const logs = new SessionLogs();
  expect(logs.follow(key, app, app.sessionId!)).toBe(true);
  const fragments = [
    "he\x1b",
    "[3",
    "1mllo\x1b[0m\r",
    "\n",
    "\x1b]52;c;",
    "clipboard",
    "\x1b",
    "\\",
    "\x9d8;;https://private.invalid/\x07",
    "Link",
    "\x1b]8;;\x07\r\n",
    "\x1bP",
    "hidden\n\x07DCS",
    "\x9c",
    "\x1b(",
    "B",
    "\x9b2K",
    "1%\r",
    "100%\r\n",
    "\x00\u202eok\t🪐\x7f",
  ];
  for (const text of fragments) logs.append(app, text);
  expect(logs.read(key).output).toEqual(["hello", "Link", "100%", "ok 🪐"]);
  expect(logs.read(key).events).toEqual([]);
});

it("bounds both completed and unterminated lines, including a flood of control payloads", () => {
  const logs = new SessionLogs();
  logs.follow(key, app, app.sessionId!);
  logs.append(app, "\x1b]52;c;" + "x".repeat(65500));
  expect(logs.read(key).output).toEqual([]);
  logs.append(app, "\x07" + Array.from({ length: 120 }, (_, i) => i + "\n").join(""));
  const saved = logs.read(key).output!;
  expect(saved).toHaveLength(100);
  expect(saved[0]).toBe("20");
  saved.length = 0;
  logs.append(app, "a".repeat(65536));
  const current = logs.read(key).output!;
  expect(current).toHaveLength(100);
  expect(current[0]).toBe("21");
  expect(current.at(-1)).toBe("a".repeat(512));
  logs.unfollow();
  expect(logs.read(key)).toEqual({ events: [] });
});

it("coalesces output changes and retires pending notifications on disconnect", () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  const logs = new SessionLogs(changed);
  logs.append(app, "unobserved");
  vi.advanceTimersByTime(300);
  expect(changed).not.toHaveBeenCalled();
  logs.follow(key, app, app.sessionId!);
  for (let i = 0; i < 100; i++) {
    logs.append(app, "frame " + i + "\n");
    vi.advanceTimersByTime(1);
  }
  expect(changed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(changed).toHaveBeenCalledOnce();
  logs.append(app, "late");
  logs.clear();
  vi.advanceTimersByTime(1000);
  expect(changed).toHaveBeenCalledOnce();
  expect(logs.read(key)).toEqual({ events: [] });
});

it("never records raw process errors, args or environment in lifecycle events", () => {
  const logs = new SessionLogs();
  logs.lifecycle(key, app);
  logs.lifecycle(key, { ...app, status: "exited", exitCode: 0 });
  logs.lifecycle(key, { ...app, mode: "debug", status: "lost", error: "sensitive" });
  const { events } = logs.read(key);
  expect(events[0]).toContain("Application running · PID 43 · Release bbbbbbbbbbbb");
  expect(events[1]).toContain("Application exited · PID 43 · Exit code 0");
  expect(events[2]).toContain("Debugger lost");
  expect(events.join()).not.toContain("sensitive");
});
