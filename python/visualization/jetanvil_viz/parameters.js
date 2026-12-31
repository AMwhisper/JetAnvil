"use strict";

const settings = (() => {
  const section = document.getElementById("parameters");
  const key = document.getElementById("write-key");
  const claim = document.getElementById("claim");
  const release = document.getElementById("release");
  const message = document.getElementById("message");
  const fields = new Map();
  const local = location.hostname === "127.0.0.1";
  let id, token, expiry, until;
  let blocked = false;
  let pending = false;
  let offline = false;

  function render() {
    const disabled = offline || blocked || pending;
    document.getElementById("unlock").hidden = !local || !!token || blocked;
    key.disabled = claim.disabled = disabled;
    release.hidden = !token;
    release.disabled = disabled;
    for (const field of fields.values()) {
      field.input.disabled = field.apply.disabled = !token || disabled || !!field.waiting;
      if (field.slider) field.slider.disabled = field.input.disabled;
    }
    if (blocked) message.textContent = "Outcome unknown. Check the application and restart the session. Do not retry.";
    else if (!local) message.textContent = "Read only. To edit, use the forwarded 127.0.0.1 address in your browser.";
    document.querySelector("footer").textContent = token ? "JetAnvil · Control granted" : "JetAnvil · Read-only session";
  }

  function lock(text) {
    clearTimeout(expiry);
    token = undefined;
    key.value = "";
    message.textContent = text;
    render();
  }

  async function post(action, body) {
    if (pending || blocked || offline || !id) return;
    const original = id;
    const started = performance.now();
    pending = true;
    clearTimeout(expiry);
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
      if (original !== id) return;
      switch (result.status) {
        case "claimed":
          token = result.token;
          until = started + 60000;
          message.textContent = "Control granted. Apply one change at a time.";
          break;
        case "applied":
          until = started + 60000;
          fields.get(body.name).waiting = fields.get(body.name).revision <= body.revision;
          message.textContent = "Applied by the application.";
          refresh();
          break;
        case "released": lock("Control released."); break;
        case "denied": lock("Invalid key or expired control. Unlock again."); break;
        case "wrong_session": replaced(); return;
        case "rejected": message.textContent = "The application rejected the change."; break;
        case "busy": message.textContent = "Another change is pending."; break;
        case "occupied": message.textContent = "Another viewer has control."; break;
        case "slow_down": message.textContent = "Wait a moment before unlocking again."; break;
        case "stale": message.textContent = "The value changed. Check the latest value."; refresh(); break;
        case "invalid": message.textContent = "Invalid value. Check the limits."; break;
        default: throw new Error();
      }
    } catch {
      if (original !== id) return;
      if (action === "change") blocked = true;
      lock("No confirmation. Control may be held for 60 seconds.");
    } finally {
      pending = false;
      if (token) expiry = setTimeout(() => lock("Control expired."), Math.max(0, until - performance.now()));
      render();
    }
  }

  claim.onclick = () => {
    const secret = key.value;
    key.value = "";
    post("claim", {key: secret});
  };
  release.onclick = () => post("release", {token});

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
      render();
    },
    disconnect() {
      offline = true;
      key.value = "";
      render();
    },
    clear() {
      id = undefined;
      section.hidden = true;
      fields.clear();
      document.getElementById("fields").replaceChildren();
      lock("");
    }
  };
})();
