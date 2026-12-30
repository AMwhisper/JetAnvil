import * as vscode from "vscode";
import { sshDestination, type SSHProfile } from "@jetanvil/controller";

/** One native login per device connection. Project PTYs and their release locks stay independent. */
export class LoginTerminal {
  private terminal?: vscode.Terminal;
  private listener?: vscode.Disposable;

  /** The Device row shows whether the terminal is open. */
  constructor(private readonly changed?: () => void) {}

  get active() {
    return !!this.terminal;
  }

  open(settings: SSHProfile, host: string) {
    if (!vscode.workspace.isTrusted) return;
    if (!this.terminal) {
      const { HOME, SSH_AUTH_SOCK } = process.env;
      const terminal = vscode.window.createTerminal({
        name: "SSH · " + host,
        location: vscode.TerminalLocation.Panel,
        isTransient: true,
        // No local shell or remote command. sshd supplies the account's login shell, home and prompt.
        shellPath: "/usr/bin/ssh",
        shellArgs: ["-tt", ...sshDestination(settings)],
        cwd: "/",
        strictEnv: true,
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8", HOME, SSH_AUTH_SOCK, TERM: "xterm-256color" },
      });
      this.terminal = terminal;
      this.listener = vscode.window.onDidCloseTerminal((closed) => {
        if (closed === terminal && terminal === this.terminal) this.forget();
      });
      this.changed?.();
    }
    this.terminal.show();
  }

  private forget() {
    const open = this.active;
    this.listener?.dispose();
    this.listener = undefined;
    this.terminal = undefined;
    if (open) this.changed?.();
  }

  close() {
    const terminal = this.terminal;
    this.forget();
    terminal?.dispose();
  }
}
