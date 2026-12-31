"use strict";

// Run the shipped controls with a tab-scoped store, virtual clock and delayed POSTs.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const script = readFileSync(join(__dirname, "../../python/visualization/jetanvil_viz/parameters.js"), "utf8");
const session = "a".repeat(32), other = "b".repeat(32);
const ticket = "c".repeat(64), token = "d".repeat(64);
const invitation = "#ja-v1-" + session + "-" + ticket;
const flush = () => new Promise(resolve => setImmediate(resolve));

function page(hash = invitation, store = new Map(), hostname = "127.0.0.1") {
  let now = 100000;
  const calls = [], timers = new Map(), events = {};
  const element = () => ({
    children: [], append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; }, reportValidity: () => true, setAttribute() {},
  });
  const ui = Object.fromEntries(["parameters", "unlock", "write-key", "claim", "release", "message", "fields", "footer"]
    .map(id => [id, element()]));
  const location = { hostname, hash, pathname: "/", search: "?view=1" };
  const history = { replaceState(_state, _title, url) {
    assert.equal(url, "/?view=1");
    location.hash = "";
  } };
  const settings = vm.runInNewContext(script + "\nsettings", {
    location, history, AbortSignal, Date: { now: () => now },
    window: { addEventListener(name, listener) { events[name] = listener; } },
    document: { getElementById: id => ui[id], createElement: element, querySelector: id => ui[id] },
    get sessionStorage() {
      if (!store) throw new Error("Disabled");
      return {
        getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value),
        removeItem: key => store.delete(key),
      };
    },
    setTimeout(fn, delay) { timers.set(fn, now + delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    fetch(url, options) {
      const { promise, resolve, reject } = Promise.withResolvers();
      assert.equal(location.hash, "");
      assert.equal(options.method, "POST");
      assert.equal(options.redirect, "error");
      assert.equal(options.credentials, "omit");
      calls.push({ url, body: JSON.parse(options.body), resolve, reject });
      return promise;
    },
    refresh() {}, replaced() { settings.clear(); },
  });
  function update(id = session, unknown = false, grant = 0) {
    settings.update(id, { unknown, grant, items: [{ name: "enabled", kind: "bool", revision: 1, value: true }] });
  }
  function expect(action, body) {
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/" + action);
    assert.deepEqual(calls[0].body, { session, ...body });
  }
  async function reply(status, extra) {
    const call = calls.shift();
    if (status) call.resolve({ ok: true, json: async () => ({ status, ...extra }) });
    else call.reject(new Error("Offline"));
    await flush();
  }
  function tick(duration) {
    const end = now + duration;
    while (timers.size) {
      const [fn, when] = [...timers].sort((a, b) => a[1] - b[1])[0];
      if (when > end) break;
      timers.delete(fn);
      now = when;
      fn();
    }
    now = end;
  }
  return {
    calls, store, ui, location, events, update, expect, reply, tick, settings,
    get apply() { return ui.fields.children[0].children.at(-1); },
    async grant() {
      update();
      expect("redeem", { ticket });
      await reply("claimed", { token, grant: 1 });
    },
  };
}

test("scrub the ticket immediately, wait for a matching snapshot, redeem once and release", async () => {
  const p = page();
  assert.equal(p.location.hash, "");
  assert.equal(p.calls.length, 0);
  assert.equal(p.settings.invited(), true);
  p.update();
  assert.equal(p.settings.invited(), false);
  p.update();
  p.expect("redeem", { ticket });
  assert.equal(p.apply.disabled, true);
  assert.equal(p.store.size, 0);
  await p.reply("claimed", { token, grant: 1 });
  assert.equal(p.apply.disabled, false);
  assert.equal(p.store.size, 1);
  assert.ok(!JSON.stringify([...p.store]).includes(ticket));
  p.tick(75000);
  assert.equal(p.calls.length, 0);
  p.ui.release.onclick();
  p.expect("release", { token });
  assert.equal(p.store.size, 0);
  assert.equal(p.apply.disabled, true);
  await p.reply("released");
  p.tick(60000);
  assert.equal(p.calls.length, 0);
  assert.equal(p.ui.unlock.hidden, false);
});

test("invalid, expired, wrong-session and non-loopback links never send a credential", () => {
  for (const p of [page(invitation + "0"), page(invitation.replace(session, other)), page(invitation, null, "localhost")]) {
    assert.equal(p.location.hash, "");
    p.update();
    assert.equal(p.calls.length, 0);
    assert.equal(p.apply.disabled, true);
  }
  const delayed = page();
  delayed.tick(30000);
  assert.equal(delayed.settings.invited(), false);
  assert.equal(page(invitation + "0").settings.invited(), false);
  assert.equal(page(invitation, null, "localhost").settings.invited(), false);
  delayed.update();
  assert.equal(delayed.calls.length, 0);
});

