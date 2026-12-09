import { recoverMessageAddress } from "viem";
import { runOperatingReport } from "@mercery/workers";

interface Env {
  DB?: D1Database;
  CHAIN_ID: string;
  RPC_URL: string;
  TOKEN_ADDRESS: string;
  KERNEL_ADDRESS?: string;
  DEPLOY_BLOCK?: string;
  EXPLORER_URL: string;
  CONFIRMATIONS: string;
  ALLOWED_ORIGINS: string;
  INPUT_LIMIT_BYTES: string;
  SESSION_SECRET?: string;
  WORKER_AUTH_SECRET?: string;
}

const services = [
  { id: "operating-report", businessId: 1, business: "Analytics enterprise", name: "Operating report", version: "report-1.0.0", priceUnits: "120000", price: "0.120000 tUSD8", description: "Deterministic totals, category summaries, duplicate detection, anomaly flags and downloadable HTML/JSON.", input: "CSV/JSON up to 10,000 rows; date, category, amount, description", output: "JSON and HTML report with input/output SHA-256 digests" },
  { id: "normalize-csv", businessId: 2, business: "Data preparation enterprise", name: "Normalize transaction data", version: "normalize-1.0.0", priceUnits: "45000", price: "0.045000 tUSD8", description: "Schema validation, explicit date/amount normalization and duplicate removal with a transformation manifest.", input: "CSV/JSON up to 10,000 rows", output: "Normalized JSON and manifest" },
  { id: "assurance-check", businessId: 3, business: "Assurance enterprise", name: "Independent assurance", version: "assurance-1.0.0", priceUnits: "25000", price: "0.025000 tUSD8", description: "Recomputes totals and checks required fields and manifest consistency.", input: "Normalized artifact and manifest", output: "Machine-readable findings and result hash" }
];

const now = () => new Date().toISOString();
const json = (data: unknown, status = 200, origin = "*") => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "access-control-allow-origin": origin, "access-control-allow-headers": "content-type, authorization, idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS" } });
const digest = async (text: string) => { const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)); return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join(""); };
const id = () => crypto.randomUUID();

