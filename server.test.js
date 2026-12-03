"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { config, createServer, translate } = require("./server");

test("headless bridge translates messages, tools, errors and streamed terminal states", async t => {
  let mode = "text"; let captured;
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    captured = { headers: req.headers, body: JSON.parse(Buffer.concat(chunks)) };
    if (mode === "native-json") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ id: "resp_native", object: "response", output: [] })); return; }
    if (mode === "refused") { res.writeHead(403); res.end("private account details"); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = data => res.write(`data: ${JSON.stringify(data)}\r\n\r\n`);
    if (mode === "broken") { send({ type: "response.output_text.delta", item_id: "m1", delta: "partial" }); res.end(); return; }
    if (mode === "tool") {
      send({ type: "response.output_item.added", item: { type: "function_call", id: "fc1", call_id: "call_persistent", name: "shell" } });
      send({ type: "response.function_call_arguments.delta", item_id: "fc1", delta: '{"cmd":"pwd"}' });
      send({ type: "response.output_item.done", item: { type: "function_call", id: "fc1", call_id: "call_persistent", arguments: '{"cmd":"pwd"}' } });
      send({ type: "response.completed", response: { usage: { input_tokens: 17, output_tokens: 9 } } });
    } else {
      send({ type: "response.output_text.delta", item_id: "m1", delta: "OK" });
      send({ type: mode === "limited" ? "response.incomplete" : "response.completed", response: { output: [{ type: "message", id: "m1", content: [{ type: "output_text", text: "OK" }] }], usage: { input_tokens: 10, output_tokens: 2 } } });
    }
    res.end();
  });
  upstream.listen(0, "127.0.0.1"); await once(upstream, "listening");
  const cfg = { ...config({ XINGCHI_API_KEY: "test-key", PROXY_API_KEY: "local-test" }), base: `http://127.0.0.1:${upstream.address().port}/v1` };
  const proxy = createServer(cfg); proxy.listen(0, "127.0.0.1"); await once(proxy, "listening");
  t.after(() => { proxy.shutdown(); upstream.closeAllConnections(); upstream.close(); });
  const url = `http://127.0.0.1:${proxy.address().port}`;
  const body = { model: "gpt-6.1-terra", max_tokens: 100, messages: [{ role: "user", content: "hello" }] };
  const post = (data = body, path = "/v1/messages") => fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer local-test" }, body: JSON.stringify(data) });
  assert.equal((await fetch(url + "/health")).status, 200);
  assert.equal((await fetch(url + "/v1/models")).status, 401);
  const response = await post(); assert.equal(response.status, 200);
  const result = await response.json(); assert.equal(result.content[0].text, "OK"); assert.equal(result.content.length, 1);
  assert.equal(captured.body.model, "gpt-6.1-terra"); assert.equal(captured.headers.authorization, "Bearer test-key");
  assert.equal(captured.headers.originator, "codex_cli_rs"); assert.equal(captured.body.store, false);
  mode = "tool";
  const tool = await (await post()).json(); assert.equal(tool.content[0].id, "call_persistent"); assert.deepEqual(tool.content[0].input, { cmd: "pwd" }); assert.equal(tool.stop_reason, "tool_use");
  await post({ ...body, messages: [{ role: "assistant", content: tool.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "call_persistent", content: "C:/" }] }] });
  assert.equal(captured.body.input[0].call_id, "call_persistent"); assert.equal(captured.body.input[1].call_id, "call_persistent");
  const stream = await (await post({ ...body, stream: true })).text();
  assert.match(stream, /event: message_start/); assert.match(stream, /call_persistent/); assert.match(stream, /input_json_delta/); assert.match(stream, /event: message_stop/);
  mode = "limited"; assert.equal((await (await post()).json()).stop_reason, "max_tokens");
  mode = "broken"; assert.equal((await post()).status, 502);
  const interrupted = await (await post({ ...body, stream: true })).text(); assert.match(interrupted, /event: error/); assert.doesNotMatch(interrupted, /event: message_stop/);
  mode = "refused"; const refused = await post({ ...body, stream: true }); assert.equal(refused.status, 403); assert.doesNotMatch(await refused.text(), /private account/);
  assert.ok((await (await post(body, "/v1/messages/count_tokens")).json()).input_tokens > 0);
  assert.equal((await post({ ...body, max_tokens: 0 })).status, 400);
  assert.equal((await post({ ...body, messages: [{ role: "user", content: [{ type: "document" }] }] })).status, 400);
  mode = "native-json";
  const nativeBody = { model: "gpt-6-luna", input: "hello", tools: [{ type: "custom", name: "exec", format: { type: "text" } }], reasoning: { effort: "high" }, stream: false };
  const native = await post(nativeBody, "/v1/responses");
  assert.equal(native.status, 200); assert.equal((await native.json()).id, "resp_native"); assert.deepEqual(captured.body, nativeBody);
  mode = "text";
  const nativeStream = await post({ ...nativeBody, stream: true }, "/v1/responses");
  assert.match(nativeStream.headers.get("content-type"), /text\/event-stream/);
  assert.match(await nativeStream.text(), /response.completed/);
  mode = "refused"; assert.equal((await post(nativeBody, "/v1/responses")).status, 403);
});

test("client choice generates protocol-specific settings without upstream secrets", () => {
  const { connection } = require("./setup");
  const env = { PORT: "8790", XINGCHI_MODEL: "gpt-6-luna", PROXY_API_KEY: "local-password", XINGCHI_API_KEY: "upstream-secret" };
  const oc = connection("opencode", env);
  assert.equal(oc.data.providers["xingchi-proxy"].settings.baseURL, "http://127.0.0.1:8790/v1");
  assert.match(oc.data.providers["xingchi-proxy"].package, /responses$/);
  assert.match(connection("codex", env).text, /wire_api = "responses"/);
  assert.equal(connection("claude", env).data.env.ANTHROPIC_MODEL, "gpt-6-luna");
  assert.equal(connection("custom", env).data.endpoints.responses, "/v1/responses");
  assert.equal(connection("proxy-only", env).filename, undefined);
  for (const client of ["opencode", "codex", "claude", "custom"]) assert.doesNotMatch(JSON.stringify(connection(client, env)), /upstream-secret/);
  assert.throws(() => connection("unknown", env), /Unknown client/);
});

test("configuration and stateless translation", () => {
  assert.throws(() => config({ HOST: "0.0.0.0" }), /PROXY_API_KEY/);
  assert.throws(() => config({ PORT: "invalid" }), /PORT/);
  const cfg = config({});
  const payload = translate({ model: "claude-sonnet-5", max_tokens: 50, messages: [{ role: "user", content: "hello" }], tools: [{ name: "shell", input_schema: { type: "object" } }], tool_choice: { type: "any", disable_parallel_tool_use: true } }, cfg);
  assert.equal(payload.model, cfg.model); assert.equal(payload.tool_choice, "required"); assert.equal(payload.parallel_tool_calls, false);
});
