"use strict";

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
