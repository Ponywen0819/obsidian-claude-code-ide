import { MarkdownView, Notice, Plugin, TFile, FileSystemAdapter, WorkspaceLeaf } from "obsidian";
import { EditorView } from "@codemirror/view";
import { join, relative } from "path";
import { pathToFileURL } from "url";
import { IdeServer } from "./ide-server";
import type {
  CurrentSelection,
  DiffArgs,
  EditorContext,
  OpenFileArgs,
  OpenFileResult,
  OpenTab,
} from "./tools";
import { DiffModal } from "./diff-modal";
import { TerminalView, TERMINAL_VIEW_TYPE } from "./terminal-view";
import "./styles.css";

export default class ClaudeCodePlugin extends Plugin {
  private server?: IdeServer;
  private basePath = "";
  private lastSelection: CurrentSelection | null = null;
  private diffModals = new Set<DiffModal>();

  async onload() {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      new Notice("Claude Code IDE: unsupported on this platform (no filesystem).");
      return;
    }
    this.basePath = adapter.getBasePath();

    this.server = new IdeServer({
      ctx: this.buildContext(),
      workspaceFolders: [this.basePath],
      ideName: "Obsidian",
      log: (m) => console.log("[claude-code-ide]", m),
    });
    try {
      await this.server.start();
    } catch (e) {
      console.error("[claude-code-ide] failed to start", e);
      new Notice("Claude Code IDE: failed to start server (see console).");
      return;
    }

    this.registerSelectionWatcher();
    this.registerView(
      TERMINAL_VIEW_TYPE,
      (leaf) => new TerminalView(leaf, () => this.server?.port ?? 0, this.basePath)
    );
    this.addCommand({ id: "open-terminal", name: "Open Claude Code terminal", callback: () => this.openTerminal() });
    this.addRibbonIcon("bot", "Claude Code terminal", () => this.openTerminal());

