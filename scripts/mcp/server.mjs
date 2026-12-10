#!/usr/bin/env node
// Dependency-free MCP stdio adapter. Exposes only public Worker metadata.
import { pathToFileURL } from "node:url";

const production = "https://mercery-api.delealufejoel.workers.dev";
const routes = Object.freeze({
  mercery_health: ["/v1/health", "Read MERCERY Worker health and declared capabilities."],
  mercery_network: ["/v1/network", "Read the observed Aevum chain and token configuration."],
  mercery_services: ["/v1/services", "List public service versions and indicative prices."],
  mercery_evidence: ["/v1/evidence", "Read public deployment evidence metadata."],
});
const supportedVersions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const limit = 64 * 1024;
const tools = Object.entries(routes).map(([name, [, description]]) => ({
  name, description, inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
}));
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

function apiOrigin(value) {
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Expected a bare Worker origin.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new Error("Use HTTPS or a loopback HTTP Worker.");
  }
  return url.origin;
}

async function readPublic(request, origin, path) {
  const response = await request(origin + path, {
    method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
    headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok || !response.headers.get("content-type")?.toLowerCase().includes("application/json") || !response.body) {
    await response.body?.cancel();
    throw new Error("Worker response unavailable");
  }
  const reader = response.body.getReader();
  const buffers = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error("Worker response too large");
      buffers.push(value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(buffers).toString("utf8"));
}

export function createHandler({ baseUrl = production, request = fetch } = {}) {
  const origin = apiOrigin(baseUrl);
  let phase = "new";
  let calls = [];
  return async function handle(message) {
    const id = message?.id;
    const hasId = isObject(message) && Object.hasOwn(message, "id");
    const validId = typeof id === "string" || Number.isSafeInteger(id);
    const result = value => ({ jsonrpc: "2.0", id, result: value });
    const error = (code, text) => ({ jsonrpc: "2.0", id: validId ? id : null, error: { code, message: text } });
    if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string" || (hasId && !validId)) {
      return error(-32600, "Invalid request");
    }
    const { method, params } = message;
    if (!hasId) {
      if (method === "notifications/initialized" && phase === "starting") phase = "ready";
      return;
    }
    if (method === "initialize") {
      if (phase !== "new" || !isObject(params) || typeof params.protocolVersion !== "string") return error(-32602, "Invalid initialization");
      phase = "starting";
      const protocolVersion = supportedVersions.includes(params.protocolVersion) ? params.protocolVersion : supportedVersions[0];
      return result({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mercery-public", version: "1.0.0" } });
    }
    if (method === "ping") return result({});
    if (phase !== "ready") return error(-32002, "Initialize the MCP session first");
    if (method === "tools/list") return result({ tools });
    if (method !== "tools/call") return error(-32601, "Method not found");
    if (!isObject(params) || typeof params.name !== "string" || !Object.hasOwn(routes, params.name) ||
        (params.arguments !== undefined && (!isObject(params.arguments) || Object.keys(params.arguments).length !== 0))) {
      return error(-32602, "Unknown tool or unexpected arguments");
    }
    const now = Date.now();
    calls = calls.filter(time => time > now - 60_000);
    if (calls.length >= 30) return error(-32000, "Public tool rate limit reached");
    calls.push(now);
    try {
      const payload = await readPublic(request, origin, routes[params.name][0]);
      return result({ content: [{ type: "text", text: JSON.stringify(payload) }] });
    } catch {
      return result({ isError: true, content: [{ type: "text", text: "Public Worker metadata is temporarily unavailable." }] });
    }
  };
}

async function serve() {
  const handle = createHandler({ baseUrl: process.env.MERCERY_MCP_API_URL });
  const write = async value => {
    if (value && !process.stdout.write(JSON.stringify(value) + "\n")) await new Promise(resolve => process.stdout.once("drain", resolve));
  };
  let pending = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (pending.length + end - start > limit) throw new Error("MCP input frame exceeds 64 KiB.");
      pending = Buffer.concat([pending, chunk.subarray(start, end)]);
      if (newline < 0) break;
      const line = pending.toString("utf8").trim();
      pending = Buffer.alloc(0);
      start = newline + 1;
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); }
      catch {
        await write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        continue;
      }
      await write(await handle(message));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  serve().catch(() => { process.stderr.write("MERCERY MCP stopped because of invalid configuration or input.\n"); process.exitCode = 1; });
}
