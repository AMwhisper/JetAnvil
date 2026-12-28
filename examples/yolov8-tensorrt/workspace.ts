/** Read-only fixture loading shared by the resolver demo and lifecycle preview. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseProject, Registry, Resolver } from "@jetanvil/core";
import { snapshotId } from "./project.ts";

export function readProject(file: string | URL, plugins?: boolean) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
  return parseProject(text, { plugins });
}

export function readFacts(facts?: string): unknown {
  if (facts) {
    // Additional versions are supplied by the caller's local libapt preprocessing step.
    return JSON.parse(readFileSync(facts, "utf8"));
  }
  const bytes = readFileSync(new URL("./debian-facts.json", import.meta.url));
  if (
    createHash("sha256").update(bytes).digest("hex") !==
    "9b8a9ff08abb077a62d2dcae326d489fd439fb5815e891e085e2440e00d6a5a7"
  ) {
    throw new Error("Frozen Debian facts have changed");
  }
  return JSON.parse(bytes.toString("utf8"));
}

export function readRegistry() {
  const path = new URL("../../data/snapshots/registry-v2-jetpack-6.2.1.json", import.meta.url);
  return new Registry(JSON.parse(readFileSync(path, "utf8")), snapshotId);
}

export function readResolver(facts?: string) {
  return new Resolver(readRegistry(), readFacts(facts));
}
