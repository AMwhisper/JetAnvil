// Runs inside an isolated extension host against the installed VSIX. Only
// the explicitly requested builds execute. No built application is started.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { existsSync, readFileSync, readlinkSync, statSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { execFileSync } = require("node:child_process");

module.exports = async function testBuilds({
  api,
  waitFor,
  command,
  checks,
  expected,
  select,
  state,
  view,
  preview,
  confirm,
  wire,
  workspace,
  home,
}) {
  const published = [];
  async function publish(member, system) {
    const before = wire();
    assert.equal(view().build?.system, system);
    if (system !== "python") {
      assert.equal(view().build.status, "ready");
      assert.equal(await command("projectPreview"), undefined);
      assert.match(view().error, /build/i);
      await confirm("projectBuild", { command: ["ignored"], confirmed: true });
    }
    const build = view().build;
    assert.equal(build.status, "built", build.error);
    assert.match(build.fingerprint, /^[a-f0-9]{64}$/);
    assert.deepEqual(build.log, []);
    assert.deepEqual(build.commands, []);
    assert(build.artifacts.length);
    const plan = await preview();
    assert.equal(plan.files.length, expected.counts[member] + build.artifacts.length);
    const current = join(plan.directory.startsWith("/") ? "" : home, plan.directory, "current");
    assert(!existsSync(current));
    assert.equal(wire(), before);
    const result = await confirm();
    assert(result?.current, view().error);
    assert.equal(
      wire() - before,
      plan.files.reduce((sum, file) => sum + file.size, 0),
    );
    const artifacts = new Map(build.artifacts.map((file) => [file.path, file.sha256]));
    let native = 0;
    for (const file of result.files) {
      const path = join(current, file.path);
      const bytes = readFileSync(path);
      assert.equal(statSync(path).size, file.size);
      assert.equal(!!(statSync(path).mode & 0o111), file.executable);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
      if (!artifacts.has(file.path)) {
        assert.equal(
          createHash("sha256")
            .update(readFileSync(join(workspace, member, file.path)))
            .digest("hex"),
          file.sha256,
        );
        continue;
      }
      assert.equal(artifacts.get(file.path), file.sha256);
      assert(!existsSync(join(workspace, member, file.path)));
      artifacts.delete(file.path);
      if (system === "cmake" || system === "colcon") {
        if (bytes.subarray(0, 4).equals(Buffer.from("\x7fELF"))) native++;
      } else {
        assert.match(file.path, system === "python" ? /^wheels\/.+\.whl$/ : /^artifacts\/sources\.zip$/);
        execFileSync("/usr/bin/python3", [
          "-I",
          "-c",
          "import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None and z.namelist(); assert not sys.argv[1].endswith('.whl') or any(n.endswith('.dist-info/WHEEL') for n in z.namelist())",
          path,
        ]);
      }
    }
    assert(!artifacts.size);
    if (system === "cmake" || system === "colcon") assert(native > 0);
    assert.equal((await preview()).current, true);
    assert.equal(await command("projectDeploy"), undefined);
    published.push({ current, link: readlinkSync(current), fingerprint: build.fingerprint });
    checks.push(
      [
        state().project,
        system,
        result.files.length + " files",
        build.artifacts.length + " artifacts",
        native + " ELF",
        "SHA-256 verified",
      ].join(" · "),
    );
  }
  await publish("first", "python");
  if (expected.ros2) {
    assert.match(view().ros.blocked, /Deploy second/);
    assert.match(state().foundation.process.blocked, /Deploy second/);
  }
  await select("second");
  if (expected.ros2) {
    return require("./ros2.cjs")({
      api,
      command,
      checks,
      expected,
      select,
      state,
      view,
      preview,
      confirm,
      published,
      publish,
      waitFor,
      home,
      workspace,
    });
  }
  await publish("second", "cmake");
  await command("switchProfile", "archive");
  await select("second");
  await publish("second", "custom");
  await command("switchProfile", "development");
  assert.equal(view().build.fingerprint, published[1].fingerprint);
  assert.equal((await preview()).current, true);
  await select("first");
  assert.equal(view().build.fingerprint, published[0].fingerprint);
  const before = wire();
  // A new selected input invalidates the cached outputs before any upload.
  writeFileSync(join(workspace, "first", "extra.py"), "# added after the build\n", { flag: "wx" });
  assert.equal(await command("projectPreview"), undefined);
  assert.equal(view().build.status, "failed", view().error);
  assert.equal(await command("projectDeploy"), undefined);
  assert.equal(wire(), before);
  for (const { current, link } of published) assert.equal(readlinkSync(current), link);
  checks.push("Separate members and profiles · unchanged previews · stale build rejected before upload");
};
