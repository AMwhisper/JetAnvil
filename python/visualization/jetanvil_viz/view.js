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

async function refresh() {
  try {
    const response = await fetch("/api/snapshot", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Unavailable");
    const data = await response.json();
    if (session && session !== data.session) {
      ended = true;
      video.removeAttribute("src");
      retry.hidden = true;
      state.textContent = "Session replaced. Reload to connect.";
      return;
    }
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
      let row = rows.get(sample.stream);
      if (!row) {
        const label = document.createElement("dt");
        label.textContent = sample.label;
        label.title = sample.stream;
        row = document.createElement("dd");
        rows.set(sample.stream, row);
        list.append(label, row);
      }
      row.textContent = sample.value === null ? "—" : [sample.value, sample.unit].join(" ");
    }
    document.getElementById("empty").hidden = rows.size > 0;
    state.textContent = "Connected";
  } catch {
    state.textContent = "Disconnected · Last known values";
  }
  setTimeout(refresh, 1000);
}

refresh();