    new Notice(`Claude Code IDE ready on port ${this.server.port}.`);
  }

  onunload() {
    for (const m of [...this.diffModals]) m.close();
    this.server?.stop();
  }

  private async openTerminal() {
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: TERMINAL_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  // ---- selection bridge (M3) ----
  private registerSelectionWatcher() {
    let timer: ReturnType<typeof setTimeout>;
    const push = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.pushSelection(), 50); // ponytail: 50ms debounce, matches nvim default
    };
    this.registerEvent(this.app.workspace.on("active-leaf-change", push));
    this.registerEvent(this.app.workspace.on("editor-change", push));
    // Cursor-only moves don't fire editor-change, so listen to CM6 directly.
    this.registerEditorExtension(EditorView.updateListener.of((u) => u.selectionSet && push()));
  }

  private pushSelection() {
    const sel = this.currentSelection();
    if (sel) this.lastSelection = sel;
    if (!sel || !this.server?.hasClients()) return;
    this.server.broadcast("selection_changed", {
      text: sel.text,
      filePath: sel.filePath,
      fileUrl: pathToFileURL(sel.filePath).href,
      selection: { ...sel.selection, isEmpty: sel.text.length === 0 },
    });
  }

  // ---- path helpers ----
  private toAbs(rel: string) {
    return join(this.basePath, rel);
  }
  private toRel(abs: string) {
    return relative(this.basePath, abs);
  }

  private currentSelection(): CurrentSelection | null {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || !view.file) return null;
    const editor = view.editor;
    const from = editor.getCursor("from");
    const to = editor.getCursor("to");
    return {
      text: editor.getSelection(),
      filePath: this.toAbs(view.file.path),
      selection: {
        start: { line: from.line, character: from.ch },
        end: { line: to.line, character: to.ch },
      },
    };
  }

  // ---- EditorContext implementation ----
  private buildContext(): EditorContext {
    return {
      getWorkspaceFolders: () => [{ name: this.app.vault.getName(), path: this.basePath }],
      getCurrentSelection: () => this.currentSelection(),
      getLatestSelection: () => this.lastSelection,
      getOpenEditors: () => this.openEditors(),
      openFile: (args) => this.openFile(args),
      checkDocumentDirty: (fp) => this.checkDirty(fp),
      saveDocument: (fp) => this.saveDoc(fp),
      openDiff: (args) => this.openDiff(args),
      closeTab: (name) => this.closeTab(name),
      closeAllDiffTabs: () => this.closeAllDiffTabs(),
    };
  }

  private openEditors(): OpenTab[] {
    const active = this.app.workspace.getMostRecentLeaf();
    return this.app.workspace.getLeavesOfType("markdown").flatMap((leaf) => {
      const file = (leaf.view as MarkdownView).file;
      if (!file) return [];
      return [
        {
          uri: pathToFileURL(this.toAbs(file.path)).href,
          isActive: leaf === active,
          label: file.name,
          languageId: "markdown",
          isDirty: false, // ponytail: Obsidian autosaves; real dirty state isn't exposed
        },
      ];
    });
  }

  private async openFile(args: OpenFileArgs): Promise<OpenFileResult | { error: string }> {
    const file = this.app.vault.getAbstractFileByPath(this.toRel(args.filePath));
    if (!(file instanceof TFile)) return { error: `File not found: ${args.filePath}` };
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(file, { active: args.makeFrontmost ?? true });
    const editor = (leaf.view as MarkdownView).editor;
    if (args.startText) this.applySelection(editor, args);
    return { filePath: this.toAbs(file.path), languageId: "markdown", lineCount: editor.lineCount() };
  }

  private applySelection(editor: any, args: OpenFileArgs) {
    const content: string = editor.getValue();
    const startIdx = content.indexOf(args.startText!);
    if (startIdx < 0) return;
    const from = editor.offsetToPos(startIdx);
    let to;
    if (args.endText) {
      const endIdx = content.indexOf(args.endText, startIdx);
      to = editor.offsetToPos(endIdx >= 0 ? endIdx + args.endText.length : startIdx + args.startText!.length);
    } else if (args.selectToEndOfLine) {
      to = { line: from.line, ch: editor.getLine(from.line).length };
    } else {
      to = editor.offsetToPos(startIdx + args.startText!.length);
    }
    editor.setSelection(from, to);
    editor.scrollIntoView({ from, to }, true);
  }

  private leafForFile(filePath: string): WorkspaceLeaf | undefined {
    const rel = this.toRel(filePath);
    return this.app.workspace.getLeavesOfType("markdown").find((l) => (l.view as MarkdownView).file?.path === rel);
  }

  private checkDirty(filePath: string) {
    if (!this.leafForFile(filePath)) return { success: false, message: `Document not open: ${filePath}` };
    return { success: true, filePath, isDirty: false, isUntitled: false };
  }

  private async saveDoc(filePath: string) {
    const leaf = this.leafForFile(filePath);
    if (!leaf) return { success: false, message: `Document not open: ${filePath}` };
    await (leaf.view as any).save?.();
    return { success: true, filePath, saved: true, message: "Document saved successfully" };
  }

  private async openDiff(args: DiffArgs): Promise<"FILE_SAVED" | "DIFF_REJECTED"> {
    const rel = this.toRel(args.new_file_path || args.old_file_path || "");
    const file = this.app.vault.getAbstractFileByPath(rel);
    const oldContent = file instanceof TFile ? await this.app.vault.read(file) : "";
    return new Promise((resolve) => {
      const modal = new DiffModal(this.app, {
        tabName: args.tab_name,
        oldContent,
        newContent: args.new_file_contents,
        onAccept: async () => {
          if (file instanceof TFile) await this.app.vault.modify(file, args.new_file_contents);
          else await this.app.vault.create(rel, args.new_file_contents);
          resolve("FILE_SAVED");
        },
        onReject: () => resolve("DIFF_REJECTED"),
      });
      modal.onClosed = () => this.diffModals.delete(modal);
      this.diffModals.add(modal);
      modal.open();
    });
  }

  private closeTab(tabName: string) {
    for (const m of [...this.diffModals]) {
      if (m.tabName === tabName) {
        m.close();
        return;
      }
    }
    this.app.workspace
      .getLeavesOfType("markdown")
      .find((l) => (l.view as MarkdownView).file?.name === tabName)
      ?.detach();
  }

  private closeAllDiffTabs(): number {
    const n = this.diffModals.size;
    for (const m of [...this.diffModals]) m.close();
    return n;
  }
}
