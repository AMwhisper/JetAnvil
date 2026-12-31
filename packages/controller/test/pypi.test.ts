import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolvePythonWheels } from "@jetanvil/core";
import { test } from "vitest";
import { PyPI, requiresDist } from "../src/pypi.ts";

const file = (name: string, more = {}) => ({
  filename: name,
  url: "https://files.pythonhosted.org/packages/ab/" + name,
  ...more,
});
/** Answers from a table and records every request. Numbers are status codes. */
function server(answers: Record<string, unknown>) {
  const calls: string[] = [];
  const request = (async (url: string, options: RequestInit) => {
    calls.push(url);
    assert.equal(options.redirect, "error");
    const answer = answers[url] ?? 404;
    if (typeof answer === "number") return new Response("", { status: answer });
    if (answer instanceof Error) throw answer;
    return new Response(typeof answer === "string" ? answer : JSON.stringify(answer));
  }) as typeof fetch;
  return { calls, pypi: (signal?: AbortSignal) => new PyPI(signal, request) };
}

test("lists files and accepts only the two known hosts", async () => {
  const { pypi, calls } = server({
    "https://pypi.org/simple/opencv-python/": {
      files: [
        file("opencv_python-4.10.0.84-cp37-abi3-manylinux_2_17_aarch64.whl", {
          size: 41,
          "requires-python": ">=3.6",
          yanked: false,
        }),
        file("opencv_python-4.9.whl", { yanked: "broken build" }),
        { filename: "opencv_python-9.9.whl", url: "https://example.com/opencv_python-9.9.whl" },
        { filename: 4 },
      ],
    },
  });
  assert.deepEqual(await pypi().files("OpenCV_Python"), [
    {
      ...file("opencv_python-4.10.0.84-cp37-abi3-manylinux_2_17_aarch64.whl"),
      size: 41,
      requiresPython: ">=3.6",
    },
    { ...file("opencv_python-4.9.whl"), yanked: true },
  ]);
  assert.equal(await pypi().files("gxipy"), undefined);
  assert.deepEqual(calls, ["https://pypi.org/simple/opencv-python/", "https://pypi.org/simple/gxipy/"]);
  const once = pypi();
  assert.equal(await once.files("gxipy"), await once.files("gxipy"));
  assert.equal(calls.length, 3);
});

test("reads requirements from metadata, or from the older interface", async () => {
  const text =
    "Metadata-Version: 2.1\r\nName: torch\r\nRequires-Dist: numpy>=1.21;\r\n  python_version >= '3.8'\r\nRequires-Dist: jinja2\r\n\r\nRequires-Dist: not a header\r\n";
  assert.deepEqual(requiresDist(text), ["numpy>=1.21; python_version >= '3.8'", "jinja2"]);
  const { pypi } = server({
    ["https://files.pythonhosted.org/packages/ab/torch-2.7.1-x.whl.metadata"]: text,
    ["https://pypi.org/pypi/old_thing/1.0/json"]: { info: { requires_dist: ["six", 5] } },
  });
  assert.equal((await pypi().requires(file("torch-2.7.1-x.whl"))).length, 2);
  assert.deepEqual(await pypi().requires(file("old_thing-1.0-py3-none-any.whl")), ["six"]);
  assert.deepEqual(await pypi().requires(file("none-1.0-py3-none-any.whl")), []);
});

test("tries twice, explains a missing network and stops at once when canceled", async () => {
  const url = "https://pypi.org/simple/numpy/";
  const { pypi, calls } = server({ [url]: new TypeError("fetch failed") });
  await assert.rejects(
    pypi().files("numpy"),
    /Could not read from pypi\.org\. Check the network of this computer\./,
  );
  assert.equal(calls.length, 2);
  await assert.rejects(
    server({ [url]: 503 })
      .pypi()
      .files("numpy"),
    /Could not read from pypi\.org/,
  );
  const abort = new AbortController();
  abort.abort(new Error("Canceled"));
  await assert.rejects(pypi(abort.signal).files("numpy"), /Canceled/);
  assert.equal(calls.length, 2);
});

