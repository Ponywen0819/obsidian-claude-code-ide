import { App, Modal } from "obsidian";

export interface DiffModalOpts {
  tabName: string;
  oldContent: string;
  newContent: string;
  onAccept: () => Promise<void> | void;
  onReject: () => void;
}

export class DiffModal extends Modal {
  readonly tabName: string;
  onClosed?: () => void;
  private decided = false;

  constructor(app: App, private opts: DiffModalOpts) {
    super(app);
    this.tabName = opts.tabName;
  }

  onOpen() {
    this.titleEl.setText(this.opts.tabName || "Proposed changes");
    const body = this.contentEl.createDiv({ cls: "claude-diff-body" });
    for (const row of lineDiff(this.opts.oldContent, this.opts.newContent)) {
      const sign = row.kind === "add" ? "+ " : row.kind === "del" ? "- " : "  ";
      body.createDiv({ cls: `claude-diff-line claude-diff-${row.kind}`, text: sign + row.text });
    }
    const buttons = this.contentEl.createDiv({ cls: "claude-diff-buttons" });
    buttons.createEl("button", { text: "Reject" }).onclick = () => this.close();
    buttons.createEl("button", { text: "Keep", cls: "mod-cta" }).onclick = async () => {
      this.decided = true;
      await this.opts.onAccept();
      this.close();
    };
  }

  onClose() {
    this.contentEl.empty();
    if (!this.decided) this.opts.onReject(); // ESC / click-outside / Reject all count as reject
    this.onClosed?.();
  }
}

interface Row {
  kind: "eq" | "add" | "del";
  text: string;
}

// ponytail: O(n*m) LCS line diff — fine for notes; swap in a diff lib if files get huge.
function lineDiff(a: string, b: string): Row[] {
  const x = a.split("\n");
  const y = b.split("\n");
  const n = x.length;
  const m = y.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);

  const rows: Row[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      rows.push({ kind: "eq", text: x[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rows.push({ kind: "del", text: x[i++] });
    } else {
      rows.push({ kind: "add", text: y[j++] });
    }
  }
  while (i < n) rows.push({ kind: "del", text: x[i++] });
  while (j < m) rows.push({ kind: "add", text: y[j++] });
  return rows;
}
