"use strict";

// Run the actual page script with deterministic network, paint and visibility events.
// A canceled response can still arrive, just like an uncancelable image decode.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const script = readFileSync(join(__dirname, "../../python/visualization/jetanvil_viz/view.js"), "utf8");
const session = "a".repeat(32);
const flush = () => new Promise((resolve) => setImmediate(resolve));

// Most tests are not about charts. A stored empty choice keeps them closed and the snapshots a second apart.
const noCharts = () => new Map([["jetanvil.viz.charts.v1.视频回放 · Device port 5000", "[]"]]);

function viewer({ hidden = false, invited = false, store = noCharts() } = {}) {
  let now = 0;
  const advance = ms => { now += ms; };
  const timers = new Map();
  const events = {};
  const frames = [], snapshots = [], decodes = [], drawn = [], closed = [], controls = [];
  const element = () => ({
    dataset: {}, children: [], setAttribute() {},
    append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; },
    clientWidth: 320, clientHeight: 120,
    getContext: () => ({
      drawImage: image => drawn.push(image.seq),
      clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {}, fillRect() {},
    }),
  });
  const ui = Object.fromEntries(["video", "preview", "retry", "notice", "video-age", "state", "empty", "samples"]
    .map(id => [id, element()]));
  ui.retry.hidden = true;
  const states = [];
  Object.defineProperty(ui.state, "textContent", {
    get: () => states.at(-1), set: value => states.push(value),
  });
  const addEventListener = (name, fn) => { events[name] = fn; };
  const heading = element();
  const document = {
    hidden, getElementById: id => ui[id], createElement: element, addEventListener,
    querySelector: selector => selector === "h1" ? heading : null,
  };
  function storage() {
    if (!store) throw new Error("Storage disabled");
    return {
      getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value),
      removeItem: key => store.delete(key),
    };
  }
  function schedule(fn, ms) {
    timers.set(fn, ms);
    return fn;
  }
  async function fire(ms) {
    const ready = [...timers].filter(([, delay]) => delay === ms);
    assert(ready.length, "Expected a pending timer for " + ms);
    for (const [fn] of ready) if (timers.delete(fn)) fn();
    await flush();
  }
  function fetch(url, { signal, cache }) {
    assert.equal(cache, "no-store");
    const request = { url, signal, ...Promise.withResolvers() };
    (url.startsWith("/api/snapshot") ? snapshots : frames).push(request);
    return request.promise;
  }
  function createImageBitmap(blob) {
    const decode = Promise.withResolvers();
    decodes.push(() => decode.resolve({
      seq: blob.seq, width: 320, height: 240, close: () => closed.push(blob.seq),
    }));
    return decode.promise;
  }
  const cancel = id => timers.delete(id);
  vm.runInNewContext(script, {
    document, window: { addEventListener, get sessionStorage() { return storage(); } },
    get sessionStorage() { return storage(); }, getComputedStyle: () => ({ color: "#fff" }),
    fetch, createImageBitmap, AbortController, performance: { now: () => now },
    settings: {
      invited: () => invited,
      update(_, value) { controls.push(value); invited = false; },
      disconnect() {},
      clear: () => controls.push(null),
    },
    setTimeout: schedule, clearTimeout: cancel, requestAnimationFrame: fn => schedule(fn, "paint"),
    cancelAnimationFrame: cancel,
  });
  async function snapshot(value = 1, patch = {}) {
    const sample = { label: "Speed", stream: "speed", value, unit: "Hz" };
    const data = {
      session, title: "视频回放", port: 5000, samples: [sample], history: {},
      preview: "ready", parameters: value, ...patch,
    };
    snapshots.at(-1).resolve({ ok: true, status: 200, json: async () => data });
    await flush();
  }
  async function frame(status, seq, req = frames.at(-1), body = { seq }) {
    const headers = new Headers({ "Content-Type": "image/jpeg" });
    if (seq !== undefined) headers.set("X-Seq", String(seq));
    req.resolve({ status, headers, blob: async () => body });
    await flush();
  }
  function hide(hidden) {
    document.hidden = hidden;
    events.visibilitychange();
  }
  function row(index) {
    const [value, toggle] = ui.samples.children[3 * index + 1].children;
    const chart = ui.samples.children[3 * index + 2];
    return { value, toggle, chart, summary: chart.children[1] };
  }
  return {
    ui, document, heading, states, row, timers, events, frames, snapshots, decodes, drawn, closed,
    controls, fire, snapshot, frame, hide, advance,
  };
}

