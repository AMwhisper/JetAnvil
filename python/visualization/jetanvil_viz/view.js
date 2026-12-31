"use strict";

const state = document.getElementById("state");
const list = document.getElementById("samples");
const rows = new Map();
let session;

async function refresh() {
  try {
    const response = await fetch("/api/snapshot", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Unavailable");
    const data = await response.json();
    if (session && session !== data.session) {
      state.textContent = "Session replaced. Reload to connect.";
      return;
    }
    session = data.session;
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
