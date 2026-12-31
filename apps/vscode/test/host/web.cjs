// Two projects serve their own page at once. Inspecting, stopping or switching one must not affect the other.
const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const http = require("node:http");
const { createServer } = require("node:net");
const { dirname, join } = require("node:path");
const vscode = require("vscode");

const loopback = "127.0.0.1";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function get(port, path = "/") {
  // An error of the socket names no line of this file. This one knows who asked.
  const asked = Error("No answer from " + port + path);
  return new Promise((resolve, reject) => {
    const request = http.get({ host: loopback, port, path, agent: false, timeout: 8000 }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (text += chunk));
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode, text }));
    });
    request.on("timeout", () => request.destroy(Error("No page response")));
    request.on("error", (error) => {
      asked.message += " · " + error.message;
      reject(asked);
    });
  });
}

/** Resolve once the page is streaming. `closed` settles when either side ends the connection. */
function stream(port) {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: loopback, port, path: "/stream", agent: false }, (response) => {
      const closed = new Promise((done) => response.once("close", done));
      response.on("error", () => {});
      response.once("data", (chunk) =>
        resolve({ first: String(chunk), closed, end: () => request.destroy() }),
      );
    });
    request.on("error", reject);
  });
}

async function rebind(port) {
  const server = createServer();
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen({ host: loopback, port, exclusive: true }, resolve),
  );
  await new Promise((resolve) => server.close(resolve));
}