test("the tab identifies the device and readable numbers retain their exact values on hover", async () => {
  const v = viewer({ store: new Map() });
  await v.snapshot(Number.MAX_SAFE_INTEGER);
  assert.equal(v.heading.textContent, "视频回放 · Device port 5000");
  assert.equal(v.document.title, v.heading.textContent);
  const { value, summary } = v.row(0);
  assert.equal(value.textContent, "9007199254740991 Hz");
  let delay = 0; // A chart that has just opened is filled at once.
  for (const [raw, rendered] of [
    [123456.7, "123457"], [1.23456789, "1.235"], [30, "30.00"],
    [0.0001, "0.0001000"], [-0.0000123456, "-1.235e-5"],
  ]) {
    await v.fire(delay);
    delay = 1000;
    await v.snapshot(raw, { history: { speed: [[200, 1.23456789], [0, 123456.7]] } });
    assert.equal(value.textContent, rendered + " Hz");
    assert.equal(value.title, raw + " Hz");
  }
  assert.match(summary.textContent, /Min 1\.235 · Max 123457/);
  assert.match(summary.title, /Min 1\.23456789.*Max 123456\.7/);
  // Four digits would hide the difference that the curve shows.
  for (const [low, high, shown] of [
    [300.0123, 300.0456, /Min 300\.01 · Max 300\.05/], [123454.9, 123455.1, /Min 123454\.9 · Max 123455\.1/],
  ]) {
    await v.fire(1000);
    await v.snapshot(low, { history: { speed: [[200, low], [0, high]] } });
    assert.match(summary.textContent, shown);
  }
  for (const [low, high] of [[0.00009999999999999999, 0.0001], [1e15, 1e15 + 0.25],
    [1.00051e15 + 0.5, 1.00051e15 + 1]]) {
    await v.fire(1000);
    await v.snapshot(low, { history: { speed: [[200, low], [0, high]] } });
    const [, min, max] = /^Min (\S+) · Max (\S+)/.exec(summary.textContent);
    assert(Number(min) < Number(max), summary.textContent);
  }
  assert.deepEqual(v.states.filter(state => state === "Connected"), ["Connected"]);
});

const samples = ["speed", "yaw", "pitch", "latency", "count"]
  .map(stream => ({ stream, label: stream, value: 1, unit: "Hz" }));

test("history accepts IDs inherited by plain JS objects without chart data on the first poll", async () => {
  const v = viewer({ store: new Map() });
  await v.snapshot(1, { samples: [{ ...samples[0], stream: "constructor" }] });
  assert.equal(v.ui.state.textContent, "Connected");
  await v.fire(0);
  await v.snapshot(1, { samples: [{ ...samples[0], stream: "constructor" }], history: { constructor: [[0, 1]] } });
  assert.match(v.row(0).summary.textContent, /Min 1 · Max 1/);
});

test("fill the first two charts at once and explain the four-chart cap", async () => {
  const v = viewer({ store: null });
  await v.snapshot(1, { samples });
  assert.deepEqual(samples.map((_, i) => v.row(i).chart.hidden), [false, false, true, true, true]);
  assert.equal(v.snapshots.length, 1);
  await v.fire(0);
  assert.equal(v.snapshots[1].url, "/api/snapshot?session=" + session + "&history=speed,yaw");
  await v.snapshot(1, { samples });
  v.row(2).toggle.onclick();
  v.row(3).toggle.onclick();
  const fifth = v.row(4).toggle;
  assert.equal(fifth.disabled, true);
  assert.equal(fifth.title, "Close another chart first");
  v.row(0).toggle.onclick();
  assert.equal(fifth.disabled, false);
  assert.notEqual(fifth.title, "Close another chart first");
  assert.equal(v.row(0).chart.hidden, true);
});

test("restore tab selections without sending missing streams or reopening collapsed charts", async () => {
  const store = new Map();
  const v = viewer({ store });
  await v.snapshot(1, { samples });
  v.row(0).toggle.onclick();
  v.row(2).toggle.onclick();
  const same = viewer({ store });
  await same.snapshot(1, { samples });
  assert.deepEqual(samples.map((_, i) => same.row(i).chart.hidden), [true, false, false, true, true]);
  const reload = viewer({ store });
  await reload.snapshot(1, { samples: samples.slice(0, 2) });
  assert.equal(reload.row(0).chart.hidden, true);
  assert.equal(reload.row(1).chart.hidden, false);
  await reload.fire(0);
  assert.equal(reload.snapshots[1].url, "/api/snapshot?session=" + session + "&history=yaw");
  await reload.snapshot(1, { samples: samples.slice(0, 2) });
  reload.row(1).toggle.onclick();
  const collapsed = viewer({ store });
  await collapsed.snapshot(1, { samples: samples.slice(0, 2) });
  assert(collapsed.row(0).chart.hidden && collapsed.row(1).chart.hidden);
  await collapsed.fire(1000);
  assert.equal(collapsed.snapshots[1].url, "/api/snapshot");
  const restarted = viewer({ store });
  await restarted.snapshot(1, { samples, session: "b".repeat(32) });
  assert(samples.every((_, i) => restarted.row(i).chart.hidden));
  const other = viewer({ store });
  await other.snapshot(1, { samples, title: "comm_node" });
  assert.equal(other.row(0).chart.hidden, false);
  for (const key of store.keys()) store.set(key, "malformed");
  const fresh = viewer({ store });
  await fresh.snapshot(1, { samples });
  assert.equal(fresh.row(0).chart.hidden, false);
});

