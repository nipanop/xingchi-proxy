"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const log = fs.openSync(path.join(__dirname, "proxy.log"), "a");
const child = spawn(process.execPath, ["--env-file-if-exists=.env", "server.js"], {
  cwd: __dirname, detached: true, windowsHide: true, stdio: ["ignore", log, log],
});
child.on("error", error => { console.error(error.message); process.exitCode = 1; });
child.on("spawn", () => {
  console.log(`Started PID ${child.pid}. Check /health and proxy.log to confirm startup.`);
  console.log(`Stop on Windows: taskkill /PID ${child.pid}; Linux/macOS: kill ${child.pid}`);
  child.unref();
});
fs.closeSync(log);
