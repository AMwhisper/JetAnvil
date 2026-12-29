import { useEffect, useState } from "react";
import type { UserManagerMessage, UserManagerView } from "../src/protocol.ts";

const hints: Record<UserManagerView["reason"], string> = {
  standard: "The SSH account can manage background services.",
  "no-manager":
    "No user manager is running. A dedicated root-only Jetson can use a temporary session. Its services stop after 25 minutes.",
  temporary: "Stop applications and remove temporary services before the session expires.",
  occupied: "An existing user session, manager or lingering setting prevents this change.",
  busy: "Stop running services and scopes, then refresh the session before ending it.",
  unsupported:
    "No user manager is available. Ask the host administrator to check the SSH login and PAM configuration.",
  foreign: "This manager has no matching JetAnvil receipt. It cannot be stopped here.",
  unverified: "Cannot verify the manager. Check systemd, the user runtime directory and the SSH login.",
};

export function UserManager({
  manager,
  disabled,
  send,
}: {
  manager: UserManagerView;
  disabled: boolean;
  send: (message: UserManagerMessage) => void;
}) {
  const { state, reason, change, expiresAt } = manager;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  const remaining = expiresAt ? Math.max(0, Math.floor((expiresAt - now) / 1000)) : 0;
  return (
    <section className="service-group" aria-label="SSH user session" id="device-manager" tabIndex={-1}>
      <div className="row">
        <div className="controls">
          <h3>SSH user session</h3>
          <span className={"status " + (state === "available" ? "succeeded" : "warning")}>
            {state === "temporary"
              ? "Temporary · root"
              : state === "available"
                ? "User manager available"
                : "User manager unavailable"}
          </span>
        </div>
        <div className="controls">
          <button
            className="secondary"
            disabled={disabled}
            onClick={() => send({ type: "userManager", action: "refresh" })}
          >
            Refresh session
          </button>
          {change && (
            <button
              className={change === "stop" ? "stop" : "primary"}
              disabled={disabled || (change === "stop" && !remaining)}
              onClick={() => send({ type: "userManager", action: change })}
            >
              {change === "start" ? "Start temporary session" : "End temporary session"}
            </button>
          )}
        </div>
      </div>
      {state === "temporary" && (
        <strong className="warning">
          {remaining
            ? "Services stop automatically in about " +
              Math.floor(remaining / 60) +
              ":" +
              String(remaining % 60).padStart(2, "0") +
              ", even if you disconnect."
            : "Session deadline reached. Refresh to check service status."}
        </strong>
      )}
      {state !== "available" && <div className="muted">{hints[reason]}</div>}
    </section>
  );
}
