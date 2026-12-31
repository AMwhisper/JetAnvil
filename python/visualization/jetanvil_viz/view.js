"use strict";

const state = document.getElementById("state");
const list = document.getElementById("samples");
const rows = new Map();
const video = document.getElementById("video");
const retry = document.getElementById("retry");
const notice = document.getElementById("notice");
let session;
let ended = false;

function connectPreview() {
  retry.hidden = false;
  video.removeAttribute("src");
  notice.textContent = "";
  video.src = "/stream.mjpg?session=" + session;
}
video.onerror = () => {
  if (ended) return;
  notice.textContent = "Preview unavailable. Check the session or close another viewer.";
  retry.hidden = false;
};
retry.onclick = connectPreview;

const selected = new Set();
let busy = false;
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
  video.removeAttribute("src");
  retry.hidden = true;
  document.getElementById("preview").hidden = true;
  document.getElementById("empty").hidden = true;
  rows.clear();
  selected.clear();
  list.replaceChildren();
  state.textContent = "Session replaced. Reload to connect.";
}

let replacedSession = false;
async function refresh() {
  if (replacedSession) return;
  if (busy) {
    pending = true;
    return;
  }
  pending = false;
  busy = true;
  clearTimeout(timer);
  try {
    const query = selected.size ? "?session=" + session + "&history=" + [...selected].join(",") : "";
    const response = await fetch("/api/snapshot" + query, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (response.status === 409) return replaced();
    if (!response.ok) throw new Error("Unavailable");
    const data = await response.json();
    if (session && session !== data.session) return replaced();
    const initial = !session;
    session = data.session;
    if (data.preview) {
      document.getElementById("preview").hidden = false;
      if (data.preview === "ended") {
        ended = true;
        video.removeAttribute("src");
        retry.hidden = true;
        notice.textContent = "Preview connection lost. Check image_error and restart the session.";
      } else if (initial) {
        connectPreview();
      }
    }
    for (const sample of data.samples) {
      const row = rows.get(sample.stream) || addRow(sample);
      row.value.textContent = sample.value === null ? "—" : [sample.value, sample.unit].join(" ");
      row.age.textContent = sample.age_ms > 3000 ? "No update for " + Math.floor(sample.age_ms / 1000) + " s" : "";
      if (selected.has(sample.stream) && data.history[sample.stream]) drawHistory(row, data.history[sample.stream]);
    }
    document.getElementById("empty").hidden = rows.size > 0;
    if (data.parameters) settings.update(data.session, data.parameters);
    state.textContent = "Connected";
  } catch {
    settings.disconnect();
    state.textContent = "Disconnected · Last known values";
  } finally {
    busy = false;
    if (!replacedSession) timer = setTimeout(refresh, pending ? 0 : 1000);
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});
refresh();
