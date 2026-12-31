"use strict";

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
  notice.textContent = "Preview connection lost. Check image_error and restart the session.";
}

function newViewer(delay) {
  return { delay, newest: lastFrame, sampled: lastFrame, body: Infinity, wait: 0 };
}

function connectPreview() {
  if (viewer || ended || away || document.hidden || !session) return;
  notice.textContent = "Waiting for video…";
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
  notice.textContent = "Preview unavailable. Retrying…";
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
      notice.textContent = video.hidden ? "Waiting for video…" : still > 3 ? "No new image for " + still + " s" : "";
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
      notice.textContent = "";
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
  row.summary.textContent = "No measurements in the last minute";
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (values.length) {
    row.summary.textContent = "Min " + low + " · Max " + high + " · " + values.length + " points";
  }
  const gaps = points.filter(p => p[2]).length;
  if (gaps) row.summary.textContent += " · Buckets with missing data " + gaps;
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
  label.title = sample.stream;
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
  note.textContent = "60 s ending at last snapshot · Receiver time · Last value per 200 ms · Orange marks missing data";
  panel.append(canvas, summary, note);
  toggle.onclick = () => {
    const open = panel.hidden;
    if (open && selected.size >= 4) return;
    if (open) selected.add(sample.stream);
    else selected.delete(sample.stream);
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    for (const [id, item] of rows) {
      item.toggle.disabled = selected.size >= 4 && !selected.has(id);
    }
    if (open) {
      summary.textContent = "Loading…";
      canvas.width = 1;
      refresh();
    }
  };
  toggle.disabled = selected.size >= 4;
  row.append(value, toggle, age);
  list.append(label, row, panel);
  const result = { value, age, toggle, canvas, summary };
  rows.set(sample.stream, result);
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
  state.textContent = "Session replaced. Reload to connect.";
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
    session = data.session;
    if (data.preview && !ended) {
      document.getElementById("preview").hidden = false;
      if (data.preview === "ended") endPreview();
      else connectPreview();
    }
    for (const sample of data.samples) {
      const row = rows.get(sample.stream) || addRow(sample);
      row.value.textContent = sample.value === null ? "—" : [sample.value, sample.unit].join(" ");
      row.age.textContent = sample.age_ms > 3000 ? "No update for " + Math.floor(sample.age_ms / 1000) + " s" : "";
      if (selected.has(sample.stream) && data.history[sample.stream]) drawHistory(row, data.history[sample.stream]);
    }
    document.getElementById("empty").hidden = rows.size > 0;
    if (data.parameters) settings.update(data.session, data.parameters);
    if (document.hidden) settings.disconnect();
    state.textContent = "Connected";
  } catch {
    if (snapshot !== request) return;
    pausePreview();
    settings.disconnect();
    state.textContent = "Disconnected · Last known values";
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