test("single-use tickets are never retried after denial, contention or a lost reply", async () => {
  for (const status of ["denied", "busy", undefined]) {
    const p = page();
    p.update();
    await p.reply(status);
    p.update();
    p.tick(60000);
    assert.equal(p.calls.length, 0);
    assert.equal(p.apply.disabled, true);
    assert.equal(p.ui.unlock.hidden, false);
    assert.equal(p.store.size, 0);
  }
});

test("a reload must verify the stored token before editing, then honor takeover", async () => {
  const original = page();
  await original.grant();
  original.events.pagehide();
  const p = page("", original.store);
  p.update();
  p.expect("verify", { token });
  assert.equal(p.apply.disabled, true);
  p.apply.onclick();
  await p.reply("verified", { grant: 1 });
  assert.equal(p.apply.disabled, false);
  p.update(session, false, 2);
  assert.match(p.ui.message.textContent, /Another page/);
  assert.equal(p.apply.disabled, true);
  assert.equal(p.store.size, 0);
  p.tick(60000);
  assert.equal(p.calls.length, 0);
});

test("never reuse credentials across SDK sessions or accept a late grant after replacement", async () => {
  const p = page();
  await p.grant();
  const next = page("", p.store);
  next.update(other);
  assert.equal(next.calls.length, 0);
  assert.equal(next.store.size, 0);
  const stale = page();
  stale.update();
  stale.settings.clear();
  await stale.reply("claimed", { token, grant: 1 });
  stale.tick(60000);
  assert.equal(stale.calls.length, 0);
  assert.equal(stale.store.size, 0);
  assert.equal(stale.ui.parameters.hidden, true);
});

test("reconnect after a long outage verifies the stored token without a timer", async () => {
  const p = page();
  await p.grant();
  p.settings.disconnect();
  assert.equal(p.apply.disabled, true);
  p.tick(75000);
  assert.equal(p.calls.length, 0);
  p.update();
  p.expect("verify", { token });
  await p.reply();
  assert.equal(p.apply.disabled, true);
  p.update();
  p.expect("verify", { token });
  await p.reply("verified", { grant: 1 });
  assert.equal(p.apply.disabled, false);
  p.settings.disconnect();
  p.update(session, false, 2);
  assert.equal(p.apply.disabled, true);
  assert.equal(p.store.size, 0);
  assert.equal(p.calls.length, 0);
});

test("reordered snapshots and in-flight grant replies cannot reverse a takeover", async () => {
  const p = page();
  p.update(session, false, 1);
  await p.reply("claimed", { token, grant: 2 });
  p.update(session, false, 1);
  assert.equal(p.apply.disabled, false);
  p.update(session, false, 3);
  assert.equal(p.apply.disabled, true);
  p.update(session, false, 2);
  assert.equal(p.store.size, 0);
  const late = page();
  late.update();
  late.update(session, false, 3);
  await late.reply("claimed", { token, grant: 2 });
  assert.equal(late.apply.disabled, true);
  assert.equal(late.store.size, 0);
});

test("blocked storage preserves manual key access, never retries a lost change", async () => {
  const p = page("", null);
  p.update();
  p.ui["write-key"].value = "manual";
  p.ui.claim.onclick();
  p.expect("claim", { key: "manual" });
  assert.equal(p.ui["write-key"].value, "");
  await p.reply("claimed", { token, grant: 1 });
  assert.equal(p.apply.disabled, false);
  p.apply.onclick();
  p.expect("change", { token, name: "enabled", value: true, revision: 1 });
  await p.reply();
  p.update();
  p.tick(60000);
  assert.equal(p.calls.length, 0);
  assert.equal(p.ui.unlock.hidden, true);
  assert.match(p.ui.message.textContent, /Outcome unknown/);
});

test("release survives a lost acknowledgement and a fresh fragment can be redeemed in place", async () => {
  const p = page();
  await p.grant();
  p.ui.release.onclick();
  await p.reply();
  assert.equal(p.store.size, 0);
  p.location.hash = invitation;
  p.events.hashchange();
  assert.equal(p.location.hash, "");
  p.update();
  p.expect("redeem", { ticket });
  await p.reply("wrong_session");
  assert.equal(p.ui.parameters.hidden, true);
  assert.equal(p.store.size, 0);
});

test("a late response cannot hide an unknown edit outcome after a suspended tab wakes up", async () => {
  const p = page();
  await p.grant();
  p.apply.onclick();
  p.tick(60001);
  p.expect("change", { token, name: "enabled", value: true, revision: 1 });
  await p.reply();
  assert.equal(p.store.size, 0);
  assert.match(p.ui.message.textContent, /Outcome unknown/);
});

test("an invitation takes priority over stored control and a denial forgets both", async () => {
  const p = page();
  await p.grant();
  const next = page(invitation, p.store);
  next.update();
  next.expect("redeem", { ticket });
  assert.equal(next.store.size, 0);
  await next.reply("denied");
  const reload = page("", next.store);
  reload.update();
  assert.equal(reload.calls.length, 0);
  assert.equal(reload.apply.disabled, true);
});
