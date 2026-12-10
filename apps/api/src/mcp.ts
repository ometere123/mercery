type McpEnv = {
  DB?: D1Database;
  CHAIN_ID: string;
  RPC_URL: string;
  TOKEN_ADDRESS: string;
  KERNEL_ADDRESS?: string;
  DEPLOY_BLOCK?: string;
  EXPLORER_URL: string;
  CONFIRMATIONS: string;
};
type Rpc = <T>(method: string, params: unknown[]) => Promise<T>;
type Principal = { userId: string; walletAddress: string; sessionId: string };
type Json = Record<string, unknown>;

const MAX_BODY = 64 * 1024;
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const buckets = new Map<string, number[]>();
const tools = [
  tool("mercery_health", "Read Worker health and declared capabilities."),
  tool("mercery_network", "Read Aevum chain, token, kernel and explorer configuration."),
  tool("mercery_services", "List the built-in public service catalog."),
  tool("mercery_registry", "List externally published immutable service versions.", { businessId: { type: "string" }, after: { type: "string" } }),
  tool("mercery_clearing_preview", "Calculate deterministic gross, net and residual clearing for an obligation graph.", { obligations: { type: "array", items: { type: "object" } } }),
  tool("mercery_verify_transaction", "Verify a successful canonical Aevum transaction receipt and optional participants.", { txHash: { type: "string" } }),
  tool("mercery_verify_artifact", "Verify artifact SHA-256, byte count and canonical content binding.", { content: { type: "string" }, digest: { type: "string" }, sizeBytes: { type: "integer" } }),
  tool("mercery_financial_report", "Read a tenant-scoped balanced financial report; requires a Mercery wallet session.", { businessId: { type: "integer" } }),
  tool("mercery_approvals", "Read tenant-scoped owner approval requests; requires a Mercery wallet session.", { businessId: { type: "integer" } }),
  tool("mercery_recover_job", "Inspect a tenant-scoped durable job and protected artifact metadata.", { id: { type: "string" } }),
  tool("mercery_recover_purchase", "Inspect a tenant-scoped supplier purchase recovery record.", { id: { type: "string" } }),
  tool("mercery_procurement_prepare", "Inspect a tenant-scoped autonomous procurement checkpoint.", { orderId: { type: "string" } }),
];

function tool(name: string, description: string, properties: Json = {}) {
  const privateTool = ["mercery_financial_report", "mercery_approvals", "mercery_recover_job", "mercery_recover_purchase", "mercery_procurement_prepare"].includes(name);
  return {
    name, description,
    inputSchema: { type: "object", properties, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: !privateTool },
  };
}

function response(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization, mcp-session-id",
    "access-control-allow-methods": "GET,POST,OPTIONS", "vary": "Origin",
  }});
}
function ok(id: string | number | null, value: unknown) { return { jsonrpc: "2.0", id, result: value }; }
function fail(id: string | number | null, code: number, message: string) { return { jsonrpc: "2.0", id, error: { code, message } }; }
function object(value: unknown): value is Json { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function bounded(value: unknown, max = 160) { return typeof value === "string" && value.length <= max; }
function hex32(value: unknown): value is `0x${string}` { return typeof value === "string" && /^0x[0-9a-f]{64}$/i.test(value); }
function address(value: unknown): value is `0x${string}` { return typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value); }
function integer(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
async function sha256(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function auth(request: Request, env: McpEnv): Promise<Principal> {
  const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{32,256})$/)?.[1];
  if (!token || !env.DB) throw new Error("authentication_required");
  const tokenDigest = await sha256(token);
  const row = await env.DB.prepare(`SELECT s.id AS session_id,s.user_id,s.wallet_address
    FROM session_credentials c JOIN sessions s ON s.id=c.session_id
    WHERE c.token_digest=? AND s.revoked_at IS NULL AND s.expires_at>? LIMIT 1`).bind(tokenDigest, new Date().toISOString())
    .first<{ session_id: string; user_id: string; wallet_address: string }>();
  if (!row) throw new Error("session_invalid_or_expired");
  return { sessionId: row.session_id, userId: row.user_id, walletAddress: row.wallet_address.toLowerCase() };
}
function rateLimit(request: Request, principal?: Principal) {
  const key = principal?.walletAddress ?? request.headers.get("cf-connecting-ip") ?? "anonymous";
  const current = Date.now();
  const recent = (buckets.get(key) ?? []).filter(value => value > current - 60_000);
  if (recent.length >= 60) return false;
  recent.push(current); buckets.set(key, recent); return true;
}
function jsonArgs(params: unknown) {
  if (!object(params) || typeof params.name !== "string") throw new Error("invalid_tool_call");
  if (params.arguments !== undefined && !object(params.arguments)) throw new Error("invalid_tool_arguments");
  return params.arguments as Json | undefined ?? {};
}
function requireDb(env: McpEnv) { if (!env.DB) throw new Error("database_unavailable"); return env.DB; }
function network(env: McpEnv) { return { chainId: Number(env.CHAIN_ID), token: env.TOKEN_ADDRESS, kernel: env.KERNEL_ADDRESS ?? null,
  explorer: env.EXPLORER_URL, confirmations: Number(env.CONFIRMATIONS), deployBlock: env.DEPLOY_BLOCK ? Number(env.DEPLOY_BLOCK) : null,
  asset: { symbol: "tUSD8", decimals: 6 } }; }
