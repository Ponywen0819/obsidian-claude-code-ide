import { ItemView, WorkspaceLeaf } from "obsidian";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

export const TERMINAL_VIEW_TYPE = "claude-code-terminal";

export class TerminalView extends ItemView {
  private term?: Terminal;
  private proc?: any;
  private resizeObserver?: ResizeObserver;

  constructor(leaf: WorkspaceLeaf, private getPort: () => number, private cwd: string) {
    super(leaf);
  }

  getViewType() {
    return TERMINAL_VIEW_TYPE;
  }
  getDisplayText() {
    return "Claude Code";
  }
  getIcon() {
    return "bot";
  }

  async onOpen() {
    const el = this.contentEl;
    el.empty();
    el.addClass("claude-terminal-host");

    const term = new Terminal({ fontSize: 13, cursorBlink: true, convertEol: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    this.term = term;

    let pty: any;
    try {
      // ponytail: native module, ships as an optionalDependency. If it isn't built
      // for Obsidian's Electron, fall back to passive mode instead of breaking the plugin.
      pty = require("node-pty");
    } catch {
      this.printFallback(term);
      return;
    }

    const env = {
      ...process.env,
      CLAUDE_CODE_SSE_PORT: String(this.getPort()),
      ENABLE_IDE_INTEGRATION: "true",
    };
    const shell = process.env.SHELL || "/bin/bash";
    // Login shell so PATH resolves `claude`, then run it directly — it inherits the
    // env vars above and auto-connects to this plugin's server (strategy B).
    const proc = pty.spawn(shell, ["-l", "-c", "claude"], {
      name: "xterm-color",
      cwd: this.cwd,
      env,
      cols: term.cols,
      rows: term.rows,
    });
    this.proc = proc;
    proc.onData((d: string) => term.write(d));
    term.onData((d: string) => proc.write(d));
    proc.onExit(() => term.write("\r\n[claude exited — reopen this tab to restart]\r\n"));

    this.resizeObserver = new ResizeObserver(() => {
      try {
        fit.fit();
        proc.resize(term.cols, term.rows);
      } catch {}
    });
    this.resizeObserver.observe(el);
  }

  private printFallback(term: Terminal) {
    const lines = [
      "node-pty is not installed — embedded terminal unavailable.",
      "",
      "Run Claude Code manually (passive mode) instead:",
      `  cd "${this.cwd}"`,
      "  claude",
      "  # then type /ide and pick Obsidian",
      "",
      `The IDE server is live on 127.0.0.1:${this.getPort()}.`,
      "To enable this terminal, build node-pty for Obsidian's Electron (see README).",
    ];
    for (const l of lines) term.writeln(l);
  }

  async onClose() {
    try {
      this.proc?.kill();
    } catch {}
    this.resizeObserver?.disconnect();
    this.term?.dispose();
  }
}
