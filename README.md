# Xingchi Proxy

A standalone, headless proxy for Xingchi with a client selection menu.
Supports native OpenAI Responses requests and translated Anthropic Messages.
No browser, desktop app, Python, registry
access, npm dependencies, or credentials bundled in the source.

## Windows executable (no Node.js installation needed)

Download the Windows ZIP from this repository's **Releases**, extract it into
a writable folder, and double-click `XingchiProxy.exe`.

1. Enter **your own** Xingchi key at the hidden prompt on first launch.
2. Choose OpenCode, Codex, Claude Code, a custom app, or proxy only.
3. Use the generated connection settings for your chosen client.
4. The proxy starts in the background; press Enter to close the setup window.

Keys are stored locally in `.env` beside the executable. Client connection
files are under `connections.local`. Neither belongs in a shared download.
The executable includes Node.js; it requires no npm installation or browser.
It is currently an unsigned Windows x64 portable application, not an installer.

```powershell
.\XingchiProxy.exe --setup
.\XingchiProxy.exe --setup --client opencode
.\XingchiProxy.exe --background
.\XingchiProxy.exe --serve
.\XingchiProxy.exe --status
.\XingchiProxy.exe --help
```

`--background` prints its process ID and stop command. It does not install a
Windows service or startup task. Docker Compose remains the supervised option.
The default port is 8789; change `PORT` in `.env` if it is already occupied.

Build from source with Node.js 26:

```sh
node --test
node build.js
```

The build creates `dist/XingchiProxy.exe` and a SHA-256 checksum using Node's
single executable application support. Only `server.js`, `setup.js`, and
`app.js` are bundled. Private settings are read at runtime, never embedded.
To test the executable as well, set `TEST_EXE=dist/XingchiProxy.exe` in the
environment and run `node --test executable.test.js`.

## Choose your client

Run `npm run setup` or `node setup.js`:

```text
Choose what connects to your Xingchi proxy:
1. OpenCode
2. Codex
3. Claude Code
4. Custom app
5. Proxy only
```

The menu generates private connection settings under `connections.local/`.
It does not edit installed clients or switch your default model. Multiple
clients can connect to the same proxy. To automate setup without a terminal:

```sh
node setup.js --client opencode
node setup.js --client codex
node setup.js --client custom
node setup.js --client proxy-only
```

Choose `claude` only when you want Claude Code integration. OpenCode and Codex
use `/v1/responses` directly, preserving their original tool definitions and
Responses payload. Custom apps can use either protocol. Chat Completions is
not implemented. Setting `XINGCHI_BASE_URL` chooses the upstream server;
the menu chooses the downstream client configuration.

Configure `.env` first so generated connection files use your port and proxy
password. Generated files contain the local proxy password, not the upstream
Xingchi key, and must stay private. The setup command preserves existing files.
The generated URLs assume the client runs on the same machine as the proxy;
change them to your HTTPS proxy URL for a remote client.

## Local setup

Requires Node.js 22.9 or newer (latest Node 22 LTS recommended).

1. Copy `.env.example` to `.env`.
2. Set `XINGCHI_API_KEY` to your Xingchi key. Optionally set a separate
   `XINGCHI_ASTRA_API_KEY`. Each person running a copy supplies their own key.
3. Set `PROXY_API_KEY` to a random local password.
4. Run `npm start` from this directory, or run
   `node --env-file-if-exists=.env server.js`.
5. Check `http://127.0.0.1:8789/health`. `configured: true` means a key is
   configured; it does not assert that the provider has balance or is available.

Existing environment variables take precedence over `.env`. The bridge defaults
to port 8789. Choose another `PORT` when the old proxy is already running.
This package does not change the old proxy or your Claude settings automatically.

## Run headless

On Windows, Linux, or macOS:

```sh
node background.js
```

The launcher detaches the server, hides its Windows console, writes output to
`proxy.log`, and prints a PID and a stop command. Confirm `/health` after launch:
a printed PID alone does not guarantee the port was available. This manual
launcher does not install startup tasks or automatically restart the process.
For supervised operation and automatic restarts, use Docker Compose:

```sh
docker compose up -d --build
docker compose logs -f
docker compose down
```

Set a nonempty `PROXY_API_KEY` in `.env` before using Compose. The container
listens on all its interfaces, while Compose publishes only the host's loopback
address. Compose restarts it unless explicitly stopped, including after a Docker
daemon restart. Docker itself must be installed and running. If serving another
machine, use an HTTPS reverse proxy and configure Claude's base URL accordingly.

## Claude Code

Merge the following `env` entries into Claude Code settings, or pass a separate
settings JSON file with `claude --settings path/to/settings.json`:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:8789",
    "ANTHROPIC_AUTH_TOKEN": "your-PROXY_API_KEY",
    "ANTHROPIC_MODEL": "gpt-6.1-sol",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "gpt-6.1-sol",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "gpt-6.1-sol",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "gpt-6.1-sol"
  }
}
```

Claude Code can itself run without a UI:

```sh
claude -p "Explain the current project" --output-format json
```

The proxy does not execute tools. Claude Code owns permissions and tool execution.
Claude model aliases map to `XINGCHI_MODEL`; explicit `gpt-*` ids are preserved.
Models containing `astra` use the dedicated key when provided. There are no silent
fallbacks to unrelated gateways. This bridge sends the Codex client headers
required by the existing Xingchi integration; gateway acceptance depends on its
current rules and your account entitlement.

## Behavior and limits

- `/v1/responses`: native JSON/SSE relay with original Responses fields and tools.
- `/v1/messages`: streaming SSE and ordinary JSON responses, text, user images,
  custom function tools, tool choice, parallel calls, usage and token-limit stops.
- Tool IDs are preserved in the protocol, so conversations survive proxy restarts
  and work across multiple instances without a global ID cache.
- `/v1/messages/count_tokens`: local estimate of serialized material divided by
  three, **not an exact tokenizer**. Image token accounting is approximate.
- `/v1/models`: configured model plus common GPT model IDs; this is configuration,
  not a live entitlement check.
- Authentication accepts `Authorization: Bearer ...` or `x-api-key`.
  `/health` remains public and never returns credentials.
- Request body limit: 20 MiB. Body receive timeout: 60 seconds. Upstream/total
  request timeout: 300 seconds by default. Disconnects abort upstream generation.
- Streams send heartbeat events once upstream headers arrive. Pre-header errors
  retain HTTP status; failures after streaming begins emit an Anthropic error.
  Truncated upstream streams cannot masquerade as successful empty turns.
- No automatic request replay, provider fallbacks, credential discovery, or
  prompt/body logging. Logs contain request IDs, selected models and status only.
- Thinking history is omitted; reasoning summaries are not exposed. PDF/document,
  built-in server tools, audio, prompt caching, stop sequences and Anthropic
  extended-thinking controls are not implemented. Unsupported content fails with
  an error instead of silently dropping it.
- Upstream error bodies are not exposed because they can contain account details.
  HTTP status is preserved; upstream runtime failures return 502.
- Background `proxy.log` needs external rotation for prolonged use; Docker's log
  rotation is configured in Compose.

## Test and share

```sh
npm test
```

Tests use a local mock upstream and spend no API credits. Share the supplied ZIP
or these source files and `.env.example`. Do not share `.env`, `connections.local`, logs, personal
Claude settings, or the parent directory's old backups and credentials.
