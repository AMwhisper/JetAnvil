import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { DeviceReport, JetPackView } from "../src/protocol.ts";
import { RemoteEngine } from "../webview-ui/engine.tsx";
import { JetsonDiagnostics } from "../webview-ui/hardware.tsx";
import { JetPackCompatibility } from "../webview-ui/jetpack.tsx";

const probe = {
  kernel: "6.8.0-tegra",
  ubuntu: "24.04",
  userRuntime: "discovered",
  processTracking: "proc-stat",
  tool: {
    version: "11.4.1.31-1+cuda13.4",
    path: "/usr/bin/trtexec",
    precisionMode: "explicit-fp16",
    sha256: "a".repeat(64),
  },
} satisfies NonNullable<DeviceReport["jetson"]>;

it("shows the observed builder and process fallback even when the project requires a different JetPack", () => {
  const report: JetPackView = {
    status: "incompatible",
    via: "ssh",
    matrix: [],
    diagnostics: ["The project requires JetPack 6.2.1."],
    checks: [],
    candidates: [],
    device: {
      capturedAt: "2026-01-21T14:00:00Z",
      source: "observed",
      inferred: true,
      architecture: "arm64",
      jetson: probe,
    },
  };
  const html = renderToStaticMarkup(
    <JetPackCompatibility report={report} connected disabled={false} send={() => {}} />,
  );
  for (const label of [
    "Incompatible",
    "Jetson diagnostics",
    probe.kernel,
    "Ubuntu 24.04",
    "systemd socket found",
    "/proc stat fallback",
    "Explicit FP16 in ONNX",
    "FP32 input and output",
    probe.tool.path,
    probe.tool.version,
    probe.tool.sha256,
  ])
    expect(html).toContain(label);
  expect(html).not.toContain("--fp16");
});

it("distinguishes missing runtime evidence from a host without a Jetson probe", () => {
  expect(renderToStaticMarkup(<JetsonDiagnostics probe={undefined} />)).toBe("");
  const html = renderToStaticMarkup(
    <JetsonDiagnostics
      probe={{ ...probe, tool: undefined, userRuntime: "missing", processTracking: "unavailable" }}
    />,
  );
  expect(html).toContain("Check access to /proc");
  expect(html).toContain("Check the systemd user session");
  expect(html).toContain("matching Python bindings");
  expect(html).not.toMatch(/--fp16|Explicit FP16|Tool SHA-256/);
});

it("describes the TensorRT 11 build without advertising the legacy precision flag", () => {
  const html = renderToStaticMarkup(
    <RemoteEngine
      engine={{ mode: "native", actions: ["build"] }}
      explicitFp16
      host="device"
      busy={false}
      send={() => {}}
    />,
  );
  expect(html).toContain("explicit FP16");
  expect(html).toContain("trtexec --skipInference");
  expect(html).not.toContain("--fp16");
});

it("still shows the TensorRT 10 flag and escapes untrusted kernel text", () => {
  const html = renderToStaticMarkup(
    <JetsonDiagnostics
      probe={{
        ...probe,
        kernel: "<script>test</script>",
        userRuntime: "session",
        processTracking: "children",
        tool: {
          ...probe.tool,
          path: "/usr/src/tensorrt/bin/trtexec",
          precisionMode: "fp16-flag",
          version: "10.3.0.30-1+cuda12.5",
        },
      }}
    />,
  );
  expect(html).toContain("XDG_RUNTIME_DIR set");
  expect(html).toContain("Kernel child lists");
  expect(html).toContain("--fp16");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toMatch(/<script>|Explicit FP16/);
});
