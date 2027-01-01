import { readFile, writeFile } from "node:fs/promises";
import { compile } from "json-schema-to-typescript";

for (const [kind, version, output = kind] of [
  ["registry", "v2"],
  ["project", "v1"],
  ["project", "v2", "project-v2"],
  ["workspace", "v1"],
  ["local", "v1"],
  ["lock", "v1"],
]) {
  const path = `contracts/${kind}/${version}.schema.json`;
  const source = new URL(`../../${path}`, import.meta.url);
  const destination = new URL(`./src/${output}.generated.ts`, import.meta.url);
  const schema = JSON.parse(await readFile(source, "utf8"));

  // Runtime-only conditionals become open index signatures in json2ts.
  // Keep the closed property definitions in the type projection.
  for (const definition of Object.values(schema.$defs)) {
    if (definition.allOf?.every((rule) => rule.if && rule.then)) {
      delete definition.allOf;
    }
  }
  const result = await compile(schema, schema.title, {
    bannerComment: `// Generated from ${path} by npm run generate.`,
    // Keep workspace dependency lists as arrays. The schema enforces their length at runtime.
    ignoreMinAndMaxItems: kind === "workspace",
  });
  if (process.argv.includes("--check")) {
    if (result !== (await readFile(destination, "utf8"))) {
      throw new Error(`${schema.title} types are out of date. Run npm run generate.`);
    }
  } else {
    await writeFile(destination, result);
  }
}

// A copied C++ SDK must build with neither the Python package nor Node installed.
const assets = new URL("../../cpp/visualization/src/assets.generated.hpp", import.meta.url);
let embedded = `// Generated from python/visualization/jetanvil_viz by npm run generate.
#pragma once

#include <string_view>

namespace jetanvil::viz::detail {
struct Asset { std::string_view path, mime, body; };
inline constexpr Asset assets[] = {
`;
for (const [name, mime] of [
  ["index.html", "text/html"],
  ["view.js", "text/javascript"],
  ["parameters.js", "text/javascript"],
  ["view.css", "text/css"],
]) {
  const url = new URL(`../../python/visualization/jetanvil_viz/${name}`, import.meta.url);
  const body = await readFile(url, "utf8");
  if (body.includes(')JA_ASSET"') || body.includes("\0")) throw new Error(`Cannot embed ${name}`);
  embedded += `    {"/${name === "index.html" ? "" : name}", "${mime}", R"JA_ASSET(${body})JA_ASSET"},\n`;
}
embedded += "};\n}  // namespace jetanvil::viz::detail\n";
if (process.argv.includes("--check")) {
  if (embedded !== (await readFile(assets, "utf8"))) {
    throw new Error("C++ dashboard assets are out of date. Run npm run generate.");
  }
} else {
  await writeFile(assets, embedded);
}
