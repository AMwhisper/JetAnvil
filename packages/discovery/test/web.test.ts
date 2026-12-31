import { access, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { detectWebApps } from "../src/index.ts";
import { inspectFolder } from "../src/import.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ja-web-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));
const file = (path: string, text: string) => writeFile(join(root, path), text);

it("suggests the Flask constructor default without importing, running or declaring the application", async () => {
  const marker = join(root, "executed");
  await file(
    "monitor.py",
    [
      'open("' + marker + '","w").close()',
      "from flask import Flask",
      "class Monitor:",
      "    def __init__(self, port=5000):",
      "        self.app = Flask(__name__)",
      "        self.port = port",
      "    def run(self):",
      "        self.app.run(host=self.host, port=self.port, threaded=True)",
      "        self.app.run(port=int(os.environ['PORT']))",
      "        self.app.run(port=100000)",
      "        self.app.run(port=5000)",
    ].join("\n"),
  );
  const expected = [{ name: "Flask", port: 5000, path: "/", source: "monitor.py", line: 8 }];
  expect(await detectWebApps(root)).toEqual(expected);
  const { report, yaml } = await inspectFolder(root);
  expect(report.webApps).toEqual(expected);
  expect(yaml).not.toContain("web:");
  await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
});

it("recognizes explicit Python listeners, Node and published Compose host ports", async () => {
  await file(
    "main.py",
    [
      "from http.server import ThreadingHTTPServer",
      "import uvicorn, gradio",
      'ThreadingHTTPServer(("127.0.0.1", 5001), Handler)',
      "uvicorn.run(app, port=8040)",
      "demo.launch(server_port=7860)",
    ].join("\n"),
  );
  await file("index.ts", "app.listen(3000, handler)\nserver.listen(process.env.PORT)\n// app.listen(3001)");
  await file(
    "compose.yaml",
    [
      "services:",
      "  web:",
      "    ports:",
      '      - "127.0.0.1:8080:80"',
      '      - "9090:90/udp"',
      '      - "192.0.2.1:8181:81"',
      "      - {target: 80, published: 8888}",
      "  db:",
      '    ports: ["5432:5432"]',
    ].join("\n"),
  );
  const hints = await detectWebApps(root);
  expect(hints.map((hint) => hint.port).sort()).toEqual([3000, 5001, 7860, 8040, 8080, 8888]);
  expect(hints.find((hint) => hint.port === 8080)).toMatchObject({ source: "compose.yaml", line: 4 });
  expect((await inspectFolder(root)).report.webApps).toEqual(hints);
});

it("honors selection, private files, links, source limits and nested projects", async () => {
  await file(".gitignore", "ignored.js\n");
  for (const path of ["ignored.js", "secrets.js", "large.js", "explicit.js"])
    await file(path, "app.listen(8001)\n" + (path === "large.js" ? " ".repeat(256 * 1024) : ""));
  await symlink(join(root, "ignored.js"), join(root, "via.js"));
  await mkdir(join(root, "sub"));
  await file("sub/jetanvil.yaml", "version: 2");
  await file("sub/test.js", "app.listen(9000)");
  await file("broken.py", "from flask import Flask\napp.run(port=1234");
  await file("compose.yaml", "services: *unknown");
  expect(await detectWebApps(root, { exclude: ["explicit.js"], followSymlinks: true })).toEqual([]);
});

it("suggests fixed dashboard ports from clear imports without executing the project", async () => {
  await file(
    "first.py",
    "import jetanvil_viz as viz\ndef main():\n    with viz.start(port=5100) as ui: pass",
  );
  await file("second.py", "from jetanvil_viz import start as begin\nbegin(port=5101, preview=True)");
  await file("third.py", "import jetanvil_viz\njetanvil_viz.start(port=1024)\njetanvil_viz.start(port=1024)");
  await file("fourth.py", "from jetanvil_viz import start\nstart(port=65535)");
  const suggestions = await detectWebApps(root);
  expect(suggestions.map((hint) => hint.port).sort()).toEqual([1024, 5100, 5101, 65535]);
  expect(suggestions.every((x) => x.name === "JetAnvil Visualization" && x.path === "/")).toBe(true);
  expect((await inspectFolder(root)).yaml).not.toContain("web:");
});

it("leaves shadowed, dynamic and invalid visualization calls for manual review", async () => {
  const ambiguous = [
    "def f(viz): viz.start(port=5100)",
    "def f():\n    viz = other\n    viz.start(port=5100)",
    "with obj as viz: viz.start(port=5100)",
    "for viz in objects: viz.start(port=5100)",
    "try: pass\nexcept Exception as viz: viz.start(port=5100)",
    "from unknown import *\nviz.start(port=5100)",
    "import other as viz\nviz.start(port=5100)",
    "viz.start = callback\nviz.start(port=5100)",
    "other.start(port=5100)",
    "viz.start(port=port)\nviz.start(port=True)\nviz.start(port=1023)\nviz.start(port=65536)",
    "viz.start(port=5100, **settings)",
  ];
  for (const [i, text] of ambiguous.entries()) await file(i + ".py", "import jetanvil_viz as viz\n" + text);
  expect(await detectWebApps(root)).toEqual([]);
});
