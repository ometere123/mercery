import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createHandler } from "./server.mjs";
import { paidJobSubmission } from "../../apps/web/public/developer/example.mjs";

const call = (method, params, id = 1) => ({ jsonrpc: "2.0", method, params, id });
async function ready(options) {
  const handle = createHandler(options);
  await handle(call("initialize", { protocolVersion: "2025-06-18" }));
  await handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  return handle;
}

test("stdio handshake, discovery and invalid JSON preserve message framing", () => {
  const run = spawnSync(process.execPath, [new URL("./server.mjs", import.meta.url).pathname], {
    input: [
      "{bad json", JSON.stringify(call("initialize", { protocolVersion: "2025-06-18" })),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify(call("tools/list", {}, 2)),
    ].join("\n") + "\n", encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const [parseError, init, list, extra] = run.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(extra, undefined);
  assert.equal(parseError.error.code, -32700);
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(list.id, 2);
  assert.equal(list.result.tools.length, 4);
  assert(list.result.tools.every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));
});

test("allowlist rejects unknown tools and supplied URLs, credentials or methods", async () => {
  const calls = [];
  const handle = await ready({ request: async (url, options) => {
    calls.push({ url, options });
    return Response.json({ chainId: 44005 });
  } });
  for (const params of [
    { name: "mercery_network", arguments: { url: "http://127.0.0.1" } },
    { name: "mercery_network", arguments: { method: "POST", token: "fake" } },
    { name: "mercery_artifact", arguments: {} },
    { name: "constructor", arguments: {} },
  ]) assert.equal((await handle(call("tools/call", params))).error.code, -32602);
  assert.equal(calls.length, 0);
  const payload = await handle(call("tools/call", { name: "mercery_network" }));
  assert.equal(JSON.parse(payload.result.content[0].text).chainId, 44005);
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.credentials, "omit");
  assert.deepEqual(calls[0].options.headers, { Accept: "application/json" });
  assert.match(calls[0].url, /\/v1\/network$/);
});

test("real HTTP redirects stay blocked and oversized bodies are withheld", async t => {
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    if (req.url === "/v1/health") { res.writeHead(302, { Location: "/private" }).end(); return; }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify("x".repeat(70_000)));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const handle = await ready({ baseUrl: `http://127.0.0.1:${server.address().port}` });
  for (const name of ["mercery_health", "mercery_services"]) {
    assert.equal((await handle(call("tools/call", { name }))).result.isError, true);
  }
  assert.deepEqual(paths, ["/v1/health", "/v1/services"]);
  assert.throws(() => createHandler({ baseUrl: "https://user:secret@host.example" }));
  assert.throws(() => createHandler({ baseUrl: "http://host.example" }));
});

test("OpenAPI references resolve and every operation has a unique identifier", () => {
  const spec = JSON.parse(readFileSync(new URL("../../apps/web/public/developer/openapi.json", import.meta.url)));
  const operations = new Set();
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const op of Object.values(methods)) {
      assert(op.operationId && !operations.has(op.operationId));
      operations.add(op.operationId);
      for (const [, name] of path.matchAll(/\{(.*?)\}/g)) {
        assert(op.parameters.some(parameter => parameter.in === "path" && parameter.name === name && parameter.required));
      }
      if (/\/v1\/(financial|jobs|artifacts|approvals|commercial)\b/.test(path)) {
        assert.deepEqual(op.security, [{ walletSession: [] }]);
      }
    }
  }
  for (const [, name] of JSON.stringify(spec).matchAll(/#\/components\/schemas\/([A-Za-z]+)/g)) assert(spec.components.schemas[name]);
  assert(operations.size >= 30);
});

test("paid request builder preserves the original input bytes and deterministic key", () => {
  const orderId = "0x" + "1".repeat(64);
  const fundingTxHash = "0x" + "2".repeat(64);
  const input = "date,category,amount\r\n2026-12-10,treasury,0.10\r\n";
  const args = { orderId, fundingTxHash, input, serviceId: "operating-report", inputType: "csv" };
  const request = paidJobSubmission(args);
  assert.deepEqual(JSON.parse(request.body), args);
  assert.equal(request.key, `service-${orderId.slice(2)}`);
  assert.deepEqual(paidJobSubmission(args), request);
});
