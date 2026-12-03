"use strict";
const http = require("node:http");
const { randomUUID, timingSafeEqual } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

function config(env = process.env) {
  const number = (key, fallback) => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid ${key}`);
    return value;
  };
  const base = new URL(env.XINGCHI_BASE_URL || "https://api.xingchiapi.com/v1");
  if (!["http:", "https:"].includes(base.protocol)) throw new Error("Invalid upstream protocol");
  const host = env.HOST || "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host) && !env.PROXY_API_KEY)
    throw new Error("PROXY_API_KEY is required when listening beyond localhost");
  return {
    host, port: number("PORT", 8789), base: base.href.replace(/\/$/, ""),
    key: env.XINGCHI_API_KEY || env.XINGCHI_GPT6_API_KEY || "",
    astraKey: env.XINGCHI_ASTRA_API_KEY || "", token: env.PROXY_API_KEY || "",
    model: env.XINGCHI_MODEL || "gpt-6.1-sol",
    timeout: number("UPSTREAM_TIMEOUT_MS", 300000),
    maxBody: number("MAX_BODY_BYTES", 20971520),
  };
}

function fail(status, message, type = "invalid_request_error") {
  return Object.assign(new Error(message), { status, type });
}
function input(messages) {
  const result = [];
  for (const message of messages) {
    if (!["user", "assistant"].includes(message.role)) throw fail(400, "Invalid message role");
    const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
    if (!Array.isArray(blocks)) throw fail(400, "Message content must be text or an array");
    for (const b of blocks) {
      if (b.type === "text") result.push({ role: message.role, content: b.text });
      else if (b.type === "tool_use") result.push({ type: "function_call", call_id: b.id, name: b.name, arguments: JSON.stringify(b.input || {}) });
      else if (b.type === "tool_result") result.push({ type: "function_call_output", call_id: b.tool_use_id,
        output: typeof b.content === "string" ? b.content : JSON.stringify(b.content || []) });
      else if (b.type === "image" && message.role === "user") {
        const source = b.source || {};
        const image = source.type === "url" ? source.url : source.type === "base64" ? `data:${source.media_type};base64,${source.data}` : null;
        if (!image) throw fail(400, "Unsupported image source");
        result.push({ role: "user", content: [{ type: "input_image", image_url: image }] });
      } else if (!["thinking", "redacted_thinking"].includes(b.type)) throw fail(400, `Unsupported content block: ${b.type}`);
    }
  }
  return result;
}
function translate(body, cfg) {
  if (!Array.isArray(body.messages) || !body.messages.length) throw fail(400, "messages must be a nonempty array");
  if (!Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1) throw fail(400, "max_tokens must be a positive integer");
  const requested = body.model || cfg.model;
  const model = /^(claude-|fable|opus|sonnet|haiku|xingchi|auto)/.test(requested) ? cfg.model : requested;
  if (!/^gpt-[a-zA-Z0-9.-]+$/.test(model)) throw fail(400, "Unsupported model id");
  if (body.stop_sequences?.length) throw fail(400, "stop_sequences is not supported by this Responses bridge");
  const payload = { model, input: input(body.messages), stream: true, store: false, max_output_tokens: body.max_tokens };
  if (body.system) payload.instructions = typeof body.system === "string" ? body.system : body.system.map(b => b.text || "").join("\n\n");
  if (body.tools?.length) {
    payload.tools = body.tools.map(t => {
      if (!t.name || !t.input_schema) throw fail(400, "Only custom function tools are supported");
      return { type: "function", name: t.name, description: t.description || "", parameters: t.input_schema };
    });
    const choice = body.tool_choice;
    payload.tool_choice = choice?.type === "tool" ? { type: "function", name: choice.name } : choice?.type === "any" ? "required" : choice?.type === "none" ? "none" : "auto";
    payload.parallel_tool_calls = !choice?.disable_parallel_tool_use;
  }
  return payload;
}

async function* events(response) {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = await response.json();
    yield { type: data.status === "incomplete" ? "response.incomplete" : "response.completed", response: data };
    return;
  }
  let buffer = "";
  const decoder = new TextDecoder();
  function parse(frame) {
    const data = frame.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trimStart()).join("\n");
    return !data || data === "[DONE]" ? null : JSON.parse(data);
  }
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n");
    if (buffer.length > 8388608) throw fail(502, "Upstream event exceeds size limit", "api_error");
    let end;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
      const event = parse(frame); if (event) yield event;
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) { const event = parse(buffer); if (event) yield event; }
}

function createServer(cfg) {
  const active = new Set();
  const server = http.createServer(async (req, res) => {
    const requestId = randomUUID();
    const json = (status, data) => { res.writeHead(status, { "Content-Type": "application/json", "x-request-id": requestId }); res.end(JSON.stringify(data)); };
    if (req.url === "/health" && req.method === "GET") return json(200, { ok: true, configured: Boolean(cfg.key || cfg.astraKey) });
    const supplied = String(req.headers.authorization || "").replace(/^Bearer /i, "") || String(req.headers["x-api-key"] || "");
    if (cfg.token && (Buffer.byteLength(supplied) !== Buffer.byteLength(cfg.token) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(cfg.token))))
      return json(401, { type: "error", error: { type: "authentication_error", message: "Invalid proxy credential" } });
    if (req.url === "/v1/models" && req.method === "GET") return json(200, { data: [cfg.model, "gpt-6-astra", "gpt-6-luna", "gpt-6.1-terra"].filter((v,i,a) => a.indexOf(v) === i).map(id => ({ id, type: "model", display_name: id, created_at: "2026-01-01T00:00:00Z" })), has_more: false });
    if (req.method !== "POST" || !["/v1/responses", "/v1/messages", "/v1/messages/count_tokens"].includes(req.url)) return json(404, { type: "error", error: { type: "not_found_error", message: "Unknown endpoint" } });
    const controller = new AbortController(); active.add(controller);
    controller.signal.addEventListener("abort", () => { if (!req.complete) req.destroy(); }, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error("Upstream timeout")), cfg.timeout);
    res.on("close", () => { if (!res.writableEnded) controller.abort(new Error("Client disconnected")); });
    let heartbeat;
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > cfg.maxBody) throw fail(413, "Request body exceeds size limit"); chunks.push(chunk); }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw fail(400, "Invalid JSON"); }
      if (!body || typeof body !== "object") throw fail(400, "Invalid request object");
      if (req.url === "/v1/responses") {
        const model = body.model || cfg.model;
        if (typeof model !== "string" || !/^gpt-[a-zA-Z0-9.-]+$/.test(model)) throw fail(400, "Unsupported model id");
        const key = model.includes("astra") ? cfg.astraKey || cfg.key : cfg.key;
        if (!key) throw fail(503, "Upstream API key is not configured", "api_error");
        const upstream = await fetch(cfg.base + "/responses", {
          method: "POST", signal: controller.signal,
          headers: { "Content-Type": "application/json", Accept: body.stream ? "text/event-stream" : "application/json", Authorization: `Bearer ${key}`, originator: "codex_cli_rs", "User-Agent": "codex_cli_rs/0.170.0", version: "0.170.0" },
          body: JSON.stringify({ ...body, model }),
        });
        if (!upstream.ok) { await upstream.body?.cancel(); throw fail(upstream.status, `Xingchi returned HTTP ${upstream.status}`, "api_error"); }
        if (!upstream.body) throw fail(502, "Empty upstream response", "api_error");
        res.writeHead(upstream.status, { "Content-Type": upstream.headers.get("content-type") || "application/json", "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "x-request-id": requestId });
        await pipeline(Readable.fromWeb(upstream.body), res, { signal: controller.signal });
        console.log(JSON.stringify({ requestId, model, protocol: "responses", status: upstream.status }));
        return;
      }
      if (req.url.endsWith("count_tokens")) return json(200, { input_tokens: Math.max(1, Math.ceil(JSON.stringify({ system: body.system, messages: body.messages, tools: body.tools }).length / 3)) });
      const payload = translate(body, cfg);
      const key = payload.model.includes("astra") ? cfg.astraKey || cfg.key : cfg.key;
      if (!key) throw fail(503, "Upstream API key is not configured", "api_error");
      const upstream = await fetch(cfg.base + "/responses", { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", Authorization: `Bearer ${key}`, originator: "codex_cli_rs", "User-Agent": "codex_cli_rs/0.170.0", version: "0.170.0" }, body: JSON.stringify(payload) });
      if (!upstream.ok) {
        await upstream.body?.cancel();
        throw fail(upstream.status, `Xingchi returned HTTP ${upstream.status}`, upstream.status === 401 || upstream.status === 403 ? "authentication_error" : "api_error");
      }
      const streaming = body.stream === true;
      const write = (event, data) => { if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
      const content = []; const items = new Map(); let terminal; let usage = {}; let next = 0;
      const message = { id: "msg_" + randomUUID().replaceAll("-", ""), type: "message", role: "assistant", model: body.model || payload.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } };
      if (streaming) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "x-request-id": requestId });
        write("message_start", { type: "message_start", message });
        heartbeat = setInterval(() => write("ping", { type: "ping" }), 10000);
      }
      function start(id, block) {
        if (items.has(id)) return items.get(id);
        const state = { index: next++, block, closed: false, args: "" }; items.set(id, state); content.push(block);
        if (streaming) write("content_block_start", { type: "content_block_start", index: state.index, content_block: block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} } });
        return state;
      }
      function close(state) { if (state && !state.closed) { state.closed = true; if (streaming) write("content_block_stop", { type: "content_block_stop", index: state.index }); } }
      for await (const event of events(upstream)) {
        if (event.type === "response.output_item.added" && event.item?.type === "function_call") start(event.item.id || event.item.call_id, { type: "tool_use", id: event.item.call_id || event.item.id, name: event.item.name, input: {} });
        if (event.type === "response.output_text.delta") {
          const state = start(event.item_id || "text", { type: "text", text: "" }); state.block.text += event.delta || "";
          if (streaming) write("content_block_delta", { type: "content_block_delta", index: state.index, delta: { type: "text_delta", text: event.delta || "" } });
        }
        if (event.type === "response.function_call_arguments.delta") {
          const state = items.get(event.item_id); if (!state) throw fail(502, "Tool arguments arrived before their tool definition", "api_error");
          state.args += event.delta || "";
          if (streaming) write("content_block_delta", { type: "content_block_delta", index: state.index, delta: { type: "input_json_delta", partial_json: event.delta || "" } });
        }
        if (event.type === "response.output_item.done" && event.item?.type === "function_call") {
          const item = event.item; const state = start(item.id || item.call_id, { type: "tool_use", id: item.call_id || item.id, name: item.name, input: {} });
          if (!state.args && item.arguments) { state.args = item.arguments; if (streaming) write("content_block_delta", { type: "content_block_delta", index: state.index, delta: { type: "input_json_delta", partial_json: state.args } }); }
          state.block.input = JSON.parse(state.args || "{}"); close(state);
        }
        if (["error", "response.failed"].includes(event.type)) throw fail(502, "Xingchi reported a failed response", "api_error");
        if (["response.completed", "response.incomplete"].includes(event.type)) {
          terminal = event.type; usage = event.response?.usage || {};
          for (const item of event.response?.output || []) {
            if (item.type === "message") {
              const text = (item.content || []).filter(c => c.type === "output_text").map(c => c.text).join("");
              if (text && !items.has(item.id || "text")) { const state = start(item.id || "text", { type: "text", text }); if (streaming) write("content_block_delta", { type: "content_block_delta", index: state.index, delta: { type: "text_delta", text } }); }
            } else if (item.type === "function_call" && !items.has(item.id || item.call_id)) {
              const state = start(item.id || item.call_id, { type: "tool_use", id: item.call_id || item.id, name: item.name, input: JSON.parse(item.arguments || "{}") });
              if (streaming) write("content_block_delta", { type: "content_block_delta", index: state.index, delta: { type: "input_json_delta", partial_json: item.arguments || "{}" } });
            }
          }
          break;
        }
      }
      if (!terminal) throw fail(502, "Upstream stream ended without a terminal response", "api_error");
      for (const state of items.values()) { if (state.block.type === "tool_use" && state.args) state.block.input = JSON.parse(state.args); close(state); }
      message.content = content; message.usage = { input_tokens: usage.input_tokens || 0, output_tokens: usage.output_tokens || 0 };
      message.stop_reason = terminal === "response.incomplete" ? "max_tokens" : content.some(b => b.type === "tool_use") ? "tool_use" : "end_turn";
      if (streaming) { write("message_delta", { type: "message_delta", delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: message.usage }); write("message_stop", { type: "message_stop" }); res.end(); }
      else json(200, message);
      console.log(JSON.stringify({ requestId, model: payload.model, status: 200 }));
    } catch (error) {
      const status = controller.signal.aborted ? 504 : error.status || 502;
      const data = { type: "error", error: { type: error.type || "api_error", message: controller.signal.aborted ? "Request timed out or disconnected" : error.status ? error.message : "Invalid or interrupted upstream response" } };
      if (!res.destroyed) { if (res.headersSent) { res.write(`event: error\ndata: ${JSON.stringify(data)}\n\n`); res.end(); } else json(status, data); }
      console.error(JSON.stringify({ requestId, status }));
    } finally { clearTimeout(timeout); clearInterval(heartbeat); active.delete(controller); }
  });
  server.headersTimeout = 30000;
  server.requestTimeout = 60000;
  server.shutdown = () => { for (const controller of active) controller.abort(); server.close(); server.closeAllConnections(); };
  return server;
}
if (require.main === module) {
  try {
    const cfg = config(); const server = createServer(cfg);
    server.on("error", error => { console.error(error.code || "Server error"); process.exitCode = 1; });
    server.listen(cfg.port, cfg.host, () => console.log(`Xingchi proxy listening on ${cfg.host}:${cfg.port}`));
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.shutdown());
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { config, createServer, translate, events };
