"use strict";
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline/promises");

const clients = ["opencode", "codex", "claude", "custom", "proxy-only"];

function connection(client, env = process.env) {
  const port = Number(env.PORT || 8789);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  const baseURL = `http://127.0.0.1:${port}`;
  const model = env.XINGCHI_MODEL || "gpt-6.1-sol";
  const token = env.PROXY_API_KEY || "local";
  if (client === "opencode") return { filename: "opencode.json", data: {
    $schema: "https://opencode.ai/config.json",
    providers: { "xingchi-proxy": { name: "Xingchi Proxy", package: "@opencode/ai/providers/openai-compatible/responses", settings: { baseURL: baseURL + "/v1", apiKey: token }, models: { [model]: { name: model } } } },
  }, help: `Merge the providers entry into your OpenCode configuration, then select xingchi-proxy/${model}.` };
  if (client === "codex") return { filename: "codex.config.toml", text:
    `model = ${JSON.stringify(model)}\nmodel_provider = "xingchi_proxy"\n\n[model_providers.xingchi_proxy]\nname = "Xingchi Proxy"\nbase_url = ${JSON.stringify(baseURL + "/v1")}\nwire_api = "responses"\nexperimental_bearer_token = ${JSON.stringify(token)}\n`,
    help: "Merge the provider block into your Codex config and select model_provider=xingchi_proxy. This file does not change your current default." };
  if (client === "claude") return { filename: "claude-settings.json", data: { env: {
    ANTHROPIC_BASE_URL: baseURL, ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
  } }, help: "Run claude --settings <generated file>. For headless use, add -p followed by your prompt." };
  if (client === "custom") return { filename: "connection.json", data: { baseURL: baseURL + "/v1", model, apiKey: token, endpoints: { responses: "/v1/responses", messages: "/v1/messages", models: "/v1/models", health: "/health" }, protocols: ["OpenAI Responses", "Anthropic Messages"] }, help: "Configure your application's Responses or Messages client with these settings. Chat Completions is not supported." };
  if (client === "proxy-only") return { help: `No client configuration generated. Proxy address: ${baseURL}` };
  throw new Error("Unknown client. Choose " + clients.join(", "));
}

async function main() {
  const envFile = path.join(__dirname, ".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  else if (!process.env.XINGCHI_API_KEY && !process.env.XINGCHI_GPT6_API_KEY) {
    console.log("Set your key in .env (copy .env.example) before starting the proxy.");
  }
  const flag = process.argv.indexOf("--client");
  let client = flag >= 0 ? process.argv[flag + 1] : null;
  if (!client) {
    if (!process.stdin.isTTY) throw new Error("Headless setup needs --client opencode|codex|claude|custom|proxy-only");
    console.log("Choose what connects to your Xingchi proxy:\n1. OpenCode\n2. Codex\n3. Claude Code\n4. Custom app\n5. Proxy only");
    const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
    try { const answer = (await prompt.question("Choice [1]: ")).trim() || "1"; client = clients[Number(answer) - 1] || answer.toLowerCase(); }
    finally { prompt.close(); }
  }
  const result = connection(client);
  if (result.filename) {
    const outputDir = path.join(__dirname, "connections.local", client);
    fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
    const output = path.join(outputDir, result.filename);
    if (fs.existsSync(output)) throw new Error(`Preserving existing ${output}. Move it aside to generate a new one.`);
    fs.writeFileSync(output, result.text || JSON.stringify(result.data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log("Generated private connection settings: " + output);
  }
  console.log(result.help);
  console.log("Start headless: node background.js\nSupervised headless: docker compose up -d --build");
  console.log("Your installed client settings were not modified.");
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { connection, main };
