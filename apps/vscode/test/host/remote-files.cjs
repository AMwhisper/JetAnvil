// The installed extension must approve each transfer and each new listener.
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { readFileSync, writeFileSync, existsSync, readlinkSync, mkdirSync } = require("node:fs");
const { createServer, createConnection } = require("node:net");
const { once } = require("node:events");
const { join, dirname } = require("node:path");
const vscode = require("vscode");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const loopback = "127.0.0.1";

async function reserve(port = 0) {
  const server = createServer();
  server.listen(port, loopback);
  await once(server, "listening");
  return server;
}
const release = (server) => new Promise((resolve) => server.close(resolve));

async function roundTrip(port) {
  const socket = createConnection({ port, host: loopback });
  socket.setTimeout(8000, () => socket.destroy(Error("No forwarded response")));
  await once(socket, "connect");
  const data = randomBytes(131073);
  socket.write(data);
  const result = await new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    socket.on("error", reject);
    socket.once("close", () => reject(Error("Closed before echo")));
    socket.on("data", (chunk) => {
      total += chunk.length;
      chunks.push(chunk);
      if (total >= data.length) resolve(Buffer.concat(chunks));
    });
  });
  assert.equal(sha256(result), sha256(data));
  return socket;
}

module.exports = async function ({ api, command, checks, waitFor, expected, confirm, upstream, published }) {
  const state = () => api.getState();
  const explorer = () => state().foundation.explorer;
  const row = (alias) => explorer().rows.find((r) => r.alias === alias);
  const revision = () => state().revision;
  const invoke = (msg, ok = false) =>
    (ok ? confirm : command)("deviceExplorer", { ...msg, revision: revision() });
  const select = async (alias) =>
    assert.equal(await invoke({ type: "explorer", action: "select", key: row(alias).key }), true);
  const ports = () => explorer().forwarding?.ports;
  const file = (alias, action, extra = {}, local) =>
    invoke(
      {
        type: "remoteFiles",
        key: row(alias).key,
        action,
        ...extra,
        ...(local && { localUri: vscode.Uri.file(local) }),
      },
      !!local,
    );
  const list = (alias, root, path = "") => file(alias, "list", { root, path });
  const local = join(dirname(__dirname), "transfer");
  mkdirSync(local);
  const target = state().foundation.alias;
  const selected = explorer().selected;
  assert.equal(explorer().headless.result, undefined);
  await command("checkHeadless");
  assert.equal(state().deviceSection, "headless");
  assert(explorer().headless.result, explorer().headless.error);
  assert.equal(state().foundation.alias, target);
  assert.equal(explorer().selected, selected);
  assert.deepEqual(ports(), []);
  checks.push("Headless check left the target, inspected project and port bindings unchanged");
  await command("remoteFiles");
  await waitFor(() => api.isPanelReady(), "remote files panel");
  assert.equal(state().tab, "device");
  assert.equal(state().deviceSection, "files");
  const filesRequest = state().deviceSectionRequest;
  assert(Number.isInteger(filesRequest));
  const data = randomBytes(600000);
  const source = join(local, "sensor trace.bin");
  writeFileSync(source, data);
  const original = readlinkSync(upstream.first);
  await select("first");
  assert.equal(await list("second", "shared"), undefined);
  assert.equal(await list("first", "current", "../"), undefined);
  assert.equal(
    await command("deviceExplorer", {
      type: "remoteFiles",
      action: "list",
      key: row("first").key,
      root: "current",
      path: "",
      revision: 0,
    }),
    undefined,
  );
  const listings = (root) =>
    readFileSync(join(dirname(expected.loopbackHome), "files-wire"), "utf8")
      .split("\n")
      .filter((line) => line === root).length;
  const before = listings("current");
  for (const alias of ["first", "second"]) {
    await select(alias);
    const member = published[alias];
    const sample = member.files
      .filter((f) => !f.path.split("/").some((x) => x.startsWith(".")))
      .toSorted((a, b) => a.size - b.size)[0];
    let folder = "";
    for (const chunk of ["", ...sample.path.split("/").slice(0, -1)]) {
      folder = folder ? folder + "/" + chunk : chunk;
      assert((await list(alias, "current", folder))?.count > 0, JSON.stringify(explorer().files));
    }
    assert.equal(explorer().files.entries, undefined);
    // Both releases were verified, so no folder needed the device. Asking for the same folder again reads it.
    assert.equal(listings("current"), before + (alias === "second" ? 1 : 0), alias + " folders over SSH");
    if (alias === "first") {
      assert((await list(alias, "current", folder))?.count > 0, JSON.stringify(explorer().files));
      assert.equal(listings("current"), before + 1);
    }
    const name = sample.path.split("/").at(-1);
    const path = join(local, alias + ".bin");
    assert.equal(
      (await file(alias, "download", { name }, path))?.sha256,
      sample.sha256,
      JSON.stringify(explorer().files),
    );
    assert.equal(sha256(readFileSync(path)), sample.sha256);
    const shared = join(dirname(upstream[alias]), "shared");
    assert.deepEqual(await list(alias, "shared"), { count: 0, exists: false });
    assert(!existsSync(shared));
    if (alias === "first") {
      const uploaded = await file(alias, "upload", { directory: "/ignored", root: "current" }, source);
      assert.deepEqual(
        uploaded,
        { size: data.length, sha256: sha256(data) },
        JSON.stringify(explorer().files),
      );
      const remote = join(shared, "sensor trace.bin");
      assert.equal(sha256(readFileSync(remote)), sha256(data));
      writeFileSync(source, "changed");
      assert.equal(await file(alias, "upload", {}, source), undefined);
      assert.match(explorer().files.error, /exist/i);
      assert.equal(sha256(readFileSync(remote)), sha256(data));
      assert.equal(await file(alias, "download", { name: "sensor trace.bin" }, path), undefined);
      assert.equal(sha256(readFileSync(path)), sample.sha256);
      const dest = join(local, "returned.bin");
      assert.equal((await file(alias, "download", { name: "sensor trace.bin" }, dest))?.sha256, sha256(data));
      assert.equal(sha256(readFileSync(dest)), sha256(data));
    }
  }
  assert.equal(readlinkSync(upstream.first), original);
  checks.push(
    "Both current releases browsed and downloaded. Shared files isolated, SHA-256 verified across multiple chunks, no overwrites or release mutations",
  );

  await command("portForwarding");
  assert.equal(state().tab, "device");
  assert.equal(state().deviceSection, "ports");
  assert.notEqual(state().deviceSectionRequest, filesRequest);
  assert.deepEqual(ports(), []);
  checks.push("Remote Files and Port Forwarding shortcuts requested separate Compare Projects sections");
  const occupied = await reserve();
  const localPort = occupied.address().port;
  const start = { type: "forwardPort", action: "start", localPort, remotePort: expected.echoPort };
  const stop = { type: "forwardPort", action: "stop", localPort };
  try {
    assert.equal(await invoke({ ...start, remotePort: 0 }), undefined);
    assert.equal(await invoke(start, true), undefined);
    assert.match(explorer().forwarding.error, /unavailable/i);
  } finally {
    await release(occupied);
  }
  assert.equal((await invoke(start, true))?.remotePort, expected.echoPort);
  assert.equal(await invoke(start), undefined);
  const socket = await roundTrip(localPort);
  await waitFor(() => ports()[0]?.connections === 1, "forwarded client");
  await select("first");
  assert.equal(ports()[0].localPort, localPort);
  const ended = once(socket, "close");
  assert.equal(await invoke(stop), true);
  await ended;
  assert.deepEqual(ports(), []);
  // The test SSH server refuses every channel except its own ephemeral echo port.
  // A local listener can start successfully even when the remote channel is denied.
  const denied = { ...start, remotePort: expected.echoPort === 65535 ? 65534 : expected.echoPort + 1 };
  assert.equal((await invoke(denied, true))?.localPort, localPort);
  const refused = createConnection({ host: loopback, port: localPort });
  refused.on("error", () => {});
  refused.resume();
  await waitFor(() => ports()[0]?.error, "SSH forwarding refusal");
  assert.match(ports()[0].error, /SSH forwarding policy/);
  refused.destroy();
  assert.equal(await invoke(stop), true);
  assert.equal((await invoke(start, true))?.localPort, localPort);
  const active = await roundTrip(localPort);
  const disconnected = once(active, "close");
  assert.equal(await confirm("sshDisconnect"), undefined);
  assert.equal(ports()[0].localPort, localPort);
  const closing = command("sshDisconnect");
  await new Promise((resolve) => setTimeout(resolve, 400));
  await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
  await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  assert.equal(await closing, true);
  await disconnected;
  assert.equal(ports(), undefined);
  assert.equal(explorer().files, undefined);
  await release(await reserve(localPort));
  await command("sshReconnect");
  assert.deepEqual(ports(), []);
  await select("first");
  assert.deepEqual(await list("first", "shared"), { count: 1, exists: true });
  checks.push(
    "Real OpenSSH TCP echo, denied destination, local port conflict, project switching, stop, disconnect cleanup, no automatic rebind, shared files survived reconnect",
  );
  await command("sshDisconnect");
};
