import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { LocalTime } from "../webview-ui/local-time.tsx";

it.each([
  "2026-01-01T00:05:09.003Z",
  "2026-07-01T23:59:59.987Z",
  // The same local clock reading at two different offsets during the New York fall-back.
  "2026-11-01T05:30:00.000Z",
  "2026-11-01T06:30:00.000Z",
])("keeps the original instant and the local offset for %s", (iso) => {
  const date = new Date(iso);
  const full = date.toLocaleString("sv-SE");
  const [clock, zone] = date.toTimeString().split(" ");
  const offset = zone!.replace(/^GMT([+-]\d\d)(\d\d)$/, "UTC$1:$2");
  const page = renderToStaticMarkup(<LocalTime value={iso} />);
  expect(page).toContain(`dateTime="${iso}"`);
  expect(page).toContain(`title="${full} ${offset} · ${iso}"`);
  expect(page).toContain(`>${full}</time>`);
  expect(renderToStaticMarkup(<LocalTime value={date.getTime()} format="clock" />)).toContain(
    `>${clock}</time>`,
  );
  expect(renderToStaticMarkup(<LocalTime value={iso} format="milliseconds" />)).toContain(
    `>${clock}${iso.slice(19, 23)}</time>`,
  );
});

it("does not invent a timestamp when a device reading is invalid", () => {
  expect(renderToStaticMarkup(<LocalTime value="invalid" />)).toBe("<span>Date unknown</span>");
});
