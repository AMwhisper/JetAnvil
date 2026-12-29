// Only the isolated SSH relay substitutes JetPack inspections. All transfers use the installed Runner.
const assert = require("node:assert/strict");
const { existsSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");

module.exports = ({ state, command, checks, home, wire, confirm, view }) => {
  const report = () => state().foundation.explorer.jetpack;
  const choose = (scenario) => writeFileSync(join(dirname(home), "registry-scenario"), scenario);
  const probe = (action) =>
    command("deviceExplorer", { type: "registryAction", action, revision: state().revision });
  const back = () =>
    command("deviceExplorer", { type: "explorer", action: "back", revision: state().revision });
  const cuda = (value) => value.checks.filter((item) => item.name === "cuda" && item.phase === "run");
  const inspect = async (scenario, profile = "development") => {
    choose(scenario);
    if (state().foundation.profile !== profile) await command("switchProfile", profile);
    assert.equal(state().foundation.profile, profile);
    await command("deviceExplorer");
    const value = report();
    assert(value?.device, JSON.stringify([value, state().discovery?.error]));
    assert.equal(value.via, "ssh");
    if (scenario !== "ubuntu") assert.match(value.device.model, /Simulated/);
    return value;
  };
  const matched = (value, jetpack, l4t, version, inferred) => {
    assert.equal(value.status, "compatible", JSON.stringify(value));
    assert.equal(value.device.release.jetpack, jetpack);
    assert.equal(value.device.release.channel, "ga");
    assert.equal(value.device.release.l4t, l4t);
    assert.equal(value.device.nominalMemoryMiB, 8192);
    assert.equal(value.device.inferred, inferred);
    assert.deepEqual(
      cuda(value)
        .map((item) => item.alias)
        .sort(),
      ["first", "second"],
    );
    for (const item of cuda(value)) {
      assert.equal(item.status, "compatible");
      assert.equal(item.stock, version);
      assert(item.observed?.startsWith(version), JSON.stringify(item));
    }
  };
  return {
    async offline() {
      const value = report();
      assert.equal(value?.status, "offline", JSON.stringify(value));
      assert.equal(value.device, undefined);
      assert.deepEqual(
        value.candidates.map((row) => row.jetpack),
        ["6.2.1"],
      );
      checks.push("Shared profile · one offline JetPack candidate before SSH");
      await command("deviceExplorer");
      assert.equal(await probe("local"), "incompatible", JSON.stringify(report()));
      assert.equal(report().via, "local");
      assert.equal(report().device.architecture, "amd64");
      assert.equal(await probe("sample"), "compatible", JSON.stringify(report()));
      assert.equal(report().via, "sample");
      assert.equal(report().device.source, "simulated");
      matched(report(), "6.2.1", "36.4.4", "12.6", true);
      assert.equal(await probe("ssh"), undefined);
      assert.equal(state().ssh.connected, false);
      checks.push("Device Explorer · local mismatch and bundled sample checked without SSH");
      await back();
    },
    async check(preview) {
      const host = await inspect("ubuntu");
      assert.equal(host.status, "incompatible", JSON.stringify(host));
      assert.equal(host.device.architecture, "amd64");
      assert.equal(host.device.release, undefined);
      assert.equal(await probe("sample"), undefined);
      assert.equal(await probe("ssh"), "incompatible");
      checks.push("Real Ubuntu amd64 Runner · Orin Nano requirements rejected");

      matched(await inspect("6.0", "legacy"), "6.0", "36.3", "12.2", true);
      checks.push("Simulated Orin Nano 8GB · JetPack 6.0 GA inferred from L4T · CUDA 12.2");
      const conflict = await inspect("6.2.1", "conflict");
      assert.equal(conflict.status, "incompatible", JSON.stringify(conflict));
      assert.equal(conflict.candidates.length, 0);
      assert(cuda(conflict).some((item) => item.alias === "second" && item.status === "incompatible"));
      const missing = await inspect("missing-cuda");
      assert.equal(missing.status, "unverified", JSON.stringify(missing));
      assert.equal(cuda(missing).length, 2);
      assert(cuda(missing).every((item) => !item.observed && item.status === "unverified"));
      checks.push("Incompatible member and missing CUDA rejected despite simulated stock SDK support");

      matched(await inspect("6.2.1"), "6.2.1", "36.4.4", "12.6", false);
      await back();
      const plan = await preview();
      // The simulated device changes after review. Approval cannot authorize a stale target.
      choose("6.0");
      assert.equal(await confirm(), undefined);
      assert.match(view().error ?? view().blocked ?? "", /JetPack/i);
      assert.equal(wire(), 0);
      assert(!existsSync(join(home, ".jetanvil/projects", plan.projectId, plan.environment)));
      checks.push("Rechecked JetPack after preview · changed SSH target blocked before any upload");
      matched(await inspect("6.2.1"), "6.2.1", "36.4.4", "12.6", false);
      await back();
    },
    async verify() {
      matched(await inspect("6.2.1"), "6.2.1", "36.4.4", "12.6", false);
      assert.equal(state().foundation.explorer.rows.filter((row) => row.integrity === "verified").length, 2);
      checks.push("Simulated JetPack 6.2.1+b38 · CUDA 12.6 · both SSH deployments verified");
    },
  };
};
