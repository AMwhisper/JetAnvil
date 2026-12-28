import { createHash } from "node:crypto";

/** Deterministic placeholder bytes shared between P2.6 previews and isolated host rehearsals. */
export function fixture(id: "model" | "model-v2" | "application" | "engine") {
  return Buffer.from("JetAnvil simulation/" + id);
}
export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
