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
    validity: { valid: true }, get valueAsNumber() { return Number(this.value); },
    replaceChildren() { this.children = []; }, reportValidity: () => true, setAttribute() {},
  });
  const ui = Object.fromEntries(["parameters", "unlock", "write-key", "claim", "release", "message", "outcome", "elapsed", "fields", "footer"]
    .map(id => [id, element()]));
  const location = { hostname, hash, pathname: "/", search: "?view=1" };
  const history = { replaceState(_state, _title, url) {
    assert.equal(url, "/?view=1");
    location.hash = "";
  } };
  const settings = vm.runInNewContext(script + "\nsettings", {
    crypto, location, history, AbortSignal, Date: { now: () => now },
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
    if (action === "change") {
      body.operation = calls[0].body.operation;
      assert.match(body.operation, /^[a-f0-9]{32}$/);
    }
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

test("a wide slider preserves the exact typed integer through reconnect and explicit Apply", async () => {
  const p = page();
  await p.grant();
  const item = { name: "frames", kind: "int", revision: 3, minimum: 0, maximum: 100000, value: 100 };
  const refresh = () => p.settings.update(session, { grant: 1, items: [item] });
  refresh();
  const [, slider, input, apply] = p.ui.fields.children[1].children;
  assert.equal(slider.max, "1000");
  input.value = "12345";
  input.oninput();
  assert.equal(slider.valueAsNumber, 123);
  p.settings.disconnect();
  assert(slider.disabled && input.disabled && apply.disabled);
  refresh();
  p.expect("verify", { token });
  assert(slider.disabled && input.disabled && apply.disabled);
  await p.reply("verified", { grant: 1 });
  assert.equal(slider.disabled, false);
  assert.equal(input.valueAsNumber, 12345);
  assert.equal(p.calls.length, 0);
  apply.onclick();
  p.expect("change", { token, name: "frames", value: 12345, revision: 3 });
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

test("show takeover immediately while a change is in flight and still collect its receipt", async () => {
  const p = page();
  await p.grant();
  p.apply.onclick();
  const { operation } = p.calls[0].body;
  p.update(session, false, 2);
  assert.equal(p.apply.disabled, true);
  assert.match(p.ui.footer.textContent, /Read-only/);
  assert.match(p.ui.message.textContent, /Another page/);
  await p.reply("waiting", { name: "enabled", operation, seq: 2 });
  observe(p, operation, "applied", { grant: 2 });
  assert.match(p.ui.outcome.textContent, /Applied/);
  assert.equal(p.apply.disabled, true);
  assert.equal(p.calls.length, 0);
});

test("repeated unknown snapshots only announce the fault once", async () => {
  const p = page();
  await p.grant();
  const changes = [];
  Object.defineProperty(p.ui.message, "textContent", {
    get: () => changes.at(-1), set: value => changes.push(value),
  });
  p.update(session, true, 1);
  p.update(session, true, 1);
  assert.equal(changes.length, 1);
  assert.match(changes[0], /Outcome unknown/);
  assert.match(p.ui.footer.textContent, /Read-only/);
  assert.equal(p.apply.disabled, true);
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
  assert.match(p.ui.outcome.textContent, /No confirmation/);
  assert.equal(p.apply.disabled, false);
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

test("a lost response never causes a second POST and the matching snapshot resolves it", async () => {
  const p = page();
  await p.grant();
  p.apply.onclick();
  p.tick(60001);
  p.expect("change", { token, name: "enabled", value: true, revision: 1 });
  const operation = p.calls[0].body.operation;
  await p.reply();
  assert.equal(p.store.size, 2);
  assert.match(p.ui.outcome.textContent, /No confirmation/);
  p.update();
  assert.equal(p.apply.disabled, false);
  observe(p, operation, "applied");
  assert.equal(p.store.size, 1);
  assert.match(p.ui.outcome.textContent, /Applied/);
  assert.equal(p.calls.length, 0);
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

function observe(p, operation, status, { seq = 2, grant = 1, seconds = 0, revision = 2, value = false } = {}) {
  const edit = { name: "enabled", operation, seq };
  const waiting = status === "waiting";
  p.settings.update(session, {
    grant, pending: waiting ? { ...edit, seconds } : undefined,
    items: [{ name: "enabled", kind: "bool", revision: waiting ? revision - 1 : revision,
      value, last: waiting ? undefined : { ...edit, status } }],
  });
}

test("reloading recovers the pending edit, takeover allows receipts but no more writes", async () => {
  const p = page();
  await p.grant();
  p.apply.onclick();
  const { operation } = p.calls[0].body;
  await p.reply("waiting", { name: "enabled", operation, seq: 2 });
  assert.equal(p.apply.disabled, true);
  const next = page("", p.store);
  observe(next, operation, "waiting", { seconds: 90 });
  next.expect("verify", { token });
  await next.reply("verified", { grant: 1 });
  assert.match(next.ui.outcome.textContent, /poll/);
  assert.equal(next.ui.elapsed.textContent, "90 s");
  assert.equal(next.apply.disabled, true);
  observe(next, operation, "waiting", { grant: 2 });
  assert.match(next.ui.message.textContent, /Another page/);
  observe(next, operation, "expired", { grant: 2 });
  assert.match(next.ui.outcome.textContent, /Expired/);
  assert.equal(next.apply.disabled, true);
  assert.equal(next.calls.length, 0);
  assert.equal(next.store.size, 0);
});

test("an older snapshot or POST cannot replace a newer final result or discard a rejected draft", async () => {
  const p = page();
  await p.grant();
  const input = p.ui.fields.children[0].children[1];
  input.checked = false;
  p.apply.onclick();
  const { operation } = p.calls[0].body;
  observe(p, operation, "rejected", { value: true });
  await p.reply("waiting", { name: "enabled", operation, seq: 2 });
  observe(p, operation, "waiting");
  p.update();
  assert.equal(p.apply.disabled, false);
  assert.equal(input.checked, false);
  assert.match(p.ui.outcome.textContent, /rejected/);
  p.apply.onclick();
  assert.equal(p.calls[0].body.revision, 2);
  assert.notEqual(p.calls[0].body.operation, operation);
});

test("a handler failure must not present the last good boolean as confirmed", async () => {
  const p = page();
  await p.grant();
  p.apply.onclick();
  const { operation } = p.calls[0].body;
  await p.reply("failed", { operation, name: "enabled", seq: 2 });
  observe(p, operation, "failed", { value: null });
  const [label, input] = p.ui.fields.children[0].children;
  assert.match(label.textContent, /Value unknown/);
  assert.match(p.ui.outcome.textContent, /handler failed/);
  assert(input.indeterminate && p.apply.disabled);
  input.indeterminate = false;
  input.checked = true;
  input.onchange();
  assert(!p.apply.disabled);
  p.apply.onclick();
  const next = p.calls[0].body.operation;
  await p.reply("waiting", { name: "enabled", operation: next, seq: 3 });
  observe(p, next, "applied", { seq: 3, revision: 3, value: true });
  assert.match(label.textContent, /Confirmed true/);
  assert.equal(p.apply.disabled, false);
});

test("a refused change is explained once and the next result replaces it", async () => {
  const p = page();
  await p.grant();
  p.apply.onclick();
  await p.reply("stale");
  assert.match(p.ui.outcome.textContent, /enabled · The value changed/);
  assert.match(p.ui.message.textContent, /Control granted/);
  p.apply.onclick();
  const { operation } = p.calls[0].body;
  await p.reply("applied", { name: "enabled", operation, seq: 2 });
  observe(p, operation, "applied");
  assert.match(p.ui.outcome.textContent, /Applied/);
  assert.match(p.ui.message.textContent, /Control granted/);
  p.apply.onclick();
  await p.reply("busy");
  assert.match(p.ui.outcome.textContent, /Another change/);
  observe(p, operation, "applied");
  assert.equal(p.ui.outcome.textContent, "");
});

test("the running seconds leave the announced text alone and a lost connection ends the wait", async () => {
  const p = page();
  await p.grant();
  p.apply.onclick();
  const { operation } = p.calls[0].body;
  await p.reply("waiting", { name: "enabled", operation, seq: 2 });
  observe(p, operation, "waiting", { seconds: 3 });
  const text = p.ui.outcome.textContent;
  observe(p, operation, "waiting", { seconds: 4 });
  assert.equal(p.ui.outcome.textContent, text);
  assert.equal(p.ui.elapsed.textContent, "4 s");
  p.settings.disconnect();
  assert.match(p.ui.outcome.textContent, /Disconnected before the result/);
  assert.equal(p.ui.elapsed.textContent, "");
  observe(p, operation, "waiting", { seconds: 9 });
  assert.equal(p.ui.outcome.textContent, text);
  observe(p, operation, "applied");
  assert.match(p.ui.outcome.textContent, /Applied/);
});

test("a different operation with the same parameter does not confirm a lost edit", async () => {
  const p = page();
  await p.grant();
  p.apply.onclick();
  await p.reply();
  observe(p, "0".repeat(32), "applied");
  assert.doesNotMatch(p.ui.outcome.textContent, /Applied/);
  assert.match(p.ui.outcome.textContent, /newer result/);
  assert.equal(p.calls.length, 0);
});
