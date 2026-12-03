"use strict";
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline/promises");
const { Writable } = require("node:stream");
const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const { isSea } = require("node:sea");
const { config, createServer } = require("./server");
const setup = require("./setup");

const root = isSea() ? path.dirname(process.execPath) : __dirname;
function load() { const file = path.join(root, ".env"); if (fs.existsSync(file)) process.loadEnvFile(file); }
async function initialize() {
  load();
  if (process.env.XINGCHI_API_KEY || process.env.XINGCHI_GPT6_API_KEY) return;
  if (!process.stdin.isTTY) throw new Error("Create .env with XINGCHI_API_KEY before using headless mode.");
  if (fs.existsSync(path.join(root, ".env"))) throw new Error("Existing .env has no key. Edit it before continuing; the file was preserved.");
  console.log("First-time setup. Your key stays in .env on this computer.");
  process.stdout.write("Xingchi API key (hidden): ");
  const silent = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const prompt = readline.createInterface({ input: process.stdin, output: silent, terminal: true });
  let key;
  try { key = (await prompt.question("")).trim(); } finally { prompt.close(); process.stdout.write("\n"); }
  if (!key || /[\r\n\s#"'`]/.test(key)) throw new Error("Invalid key. Use a single key without spaces or quotes.");
  const token = randomBytes(24).toString("hex");
  fs.writeFileSync(path.join(root, ".env"), `XINGCHI_API_KEY=${key}\nPROXY_API_KEY=${token}\nHOST=127.0.0.1\nPORT=8789\nXINGCHI_MODEL=gpt-6.1-sol\n`, { flag: "wx", mode: 0o600 });
  process.env.XINGCHI_API_KEY = key; process.env.PROXY_API_KEY = token;
  console.log("Private configuration saved. Do not share .env or connections.local.");
}
function serve() {
  load(); const cfg = config();
  if (!cfg.key && !cfg.astraKey) throw new Error("No Xingchi key configured. Run setup first.");
  const server = createServer(cfg);
  server.on("error", error => { console.error(error.code || "Server error"); process.exitCode = 1; });
  server.listen(cfg.port, cfg.host, () => console.log(`Xingchi Proxy listening on ${cfg.host}:${cfg.port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.shutdown());
}
async function background() {
  load(); const cfg = config();
  if (!cfg.key && !cfg.astraKey) throw new Error("No Xingchi key configured. Run setup first.");
  const log = fs.openSync(path.join(root, "proxy.log"), "a");
  const args = isSea() ? ["--serve"] : [path.join(root, "app.js"), "--serve"];
  const child = spawn(process.execPath, args, { cwd: root, detached: true, windowsHide: true, stdio: ["ignore", log, log] });
  fs.closeSync(log);
  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  child.unref();
  console.log(`Background process PID ${child.pid}. Log: ${path.join(root, "proxy.log")}`);
  console.log(`Windows stop command: taskkill /PID ${child.pid}`);
  await new Promise(resolve => setTimeout(resolve, 600));
  if (child.exitCode !== null) throw new Error("Background process exited. Check proxy.log (the port may already be in use).");
  const health = await fetch(`http://127.0.0.1:${cfg.port}/health`, { signal: AbortSignal.timeout(5000) });
  if (!health.ok) throw new Error("Proxy health check failed");
  console.log(`Health check passed: http://127.0.0.1:${cfg.port}/health`);
}
async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log("Xingchi Proxy\nDouble-click: setup, choose a client, then start headless.\n--setup [--client opencode|codex|claude|custom|proxy-only]\n--serve       Run in the foreground\n--background  Start without a console window\n--status      Check local health\n--version     Print version"); return;
  }
  if (args.includes("--version")) { console.log("Xingchi Proxy 1.2.0"); return; }
  if (args.includes("--serve")) { serve(); return; }
  if (args.includes("--status")) { load(); console.log(JSON.stringify(await (await fetch(`http://127.0.0.1:${config().port}/health`, { signal: AbortSignal.timeout(5000) })).json())); return; }
  if (args.includes("--background")) { await background(); return; }
  if (args.length && !args.includes("--setup")) throw new Error("Unknown command. Use --help.");
  console.log("Xingchi Proxy — choose your client, run headless.");
  await initialize(); await setup.main();
  if (!args.includes("--setup")) {
    await background();
    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
    try { await prompt.question("Proxy is running. Press Enter to close this window. "); } finally { prompt.close(); }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
