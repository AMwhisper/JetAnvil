import { session, setup, stub } from "./ssh-peer.ts";
import { EventEmitter } from "node:events";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { validateSSHProfile } from "../src/index.ts";
import { SharedLogin } from "../src/shared-login.ts";

const profile = { host: "dev@orin-nano", port: 2222, configFile: "/private SSH/config" };
class Login extends EventEmitter {
  stdin = new PassThrough();
  kill = vi.fn(() => this.emit("close", null));
}
const control = (args: string[]) =>
  args.find((value) => value.startsWith("ControlPath="))!.slice("ControlPath=".length);

function open() {
  const child = new Login();
  stub.mockImplementationOnce(() => child);
  const login = new SharedLogin(profile);
  const args: string[] = stub.mock.lastCall![1];
  return { child, login, args, socket: control(args) };
}
const usable = async (login: SharedLogin, socket: string) => {
  writeFileSync(socket, "");
  await vi.waitFor(() => expect(login.path).toBe(socket));
};

it("opens one private login that ends together with its input", async () => {
  const { child, login, args, socket } = open();
  // The strict defaults still apply. The first value of an option wins, so sharing comes before them.
  expect(args.indexOf("ControlMaster=yes")).toBeLessThan(args.indexOf("ControlMaster=no"));
  expect(args.indexOf("ControlPath=" + socket)).toBeLessThan(args.indexOf("ControlPath=none"));
  expect(args).toEqual(expect.arrayContaining(["StrictHostKeyChecking=yes", "ForwardAgent=no"]));
  expect(args.slice(-3)).toEqual(["--", profile.host, "cat"]);
  expect(statSync(dirname(socket)).mode & 0o777).toBe(0o700);
  // Nothing may use it before authentication has finished.
  expect(login.path).toBeUndefined();
  await usable(login, socket);
  const ended = vi.fn(() => child.emit("close", 0));
  child.stdin.on("finish", ended);
  await login.close();
  expect(ended).toHaveBeenCalledOnce();
  expect(child.kill).not.toHaveBeenCalled();
  expect(login.path).toBeUndefined();
  expect(existsSync(dirname(socket))).toBe(false);
  await login.close();
});

it("disappears when the login fails, is refused or gets stuck", async () => {
  const lost = open();
  await usable(lost.login, lost.socket);
  lost.child.emit("close", 255);
  expect(lost.login.path).toBeUndefined();
  expect(existsSync(dirname(lost.socket))).toBe(false);
  const stuck = open();
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const closing = stuck.login.close();
  await vi.advanceTimersByTimeAsync(1000);
  await closing;
  expect(stuck.child.kill).toHaveBeenCalledWith("SIGKILL");
  stub.mockImplementationOnce(() => {
    throw Error("no ssh");
  });
  const missing = new SharedLogin(profile);
  expect(missing.path).toBeUndefined();
  await missing.close();
});

it("accepts only a plain short socket path in a profile", () => {
  const with_ = (controlPath: unknown) => () => validateSSHProfile({ host: "board", controlPath });
  expect(with_("/run/user/1000/jetanvil-a1/s")()).toEqual({
    host: "board",
    controlPath: "/run/user/1000/jetanvil-a1/s",
  });
  for (const path of ["relative", "/tmp/a b", "/tmp/%h", "/" + "a".repeat(90), "", null])
    expect(with_(path), String(path)).toThrow(/control socket/);
});

it("routes small channels through the shared login and keeps transfers on their own", async () => {
  const { connection } = setup(session + "sys.stdin.read()");
  expect(connection.route).toEqual(profile);
  // Before the connection stands there is nothing to share.
  connection.shareLogin();
  expect(stub).not.toHaveBeenCalled();
  await connection.connect();
  const child = new Login();
  stub.mockImplementationOnce(() => child);
  connection.shareLogin();
  connection.shareLogin();
  expect(stub).toHaveBeenCalledTimes(2);
  expect(connection.route).toEqual(profile);
  const socket = control(stub.mock.lastCall![1]);
  writeFileSync(socket, "");
  await vi.waitFor(() => expect(connection.route).toEqual({ ...profile, controlPath: socket }));
  child.stdin.on("finish", () => child.emit("close", 0));
  await connection.close();
  expect(existsSync(dirname(socket))).toBe(false);
  expect(connection.route).toEqual(profile);
});
