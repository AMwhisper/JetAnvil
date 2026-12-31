"use strict";

const settings = (() => {
  const section = document.getElementById("parameters");
  const key = document.getElementById("write-key");
  const claim = document.getElementById("claim");
  const release = document.getElementById("release");
  const message = document.getElementById("message");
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

  function render() {
    const disabled = offline || blocked || !!request;
    document.getElementById("unlock").hidden = !local || !!token || blocked;
    key.disabled = claim.disabled = disabled;
    release.hidden = !token;
    release.disabled = disabled;
    for (const field of fields.values()) {
      field.input.disabled = offline || blocked || !verified || !!field.waiting || request?.action === "change";
      field.apply.disabled = field.input.disabled || disabled;
      if (field.slider) field.slider.disabled = field.input.disabled;
    }
    if (blocked) message.textContent = "Outcome unknown. Check the application and restart the session. Do not retry.";
    else if (!local) message.textContent = "Read only. To edit, use the forwarded 127.0.0.1 address in your browser.";
    document.querySelector("footer").textContent = verified && !offline ? "JetAnvil · Control granted" : "JetAnvil · Read-only session";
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
    message.textContent = text;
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
    message.textContent = "Control granted. Apply one change at a time.";
  }

  async function post(action, body) {
    if (!local || request || blocked || offline || !id) return;
    if (action === "change" && (!verified || !token)) return;
    const call = { action };
    request = call;
    message.textContent = "Waiting for confirmation…";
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
        case "applied":
          if (action !== "change") throw new Error();
          fields.get(body.name).waiting = fields.get(body.name).revision <= body.revision;
          message.textContent = "Applied by the application.";
          refresh();
          break;
        case "released": lock("Control released."); break;
        case "denied":
          lock(action === "verify" ? takeover : "Control denied. Reopen from Sessions or unlock again.");
          break;
        case "wrong_session": replaced(); return;
        case "unknown": blocked = true; lock(""); break;
        case "rejected": message.textContent = "The application rejected the change."; break;
        case "busy":
          message.textContent = "Another change is pending.";
          break;
        case "slow_down": message.textContent = "Wait a moment before unlocking again."; break;
        case "stale": message.textContent = "The value changed. Check the latest value."; refresh(); break;
        case "invalid": message.textContent = "Invalid value. Check the limits."; break;
        default: throw new Error();
      }
    } catch {
      if (request !== call) return;
      if (action === "verify") {
        verified = false;
        message.textContent = "Read only. Waiting to reconnect…";
      } else {
        if (action === "change") blocked = true;
        lock("No confirmation. Reopen from Sessions or unlock again.");
      }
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
    if (token && !request) message.textContent = "Read only. Waiting to reconnect…";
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
        (integer ? width > 10000 : width < 1e-8 * Math.max(1, Math.abs(low), Math.abs(high)))) return;
    const steps = integer ? width : 1000;
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(steps);
    slider.step = "1";
    slider.setAttribute("aria-label", "Adjust " + item.name);
    slider.oninput = () => {
      const tick = slider.valueAsNumber;
      const value = integer ? low + tick : Number((low + width * tick / steps).toPrecision(12));
      input.value = tick === 0 ? low : tick === steps ? high : Math.min(high, Math.max(low, value));
      input.oninput();
    };
    // A slider approximates a typed draft. Only the number input supplies the requested value.
    input.oninput = () => {
      input.setAttribute("aria-invalid", String(!input.validity.valid));
      if (!input.validity.valid) {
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
    apply.textContent = "Apply";
    apply.setAttribute("aria-label", "Apply " + item.name);
    const slider = sliderFor(item, input);
    const field = { input, label, apply, slider };
    apply.onclick = () => {
      if (!input.reportValidity()) return;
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
      if (snapshot.unknown) {
        blocked = true;
        lock("");
      }
      for (const item of snapshot.items) {
        const field = fields.get(item.name) || add(item);
        if (field.revision === item.revision) continue;
        field.waiting = false;
        field.revision = item.revision;
        const bounds = item.kind === "bool" ? "" : " [" + item.minimum + ", " + item.maximum + "]";
        field.label.textContent = item.name + bounds + " · Confirmed " + item.value;
        if (item.kind === "bool") field.input.checked = item.value;
        else {
          field.input.value = item.value;
          field.input.oninput?.();
        }
      }
      // Claims and snapshots travel independently. Only a newer generation
      // revokes control. An older snapshot may arrive just after a grant.
      if (Number.isSafeInteger(snapshot.grant)) latest = Math.max(latest, snapshot.grant);
      if (token && grant && latest > grant) {
        verified = false;
        if (!request) lock(takeover);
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
      latest = 0;
      offer = id = undefined;
      section.hidden = true;
      fields.clear();
      document.getElementById("fields").replaceChildren();
      lock("");
    }
  };
})();
