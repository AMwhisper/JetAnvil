import { expect, it } from "vitest";
import { managerControl, managerMethods, managerStatus } from "../src/user-manager.ts";
import { prelude, setup } from "./ssh-peer.ts";

const boot = "1".repeat(32);
const missing = {
  state: "missing",
  reason: "no-manager",
  change: "start",
  token: boot,
  remainingSeconds: null,
};
const running = {
  state: "temporary",
  reason: "temporary",
  change: "stop",
  token: "2".repeat(32),
  remainingSeconds: 1472,
};

it("validates the exact user session operation, identity, lifetime and guard state", () => {
  expect(managerControl({ action: "start", expected: boot })).toEqual({ action: "start", expected: boot });
  for (const extra of [
    { expected: null },
    { command: "sudo" },
    { action: "restart" },
    { timeout: 9999 },
    { unit: "user@0" },
  ])
    expect(() => managerControl({ action: "stop", expected: boot, ...extra })).toThrow();
  expect(managerStatus(missing)).toEqual(missing);
  expect(managerStatus(running)).toEqual(running);
  const busy = { ...running, reason: "busy", change: null };
  expect(managerStatus(busy)).toEqual(busy);
  for (const bad of [
    null,
    {},
    { ...running, change: "start" },
    { ...busy, change: "stop" },
    { ...running, remainingSeconds: 1501 },
    { ...running, token: null },
    { ...running, remainingSeconds: -1 },
    { ...missing, remainingSeconds: 0 },
    { ...missing, command: "run" },
    { ...missing, state: "available" },
  ])
    expect(() => managerStatus(bad)).toThrow();
});

it("keeps inspection optional on older Runners and refuses writes", async () => {
  const { connection } = setup(prelude + "send(hello)\nsys.stdin.read()");
  await connection.connect();
  expect(await connection.userManagerStatus()).toBeUndefined();
  await expect(connection.controlUserManager({ action: "start", expected: boot })).rejects.toThrow(
    /unavailable/,
  );
});

it("uses a separate SSH request for the guarded control action", async () => {
  const { connection } = setup(
    prelude +
      'hello["capabilities"].extend(' +
      JSON.stringify(managerMethods) +
      ")\n" +
      String.raw`
send(hello)
request=read()
if request["method"]=="session.status":
    assert request["params"]=={}
    send(json.loads('${JSON.stringify(missing)}'),2)
    send(read()["params"],3)
    sys.stdin.read()
else:
    assert request["method"]=="session.control"
    assert request["params"]=={"expected":"${boot}","action":"start"}
    send(json.loads('${JSON.stringify(running)}'),2)
`,
  );
  await connection.connect();
  await expect(connection.userManagerStatus()).resolves.toEqual(missing);
  await expect(connection.controlUserManager({ action: "start", expected: boot })).resolves.toEqual(running);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});
