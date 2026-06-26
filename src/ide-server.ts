// WebSocket server + JSON-RPC 2.0 / MCP handshake + auth + lock file.
// No Obsidian imports — runs in plain Node too (see test/server.test.mjs).
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "crypto";
import { writeFileSync, mkdirSync, rmSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { TOOL_DEFS, callTool, type EditorContext } from "./tools";

const AUTH_HEADER = "x-claude-code-ide-authorization";
const DEFAULT_PROTOCOL = "2025-03-26";

export interface IdeServerOptions {
  ctx: EditorContext;
  workspaceFolders: string[];
  ideName?: string;
  log?: (msg: string) => void;
}

export class IdeServer {
  readonly authToken = randomUUID();
  port = 0;
  private wss?: WebSocketServer;
  private clients = new Set<WebSocket>();
  private lockPath = "";

  constructor(private opts: IdeServerOptions) {}

  private log(m: string) {
    this.opts.log?.(m);
  }

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      // ponytail: port 0 lets the OS pick a free port (mac/linux ephemeral range
      // sits inside the 10000-65535 the CLI expects). Range-restrict if a sandbox blocks it.
      const wss = new WebSocketServer({
        host: "127.0.0.1",
        port: 0,
        verifyClient: (info, cb) => {
          // Reject anyone without the matching token (CVE-2025-52882).
          if (info.req.headers[AUTH_HEADER] === this.authToken) cb(true);
          else cb(false, 401, "Unauthorized");
        },
      });
      this.wss = wss;
      wss.on("listening", () => {
        const addr = wss.address();
        this.port = typeof addr === "object" && addr ? addr.port : 0;
        try {
          this.writeLockFile();
        } catch (e) {
          reject(e);
          return;
        }
        this.log(`listening on 127.0.0.1:${this.port}`);
        resolve(this.port);
      });
      wss.on("error", reject);
      wss.on("connection", (ws) => this.onConnection(ws));
    });
  }

  private onConnection(ws: WebSocket) {
    this.clients.add(ws);
    this.log("Claude connected");
    ws.on("message", (data) => this.onMessage(ws, data.toString()));
    ws.on("close", () => {
      this.clients.delete(ws);
      this.log("Claude disconnected");
    });
    ws.on("error", () => this.clients.delete(ws));
  }

  private async onMessage(ws: WebSocket, raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.method === undefined) return; // a response to something we sent — ignore
    const isRequest = msg.id !== undefined && msg.id !== null;
    this.log(`recv ${msg.method}`);

    try {
      switch (msg.method) {
        case "initialize":
          this.reply(ws, msg.id, {
            protocolVersion: msg.params?.protocolVersion || DEFAULT_PROTOCOL,
            capabilities: { tools: {} },
            serverInfo: { name: this.opts.ideName ?? "Obsidian", version: "0.1.0" },
          });
          return;
        case "tools/list":
          this.reply(ws, msg.id, { tools: TOOL_DEFS });
          return;
        case "tools/call": {
          const result = await callTool(this.opts.ctx, msg.params?.name, msg.params?.arguments ?? {});
          this.reply(ws, msg.id, result);
          return;
        }
        case "ping":
          this.reply(ws, msg.id, {});
          return;
        default:
          // notifications/initialized and other notifications need no reply.
          if (isRequest) this.replyError(ws, msg.id, -32601, `Method not found: ${msg.method}`);
          return;
      }
    } catch (e: any) {
      if (isRequest) this.replyError(ws, msg.id, -32603, e?.message ?? "Internal error");
    }
  }

  private reply(ws: WebSocket, id: any, result: any) {
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }
  private replyError(ws: WebSocket, id: any, code: number, message: string) {
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
  }

  /** Push a notification (e.g. selection_changed) to every connected client. */
  broadcast(method: string, params: any) {
    if (this.clients.size === 0) return;
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params });
    for (const ws of this.clients) if (ws.readyState === ws.OPEN) ws.send(payload);
  }

  hasClients() {
    return this.clients.size > 0;
  }

  private writeLockFile() {
    const root = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    const dir = join(root, "ide");
    mkdirSync(dir, { recursive: true });
    this.lockPath = join(dir, `${this.port}.lock`);
    writeFileSync(
      this.lockPath,
      JSON.stringify({
        pid: process.pid,
        workspaceFolders: this.opts.workspaceFolders,
        ideName: this.opts.ideName ?? "Obsidian",
        transport: "ws",
        authToken: this.authToken,
      })
    );
  }

  stop() {
    for (const ws of this.clients) {
      try {
        ws.close();
      } catch {}
    }
    this.clients.clear();
    this.wss?.close();
    this.wss = undefined;
    if (this.lockPath) {
      try {
        rmSync(this.lockPath);
      } catch {}
      this.lockPath = "";
    }
  }
}
