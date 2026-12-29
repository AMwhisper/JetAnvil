// VS Code runs this driver in an isolated test window. Never approve a host package installation.
const assert = require("node:assert/strict");
const { join, dirname } = require("node:path");
const { existsSync, readFileSync } = require("node:fs");
const vscode = require("vscode");

module.exports = ({ state, command, expected, checks, home, waitFor }) => {
  const packages = () => state()?.foundation?.explorer?.apt;
  const action = (action, digest) =>
    command("deviceExplorer", { type: "aptAction", action, digest, revision: state().revision });
  const root = join(dirname(home), "apt", "image", "usr/share/jetanvil-test");
  const profile = async (name) => {
    await command("switchProfile", name);
    await command("deviceExplorer");
    assert.equal(state().foundation.profile, name);
    return packages();
  };
  const back = () =>
    command("deviceExplorer", { type: "explorer", action: "back", revision: state().revision });
  const approve = async () => {
    assert.equal(expected.apt, "private");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  };
  return {
    async check() {
      await command("deviceExplorer");
      const current = packages();
      if (expected.apt === "host") {
        assert.equal(current.status, "ready", JSON.stringify(current));
        assert.equal(current.plan.install.length, 0);
        assert.equal(current.plan.packages.length, 3);
        assert.equal(current.declarations.length, 5);
        for (const item of current.plan.packages) {
          assert.equal(item.status, "installed");
          checks.push("Installed on Ubuntu · " + item.name + "=" + item.installed);
        }
        assert.equal(await action("install", current.plan.digest), undefined);
        await back();
        return;
      }
      assert.equal(current.status, "missing", JSON.stringify(current));
      assert.deepEqual(current.plan.install.map((p) => p.name).sort(), ["ja-camera", "ja-leaf", "ja-shared"]);
      assert.equal(current.plan.packages.length, 2);
      const conflict = await profile("conflict");
      assert.equal(conflict.status, "blocked", JSON.stringify(conflict));
      assert.match(conflict.error, /conflict/i);
      assert.equal(conflict.plan, undefined);
      assert.equal(await action("install", current.plan.digest), undefined);
      const locked = await profile("readonly");
      assert.match(locked.installBlocked, /second/);
      assert.equal(await action("install", locked.plan.digest), undefined);
      assert(!existsSync(root));
      checks.push("Overlapping constraints merged · conflict and read-only member prevented writes");
      const base = await profile("base");
      assert.equal(base.status, "missing", JSON.stringify(base));
      assert.equal(base.installBlocked, undefined);
      assert.equal(await action("install", current.plan.digest), undefined);
      assert(!existsSync(root));
      const prompt = action("install", base.plan.digest);
      await approve();
      const response = await prompt;
      assert.equal(response?.status, "ready", JSON.stringify([packages(), state().discovery]));
      assert.equal(packages().installed.length, 2);
      assert(!existsSync(join(root, "ja-camera")));
      assert.equal(await action("install", base.plan.digest), undefined);
      assert.equal((await action("check")).status, "ready");
      checks.push("Device Explorer installed shared and indirect packages once · stale plans refused");
      const dev = await profile("development");
      assert.equal(dev.status, "missing", JSON.stringify(dev));
      assert.deepEqual(dev.plan.install, [{ name: "ja-camera", version: "1.2-1" }]);
      await back();
    },
    async deploy(confirm) {
      if (expected.apt === "host") return confirm();
      assert(!existsSync(join(root, "ja-camera")));
      const deployment = confirm();
      await waitFor(
        () => packages()?.status === "missing" && state().discovery?.busy === "project",
        "APT before deployment",
      );
      await approve();
      const result = await deployment;
      assert.equal(packages()?.status, "ready", JSON.stringify([packages(), state().discovery]));
      checks.push("Deployment prepared its remaining native dependency after explicit approval");
      return result;
    },
    async verify() {
      await command("deviceExplorer");
      assert.equal(packages().status, "ready", JSON.stringify(packages()));
      assert.equal(packages().plan.install.length, 0);
      assert.equal(state().foundation.explorer.rows.filter((row) => row.integrity === "verified").length, 2);
      if (expected.apt === "private") {
        for (const name of ["ja-camera", "ja-shared", "ja-leaf"])
          assert.equal(readFileSync(join(root, name), "utf8"), "installed\n");
        checks.push("Real APT and dpkg verified in a temporary root · no host package writes");
      }
      checks.push("Both deployments verified · all shared native requirements reused");
    },
  };
};
