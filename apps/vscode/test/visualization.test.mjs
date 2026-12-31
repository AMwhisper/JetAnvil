import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const source = readFileSync(
  new URL("../../../python/visualization/jetanvil_viz/parameters.js", import.meta.url),
  "utf8",
);

function panel(item) {
  class Control {
    children = [];
    validity = { valid: true };
    setAttribute(name, value) {
      this[name] = value;
    }
    append(...children) {
      this.children.push(...children);
    }
    get valueAsNumber() {
      return Number(this.value);
    }
    reportValidity() {
      return this.validity.valid;
    }
  }
  const elements = new Map();
  const document = {
    createElement: () => new Control(),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Control());
      return elements.get(id);
    },
    querySelector: () => new Control(),
  };
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ status: "claimed", grant: 1, token: "a".repeat(64) }),
  }));
  const settings = runInNewContext(source + "\nsettings", {
    document,
    crypto,
    location: { hostname: "127.0.0.1", hash: "" },
    window: { addEventListener: vi.fn() },
    fetch,
    clearTimeout: vi.fn(),
    setTimeout: vi.fn(),
    AbortSignal,
  });
  const update = (revision = 0) =>
    settings.update("b".repeat(32), { items: [{ name: "display", revision, ...item }] });
  update();
  const row = elements.get("fields").children[0];
  return { row, update, fetch, elements, settings };
}

it("keeps numeric drafts across refresh and submits the exact typed value only on Apply", async () => {
  const { row, update, fetch, elements } = panel({ kind: "float", minimum: -1, maximum: 1, value: 0 });
  const [, slider, input, apply] = row.children;
  expect(slider.disabled).toBe(true);
  elements.get("claim").onclick();
  await vi.waitFor(() => expect(slider.disabled).toBe(false));
  fetch.mockClear();
  slider.value = 550;
  slider.oninput();
  expect(input.valueAsNumber).toBe(0.1);
  input.value = "0.123456789012345";
  input.oninput();
  update();
  expect(input.valueAsNumber).toBe(0.123456789012345);
  expect(slider.valueAsNumber).toBe(562);
  expect(fetch).not.toHaveBeenCalled();
  input.validity.valid = false;
  input.oninput();
  expect(slider["aria-valuetext"]).toContain("Invalid draft");
  apply.onclick();
  expect(fetch).not.toHaveBeenCalled();
  input.validity.valid = true;
  apply.onclick();
  expect(JSON.parse(fetch.mock.calls[0][1].body).value).toBe(0.123456789012345);
});

it("uses one step per integer and avoids sliders for unsafe or degenerate spans", () => {
  const { row, update } = panel({ kind: "int", minimum: -3, maximum: 4, value: -2 });
  const [, slider, input] = row.children;
  expect(slider.max).toBe("7");
  for (let i = 0; i <= 7; i++) {
    slider.value = i;
    slider.oninput();
    expect(input.valueAsNumber).toBe(i - 3);
  }
  update(1);
  expect(slider.valueAsNumber).toBe(1);
  for (const maximum of [0, 1e-12, 1.7e308]) {
    const { row } = panel({ kind: "float", minimum: 0, maximum, value: 0 });
    expect(row.children.map((c) => c.type)).not.toContain("range");
  }
});

it("disables drafts on disconnect and keeps boolean options on a checkbox", async () => {
  const { row, elements, settings } = panel({ kind: "float", minimum: 0, maximum: 1, value: 0 });
  elements.get("claim").onclick();
  await vi.waitFor(() => expect(row.children[1].disabled).toBe(false));
  settings.disconnect();
  expect(row.children[1].disabled).toBe(true);
  const flag = panel({ kind: "bool", minimum: null, maximum: null, value: false });
  expect(flag.row.children.map((child) => child.type)).not.toContain("range");
  expect(flag.row.children[1].type).toBe("checkbox");
});
