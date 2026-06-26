import esbuild from "esbuild";
import process from "node:process";
import builtins from "builtin-modules";
import { rename } from "node:fs/promises";

const prod = process.argv.includes("production");

// esbuild emits the bundled CSS (xterm + our styles) next to the JS as main.css;
// Obsidian loads styles.css, so rename it after each build.
const cssRename = {
  name: "css-to-styles",
  setup(build) {
    build.onEnd(async () => {
      await rename("main.css", "styles.css").catch(() => {});
    });
  },
};

const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "cjs",
  target: "es2020",
  // node, not browser: `ws` exposes only the client WebSocket under its "browser"
  // export condition — WebSocketServer lives in the node entry. Obsidian runs in
  // Electron's renderer, so node resolution is correct here anyway.
  platform: "node",
  external: [
    "obsidian",
    "electron",
    "node-pty",
    "@codemirror/view",
    "@codemirror/state",
    "@codemirror/language",
    ...builtins,
  ],
  sourcemap: prod ? false : "inline",
  minify: prod,
  outfile: "main.js",
  plugins: [cssRename],
});

if (prod) {
  await ctx.rebuild();
  await ctx.dispose();
} else {
  await ctx.watch();
  console.log("watching…");
}