test("a hidden tab uses one snapshot for an invitation and pulls no video until visible", async () => {
  assert.equal(viewer({ hidden: true }).snapshots.length, 0);
  for (const hidden of [true, false]) {
    const v = viewer({ hidden, invited: true });
    if (!hidden) {
      v.hide(true);
      assert(v.snapshots[0].signal.aborted);
    }
    const count = v.snapshots.length;
    await v.snapshot();
    assert.deepEqual(v.controls, [1]);
    await v.fire(1000);
    assert.equal(v.snapshots.length, count);
    assert.equal(v.frames.length, 0);
    v.hide(false);
    await v.snapshot(2);
    assert.deepEqual(v.controls, [1, 2]);
    assert.equal(v.frames.length, 1);
  }
});

test("only request the latest frame after drawing, without blocking samples or controls", async () => {
  const v = viewer();
  await v.snapshot();
  assert.equal(v.frames[0].url, "/frame.jpg?session=" + session + "&after=-1");
  await v.fire(1000);
  await v.snapshot(2);
  await v.frame(200, 0);
  await v.fire(1000);
  await v.snapshot(3);
  assert.equal(v.ui.samples.children[1].children[0].textContent, "3 Hz");
  assert.deepEqual(v.controls, [1, 2, 3]);
  assert.equal(v.frames.length, 1);
  v.decodes[0]();
  await flush();
  assert.deepEqual(v.drawn, [0]);
  assert.deepEqual(v.closed, [0]);
  assert.equal(v.frames.length, 1);
  await v.fire("paint");
  await v.fire(0);
  assert.equal(v.frames[1].url, "/frame.jpg?session=" + session + "&after=0");
  await v.frame(200, 36);
  v.decodes[1]();
  await flush();
  assert.deepEqual(v.drawn, [0, 36]);
  assert.equal(v.ui.video.dataset.seq, "36");
  await v.fire("paint");
  await v.fire(0);
  assert.match(v.frames[2].url, /after=36$/);
});

test("hiding and page navigation invalidate old decodes, requests and callbacks", async () => {
  const v = viewer();
  await v.snapshot();
  await v.frame(200, 4);
  v.hide(true);
  v.hide(false);
  await v.snapshot();
  v.decodes[0]();
  await flush();
  assert.deepEqual(v.drawn, []);
  assert.deepEqual(v.closed, [4]);
  assert.equal(v.frames.length, 2);
  v.events.pagehide();
  assert(v.frames[1].signal.aborted);
  assert.equal(v.timers.size, 0);
  v.events.pageshow();
  await v.snapshot();
  await v.frame(409, undefined, v.frames[1]);
  assert.equal(v.ui.state.textContent, "Connected");
  assert.equal(v.frames.length, 3);
  await v.frame(200, 10);
  v.decodes[1]();
  await flush();
  v.hide(true);
  assert.equal(v.ui.video.dataset.seq, undefined);
  assert.equal(v.ui.video.width, 1);
  assert.equal(v.timers.size, 0);
  v.hide(false);
  await v.snapshot();
  assert.match(v.frames[3].url, /after=10$/);
});

test("no new frame, overload, malformed sequence and timeout use delayed retries", async () => {
  const v = viewer();
  await v.snapshot();
  await v.frame(204);
  assert.equal(v.frames.length, 1);
  await v.fire(80);
  await v.frame(503);
  assert.equal(v.frames.length, 2);
  assert(!v.ui.retry.hidden);
  await v.fire(500);
  await v.frame(200, "9007199254740992");
  assert.equal(v.decodes.length, 0);
  v.ui.retry.onclick();
  assert.equal(v.frames.length, 4);
  await v.fire(15000);
  assert(v.frames[3].signal.aborted);
  v.frames[3].reject(new Error("timeout"));
  await flush();
  await v.fire(500);
  await v.frame(410);
  await v.fire(1000);
  await v.snapshot(2);
  assert.equal(v.frames.length, 5);
  assert.deepEqual(v.controls, [1, 2]);
  assert(v.ui.video.hidden && v.ui.retry.hidden);
});