module.exports = async function web({
  api,
  command,
  checks,
  waitFor,
  expected,
  confirm,
  preview,
  workspace,
}) {
  const state = () => api.getState();
  const current = () => state().foundation;
  const explorer = () => current().explorer;
  const row = (alias) => explorer().rows.find((r) => r.alias === alias);
  const page = (alias) => row(alias)?.webApps?.[0];
  const ports = () =>
    explorer()
      .forwarding.ports.map((p) => p.localPort)
      .sort();
  const entry = (alias) => vscode.Uri.file(join(workspace, alias, "ja-web/server.py"));
  const send = (message) => command("deviceExplorer", { ...message, revision: state().revision });
  const inspect = async (alias) =>
    assert.equal(await send({ type: "explorer", action: "select", key: row(alias).key }), true);
  const app = (alias, action) => ({ type: "webApp", key: row(alias).key, id: "page", action });
  // Every prompt starts on its safe, intended choice. Accept each one in turn until the request settles.
  const accepting = async (request) => {
    let done = false;
    const settled = request.finally(() => (done = true));
    while (!done) {
      await Promise.race([settled, sleep(500)]);
      if (!done) await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    }
    return request;
  };
  const select = async (alias) => {
    if (current().alias !== alias) await command("selectMember", alias);
    assert.equal(current().alias, alias);
    assert.equal((await preview()).current, true);
  };
  const identity = async (alias) => {
    const { status, text } = await get(page(alias).local, "/status");
    assert.equal(status, 200);
    return JSON.parse(text);
  };

  await command("deviceExplorer");
  assert.deepEqual(ports(), []);
  for (const [index, alias] of ["first", "second"].entries()) {
    assert.equal(page(alias).devicePort, expected.web[index]);
    assert.equal(page(alias).local, undefined);
  }
  if (expected.visualization) {
    const snapshots = async (alias) => {
      const response = await get(page(alias).local, "/api/snapshot");
      assert.equal(response.status, 200);
      return JSON.parse(response.text);
    };
    const local = {};
    for (const alias of ["second", "first"]) {
      await select(alias);
      const entry = vscode.Uri.file(join(workspace, alias, "main.py"));
      const started = await confirm("processStart", entry);
      assert.equal(started?.status, "running", JSON.stringify(current().process));
      const app = page(alias);
      assert.equal(app.status?.status, "verified", JSON.stringify(app));
      assert.equal(app.status.httpStatus, 200);
      assert.ok(app.status.pid && app.status.pid !== started.pid);
      local[alias] = app.local;
      assert.match((await get(app.local)).text, /Live values/);
    }
    assert.notEqual(local.first, local.second);
    assert.deepEqual(ports(), Object.values(local).sort());
    const before = await snapshots("second");
    let currentFrame;
    for (let retries = 0; retries < 30 && !currentFrame; retries++) {
      await sleep(100);
      currentFrame = (await snapshots("second")).samples.find((item) => item.stream === "last")?.value;
    }
    assert.ok(currentFrame > 0, "The loopback receiver needs a real packet.");
    const replay = await snapshots("first");
    assert.notEqual(replay.session, before.session);
    assert.deepEqual([replay.title, before.title], ["Autoaim_2026", "comm_node"]);
    assert.deepEqual([replay.port, before.port], expected.web);
    assert.equal(replay.parameters.items[0].name, "gain");
    assert.equal(before.parameters, undefined);
    for (const snapshot of [replay, before]) {
      assert.doesNotMatch(JSON.stringify(snapshot), /[a-f0-9]{64}/);
    }
    assert.ok(replay.samples.some((item) => item.stream === "sequence" && item.value > 0));
    checks.push("Two SDK child listeners verified and forwarded. The receiver observed replay frame numbers");
    await select("second");
    await inspect("first");
    // The dashboard belongs to the project that is not active. Each click hands over control once, in one tab.
    const grant = async () => (await snapshots("first")).parameters.grant;
    const open = () => accepting(send({ ...app("first", "vscode"), id: page("first").id }));
    const granted = async (expected) => {
      for (let retries = 0; retries < 100 && (await grant()) < expected; retries++) await sleep(100);
      assert.equal(await grant(), expected);
    };
    const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).length;
    assert.equal(await grant(), 0);
    assert.equal(await open(), true);
    await granted(1);
    const opened = tabs();
    assert.equal(await open(), true);
    await granted(2);
    assert.equal(tabs(), opened, "The same dashboard must keep its tab");
    checks.push("A dashboard got control in the integrated browser, twice in one tab");
    assert.equal(
      await send({ type: "rowSession", action: "stop", key: row("first").key, lane: "app" }),
      true,
    );
    assert.deepEqual(ports(), [local.second]);
    await rebind(local.first);
    assert.equal((await snapshots("second")).session, before.session);
    await inspect("second");
    assert.equal(
      await send({ type: "rowSession", action: "stop", key: row("second").key, lane: "app" }),
      true,
    );
    assert.deepEqual(ports(), []);
    await rebind(local.second);
    await command("sshDisconnect");
    checks.push("The receiver stayed live across project switches and replay shutdown. Both ports released");
    return;
  }
  const local = {};
  for (const alias of ["first", "second"]) {
    await select(alias);
    // The editor toolbar passes its own file. Another project's source must not start this target.
    const other = alias === "first" ? "second" : "first";
    const before = row(other).app?.sessionId;
    assert.equal(await confirm("processStart", entry(other)), undefined);
    assert.equal(row(alias).app, undefined);
    assert.equal(row(other).app?.sessionId, before);
    const started = await confirm("processStart", entry(alias));
    assert.equal(started?.status, "running", JSON.stringify(current().process));
    assert.equal(page(alias).status?.status, "verified", JSON.stringify(page(alias)));
    assert.equal(page(alias).status.pid, started.pid);
    assert.equal(page(alias).status.httpStatus, 200);
    local[alias] = page(alias).local;
    assert.equal(page(alias).preferred, local[alias]);
    assert.deepEqual(await identity(alias), { member: alias, pid: started.pid });
  }
  assert.notEqual(local.first, local.second);
  assert.deepEqual(ports(), Object.values(local).sort());
  assert.match((await get(local.first)).text, /first page/);
  // Each browser connection is a channel inside one shared login. It never authenticates again.
  const logins = () =>
    readFileSync(join(dirname(expected.loopbackHome), "logins"), "utf8")
      .trim()
      .split("\n");
  const authenticated = logins();
  assert.equal(authenticated.filter((kind) => kind === "shared").length, 1);
  for (let i = 0; i < 6; i++) await get(i % 2 ? local.first : local.second);
  assert.deepEqual(logins(), authenticated);
  checks.push("Six page loads from two projects opened inside one shared SSH login");
  checks.push(
    "Two editor toolbar launches, one forward per project after listener ownership and HTTP readiness checks",
  );

  // Inspection chooses whose page the panel controls. The sidebar shortcut stays with the active target.
  await command("deviceExplorer");
  await inspect("second");
  assert.equal(await send(app("first", "check")), undefined);
  await inspect("first");
  assert.equal(current().alias, "second");
  assert.equal((await send(app("first", "check")))?.status, "verified");
  const labels = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.label));
  assert.equal(await accepting(command("openWebApp")), true);
  await waitFor(() => labels().some((label) => /second page|127\.0\.0\.1/.test(label)), "Simple Browser");
  assert(!labels().some((label) => label.includes("first page")));
  const opened = labels().length;
  assert.equal(await accepting(command("openWebApp")), true);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(labels().length, opened, "Opening the same page again must reuse its tab");
  assert.equal(explorer().selected, row("first").key);
  assert.equal(current().alias, "second");
  checks.push("Panel actions followed the inspected project, the sidebar shortcut opened the active target");

  const live = { first: await stream(local.first), second: await stream(local.second) };
  assert.match(live.first.first, /first frame/);
  assert.match(live.second.first, /second frame/);
  await inspect("first");
  await send(app("first", "stop"));
  await live.first.closed;
  assert.deepEqual(ports(), [local.second]);
  assert.equal(row("first").app.status, "running");
  assert.equal(page("second").local, local.second);
  await rebind(local.first);
  assert.equal((await identity("second")).member, "second");
  assert.equal(await accepting(send(app("first", "start"))), local.first);
  assert.equal((await identity("first")).pid, row("first").app.pid);
  checks.push(
    "Stopping one forward closed its live stream, kept both programs and reopened on the same port",
  );

  // End the inactive project from its comparison row. The empty listener must leave in the same update.
  const active = state().revision;
  assert.equal(await send({ type: "rowSession", action: "stop", key: row("first").key, lane: "app" }), true);
  assert.equal(row("first").app.status, "stopped");
  assert.equal(page("first").local, undefined);
  assert.deepEqual(ports(), [local.second]);
  assert.equal(current().alias, "second");
  assert(state().revision >= active);
  await rebind(local.first);
  assert.equal((await identity("second")).pid, row("second").app.pid);
  checks.push("Ending the inspected session retired only its own forward and released the port");

  // The verified release starts without a preview and takes the same path to its page.
  await select("first");
  await command("deviceExplorer");
  const deployed = await confirm("runDeployed");
  assert.equal(deployed?.status, "running", JSON.stringify(row("first").history));
  assert.equal(state().deviceSection, "history");
  assert.equal(deployed.releaseId, row("first").releaseId);
  assert.equal(page("first").local, local.first);
  assert.equal((await identity("first")).pid, deployed.pid);
  checks.push("Run Deployed Release reused the saved port after a separate confirmation");

  // A reduced profile keeps the process under Sessions, but cannot keep a page it no longer describes.
  await select("second");
  const second = page("second").local;
  await command("switchProfile", "solo");
  await waitFor(() => current()?.profile === "solo" && !state().loading, "reduced profile");
  assert.equal(current().alias, "second");
  const hidden = explorer().rows.find((r) => r.app?.pid === deployed.pid);
  assert.equal(hidden.member, false);
  assert.equal(hidden.app.status, "running");
  assert.equal(hidden.webApps, undefined);
  assert.deepEqual(ports(), [second]);
  assert.equal((await identity("second")).member, "second");
  await command("switchProfile", "development");
  await waitFor(() => row("first")?.member && !state().loading, "original profile");
  assert.equal(row("first").app.pid, deployed.pid);
  assert.equal(page("first").local, undefined);
  assert.equal(page("first").preferred, local.first);
  checks.push(
    "A profile switch kept both processes and the shared member's forward, and closed only the excluded page",
  );

  const closing = command("sshDisconnect");
  await sleep(400);
  await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
  await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  assert.equal(await closing, true);
  await live.second.closed;
  for (const port of Object.values(local)) await rebind(port);
  for (const { pid } of [deployed]) await waitFor(() => !existsSync("/proc/" + pid), "remote process exit");
  assert.equal(await command("processStart", entry("second")), undefined);
  await command("sshReconnect");
  assert.deepEqual(ports(), []);
  assert.equal(page("first").preferred, local.first);
  assert.equal(page("second").preferred, local.second);
  assert(explorer().rows.every((r) => !r.app && !r.webApps.some((item) => item.local)));
  checks.push(
    "Disconnect closed every forward and process. Reconnect remembered the ports without opening them",
  );
  await command("sshDisconnect");
};