function publicServices() { return [
  { id: "operating-report", businessId: 1, name: "Operating report", priceUnits: "120000" },
  { id: "normalize-csv", businessId: 2, name: "Normalize transaction data", priceUnits: "45000" },
  { id: "assurance-check", businessId: 3, name: "Independent assurance", priceUnits: "25000" },
]; }
async function registry(env: McpEnv, args: Json) {
  const db = requireDb(env); const businessId = args.businessId === undefined ? null : String(args.businessId);
  const after = args.after === undefined ? null : String(args.after);
  if ((businessId !== null && !/^[1-9][0-9]{0,15}$/.test(businessId)) || (after !== null && !hex32(after))) throw new Error("invalid_registry_filter");
  const rows = await db.prepare(`SELECT service_id,business_id,slug,version,manifest,published_at FROM external_service_versions
    WHERE chain_id=? AND kernel=? AND (? IS NULL OR business_id=?) AND service_id>? ORDER BY service_id LIMIT 21`)
    .bind(Number(env.CHAIN_ID), String(env.KERNEL_ADDRESS ?? "").toLowerCase(), businessId, businessId, after ?? "").all<Record<string, string>>();
  const services = rows.results.slice(0, 20).map(row => ({ serviceId: row.service_id, businessId: row.business_id, slug: row.slug,
    version: row.version, manifest: JSON.parse(row.manifest), publishedAt: row.published_at }));
  return { services, nextCursor: rows.results.length > 20 ? services.at(-1)?.serviceId ?? null : null };
}
async function clearing(args: Json) {
  if (!Array.isArray(args.obligations) || args.obligations.length === 0 || args.obligations.length > 128) throw new Error("invalid_obligation_graph");
  const balances = new Map<string, bigint>(); let gross = 0n;
  for (const row of args.obligations) {
    if (!object(row) || !address(row.debtor) || !address(row.creditor) || typeof row.amount !== "string" || !/^[1-9][0-9]{0,30}$/.test(row.amount) || row.debtor.toLowerCase() === row.creditor.toLowerCase()) throw new Error("invalid_obligation");
    const amount = BigInt(row.amount); gross += amount;
    balances.set(row.debtor.toLowerCase(), (balances.get(row.debtor.toLowerCase()) ?? 0n) - amount);
    balances.set(row.creditor.toLowerCase(), (balances.get(row.creditor.toLowerCase()) ?? 0n) + amount);
  }
  const debtors = [...balances].filter(([, value]) => value < 0n).map(([wallet, value]) => ({ wallet, amount: -value }));
  const creditors = [...balances].filter(([, value]) => value > 0n).map(([wallet, value]) => ({ wallet, amount: value }));
  const transfers: { from: string; to: string; amount: string }[] = [];
  for (const debtor of debtors) for (const creditor of creditors) {
    const amount = debtor.amount < creditor.amount ? debtor.amount : creditor.amount;
    if (amount === 0n) continue;
    transfers.push({ from: debtor.wallet, to: creditor.wallet, amount: amount.toString() });
    debtor.amount -= amount; creditor.amount -= amount;
  }
  const residual = transfers.reduce((sum, row) => sum + BigInt(row.amount), 0n);
  return { gross: gross.toString(), residual: residual.toString(), transferVolumeReduction: (gross - residual).toString(), transfers };
}
async function financial(env: McpEnv, principal: Principal, args: Json) {
  const businessId = args.businessId; if (!integer(businessId) || businessId < 1) throw new Error("invalid_business_id");
  const db = requireDb(env);
  const business = await db.prepare("SELECT owner_address FROM businesses WHERE id=?").bind(businessId).first<{ owner_address: string }>();
  if (!business || business.owner_address.toLowerCase() !== principal.walletAddress) throw new Error("tenant_access_denied");
  const rows = await db.prepare(`SELECT j.account,j.direction,j.amount_units,j.category,j.created_at,j.source_tx,j.source_event_name,j.decision_id
    FROM journal_entries j JOIN decision_records d ON d.id=j.decision_id WHERE j.business_id=? AND d.sequence>0 ORDER BY j.created_at,j.id LIMIT 10000`).bind(businessId).all<Record<string, string>>();
  let debit = 0n, credit = 0n; const categories = new Map<string, { debits: bigint; credits: bigint }>();
  for (const row of rows.results) { const amount = BigInt(row.amount_units); const total = categories.get(row.category) ?? { debits: 0n, credits: 0n };
    if (row.direction === "debit") { debit += amount; total.debits += amount; } else { credit += amount; total.credits += amount; } categories.set(row.category, total); }
  const head = await db.prepare("SELECT sequence,last_hash FROM financial_chain_heads WHERE business_id=?").bind(businessId).first<{ sequence: number; last_hash: string | null }>();
  return { businessId, asset: { token: env.TOKEN_ADDRESS, symbol: "tUSD8", decimals: 6 }, totals: { debits: debit.toString(), credits: credit.toString(), balanced: debit === credit },
    categories: Object.fromEntries([...categories].map(([key, value]) => [key, { debits: value.debits.toString(), credits: value.credits.toString() }])), head: head ?? { sequence: 0, last_hash: null }, recordCount: new Set(rows.results.map(row => row.decision_id)).size };
}
async function privateRows(env: McpEnv, principal: Principal, table: "approvals" | "jobs" | "purchases", args: Json) {
  const db = requireDb(env); const id = String(args.id ?? "");
  if (!bounded(id, 128)) throw new Error("invalid_resource_id");
  if (table === "approvals") {
    const businessId = args.businessId; if (!integer(businessId)) throw new Error("invalid_business_id");
    const business = await db.prepare("SELECT owner_address FROM businesses WHERE id=?").bind(businessId).first<{ owner_address: string }>();
    if (!business || business.owner_address.toLowerCase() !== principal.walletAddress) throw new Error("tenant_access_denied");
    return (await db.prepare("SELECT id,business_id,status,reason_code,terms_json,created_at,approved_at FROM owner_approval_requests WHERE business_id=? ORDER BY created_at DESC LIMIT 100").bind(businessId).all()).results;
  }
  if (table === "jobs") {
    const row = await db.prepare(`SELECT j.id,j.state,j.input_digest,j.output_digest,j.created_at,j.updated_at,p.role FROM jobs j
      JOIN job_participants p ON p.job_id=j.id WHERE j.id=? AND lower(p.wallet_address)=?`).bind(id, principal.walletAddress).first();
    if (!row) throw new Error("resource_not_found");
    const artifacts = await db.prepare("SELECT id,content_type,size_bytes,digest,created_at,expires_at FROM artifacts WHERE job_id=?").bind(id).all();
    return { job: row, artifacts: artifacts.results };
  }
  const row = await db.prepare(`SELECT w.purchase_id,w.state,w.delivery_hash,w.delivery_tx_hash,w.updated_at,p.role FROM supplier_purchase_workflows w
    JOIN job_participants p ON p.job_id=w.job_id WHERE w.purchase_id=? AND lower(p.wallet_address)=?`).bind(id, principal.walletAddress).first();
  if (!row) throw new Error("resource_not_found"); return row;
}

