import { useState } from "react";
import type { ForwardingView, ForwardPortMessage } from "../src/protocol.ts";
import { Chevron } from "./ui.tsx";

function portNumber(value: string, minimum: number) {
  const port = Number(value);
  return /^[0-9]{1,5}$/.test(value) && port >= minimum && port <= 65535 ? port : undefined;
}

export function PortForwarding({
  forwarding,
  disabled,
  send,
}: {
  forwarding: ForwardingView;
  disabled: boolean;
  send: (message: ForwardPortMessage) => void;
}) {
  const { ports, busy, error } = forwarding;
  const [local, setLocal] = useState("8080");
  const [remote, setRemote] = useState("8080");
  const localPort = portNumber(local, 1024);
  const remotePort = portNumber(remote, 1);
  const blocked = disabled || !!busy;
  const limit = ports.length >= 8;
  const taken = ports.some((port) => port.localPort === localPort);
  const invalid = !localPort
    ? "Enter a local port from 1024 to 65535."
    : !remotePort
      ? "Enter a device port from 1 to 65535."
      : undefined;
  const start = () => {
    if (blocked || limit || taken || !localPort || !remotePort) return;
    send({ type: "forwardPort", action: "start", localPort, remotePort });
  };
  return (
    <details id="device-ports" className="port-forwarding">
      <summary className="row">
        <strong>
          <Chevron /> Port forwarding
        </strong>
        <span className="controls">
          {!!ports.length && <span className="status succeeded">{ports.length} listening</span>}
          {busy ? (
            <span className="status running" role="status">
              Updating ports…
            </span>
          ) : error || ports.some((port) => port.error) ? (
            <span className="status warning">Forwarding error</span>
          ) : (
            !ports.length && <span className="muted">No active ports</span>
          )}
        </span>
      </summary>
      <section aria-label="Port forwarding">
        <div className="muted">
          TCP over SSH from the extension host to the device. Both ends use <code>127.0.0.1</code>.
          Disconnecting closes all forwards.
        </div>
        {!!ports.length && (
          <ul aria-label="Forwarded ports">
            {ports.map((port) => (
              <li key={port.localPort}>
                <div className="row">
                  <div className="controls">
                    <code>127.0.0.1:{port.localPort}</code> → <code>127.0.0.1:{port.remotePort}</code>
                  </div>
                  <div className="controls">
                    <span className="muted">{port.connections} of 8 connections</span>
                    <button
                      className="stop"
                      aria-label={"Stop forwarding local port " + port.localPort}
                      title={"Stop forwarding local port " + port.localPort}
                      disabled={blocked}
                      onClick={() => send({ type: "forwardPort", action: "stop", localPort: port.localPort })}
                    >
                      Stop
                    </button>
                  </div>
                </div>
                {port.error && <div className="warning">{port.error}</div>}
              </li>
            ))}
          </ul>
        )}
        {error && (
          <div className="blocked" role="alert">
            {error}
          </div>
        )}
        {limit ? (
          <div className="muted">All 8 ports are in use. Stop a forward to add another.</div>
        ) : (
          <>
            <div
              className="controls port-inputs"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.repeat && event.target instanceof HTMLInputElement)
                  start();
              }}
            >
              <label>
                Local port
                <input
                  inputMode="numeric"
                  autoComplete="off"
                  value={local}
                  aria-invalid={!localPort}
                  disabled={blocked}
                  onChange={(event) => setLocal(event.currentTarget.value)}
                />
              </label>
              <label>
                Device port
                <input
                  inputMode="numeric"
                  autoComplete="off"
                  value={remote}
                  aria-invalid={!remotePort}
                  disabled={blocked}
                  onChange={(event) => setRemote(event.currentTarget.value)}
                />
              </label>
              <button className="primary" disabled={blocked || taken || !!invalid} onClick={start}>
                Start forwarding
              </button>
            </div>
            {invalid ? (
              <div role="status" className="warning">
                {invalid}
              </div>
            ) : (
              taken && (
                <div className="muted">
                  Local port {localPort} is already forwarded. Choose another local port.
                </div>
              )
            )}
          </>
        )}
      </section>
    </details>
  );
}