test("loss of connection pauses video and a new session cannot revive an old request", async () => {
  const v = viewer();
  await v.snapshot();
  await v.fire(1000);
  v.snapshots.at(-1).reject(new Error("offline"));
  await flush();
  assert(v.frames[0].signal.aborted);
  await v.fire(1000);
  await v.snapshot(2);
  assert.equal(v.frames.length, 2);
  await v.frame(200, 12, v.frames[0]);
  assert.equal(v.decodes.length, 0);
  await v.frame(200, 26);
  await v.fire(1000);
  await v.snapshot(3, { session: "b".repeat(32) });
  v.decodes[0]();
  await flush();
  assert.deepEqual(v.drawn, []);
  assert.deepEqual(v.closed, [26]);
  assert.deepEqual(v.controls, [1, 2, null]);
  assert.equal(v.timers.size, 0);
});

test("a frame conflict invalidates even a late snapshot with the old session", async () => {
  const v = viewer();
  await v.snapshot();
  await v.fire(1000);
  await v.frame(409);
  assert(v.snapshots[1].signal.aborted);
  await v.snapshot(2);
  assert.deepEqual(v.controls, [1, null]);
  assert.equal(v.ui.samples.children.length, 0);
  assert.match(v.ui.state.textContent, /Session replaced/);
  assert.equal(v.timers.size, 0);
});

test("a timed out decode closes its bitmap and retries from the last displayed frame", async () => {
  const v = viewer();
  await v.snapshot();
  await v.frame(200, 5);
  await v.fire(15000);
  v.decodes[0]();
  await flush();
  assert.deepEqual(v.drawn, []);
  assert.deepEqual(v.closed, [5]);
  await v.fire(500);
  assert.match(v.frames[1].url, /after=-1$/);
});

test("a snapshot can retire a preview without retiring samples", async () => {
  const v = viewer();
  await v.snapshot(1, { preview: undefined });
  assert.equal(v.frames.length, 0);
  await v.fire(1000);
  await v.snapshot(2);
  await v.fire(1000);
  await v.snapshot(3, { preview: "ended" });
  assert(v.frames[0].signal.aborted);
  await v.frame(200, 0);
  await v.fire(1000);
  await v.snapshot(4);
  assert.equal(v.frames.length, 1);
  assert.equal(v.decodes.length, 0);
  assert.deepEqual(v.controls, [1, 2, 3, 4]);
});

// Seed the adaptive decision with separate header and body times, then request picture 2.
async function measuredViewer(wait = 100, duration = 5) {
  const v = viewer();
  const body = Promise.withResolvers();
  await v.snapshot();
  v.advance(wait);
  await v.frame(200, 1, undefined, body.promise);
  v.advance(duration);
  body.resolve({ seq: 1 });
  await flush();
  v.decodes[0]();
  await flush();
  await v.fire("paint");
  await v.fire(0);
  return v;
}

test("a fast transfer overlaps one header wait, not an unbounded queue of decodes", async () => {
  const v = await measuredViewer();
  assert.match(v.frames[1].url, /after=1&soon=1$/);
  v.advance(100);
  await v.frame(200, 2);
  assert.match(v.frames[2].url, /after=2&soon=1$/);
  v.advance(100);
  await v.frame(200, 3);
  await v.fire(1000);
  await v.snapshot(2);
  assert.deepEqual(v.controls, [1, 2]);
  assert.equal(v.decodes.length, 3);
  assert.equal(v.frames.length, 3);
  assert(![...v.timers.values()].includes("paint"));

  // Picture 3 wins. Reuse its slot while 2 still decodes, then discard the older result.
  v.decodes[2]();
  await flush();
  await v.fire("paint");
  await v.fire(0);
  assert.match(v.frames[3].url, /after=3&soon=1$/);
  v.decodes[1]();
  await flush();
  assert.deepEqual(v.drawn, [1, 3]);
  assert.deepEqual(v.closed, [1, 3, 2]);
  assert.equal(v.frames.length, 4);
  assert(![...v.timers.values()].includes("paint"));
});