test("limits how many requests run at the same time", async () => {
  let running = 0,
    most = 0;
  const pypi = new PyPI(undefined, (async () => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 2));
    running--;
    return new Response(JSON.stringify({ files: [] }));
  }) as typeof fetch);
  await Promise.all(Array.from({ length: 60 }, (_, i) => pypi.files("p" + i)));
  assert.equal(most, 16);
});

const target = { python: "3.12.3", machine: "aarch64", glibc: [2, 39] } as const;
const root = file("demo_pkg-1.0-py3-none-any.whl");
const url = "https://pypi.org/simple/demo-pkg/";
const metadata = "Metadata-Version: 2.1\r\nName: Demo-Pkg\r\nVersion: 1.0\r\n\r\n";
const hashes = { sha256: "f".repeat(64) };

test("a strict preview reads only the index and the selected wheel's verified metadata", async () => {
  const answer = {
    ...root,
    hashes,
    size: 42,
    "core-metadata": { sha256: createHash("sha256").update(metadata).digest("hex") },
  };
  const { pypi, calls } = server({ [url]: { files: [answer] }, [root.url + ".metadata"]: metadata });
  const resolved = await resolvePythonWheels({ index: pypi(), target, requirements: ["demo-pkg"] });
  assert.deepEqual(resolved, [
    { ...root, name: "demo-pkg", version: "1.0", size: 42, sha256: hashes.sha256 },
  ]);
  assert.deepEqual(calls, [url, root.url + ".metadata"]);
  const corrupt = server({ [url]: { files: [answer] }, [root.url + ".metadata"]: metadata + "changed" });
  await assert.rejects(
    resolvePythonWheels({ index: corrupt.pypi(), target, requirements: ["demo-pkg"] }),
    /metadata SHA-256 mismatch/,
  );
  const incompatible = server({
    [url]: { files: [{ ...root, hashes }] },
    [root.url + ".metadata"]: "Requires-Python: >=3.13\r\n" + metadata,
  });
  await assert.rejects(
    resolvePythonWheels({ index: incompatible.pypi(), target, requirements: ["demo-pkg"] }),
    /Requires-Python/,
  );
});

test("an older check's cached release-wide answer cannot stand in for missing wheel metadata", async () => {
  const { pypi, calls } = server({
    [url]: { files: [{ ...root, hashes }] },
    ["https://pypi.org/pypi/demo_pkg/1.0/json"]: { info: { requires_dist: ["other"] } },
  });
  const index = pypi();
  assert.deepEqual(await index.requires(root), ["other"]);
  calls.length = 0;
  await assert.rejects(
    resolvePythonWheels({ index, target, requirements: ["demo-pkg"] }),
    /metadata unavailable/,
  );
  assert.deepEqual(calls, [url, root.url + ".metadata"]);
  for (const bad of ["", metadata.replace("Demo-Pkg", "other"), metadata.replace("1.0", "2.0")]) {
    const invalid = server({ [url]: { files: [{ ...root, hashes }] }, [root.url + ".metadata"]: bad });
    await assert.rejects(
      resolvePythonWheels({ index: invalid.pypi(), target, requirements: ["demo-pkg"] }),
      /Invalid wheel metadata/,
    );
  }
});

test("a yanked file with no reason and a file without a digest are both blocked before metadata", async () => {
  for (const [entry, error] of [
    [{ ...root, hashes, yanked: "" }, /yanked/],
    [root, /SHA-256/],
  ] as const) {
    const { pypi, calls } = server({ [url]: { files: [entry] } });
    await assert.rejects(
      resolvePythonWheels({ index: pypi(), target, requirements: ["demo-pkg==1.0"] }),
      error,
    );
    assert.deepEqual(calls, [url]);
  }
});
