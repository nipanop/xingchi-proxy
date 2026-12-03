"use strict";
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const forbidden = /(^|\/)(\.env(?:\..+)?|connections\.local|proxy\.log|auth\.json|claude-settings\.local\.json)(\/|$)/;
const secret = /(?:nvapi-[A-Za-z0-9_-]{32,}|sk-[A-Za-z0-9_-]{32,}|xpl_[a-fA-F0-9]{32,}|gh[pousr]_[A-Za-z0-9]{30,})/;
for (const file of files) {
  if (file !== ".env.example" && forbidden.test(file)) throw new Error(`Private runtime file tracked: ${file}`);
  if (secret.test(fs.readFileSync(file, "utf8"))) throw new Error(`Credential pattern found in ${file}`);
}
const exe = "dist/XingchiProxy.exe";
if (fs.existsSync(exe)) {
  const bytes = fs.readFileSync(exe);
  if (secret.test(bytes.toString("latin1"))) throw new Error("Credential pattern found in executable");
  for (const value of [process.env.USERPROFILE, process.env.HOME].filter(v => v && v.length > 3)) {
    for (const candidate of [value, value.replaceAll("\\", "/")]) {
      if (bytes.includes(Buffer.from(candidate)) || bytes.includes(Buffer.from(candidate, "utf16le"))) throw new Error("Local build profile path found in executable");
    }
  }
}
console.log(`Privacy scan passed: ${files.length} tracked files${fs.existsSync(exe) ? " and Windows executable" : ""}.`);