test("overlap starts at headers, and a late body cannot regress the cursor or the measurement", async () => {
  const v = await measuredViewer();
  const body = Promise.withResolvers();
  v.advance(100);
  await v.frame(200, 2, undefined, body.promise);
  assert.equal(v.frames.length, 3);
  assert.equal(v.decodes.length, 1);
  v.advance(100);
  await v.frame(200, 5);
  v.decodes[1]();
  await flush();
  body.resolve({ seq: 2 });
  await flush();
  assert.deepEqual(v.drawn, [1, 5]);
  assert.equal(v.decodes.length, 2);
  await v.fire("paint");
  await v.fire(0);
  assert.equal(v.frames.length, 4);
  assert.match(v.frames[3].url, /after=5&soon=1$/);
});

test("a slow transfer remains sequential and an idle stream reports its age", async () => {
  const v = await measuredViewer(8, 200);
  assert.match(v.frames[1].url, /after=1$/);
  v.advance(4200);
  await v.frame(204);
  assert.equal(v.ui.notice.textContent, "No new image");
  assert.match(v.ui["video-age"].textContent, /4 s/);
  await v.fire(80);
  const body = Promise.withResolvers();
  v.advance(8);
  await v.frame(200, 4, undefined, body.promise);
  assert.equal(v.frames.length, 3);
  v.advance(200);
  body.resolve({ seq: 4 });
  await flush();
  assert.equal(v.frames.length, 3);
  v.decodes[1]();
  await flush();
  assert.equal(v.ui.notice.textContent, "");
  assert.equal(v.ui["video-age"].textContent, "");
  assert.equal(v.frames.length, 3);
  await v.fire("paint");
  await v.fire(0);
  assert.match(v.frames[3].url, /after=4$/);
});

test("a failed second request retires its sibling and retries only the last displayed sequence", async () => {
  const v = await measuredViewer();
  v.advance(100);
  await v.frame(200, 2);
  await v.frame(503);
  assert(v.frames[1].signal.aborted);
  assert(!v.ui.retry.hidden);
  assert.equal([...v.timers.values()].filter(ms => ms === 500).length, 1);
  await v.fire(500);
  assert.match(v.frames[3].url, /after=1$/);
  v.decodes[1]();
  await flush();
  assert.deepEqual(v.drawn, [1]);
  assert.deepEqual(v.closed, [1, 2]);
  assert(v.ui.retry.hidden);
  assert(![...v.timers.values()].includes("paint"));
  await v.frame(503);
  v.ui.retry.onclick();
  assert.equal(v.frames.length, 5);
  assert.match(v.frames[4].url, /after=1$/);
  assert.equal([...v.timers.values()].filter(ms => ms === 1000).length, 1); // Snapshot only.
});

test("two timed-out decodes keep their slots through retry and wake a single successor", async () => {
  const v = await measuredViewer();
  await v.frame(200, 2);
  await v.frame(200, 3);
  await v.fire(15000);
  assert(v.frames[1].signal.aborted && v.frames[2].signal.aborted);
  assert.equal([...v.timers.values()].filter(ms => ms === 500).length, 1);
  await v.fire(500);
  assert.equal(v.frames.length, 3);
  v.decodes[2]();
  await flush();
  assert.equal(v.frames.length, 4);
  assert.match(v.frames[3].url, /after=1$/);
  v.decodes[1]();
  await flush();
  assert.equal(v.frames.length, 4);
  assert.deepEqual(v.drawn, [1]);
  assert.deepEqual(v.closed, [1, 3, 2]);
});

test("backgrounding cancels both requests and a retired conflict cannot affect the resumed viewer", async () => {
  const v = await measuredViewer();
  const body = Promise.withResolvers();
  await v.frame(200, 2, undefined, body.promise);
  v.hide(true);
  assert(v.frames[1].signal.aborted && v.frames[2].signal.aborted);
  assert.equal(v.timers.size, 0);
  v.hide(false);
  await v.snapshot(2);
  body.resolve({ seq: 2 });
  await v.frame(409, undefined, v.frames[2]);
  assert.equal(v.frames.length, 4);
  assert.match(v.frames[3].url, /after=1$/);
  assert.equal(v.ui.state.textContent, "Connected");
  assert.equal(v.decodes.length, 1);
});

test("a newer picture cancels the superseded transfer without an error or retry", async () => {
  const v = await measuredViewer();
  const slow = Promise.withResolvers();
  v.advance(100);
  await v.frame(200, 2, undefined, slow.promise);
  v.advance(100);
  await v.frame(200, 3);
  v.decodes[1]();
  await flush();
  assert(v.frames[1].signal.aborted);
  slow.reject(new Error("aborted"));
  await flush();
  assert(v.ui.retry.hidden && !v.ui.video.hidden);
  assert(![...v.timers.values()].includes(500));
  await v.fire("paint");
  await v.fire(0);
  assert.match(v.frames[3].url, /after=3&soon=1$/);
});
