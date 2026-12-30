import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackgroundCheck } from "../src/background-check.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("shares one comparison between repeated saves", async () => {
  const compare = vi.fn(async () => {});
  const check = new BackgroundCheck(compare);
  check.schedule(800);
  await vi.advanceTimersByTimeAsync(700);
  check.schedule(800);
  await vi.advanceTimersByTimeAsync(700);
  expect(compare).not.toHaveBeenCalled();
  expect(check.active).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(compare).toHaveBeenCalledOnce();
  expect(check.active).toBe(false);
});

it("waits for an older request on the same connection before it compares again", async () => {
  const replies: (() => void)[] = [];
  const signals: AbortSignal[] = [];
  const check = new BackgroundCheck((signal) => {
    signals.push(signal);
    return new Promise<void>((resolve) => replies.push(resolve));
  });
  void check.run();
  await vi.advanceTimersByTimeAsync(0);
  check.schedule(0);
  await vi.advanceTimersByTimeAsync(0);
  // The first request still occupies the connection. Its reply is no longer wanted.
  expect(signals).toHaveLength(1);
  expect(signals[0]!.aborted).toBe(true);
  replies[0]!();
  await vi.advanceTimersByTimeAsync(0);
  expect(signals).toHaveLength(2);
  expect(signals[1]!.aborted).toBe(false);
  let idle = false;
  void check.idle.then(() => (idle = true));
  await vi.advanceTimersByTimeAsync(0);
  expect(idle).toBe(false);
  replies[1]!();
  await vi.advanceTimersByTimeAsync(0);
  expect(idle).toBe(true);
});

it("reports a dropped comparison and survives a failed one", async () => {
  const compare = vi.fn(async () => {
    throw Error("offline");
  });
  const check = new BackgroundCheck(compare);
  expect(check.cancel()).toBe(false);
  check.schedule(10);
  expect(check.cancel()).toBe(true);
  await vi.advanceTimersByTimeAsync(20);
  expect(compare).not.toHaveBeenCalled();
  await expect(check.run()).resolves.toBeUndefined();
  expect(compare).toHaveBeenCalledOnce();
  expect(check.active).toBe(false);
});
