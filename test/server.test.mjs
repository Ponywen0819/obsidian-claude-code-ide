// Drives the real protocol core over a real WebSocket. No Obsidian needed.
// Run: npm test   (bundles src/ide-server.ts -> test/_bundle.mjs first)
import assert from "assert";
import { WebSocket } from "ws";
import { IdeServer } from "./_bundle.mjs";

const ctx = {
  getWorkspaceFolders: () => [{ name: "vault", path: "/tmp/vault" }],
  getCurrentSelection: () => ({
    text: "hi",
    filePath: "/tmp/vault/a.md",
    selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } },
  }),
  getLatestSelection: () => null,
  getOpenEditors: () => [{ uri: "file:///tmp/vault/a.md", isActive: true, label: "a.md", languageId: "markdown", isDirty: false }],
  openFile: async (a) => ({ filePath: a.filePath, languageId: "markdown", lineCount: 10 }),
  checkDocumentDirty: () => ({ success: true, filePath: "x", isDirty: false, isUntitled: false }),
  saveDocument: async () => ({ success: true, filePath: "x", saved: true, message: "Document saved successfully" }),
  openDiff: async () => "FILE_SAVED",
  closeTab: () => {},
  closeAllDiffTabs: () => 3,
};

const server = new IdeServer({ ctx, workspaceFolders: ["/tmp/vault"], ideName: "Obsidian", log: () => {} });
const port = await server.start();
const token = server.authToken;

const rpc = (ws, method, params) =>
  new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const onMsg = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.id === id) {
        ws.off("message", onMsg);
        resolve(m);
      }
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  });

// 1. wrong token is rejected
await new Promise((res, rej) => {
  const bad = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { "x-claude-code-ide-authorization": "wrong" } });
  bad.on("error", res);
  bad.on("open", () => rej(new Error("connected with a bad token")));
});

// 2. correct token connects, full handshake
const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { "x-claude-code-ide-authorization": token } });
await new Promise((res, rej) => {
  ws.on("open", res);
  ws.on("error", rej);
});

const init = await rpc(ws, "initialize", { protocolVersion: "2025-03-26" });
assert.equal(init.result.protocolVersion, "2025-03-26");
assert.ok(init.result.capabilities.tools, "missing tools capability");

const list = await rpc(ws, "tools/list", {});
const names = list.result.tools.map((t) => t.name);
for (const n of ["getWorkspaceFolders", "getCurrentSelection", "getOpenEditors", "openFile", "openDiff", "close_tab", "getDiagnostics"])
  assert.ok(names.includes(n), `tools/list missing ${n}`);

// double-JSON payload
const wf = await rpc(ws, "tools/call", { name: "getWorkspaceFolders", arguments: {} });
const wfp = JSON.parse(wf.result.content[0].text);
assert.equal(wfp.success, true);
assert.equal(wfp.rootPath, "/tmp/vault");
assert.equal(wfp.folders[0].uri, "file:///tmp/vault");

// openFile: makeFrontmost default -> plain string; false -> JSON
const of1 = await rpc(ws, "tools/call", { name: "openFile", arguments: { filePath: "/tmp/vault/a.md" } });
assert.equal(of1.result.content[0].text, "Opened file: /tmp/vault/a.md");
const of2 = await rpc(ws, "tools/call", { name: "openFile", arguments: { filePath: "/tmp/vault/a.md", makeFrontmost: false } });
assert.equal(JSON.parse(of2.result.content[0].text).lineCount, 10);

// blocking-tool sentinels
assert.equal((await rpc(ws, "tools/call", { name: "openDiff", arguments: { new_file_contents: "x", tab_name: "t" } })).result.content[0].text, "FILE_SAVED");
assert.equal((await rpc(ws, "tools/call", { name: "close_tab", arguments: { tab_name: "a.md" } })).result.content[0].text, "TAB_CLOSED");
assert.equal((await rpc(ws, "tools/call", { name: "closeAllDiffTabs", arguments: {} })).result.content[0].text, "CLOSED_3_DIFF_TABS");
assert.equal((await rpc(ws, "tools/call", { name: "getDiagnostics", arguments: {} })).result.content[0].text, "[]");

// unknown method -> JSON-RPC error
const bad = await rpc(ws, "nope/nope", {});
assert.equal(bad.error.code, -32601);

// 3. IDE -> Claude notification reaches the client
const notif = new Promise((res) => {
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.method === "selection_changed") res(m.params);
  });
});
server.broadcast("selection_changed", { text: "hello" });
assert.equal((await notif).text, "hello");

ws.close();
server.stop();
console.log("PASS: discovery auth, MCP handshake, tools/list, double-JSON, blocking sentinels, notifications");
process.exit(0);
