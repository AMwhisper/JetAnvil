// Edit, run and edit again in the installed VSIX. Files are compared by themselves and each start asks once.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const vscode = require("vscode");

module.exports = async function continuous({
  api,
  command,
  checks,
  waitFor,
  expected,
  confirm,
  workspace,
  wire,
}) {
  const home = expected.loopbackHome;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const workbench = (name) => vscode.commands.executeCommand("workbench.action." + name);
  const state = () => api.getState();
  const f = () => state().foundation;
  const view = () => f().delivery;
  const app = () => f().process.app;
  const file = (key = "first") => join(workspace, key, "ja-run/app.py");
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      return false;
    }
  };
  /** What the program itself saw: its arguments, its source and the current release when it ended. */
  const events = (key = "first") => {
    const log = join(home, "run-" + key + ".log");
    return existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  };
  const started = (pid, key) =>
    waitFor(() => events(key).find((e) => e.event === "start" && e.pid === pid), "start of " + pid);
  const ended = (pid, key) =>
    waitFor(() => events(key).find((e) => e.event === "stop" && e.pid === pid), "end of " + pid);
  const compared = (current, what) =>
    waitFor(() => !view().checking && view().plan?.current === current && view().plan, what);
  /** Save through the editor, as the user does. */
  const save = async (change, key) => {
    const document = await vscode.workspace.openTextDocument(file(key));
    const text = document.getText();
    const next = change(text);
    assert.notEqual(next, text);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(0), document.positionAt(text.length)),
      next,
    );
    assert(await vscode.workspace.applyEdit(edit));
    return document;
  };
  const color = (name) => async (key) => {
    const document = await save((text) => text.replace(/COLOR = "\w+"/, 'COLOR = "' + name + '"'), key);
    assert(await document.save());
  };

  // A connection compares the active project by itself and writes nothing.
  assert.equal(view().plan, undefined);
  await command("sshReconnect");
  assert(state().ssh.connected, state().ssh.error);
  const first = await compared(false, "comparison after connecting");
  assert.equal(first.previous, null);
  assert.equal(wire(), 0);
  assert(!existsSync(join(home, "JetAnvil")));
  const logins = () =>
    readFileSync(join(dirname(home), "logins"), "utf8")
      .trim()
      .split("\n");
  await waitFor(() => logins().includes("shared"), "shared login for terminals and pages");
  const authenticated = logins();
  checks.push("Connecting compared the active project without writing to the device");

  // The first deployment chooses a place on the device, so it asks on its own before the start does.
  const one = await confirm(["processStart", 2]);
  assert.equal(one?.status, "running", JSON.stringify(f().process));
  assert.deepEqual((await started(one.pid)).args, ["--conf", "0.5"]);
  assert.deepEqual(app().launch, { source: "default" });
  await compared(true, "verified first release");
  checks.push("First start · one review for the new folder and one for the program");

  // Save, one confirmation, and the new code runs. The old program ends only after the new files are ready.
  const uploaded = wire();
  await color("deepskyblue")();
  await waitFor(() => view().checking, "comparison announced right after the save");
  const changed = await compared(false, "comparison after a save");
  assert.equal(changed.needed.length, 1);
  assert.equal(wire(), uploaded, "comparing must not upload");
  assert.equal(app().pid, one.pid);
  const two = await confirm("processRestart");
  assert.equal(two?.status, "running", JSON.stringify(f().process));
  assert.equal(wire() - uploaded, readFileSync(file()).length);
  assert.notEqual(two.releaseId, one.releaseId);
  assert.equal((await started(two.pid)).color, "deepskyblue");
  assert.equal((await ended(one.pid)).current, two.releaseId, "the old program ended before the new files");
  assert(!alive(one.pid));
  checks.push(
    "Save and one confirmation · one file uploaded, verified and running, the old program ended last",
  );

  // Arguments from a preset, kept by a restart and forgotten by a fresh start.
  const choosing = command("runArguments");
  await waitFor(() => api.isReviewOpen(), "arguments box");
  await pause(300);
  await workbench("quickOpenSelectNext");
  await workbench("quickOpenSelectNext");
  await workbench("acceptSelectedQuickOpenItem");
  const three = await choosing;
  assert.equal(three?.status, "running", JSON.stringify(f().process));
  assert.deepEqual((await started(three.pid)).args, ["--source", "night run.mp4"]);
  assert.deepEqual(app().launch, { source: "preset", preset: "night" });
  assert(!JSON.stringify(state()).includes("night run.mp4"), "argument values must stay in the host");
  await color("tomato")();
  await compared(false, "comparison with a preset in use");
  const four = await confirm("processStart");
  assert.deepEqual((await started(four.pid)).args, ["--source", "night run.mp4"]);
  assert.equal((await started(four.pid)).color, "tomato");
  checks.push("Preset chosen in Run with Arguments · passed unchanged and kept by the next restart");

  // The same box edits them inside a review. Escape returns to the review and changes nothing.
  const editing = command("processRestart");
  await waitFor(() => api.isReviewOpen(), "restart review");
  await pause(300);
  await workbench("quickOpenSelectNext");
  await workbench("acceptSelectedQuickOpenItem");
  await pause(400);
  await workbench("quickOpenSelectNext");
  await workbench("acceptSelectedQuickOpenItem");
  await pause(400);
  assert(api.isReviewOpen(), "choosing arguments must return to the review");
  await workbench("quickOpenSelectNext");
  await workbench("acceptSelectedQuickOpenItem");
  await pause(400);
  await workbench("closeQuickOpen");
  await pause(400);
  assert(api.isReviewOpen(), "Escape in the arguments box must return to the review");
  assert.equal(app().pid, four.pid);
  await workbench("acceptSelectedQuickOpenItem");
  const five = await editing;
  assert.equal(five?.status, "running", JSON.stringify(f().process));
  assert.deepEqual((await started(five.pid)).args, ["--conf", "0.5"]);
  assert.deepEqual(app().launch, { source: "default" });
  checks.push("Arguments edited inside the restart review, with Escape back to it");

  // Impatient hands: save, then click twice before VS Code has written the file.
  await color("teal")();
  const pending = await save((text) => text.replace("teal", "navy"));
  const saving = pending.save();
  const twice = [command("processRestart"), command("processRestart")];
  assert(await saving);
  await waitFor(() => api.isReviewOpen(), "one review for two clicks");
  await pause(300);
  await workbench("acceptSelectedQuickOpenItem");
  const [once, ignored] = await Promise.all(twice);
  assert.equal(once?.status, "running", JSON.stringify(f().process));
  assert.equal(ignored, undefined);
  assert.equal((await started(once.pid)).color, "navy");
  checks.push("A double click right after a save asked once and ran the saved version");

  // Unsaved files are saved first, as VS Code does before it starts a program.
  const unsaved = await save((text) => text.replace(/COLOR = "\w+"/, 'COLOR = "gold"'));
  assert(unsaved.isDirty);
  const sibling = await save((text) => text + "\n# unsaved in the other project\n", "second");
  const debug = vscode.workspace.getConfiguration("debug");
  await debug.update("saveBeforeStart", "none", vscode.ConfigurationTarget.Global);
  try {
    await command("processRestart");
    assert(unsaved.isDirty && sibling.isDirty && !api.isReviewOpen());
    assert.equal(app().pid, once.pid);
  } finally {
    await debug.update("saveBeforeStart", undefined, vscode.ConfigurationTarget.Global);
  }
  const six = await confirm("processRestart");
  assert(sibling.isDirty, "Restart must not save a sibling project");
  await vscode.window.showTextDocument(sibling);
  await workbench("files.revert");
  assert(!unsaved.isDirty);
  assert.equal((await started(six.pid)).color, "gold");
  checks.push("An unsaved source file was saved, deployed and run");

  // Other tools change files too. A start never trusts an old comparison.
  await compared(true, "verified release before an outside change");
  writeFileSync(file(), readFileSync(file(), "utf8").replace("gold", "violet"));
  await pause(10_500);
  assert.equal(view().plan.current, true, "nothing announced the outside change");
  const seven = await confirm("processRestart");
  assert.equal((await started(seven.pid)).color, "violet");
  checks.push("A file changed outside VS Code was found and deployed by the next start");

  // A program that fails at once: the reason, and one click back to the release that worked.
  await pause(5000);
  await (
    await save((text) => text.replace("while True:", 'raise AttributeError("sorce")\nwhile True:'))
  ).save();
  await compared(false, "comparison of the broken source");
  const broken = await confirm("processRestart");
  assert.notEqual(broken?.releaseId, seven.releaseId);
  const failed = await waitFor(() => app().failed?.back && app(), "explained failure with a way back");
  assert.equal(failed.status, "exited");
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.failed.back, seven.releaseId);
  assert(failed.failed.seconds < 5);
  const back = await command("goBack");
  assert.equal(back?.status, "running", JSON.stringify(f().process));
  assert.equal(back.releaseId, seven.releaseId);
  assert.equal((await started(back.pid)).color, "violet");
  const waiting = await compared(false, "local changes after going back");
  assert.equal(waiting.previous, seven.releaseId);
  assert.match(readFileSync(file(), "utf8"), /AttributeError/, "local files must stay as they are");
  checks.push("Early failure explained · one click restored and ran the last working release");

  // A canceled upload leaves the running program alone.
  const big = join(workspace, "first/ja-run/big.bin");
  writeFileSync(big, Buffer.alloc(48 * 1024 * 1024, 7));
  await (await save((text) => text.replace('raise AttributeError("sorce")\n', ""))).save();
  await compared(false, "comparison with a large file");
  const canceled = confirm("processRestart");
  await waitFor(() => view().progress?.phase === "upload", "upload in progress", 20);
  assert.equal(await command("cancelProbe"), true);
  const { busy, step } = state().discovery;
  if (busy) assert.equal(step, "Canceling", "the click is answered before the last block has arrived");
  assert.equal(await canceled, undefined);
  assert(state().ssh.connected, "a canceled upload must keep the connection");
  assert.equal(app().pid, back.pid);
  assert(alive(back.pid));
  const again = await compared(false, "comparison after the cancellation");
  assert.equal(again.previous, seven.releaseId);
  writeFileSync(big, "");
  checks.push("Canceled upload · the program, the release and the connection stayed as they were");

  // Switching compares the other project. The first program keeps running.
  await command("selectMember", "second");
  assert.equal(f().alias, "second");
  const other = await compared(false, "comparison after a switch");
  assert.equal(other.previous, null);
  assert(alive(back.pid));
  checks.push("Switching projects compared the new target and left the running program alone");

  // Without the automatic comparison a save only marks the plan as unknown, and a start still asks once.
  const settings = vscode.workspace.getConfiguration("jetanvil");
  await settings.update("checkFilesAutomatically", false, vscode.ConfigurationTarget.Global);
  await command("selectMember", "first");
  await pause(1500);
  assert.equal(view().plan, undefined);
  assert.equal(view().checking, undefined);
  await color("silver")();
  await pause(1500);
  assert.equal(view().plan, undefined);
  const manual = await confirm("processRestart");
  assert.equal((await started(manual.pid)).color, "silver");
  await settings.update("checkFilesAutomatically", true, vscode.ConfigurationTarget.Global);
  await color("coral")();
  await compared(false, "comparison after turning it on again");
  checks.push("Automatic comparison turned off and on · starts still compare first");

  await command("processStop");
  await waitFor(() => !alive(manual.pid), "program stopped");
  const last = await confirm("processStart");
  assert.deepEqual((await started(last.pid)).args, ["--conf", "0.5"]);
  await command("processStop");
  await waitFor(() => !alive(last.pid), "last program stopped");
  assert.deepEqual(logins(), authenticated, "every start since the connection must reuse its two logins");
  await command("sshDisconnect");
  assert(!state().ssh.connected);
  assert.equal(view().checking, undefined);
  checks.push("A fresh start returned to the project default, and disconnecting ended every comparison");
};