export default { async fetch(request: Request, env: Env): Promise<Response> {
  const requestOrigin = request.headers.get("origin") ?? "";
  const allowedOrigins = env.ALLOWED_ORIGINS === "*" ? ["*"] : env.ALLOWED_ORIGINS.split(",").map(value => value.trim()).filter(Boolean);
  const origin = allowedOrigins.includes("*") ? "*" : (allowedOrigins.includes(requestOrigin) ? requestOrigin : (allowedOrigins[0] ?? ""));
  if (requestOrigin && !allowedOrigins.includes("*") && !allowedOrigins.includes(requestOrigin)) return json({ error: "origin_not_allowed" }, 403, origin);
  if (request.method === "OPTIONS") return json({}, 204, origin);
  const url = new URL(request.url);
  try {
    if (url.pathname === "/v1/health" && request.method === "GET") return json({ ok: true, service: "mercery-api", now: now(), chainId: Number(env.CHAIN_ID), kernelAddress: env.KERNEL_ADDRESS ?? null, deployBlock: env.DEPLOY_BLOCK ?? null }, 200, origin);
    if (url.pathname === "/v1/network" && request.method === "GET") return json(await network(env), 200, origin);
    if (url.pathname === "/v1/services" && request.method === "GET") return json({ services }, 200, origin);
    if (url.pathname === "/v1/auth/challenge" && request.method === "POST") return json(await createChallenge(request, env), 200, origin);
    if (url.pathname === "/v1/auth/verify" && request.method === "POST") return json(await verifyChallenge(request, env), 200, origin);
    if (url.pathname === "/v1/jobs/report" && request.method === "POST") return json(await reportJob(request, env), 200, origin);
    if (url.pathname === "/v1/evidence" && request.method === "GET") return json({ chainId: Number(env.CHAIN_ID), token: env.TOKEN_ADDRESS, kernel: env.KERNEL_ADDRESS ?? null, explorer: env.EXPLORER_URL, confirmations: Number(env.CONFIRMATIONS), services }, 200, origin);
    return json({ error: "not_found", message: "MERCERY API route not found" }, 404, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unexpected error";
    return json({ error: "request_failed", message }, message.includes("invalid") ? 400 : 500, origin);
  }
} };

async function network(env: Env) {
  const response = await fetch(env.RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
  const chainHex = (await response.json() as { result?: string }).result;
  const observedChainId = Number.parseInt(chainHex ?? "0x0", 16);
  return { chainId: observedChainId, rpcUrl: env.RPC_URL, token: env.TOKEN_ADDRESS, explorer: env.EXPLORER_URL, gasToken: "tQDAY", tokenDecimals: 6, canonical: observedChainId === Number(env.CHAIN_ID) };
}

async function createChallenge(request: Request, env: Env) {
  const body = await request.json() as { address?: string };
  if (!body.address || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) throw new Error("invalid wallet address");
  const challengeId = id(); const message = `MERCERY login\nAddress: ${body.address.toLowerCase()}\nChain: ${env.CHAIN_ID}\nChallenge: ${challengeId}`; const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  if (env.DB) await env.DB.prepare("INSERT INTO challenges (id,wallet_address,message,expires_at) VALUES (?,?,?,?)").bind(challengeId, body.address.toLowerCase(), message, expiresAt).run();
  return { challengeId, message, expiresAt };
}

async function verifyChallenge(request: Request, env: Env) {
  const body = await request.json() as { challengeId?: string; address?: `0x${string}`; signature?: `0x${string}` };
  if (!body.challengeId || !body.address || !body.signature) throw new Error("invalid challenge payload");
  const challenge = env.DB ? await env.DB.prepare("SELECT * FROM challenges WHERE id = ? AND used_at IS NULL").bind(body.challengeId).first<{ message: string; wallet_address: string; expires_at: string }>() : null;
  if (!challenge || new Date(challenge.expires_at).getTime() < Date.now()) throw new Error("challenge expired or unknown");
  const recovered = await recoverMessageAddress({ message: challenge.message, signature: body.signature });
  if (recovered.toLowerCase() !== challenge.wallet_address.toLowerCase() || recovered.toLowerCase() !== body.address.toLowerCase()) throw new Error("signature address mismatch");
  const userId = id(); const sessionId = id(); const expiresAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  if (env.DB) { await env.DB.prepare("UPDATE challenges SET used_at = ? WHERE id = ?").bind(now(), body.challengeId).run(); await env.DB.prepare("INSERT OR IGNORE INTO users (id,wallet_address,created_at) VALUES (?,?,?)").bind(userId, recovered.toLowerCase(), now()).run(); await env.DB.prepare("INSERT INTO sessions (id,user_id,wallet_address,expires_at,created_at) VALUES (?,?,?,?,?)").bind(sessionId, userId, recovered.toLowerCase(), expiresAt, now()).run(); }
  return { sessionId, walletAddress: recovered, expiresAt };
}

async function reportJob(request: Request, env: Env) {
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > Number(env.INPUT_LIMIT_BYTES || 2_000_000)) throw new Error("input exceeds configured limit");
  const body = JSON.parse(text) as { input?: string; inputType?: "csv" | "json"; orderId?: string; ownerAddress?: string };
  if (!body.input) throw new Error("input is required");
  const result = await runOperatingReport(body.input, body.inputType ?? "csv");
  const jobId = id();
  if (env.DB) { await env.DB.prepare("INSERT INTO jobs (id,order_id,service_version_id,state,input_digest,output_digest,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(jobId, body.orderId ?? null, "report-1.0.0", "completed", result.inputDigest, result.outputDigest, now(), now()).run(); await env.DB.prepare("INSERT INTO artifacts (id,job_id,owner_address,content_type,size_bytes,digest,body,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(id(), jobId, body.ownerAddress ?? "public-sample", "application/json", JSON.stringify(result).length, result.outputDigest, JSON.stringify(result), now()).run(); }
  return { jobId, state: "completed", artifact: result };
}

