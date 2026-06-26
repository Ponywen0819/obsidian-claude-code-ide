// MCP tool registry + handlers. No Obsidian imports here — this is the protocol
// core, exercised directly by test/server.test.mjs in plain Node.
import { pathToFileURL } from "url";

export interface Position {
  line: number;
  character: number;
}
export interface Selection {
  start: Position;
  end: Position;
  isEmpty?: boolean;
}
export interface CurrentSelection {
  text: string;
  filePath: string;
  selection: Selection;
}
export interface OpenTab {
  uri: string;
  isActive: boolean;
  label: string;
  languageId: string;
  isDirty: boolean;
}
export interface OpenFileArgs {
  filePath: string;
  preview?: boolean;
  startText?: string;
  endText?: string;
  selectToEndOfLine?: boolean;
  makeFrontmost?: boolean;
}
export interface OpenFileResult {
  filePath: string;
  languageId: string;
  lineCount: number;
}
export interface DiffArgs {
  old_file_path?: string;
  new_file_path: string;
  new_file_contents: string;
  tab_name: string;
}

/** Everything the Obsidian layer must provide. Implemented in main.ts. */
export interface EditorContext {
  getWorkspaceFolders(): { name: string; path: string }[];
  getCurrentSelection(): CurrentSelection | null;
  getLatestSelection(): CurrentSelection | null;
  getOpenEditors(): OpenTab[];
  openFile(args: OpenFileArgs): Promise<OpenFileResult | { error: string }>;
  checkDocumentDirty(filePath: string): {
    success: boolean;
    filePath?: string;
    isDirty?: boolean;
    isUntitled?: boolean;
    message?: string;
  };
  saveDocument(filePath: string): Promise<{
    success: boolean;
    filePath?: string;
    saved?: boolean;
    message: string;
  }>;
  openDiff(args: DiffArgs): Promise<"FILE_SAVED" | "DIFF_REJECTED">;
  closeTab(tabName: string): void;
  closeAllDiffTabs(): number;
}

export interface ToolResult {
  content: { type: "text"; text: string }[];
}

// Most tools double-encode: content[].text is itself a JSON string.
const json = (obj: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(obj) }],
});
const plain = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
});

const empty = { type: "object" as const, properties: {} };

export const TOOL_DEFS = [
  { name: "getWorkspaceFolders", description: "Get the workspace folders (vault roots).", inputSchema: empty },
  { name: "getCurrentSelection", description: "Get the current text selection in the active editor.", inputSchema: empty },
  { name: "getLatestSelection", description: "Get the most recent selection, even if the editor lost focus.", inputSchema: empty },
  { name: "getOpenEditors", description: "List the currently open editor tabs.", inputSchema: empty },
  {
    name: "openFile",
    description: "Open a file, optionally selecting a text range by content.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string" },
        preview: { type: "boolean" },
        startText: { type: "string" },
        endText: { type: "string" },
        selectToEndOfLine: { type: "boolean" },
        makeFrontmost: { type: "boolean" },
      },
      required: ["filePath"],
    },
  },
  {
    name: "openDiff",
    description: "Open a diff and block until the user accepts (FILE_SAVED) or rejects (DIFF_REJECTED).",
    inputSchema: {
      type: "object",
      properties: {
        old_file_path: { type: "string" },
        new_file_path: { type: "string" },
        new_file_contents: { type: "string" },
        tab_name: { type: "string" },
      },
      required: ["new_file_contents", "tab_name"],
    },
  },
  {
    name: "checkDocumentDirty",
    description: "Check whether a document has unsaved changes.",
    inputSchema: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] },
  },
  {
    name: "saveDocument",
    description: "Save a document to disk.",
    inputSchema: { type: "object", properties: { filePath: { type: "string" } }, required: ["filePath"] },
  },
  {
    name: "close_tab",
    description: "Close a tab by name.",
    inputSchema: { type: "object", properties: { tab_name: { type: "string" } }, required: ["tab_name"] },
  },
  { name: "closeAllDiffTabs", description: "Close all open diff tabs.", inputSchema: empty },
  {
    name: "getDiagnostics",
    description: "Get language diagnostics (none in Obsidian).",
    inputSchema: { type: "object", properties: { uri: { type: "string" } } },
  },
] as const;

export async function callTool(ctx: EditorContext, name: string, args: any): Promise<ToolResult> {
  switch (name) {
    case "getWorkspaceFolders": {
      const folders = ctx.getWorkspaceFolders().map((f) => ({
        name: f.name,
        uri: pathToFileURL(f.path).href,
        path: f.path,
      }));
      return json({ success: true, folders, rootPath: folders[0]?.path ?? null });
    }
    case "getCurrentSelection": {
      const s = ctx.getCurrentSelection();
      if (!s) return json({ success: false, message: "No active editor found" });
      return json({ success: true, text: s.text, filePath: s.filePath, selection: s.selection });
    }
    case "getLatestSelection": {
      const s = ctx.getLatestSelection();
      if (!s) return json({ success: false, message: "No selection available" });
      return json({ success: true, text: s.text, filePath: s.filePath, selection: s.selection });
    }
    case "getOpenEditors":
      return json({ tabs: ctx.getOpenEditors() });
    case "openFile": {
      const r = await ctx.openFile(args as OpenFileArgs);
      if ("error" in r) return plain(r.error);
      if ((args?.makeFrontmost ?? true) === false)
        return json({ success: true, filePath: r.filePath, languageId: r.languageId, lineCount: r.lineCount });
      return plain(`Opened file: ${r.filePath}`);
    }
    case "openDiff":
      return plain(await ctx.openDiff(args as DiffArgs));
    case "checkDocumentDirty":
      return json(ctx.checkDocumentDirty(args.filePath));
    case "saveDocument":
      return json(await ctx.saveDocument(args.filePath));
    case "close_tab":
      ctx.closeTab(args.tab_name);
      return plain("TAB_CLOSED");
    case "closeAllDiffTabs":
      return plain(`CLOSED_${ctx.closeAllDiffTabs()}_DIFF_TABS`);
    case "getDiagnostics":
      return json([]);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
