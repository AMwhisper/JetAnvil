// Generated from python/visualization/jetanvil_viz by npm run generate.
#pragma once

#include <string_view>

namespace jetanvil::viz::detail {
struct Asset { std::string_view path, mime, body; };
inline constexpr Asset assets[] = {
    {"/", "text/html", R"JA_ASSET(<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>JetAnvil · Live values</title>
<link rel="stylesheet" href="/view.css">
<main>
  <header><h1>Live values</h1><span id="state" role="status">Connecting…</span></header>
  <section id="preview" hidden>
    <canvas id="video" role="img" aria-label="Live video preview" hidden></canvas>
    <p id="video-status"><span id="notice" role="status">Waiting for video…</span><span id="video-age" aria-hidden="true"></span></p>
    <button id="retry" hidden>Retry preview</button>
  </section>
  <p id="empty">Waiting for the first sample…</p>
  <div id="samples"></div>
  <section id="parameters" hidden>
    <h2>Display settings</h2>
    <div id="unlock"><label>Write key <input id="write-key" type="password" maxlength="64" autocomplete="off" spellcheck="false"></label><button id="claim">Unlock</button></div>
    <button id="release" hidden>Release control</button>
    <p id="message" role="status">Read only. In JetAnvil, click this page under Sessions to change values, or enter a write key.</p>
    <div id="fields"></div>
    <p id="result"><span id="outcome" role="status"></span> <span id="elapsed" aria-hidden="true"></span></p>
  </section>
  <footer>JetAnvil · Read-only session</footer>
</main>
<script src="/parameters.js"></script>
<script src="/view.js"></script>
</html>
)JA_ASSET"},
    {"/view.js", "text/javascript", R"JA_ASSET("use strict";

const state = document.getElementById("state");
const list = document.getElementById("samples");
const rows = new Map();
const video = document.getElementById("video");
const retry = document.getElementById("retry");
const notice = document.getElementById("notice");
let session;
let ended = false;
let viewer;
// Bitmap decoding cannot be aborted. Its slot survives even a retry or page suspension.
const jobs = new Set();
let lastFrame = -1;
let drawnAt = 0;
let away = false;

// Updating a live region can be announced even when its text has not changed.
function show(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function previewStatus(text, seconds) {
  show(notice, text);
  show(document.getElementById("video-age"), seconds === undefined ? "" : " · " + seconds + " s");
}

function pausePreview() {
  const run = viewer;
  viewer = undefined;
  if (run) {
    for (const job of jobs) {
      if (job.run !== run) continue;
      job.request.abort();
      if (!job.decoding) jobs.delete(job);
    }
    clearTimeout(run.timer);
    cancelAnimationFrame(run.paint);
  }
  retry.hidden = true;
  video.hidden = true;
  // Release the canvas backing store as well as the decoded bitmap when leaving a session.
  if (video.dataset.seq !== undefined) {
    video.width = video.height = 1;
    delete video.dataset.seq;
  }
}

function endPreview() {
  ended = true;
  pausePreview();
  previewStatus("Preview connection lost. Check image_error and restart the session.");
}

function newViewer(delay) {
  return { delay, newest: lastFrame, sampled: lastFrame, body: Infinity, wait: 0 };
}

function connectPreview() {
  if (viewer || ended || away || document.hidden || !session) return;
  previewStatus("Waiting for video…");
  viewer = newViewer(500);
  pullFrame(viewer);
}

function later(run, delay) {
  run.timer = setTimeout(() => {
    if (run !== viewer) return;
    run.timer = undefined;
    retry.hidden = true;
    pullFrame(run);
  }, delay);
}

function failed(run) {
  if (run !== viewer) return;
  // Invalidate both jobs before their aborts or late decodes can schedule another retry.
  pausePreview();
  retry.hidden = false;
  previewStatus("Preview unavailable. Retrying…");
  viewer = newViewer(Math.min(run.delay * 2, 5000));
  later(viewer, run.delay);
}

async function pullFrame(run) {
  if (run !== viewer || document.hidden || away || run.asking ||
      run.timer !== undefined || run.paint !== undefined) return;
  const early = run.body < run.wait;
  const active = [...jobs].some(job => job.run === run);
  if (jobs.size >= 2) {
    // If both slots are held by obsolete decodes, no current job can wake us.
    run.waiting = !active;
    return;
  }
  if (!early && active) return;
  run.waiting = false;
  const request = new AbortController();
  const job = { run, request };
  jobs.add(job);
  run.asking = true;
  const timeout = setTimeout(() => failed(run), 15000);
  request.signal.onabort = () => clearTimeout(timeout);
  try {
    const asked = performance.now();
    const url = "/frame.jpg?session=" + session + "&after=" + run.newest + (early ? "&soon=1" : "");
    const response = await fetch(url, { cache: "no-store", signal: request.signal });
    if (run !== viewer) return;
    run.asking = false;
    const answered = performance.now();
    if (response.status === 409) return replaced();
    if (response.status === 410) return endPreview();
    if (response.status === 204) {
      const still = Math.floor((answered - drawnAt) / 1000);
      if (video.hidden) previewStatus("Waiting for video…");
      else if (still > 3) previewStatus("No new image", still);
      else previewStatus("");
      run.delay = 500;
      later(run, 80);
      return;
    }
    const seq = response.headers.get("X-Seq");
    if (response.status !== 200 || !/^image\/jpeg(?:;|$)/i.test(response.headers.get("Content-Type")) ||
        !/^(0|[1-9]\d*)$/.test(seq) || !Number.isSafeInteger(Number(seq)) || Number(seq) <= run.newest)
      throw new Error("Invalid preview response");
    job.seq = Number(seq);
    run.newest = job.seq;
    // Overlap a single header wait with a fast transfer. A slow link stays sequential.
    if (early && jobs.size < 2) pullFrame(run);
    const jpeg = await response.blob();
    if (run !== viewer || job.seq <= lastFrame) return;
    if (job.seq > run.sampled) {
      run.sampled = job.seq;
      run.wait = answered - asked;
      run.body = performance.now() - answered;
    }
    job.decoding = true;
    const image = await createImageBitmap(jpeg);
    try {
      if (run !== viewer || document.hidden || away || job.seq <= lastFrame) return;
      if (video.width !== image.width) video.width = image.width;
      if (video.height !== image.height) video.height = image.height;
      video.getContext("2d").drawImage(image, 0, 0);
      video.hidden = false;
      video.dataset.seq = seq;
      lastFrame = job.seq;
      // A superseded body's error or decode timeout must not retire the newer picture.
      for (const older of jobs) {
        if (older.run === run && older.seq < lastFrame) older.request.abort();
      }
      drawnAt = performance.now();
      previewStatus("");
      run.delay = 500;
    } finally {
      image.close();
    }
  } catch {
    if (!request.signal.aborted) failed(run);
  } finally {
    clearTimeout(timeout);
    jobs.delete(job);
    if (viewer?.waiting) pullFrame(viewer);
    if (run === viewer && !run.asking && run.timer === undefined && run.paint === undefined) {
      run.paint = requestAnimationFrame(() => {
        if (run !== viewer) return;
        run.paint = undefined;
        later(run, 0);
      });
    }
  }
}

retry.onclick = () => {
  if (retry.hidden) return;
  pausePreview();
  connectPreview();
};

const selected = new Set();
let chartKey, preferred;

function identify(data) {
  const heading = [data.title, "Device port " + data.port].filter(Boolean).join(" · ");
  document.title = heading;
  document.querySelector("h1").textContent = heading;
  chartKey = "jetanvil.viz.charts.v1." + heading;
  try {
    const ids = JSON.parse(sessionStorage.getItem(chartKey));
    if (Array.isArray(ids) && ids.length <= 4 &&
        ids.every(id => typeof id === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(id))) {
      preferred = new Set(ids);
    }
  } catch { /* Default charts work without storage. */ }
}

function fractional(value) {
  return value !== null && !Number.isInteger(value);
}

function compact(value, mixed) {
  const size = Math.abs(value);
  // Preserve counts. A fractional stream keeps the same precision as it crosses an integer.
  if (Number.isInteger(value) && (!mixed || size >= 1000)) return String(value);
  if (size && size < 1e-4) return value.toExponential(3);
  return size >= 1000 ? value.toFixed(0) : value.toPrecision(4);
}

// A curve always fills its height, so its two ends must not read the same while they differ.
function bounds(low, high, mixed) {
  const ends = [low, high];
  let texts = ends.map(value => compact(value, mixed));
  let digits = Math.max(4, Math.ceil(Math.log10(Math.max(1, Math.abs(low), Math.abs(high)))));
  // Compare numbers across the boundary between decimal and scientific notation.
  while (low < high && Number(texts[0]) >= Number(texts[1]) && digits < 17) {
    digits++;
    texts = ends.map(value => String(Number(value.toPrecision(digits))));
  }
  return "Min " + texts[0] + " · Max " + texts[1];
}

let snapshot;
let timer;
let pending = false;

function drawHistory(row, points) {
  const values = points.map(p => p[1]).filter(v => v !== null);
  const ratio = Math.min(window.devicePixelRatio || 1, 3);
  row.canvas.width = Math.max(32, Math.round(row.canvas.clientWidth * ratio));
  row.canvas.height = Math.max(32, Math.round(row.canvas.clientHeight * ratio));
  const ctx = row.canvas.getContext("2d");
  const { width, height } = row.canvas;
  ctx.clearRect(0, 0, width, height);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const gaps = points.filter(p => p[2]).length;
  const summary = values.length
    ? bounds(low, high, row.mixed) + " · " + values.length + " pts" : "No measurements in the last minute";
  show(row.summary, summary + (gaps ? " · Gaps " + gaps : ""));
  row.summary.title = values.length ? "Min " + low + " · Max " + high : "";
  if (!values.length) return;
  // Scale first. The difference between two finite values can overflow.
  const scale = Math.max(Math.abs(low), Math.abs(high)) || 1;
  const span = high / scale - low / scale;
  ctx.lineWidth = 3;
  ctx.strokeStyle = getComputedStyle(row.canvas).color;
  let previous;
  for (const [age, value, gap] of points) {
    const x = 6 + (1 - age / 60000) * (width - 12);
    if (gap) {
      ctx.fillStyle = "#dd8a23";
      ctx.fillRect(x - 2, height - 10, 4, 10);
      previous = undefined;
    }
    if (value === null) continue;
    const fraction = span ? (high / scale - value / scale) / span : .5;
    const y = 8 + fraction * (height - 24);
    ctx.beginPath();
    if (previous && previous.age - age <= 3000) {
      ctx.moveTo(previous.x, previous.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, 2 * Math.PI);
    ctx.fill();
    previous = { age, x, y };
  }
}

function addRow(sample) {
  const label = document.createElement("div");
  label.className = "label";
  label.textContent = sample.label;
  // The ID made from a longer name says nothing to a person.
  if (!/^s-[0-9a-f]{24}$/.test(sample.stream)) label.title = sample.stream;
  label.id = "value-" + sample.stream;
  const row = document.createElement("div");
  row.className = "value";
  row.setAttribute("role", "group");
  row.setAttribute("aria-labelledby", label.id);
  const value = document.createElement("span");
  const age = document.createElement("small");
  const toggle = document.createElement("button");
  toggle.textContent = "History";
  toggle.setAttribute("aria-label", "History for " + sample.label);
  toggle.setAttribute("aria-expanded", "false");
  const panel = document.createElement("div");
  panel.className = "chart";
  panel.hidden = true;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", sample.label + " · Last minute");
  const summary = document.createElement("p");
  const note = document.createElement("small");
  note.textContent = "60 s · 200 ms buckets · Orange gaps";
  panel.append(canvas, summary, note);
  function expand(open) {
    if (open) selected.add(sample.stream);
    else selected.delete(sample.stream);
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    for (const [id, item] of rows) {
      item.toggle.disabled = selected.size >= 4 && !selected.has(id);
      item.toggle.title = item.toggle.disabled ? "Close another chart first" : "";
    }
    if (open) {
      summary.textContent = "Loading…";
      summary.title = "";
      canvas.width = 1;
    }
  }
  toggle.onclick = () => {
    const open = panel.hidden;
    if (open && selected.size >= 4) return;
    expand(open);
    preferred = new Set(selected);
    try {
      sessionStorage.setItem(chartKey, JSON.stringify([...preferred]));
    } catch { /* Keep this choice in memory. */ }
    if (open) refresh();
  };
  row.append(value, toggle, age);
  list.append(label, row, panel);
  const result = { value, age, toggle, canvas, summary, mixed: false };
  rows.set(sample.stream, result);
  // History requests must only contain IDs already seen in this session.
  const open = preferred ? preferred.has(sample.stream) : rows.size <= 2;
  expand(open);
  // Only now can its history be asked for. Do not leave the chart empty until the next second.
  pending ||= open;
  return result;
}

function replaced() {
  replacedSession = true;
  settings.clear();
  ended = true;
  pausePage();
  document.getElementById("preview").hidden = true;
  document.getElementById("empty").hidden = true;
  rows.clear();
  selected.clear();
  list.replaceChildren();
  show(state, "Session replaced. Reload to connect.");
}

let replacedSession = false;
async function refresh() {
  // A short-lived invitation may arrive in a background tab. Fetch the
  // session for redemption, then suspend updates until the tab is visible.
  if (replacedSession || away || (document.hidden && !settings.invited())) return;
  if (snapshot) {
    pending = true;
    return;
  }
  pending = false;
  const request = new AbortController();
  snapshot = request;
  const timeout = setTimeout(() => request.abort(), 5000);
  request.signal.onabort = () => clearTimeout(timeout);
  clearTimeout(timer);
  try {
    const query = selected.size ? "?session=" + session + "&history=" + [...selected].join(",") : "";
    const response = await fetch("/api/snapshot" + query, { cache: "no-store", signal: request.signal });
    if (snapshot !== request) return;
    if (response.status === 409) return replaced();
    if (!response.ok) throw new Error("Unavailable");
    const data = await response.json();
    if (snapshot !== request) return;
    if (session && session !== data.session) return replaced();
    if (!session) identify(data);
    session = data.session;
    if (data.preview && !ended) {
      document.getElementById("preview").hidden = false;
      if (data.preview === "ended") endPreview();
      else connectPreview();
    }
    for (const sample of data.samples) {
      const row = rows.get(sample.stream) || addRow(sample);
      // An ID such as "constructor" can exist on Object.prototype before history arrives.
      const points = selected.has(sample.stream) && Object.hasOwn(data.history, sample.stream)
        ? data.history[sample.stream] : undefined;
      row.mixed ||= fractional(sample.value) || points?.some(p => fractional(p[1])) || false;
      const unit = sample.unit ? " " + sample.unit : "";
      show(row.value, sample.value === null ? "—" : compact(sample.value, row.mixed) + unit);
      row.value.title = sample.value === null ? "" : sample.value + unit;
      show(row.age, sample.age_ms > 3000 ? "No update for " + Math.floor(sample.age_ms / 1000) + " s" : "");
      if (points) drawHistory(row, points);
    }
    const empty = document.getElementById("empty");
    if (empty.hidden !== (rows.size > 0)) empty.hidden = rows.size > 0;
    if (data.parameters) settings.update(data.session, data.parameters);
    if (document.hidden) settings.disconnect();
    show(state, "Connected");
  } catch {
    if (snapshot !== request) return;
    pausePreview();
    settings.disconnect();
    show(state, "Disconnected · Last known values");
  } finally {
    clearTimeout(timeout);
    if (snapshot === request) {
      snapshot = undefined;
      timer = setTimeout(refresh, pending ? 0 : 1000);
    }
  }
}

function pausePage() {
  clearTimeout(timer);
  snapshot?.abort();
  snapshot = undefined;
  pausePreview();
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    pausePage();
    settings.disconnect();
    // Hiding can cancel the first snapshot before the invitation is exchanged.
    if (settings.invited()) refresh();
  } else refresh();
});
window.addEventListener("pagehide", () => {
  away = true;
  pausePage();
});
window.addEventListener("pageshow", () => {
  if (!away) return;
  away = false;
  refresh();
});
refresh();
)JA_ASSET"},
    {"/parameters.js", "text/javascript", R"JA_ASSET("use strict";

const settings = (() => {
  const section = document.getElementById("parameters");
  const key = document.getElementById("write-key");
  const claim = document.getElementById("claim");
  const release = document.getElementById("release");
  const message = document.getElementById("message");
  const outcome = document.getElementById("outcome");
  const elapsed = document.getElementById("elapsed");
  const fields = new Map();
  const local = location.hostname === "127.0.0.1";
  const storageKey = "jetanvil.viz.control.v1";
  const validToken = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  let id, token, request;
  let grant = 0, latest = 0;
  const takeover = "Another page has control now.";
  let blocked = false;
  let verified = false;
  let offline = true;
  let offer = readTicket();

  // An edit can outlive both its HTTP connection and the browser's write grant.
  // Keep its identity separate from credentials. Never cache the submitted value.
  const receiptKey = "jetanvil.viz.edit.v1";
  let edit, pending;
  let completed = 0;
  // The result line describes a change of another page and goes away with it.
  let foreign = false;
  const outcomes = {
    applied: "Applied by the application.",
    rejected: "The application rejected the change. Nothing changed.",
    expired: "Expired before processing. Nothing changed.",
    failed: "The handler failed. Check the terminal and set the value again.",
  };
  const refusals = {
    busy: "Another change is pending.",
    stale: "The value changed. Check the latest value.",
    invalid: "Invalid value. Check the limits.",
  };

  function remember(next) {
    edit = next;
    try {
      if (edit) sessionStorage.setItem(receiptKey, JSON.stringify(edit));
      else sessionStorage.removeItem(receiptKey);
    } catch { /* The active page can still match receipts without storage. */ }
  }

  function resumeEdit() {
    try {
      const value = JSON.parse(sessionStorage.getItem(receiptKey));
      if (value?.session === id && typeof value.name === "string" &&
          /^[a-f0-9]{32}$/.test(value.operation) && Number.isSafeInteger(value.revision)) edit = value;
      else if (value) remember();
    } catch { /* No persisted edit. */ }
  }

  function report(text, seconds) {
    // Screen readers announce every change of this text. The running seconds are only for the eye.
    if (outcome.textContent !== text) outcome.textContent = text;
    elapsed.textContent = seconds === undefined ? "" : seconds + " s";
  }

  function reconcile(snapshot) {
    // A snapshot already in flight may arrive after its POST or a newer snapshot.
    for (const item of snapshot.items) {
      if (item.last) completed = Math.max(completed, item.last.seq);
    }
    if (pending && pending.seq <= completed) pending = undefined;
    if (snapshot.pending?.seq > completed && (!pending || snapshot.pending.seq >= pending.seq))
      pending = snapshot.pending;
    if (edit) {
      const item = snapshot.items.find(item => item.name === edit.name);
      if (item?.revision > edit.revision) {
        const same = item.last?.operation === edit.operation && item.revision === edit.revision + 1;
        report(edit.name + " · " + (same ? outcomes[item.last.status] : "A newer result is available. Check the current value."));
        remember();
      } else if (!pending && request?.action !== "change") {
        report(edit.name + " · No confirmation received. Check the current value before setting it again.");
      }
    }
    if (pending) {
      const seconds = pending.seconds || 0;
      report(pending.name + " · Waiting for the application" + (seconds >= 30 ? ". Check that it calls poll()." : "…"), seconds);
    } else if (!edit && foreign) report("");
    foreign = !!pending && !edit;
  }

  function readTicket() {
    const hash = location.hash;
    if (!hash.startsWith("#ja-v1-")) return;
    const clean = location.pathname + location.search;
    try {
      history.replaceState(null, "", clean);
    } catch {
      location.replace(clean);
      return {};
    }
    const parts = /^#ja-v1-([a-f0-9]{32})-([a-f0-9]{64})$/.exec(hash);
    return local && parts ? { session: parts[1], ticket: parts[2], expires: Date.now() + 30000 } : {};
  }

  function announce(text) {
    if (message.textContent !== text) message.textContent = text;
  }

  function render() {
    const disabled = offline || blocked || !!request;
    document.getElementById("unlock").hidden = !local || !!token || blocked;
    key.disabled = claim.disabled = disabled;
    release.hidden = !token;
    release.disabled = disabled;
    for (const field of fields.values()) {
      field.input.disabled = offline || blocked || !verified || !!pending || request?.action === "change";
      field.apply.disabled = field.input.disabled || disabled || !!field.input.indeterminate;
      if (field.slider) field.slider.disabled = field.input.disabled;
    }
    if (blocked) announce("Outcome unknown. Check the application and restart the session. Do not retry.");
    else if (!local) announce("Read only. To edit, use the forwarded 127.0.0.1 address in your browser.");
    else if (offline && token) announce("Read only. Waiting to reconnect…");
    const footer = document.querySelector("footer");
    const status = verified && !offline && !blocked ? "JetAnvil · Control granted" : "JetAnvil · Read-only session";
    if (footer.textContent !== status) footer.textContent = status;
  }

  function forget() {
    try { sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
  }

  function lock(text) {
    request = token = undefined;
    grant = 0;
    verified = false;
    forget();
    key.value = "";
    if (!blocked) announce(text);
    render();
  }

  function restore() {
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(storageKey)); } catch { return forget(); }
    if (!saved) return;
    if (saved.session !== id || !validToken(saved.token)) return forget();
    token = saved.token;
    post("verify", { token });
  }

  function granted(result) {
    if (!Number.isSafeInteger(result.grant) || result.grant < 1) throw new Error();
    if (result.grant < latest) return lock(takeover);
    grant = latest = result.grant;
    verified = !offline;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ session: id, token }));
    } catch { /* Private browsing can still use control in memory. */ }
    if (verified) announce("Control granted. Apply one change at a time.");
  }

  async function post(action, body) {
    if (!local || request || blocked || offline || !id) return;
    if (action === "change" && (!verified || !token)) return;
    const call = { action };
    if (action === "change") {
      if (pending) return;
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      body.operation = Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
      remember({ session: id, operation: body.operation, name: body.name, revision: body.revision });
      report(body.name + " · Waiting for confirmation…");
    } else announce("Waiting for confirmation…");
    request = call;
    render();
    try {
      const response = await fetch("/api/" + action, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session: id, ...body }), credentials: "omit",
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (request !== call) return;
      if (action === "change") {
        // A snapshot may already have confirmed this edit while POST was in flight.
        if (edit?.operation !== body.operation) return;
        if (result.status === "waiting" || Object.hasOwn(outcomes, result.status)) {
          if (result.operation !== edit.operation || result.name !== edit.name ||
              !Number.isSafeInteger(result.seq) || result.seq <= completed) throw new Error();
          pending = result;
          refresh();
          return;
        }
        remember();
        report("");
        if (Object.hasOwn(refusals, result.status)) {
          report(body.name + " · " + refusals[result.status]);
          foreign = result.status === "busy";
          refresh();
          return;
        }
      }
      switch (result.status) {
        case "claimed":
          if ((action !== "claim" && action !== "redeem") || !validToken(result.token)) throw new Error();
          token = result.token;
          granted(result);
          break;
        case "verified":
          if (action !== "verify") throw new Error();
          granted(result);
          break;
        case "released": lock("Control released."); break;
        case "denied":
          lock(action === "verify" ? takeover : "Control denied. Reopen from Sessions or unlock again.");
          break;
        case "wrong_session": replaced(); return;
        case "unknown": blocked = true; lock(""); break;
        case "slow_down": announce("Wait a moment before unlocking again."); break;
        default: throw new Error();
      }
    } catch {
      if (request !== call) return;
      if (action === "verify") {
        verified = false;
        announce("Read only. Waiting to reconnect…");
      } else if (action === "change") {
        if (edit?.operation === body.operation) {
          report(body.name + " · No confirmation received. Checking the application…");
          refresh();
        }
      } else lock("No confirmation. Reopen from Sessions or unlock again.");
    } finally {
      if (request === call) {
        request = undefined;
        if (token && grant && latest > grant) lock(takeover);
        else render();
      }
    }
  }

  claim.onclick = () => {
    const secret = key.value;
    key.value = "";
    post("claim", { key: secret });
  };
  release.onclick = () => {
    if (!token || request) return;
    const current = token;
    // Forget immediately, even if the release acknowledgement never arrives.
    lock("Control released.");
    post("release", { token: current });
  };

  function disconnect() {
    offline = true;
    verified = false;
    const waiting = edit || pending;
    if (waiting) report(waiting.name + " · Disconnected before the result arrived.");
    key.value = "";
    render();
  }

  window.addEventListener("pagehide", disconnect);
  window.addEventListener("hashchange", () => {
    const next = readTicket();
    if (next) {
      offer = next;
      refresh();
    }
  });

  function sliderFor(item, input) {
    const { minimum: low, maximum: high } = item;
    const integer = item.kind === "int";
    const width = high - low;
    if (item.kind === "bool" || width <= 0 || Math.max(Math.abs(low), Math.abs(high)) > 1e9 ||
        (!integer && width < 1e-8 * Math.max(1, Math.abs(low), Math.abs(high)))) return;
    const steps = integer && width <= 10000 ? width : 1000;
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(steps);
    slider.step = "1";
    slider.setAttribute("aria-label", "Adjust " + item.name);
    slider.oninput = () => {
      const tick = slider.valueAsNumber;
      const position = low + width * tick / steps;
      const value = integer ? Math.round(position) : Number(position.toPrecision(12));
      input.value = tick === 0 ? low : tick === steps ? high : Math.min(high, Math.max(low, value));
      input.oninput();
    };
    // A slider approximates a typed draft. Only the number input supplies the requested value.
    input.oninput = () => {
      // An unknown value leaves the field empty, which a disabled field reports as valid.
      const valid = input.value !== "" && input.validity.valid;
      input.setAttribute("aria-invalid", String(!valid));
      if (!valid) {
        slider.setAttribute("aria-valuetext", "Invalid draft. Enter a value within the limits.");
        return;
      }
      slider.value = Math.round((input.valueAsNumber - low) / width * steps);
      slider.setAttribute("aria-valuetext", input.value);
    };
    return slider;
  }

  function add(item) {
    const row = document.createElement("div");
    const label = document.createElement("label");
    const input = document.createElement("input");
    const apply = document.createElement("button");
    input.id = "edit-" + item.name;
    label.htmlFor = input.id;
    input.type = item.kind === "bool" ? "checkbox" : "number";
    if (input.type === "number") {
      input.min = item.minimum;
      input.max = item.maximum;
      input.step = item.kind === "int" ? "1" : "any";
      input.required = true;
    }
    if (input.type === "checkbox") input.onchange = () => render();
    apply.textContent = "Apply";
    apply.setAttribute("aria-label", "Apply " + item.name);
    const slider = sliderFor(item, input);
    const field = { input, label, apply, slider };
    apply.onclick = () => {
      if (apply.disabled || !input.reportValidity()) return;
      const value = item.kind === "bool" ? input.checked : input.valueAsNumber;
      post("change", { token, name: item.name, value, revision: field.revision });
    };
    row.append(label);
    if (slider) row.append(slider);
    row.append(input, apply);
    document.getElementById("fields").append(row);
    fields.set(item.name, field);
    return field;
  }

  return {
    update(sessionId, snapshot) {
      if (id && id !== sessionId) return replaced();
      const first = !id;
      id = sessionId;
      offline = false;
      section.hidden = false;
      if (first) resumeEdit();
      if (snapshot.unknown && !blocked) {
        blocked = true;
        report("");
        lock("");
      } else if (!blocked) reconcile(snapshot);
      for (const item of snapshot.items) {
        const field = fields.get(item.name) || add(item);
        if (field.revision >= item.revision) continue;
        // A refusal consumes one revision but leaves the user's draft intact.
        const keep = field.revision + 1 === item.revision &&
          (item.last?.status === "rejected" || item.last?.status === "expired");
        field.revision = item.revision;
        const bounds = item.kind === "bool" ? "" : " [" + item.minimum + ", " + item.maximum + "]";
        field.label.textContent = item.name + bounds +
          (item.value === null ? " · Value unknown. Set it again." : " · Confirmed " + item.value);
        if (keep) continue;
        if (item.kind === "bool") {
          field.input.indeterminate = item.value === null;
          field.input.checked = item.value === true;
        } else {
          field.input.value = item.value ?? "";
          field.input.oninput?.();
        }
      }
      // Claims and snapshots travel independently. Only a newer generation
      // revokes control. An older snapshot may arrive just after a grant.
      if (Number.isSafeInteger(snapshot.grant)) latest = Math.max(latest, snapshot.grant);
      if (token && grant && latest > grant) {
        verified = false;
        // Disable edits and explain the takeover now, even if an earlier
        // change still needs its receipt. Do not discard or resend that POST.
        if (request) announce(takeover);
        else lock(takeover);
      }
      if (local && !blocked && !request) {
        if (offer) {
          const next = offer;
          offer = undefined;
          lock("Invalid or expired invitation. Open from JetAnvil again.");
          if (next.session === id && next.expires > Date.now()) post("redeem", { ticket: next.ticket });
        } else if (first) restore();
        else if (token && !verified) post("verify", { token });
      }
      render();
    },
    disconnect,
    invited: () => !blocked && offer?.expires > Date.now(),
    clear() {
      completed = latest = 0;
      pending = offer = id = undefined;
      remember();
      report("");
      section.hidden = true;
      fields.clear();
      document.getElementById("fields").replaceChildren();
      lock("");
    }
  };
})();
)JA_ASSET"},
    {"/view.css", "text/css", R"JA_ASSET(:root {
  color-scheme: light dark;
  font: 15px/1.5 system-ui, sans-serif;
  --line: color-mix(in srgb, CanvasText 16%, transparent);
}
main { max-width: 46rem; margin: 0 auto; padding: 1rem; }
header { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: .5rem; }
h1 { font-size: 1.15rem; overflow-wrap: anywhere; text-wrap: balance; }
#samples { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); }
.label, .value { border-top: 1px solid var(--line); margin: 0; padding: .55rem 0; overflow-wrap: anywhere; }
.value { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
footer, #state { font-size: .85rem; opacity: .82; }
#video:not([hidden]) { display: block; max-width: 100%; max-height: 65vh; margin: 0 auto; }
#video-status:has(#notice:empty) { display: none; }
button { font: inherit; font-size: .85rem; padding: .2rem .65rem; margin-left: .7rem; }
.value small { display: block; font-weight: normal; opacity: .8; }
.chart { grid-column: 1 / -1; padding-bottom: .65rem; }
.chart p { margin: .125rem 0; font-size: .9rem; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.chart small { opacity: .8; }
.chart canvas { display: block; width: 100%; height: 6rem; color: light-dark(#086c72, #69e3cd); background: color-mix(in srgb, CanvasText 5%, transparent); }
h2 { font-size: 1rem; }
#parameters { margin: 1rem 0; border-top: 1px solid var(--line); }
#fields > div { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; margin: .5rem 0; }
#fields label { flex: 1; min-width: 8rem; overflow-wrap: anywhere; }
input { padding: .3rem; max-width: 100%; box-sizing: border-box; }
#fields input[type=number] { width: 8rem; }
#message { font-size: .9rem; }
/* Below the fields and always there, so that no button moves under the pointer. Stays in view on a long list. */
#result { position: sticky; bottom: 0; margin: 0; padding: .35rem 0; min-height: 1.5em; background: Canvas; font-size: .9rem; }
#fields input[type=range] { flex: 1 1 8rem; min-width: 6rem; accent-color: light-dark(#086c72, #69e3cd); }
#fields input[aria-invalid=true] { outline: 2px solid light-dark(#b42318, #ff988d); }

/* Keep the reserved line in the layout. Only an actual receipt should float above the controls. */
#result:has(#outcome:empty) { position: static; }
@media (max-width: 30rem) {
  main { padding: .5rem; }
  header { margin-bottom: .6rem; }
  h1 { margin-bottom: 0; }
  #fields label { flex-basis: 100%; }
  #fields input[type=range] { flex-basis: 100%; }
  .value button { margin-left: .35rem; }
}
)JA_ASSET"},
};
}  // namespace jetanvil::viz::detail