export async function handleMcp(request: Request, env: McpEnv, rpc: Rpc) {
  if (request.method === "GET") return response({ error: "streamable_http_post_required", message: "Use POST /mcp with a JSON-RPC message." }, 405);
  if (request.method !== "POST") return response({ error: "method_not_allowed" }, 405);
  const raw = await request.text(); if (raw.length > MAX_BODY) return response({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, 413);
  let message: unknown; try { message = JSON.parse(raw); } catch { return response(fail(null, -32700, "Parse error"), 400); }
  if (!object(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") return response(fail(null, -32600, "Invalid request"), 400);
  const id = (typeof message.id === "string" || Number.isSafeInteger(message.id)) ? message.id as string | number : null;
  if (message.id !== undefined && id === null) return response(fail(null, -32600, "Invalid request"), 400);
  if (message.method === "notifications/initialized" || message.method === "notifications/cancelled") return new Response(null, { status: 202 });
  if (message.method === "initialize") return response(ok(id, { protocolVersion: SUPPORTED_VERSIONS.includes(String((message.params as Json | undefined)?.protocolVersion)) ? String((message.params as Json).protocolVersion) : SUPPORTED_VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "mercery-remote", version: "0.2.0" } }));
  if (message.method === "ping") return response(ok(id, {}));
  if (message.method === "tools/list") return response(ok(id, { tools }));
  if (message.method !== "tools/call") return response(fail(id, -32601, "Method not found"), 404);
  let args: Json; try { args = jsonArgs(message.params); } catch (error) { return response(fail(id, -32602, error instanceof Error ? error.message : "Invalid arguments"), 400); }
  const name = String((message.params as Json).name); if (!tools.some(tool => tool.name === name)) return response(fail(id, -32602, "Unknown tool"), 400);
  let principal: Principal | undefined;
  if (["mercery_financial_report", "mercery_approvals", "mercery_recover_job", "mercery_recover_purchase", "mercery_procurement_prepare"].includes(name)) {
    try { principal = await auth(request, env); } catch (error) { return response(fail(id, -32001, error instanceof Error ? error.message : "Authentication required"), 401); }
  }
  if (!rateLimit(request, principal)) return response(fail(id, -32000, "Rate limit exceeded"), 429);
  try {
    let value: unknown;
    if (name === "mercery_health") value = { ok: true, service: "mercery-api", chainId: Number(env.CHAIN_ID), kernelAddress: env.KERNEL_ADDRESS ?? null, capabilities: tools.map(tool => tool.name) };
    else if (name === "mercery_network") value = network(env);
    else if (name === "mercery_services") value = { services: publicServices() };
    else if (name === "mercery_registry") value = await registry(env, args);
    else if (name === "mercery_clearing_preview") value = await clearing(args);
    else if (name === "mercery_verify_artifact") {
      if (typeof args.content !== "string" || args.content.length > 200_000 || typeof args.digest !== "string" || !/^[0-9a-f]{64}$/i.test(args.digest) || !integer(args.sizeBytes)) throw new Error("invalid_artifact_verification_input");
      const actual = await sha256(args.content); value = { verified: actual === args.digest.toLowerCase() && new TextEncoder().encode(args.content).byteLength === args.sizeBytes, digest: actual, sizeBytes: new TextEncoder().encode(args.content).byteLength };
    } else if (name === "mercery_verify_transaction") {
      if (!hex32(args.txHash)) throw new Error("invalid_transaction_hash");
      const receipt = await rpc<Json | null>("eth_getTransactionReceipt", [args.txHash]); const block = receipt?.blockHash ? await rpc<Json | null>("eth_getBlockByHash", [receipt.blockHash, false]) : null;
      const success = receipt?.status === "0x1" && Boolean(block?.hash) && block?.hash === receipt?.blockHash;
      value = { verified: success, success, receipt, canonicalBlock: block?.hash ?? null, explorer: `${env.EXPLORER_URL.replace(/\/$/, "")}/tx/${args.txHash}` };
    } else if (name === "mercery_financial_report") value = await financial(env, principal!, args);
    else if (name === "mercery_approvals") value = await privateRows(env, principal!, "approvals", args);
    else if (name === "mercery_recover_job") value = await privateRows(env, principal!, "jobs", args);
    else if (name === "mercery_recover_purchase") value = await privateRows(env, principal!, "purchases", args);
    else if (name === "mercery_procurement_prepare") {
      const db = requireDb(env); const orderId = String(args.orderId ?? ""); if (!bounded(orderId, 128)) throw new Error("invalid_order_id");
      const row = await db.prepare(`SELECT r.order_id,r.business_id,r.state_json,r.revision,r.next_run,o.facts_json,o.exception FROM commercial_runs r
        JOIN commercial_enrollments e ON e.order_id=r.order_id LEFT JOIN commercial_observations o ON o.order_id=r.order_id
        WHERE r.order_id=? AND lower(e.owner_address)=?`).bind(orderId, principal!.walletAddress).first<Json>();
      if (!row) throw new Error("resource_not_found"); value = { ...row, state: JSON.parse(String(row.state_json)), facts: row.facts_json ? JSON.parse(String(row.facts_json)) : null };
    } else throw new Error("tool_not_implemented");
    return response(ok(id, { content: [{ type: "text", text: JSON.stringify(value) }] }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Tool execution failed";
    return response(ok(id, { isError: true, content: [{ type: "text", text: message.replace(/private key|secret|token/gi, "credential") }] }));
  }
}
