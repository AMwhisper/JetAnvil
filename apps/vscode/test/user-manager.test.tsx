import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { parseMessage } from "../src/bridge.ts";
import type { UserManagerView } from "../src/protocol.ts";
import { UserManager } from "../webview-ui/user-manager.tsx";

const draw = (manager: UserManagerView, disabled = false) =>
  renderToStaticMarkup(<UserManager manager={manager} disabled={disabled} send={() => {}} />);

it("never accepts an identity, duration or system command from the webview", () => {
  for (const action of ["start", "stop", "refresh"]) {
    const payload = {
      type: "userManager",
      action,
      revision: 2,
      token: "stale",
      duration: 42,
      unit: "user@0",
      command: "bash",
    };
    expect(parseMessage(payload, 2)).toEqual({ type: "userManager", action });
    expect(parseMessage(payload, 3)).toBeUndefined();
  }
  expect(parseMessage({ type: "userManager", action: "linger", revision: 2 }, 2)).toBeUndefined();
});

it("only offers operations on eligible accounts and explicitly warns about the deadline", () => {
  const available = draw({ state: "available", reason: "standard", remainingSeconds: null, change: null });
  expect(available).not.toMatch(/End temporary|Start temporary/);
  const eligible = draw({ state: "missing", reason: "no-manager", remainingSeconds: null, change: "start" });
  expect(eligible).toContain("Start temporary session");
  expect(eligible).toContain("25 minutes");
  const running: UserManagerView = {
    state: "temporary",
    reason: "temporary",
    remainingSeconds: 600,
    expiresAt: Date.now() + 600000,
    change: "stop",
  };
  expect(draw(running)).toContain("Services stop automatically");
  expect(draw(running)).toContain("End temporary session");
  expect(draw({ ...running, reason: "busy", change: null })).not.toContain("End temporary session");
  expect(draw({ ...running, expiresAt: Date.now() - 1000 })).toContain("Session deadline reached");
  expect(draw({ ...running, expiresAt: Date.now() - 1000 })).toMatch(/disabled="">End temporary session/);
});
