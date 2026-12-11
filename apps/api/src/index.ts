import { externalRegistry, RegistryError } from "./service-registry";
import { parseTickProof, reconciledProcurement, type TickProof } from "./commercial-driver";
import { checkpointCommercialRun } from "./commercial-workflow";
import { advanceKernelIndex, latestIndexedKernelEvents } from "./kernel-event-index";
import { authorizeFinance, FinanceError, importIndexedFinance, ingestFinanceReceipt } from "./finance";
import { CommercialEnrollmentError, commercialPorts, enrollOwnerRun, getOwnerRunStatus, type CommercialChain } from "./commercial-adapter";
import { decodeEventLog, decodeFunctionData, decodeFunctionResult, encodeFunctionData, hashTypedData, keccak256, recoverAddress, recoverMessageAddress, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { runAssurance, runNormalization, runOperatingReport, SERVICE_VERSIONS, type ServiceArtifact } from "@mercery/workers";
import { canonicalJson, createDecisionRecord, decisionSignaturePayload, evaluateEnterprisePolicy, type DecisionBody, type DecisionRecord } from "@mercery/commerce";
import { handleMcp } from "./mcp";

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
  FINANCE_INDEX_IMPORT?: string;
  FINANCE_UNORDERED_IMPORT?: string;
  SERVICE_A_PRIVATE_KEY?: string;
  SERVICE_B_PRIVATE_KEY?: string;
  SERVICE_C_PRIVATE_KEY?: string;
  /** Optional debtor-side operator. It is usable only when the active V4 business points at it. */
  RELAYER_PRIVATE_KEY?: string;
  QUOTE_ASSURANCE_RECIPIENT?: string;
}

interface Principal { userId: string; walletAddress: string; sessionId: string }
interface IdempotencyRow {
  actor: string; key: string; request_digest: string; resource_id: string;
  state: string; response_json: string | null; lease_owner: string | null; lease_until: string | null;
}
interface JobRow {
  id: string; order_id: string | null; service_version_id: string; state: string;
  input_digest: string; output_digest: string | null; lease_owner: string | null;
  lease_until: string | null; created_at: string; updated_at: string;
  workflow_kind?: string; service_id?: string | null; funding_tx_hash?: string | null;
}
interface JsonRpcEnvelope<T> { result?: T; error?: { code: number; message: string } }
interface RpcTransaction { hash: string; from: string; to: string | null; nonce: string; blockNumber: string | null; blockHash: string | null; input?: `0x${string}` }
interface RpcLog { address: string; topics: `0x${string}`[]; data: `0x${string}`; logIndex: string; transactionHash?: string; blockNumber?: string; blockHash?: string }
interface RpcReceipt { transactionHash: string; status: string; blockNumber: string; blockHash: string; from?: string; to?: string | null; logs: RpcLog[] }

interface VerifiedFunding {
  orderId: `0x${string}`; quoteId: `0x${string}`; amount: bigint; blockNumber: bigint;
  blockHash: `0x${string}`; confirmations: number; receipt: RpcReceipt; tx: RpcTransaction;
  providerOwner: `0x${string}`; serviceHash: `0x${string}`; inputHash: `0x${string}`;
  orderStatus: number; fundedLogIndex: number; providerBusinessId: bigint; milestoneAmount: bigint;
  milestoneRecipient: `0x${string}`; deliveryDeadline: bigint; acceptanceWindow: bigint; deliveryHash: `0x${string}`;
}

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message = code) { super(message); }
}

const services = [
  { id: "operating-report", businessId: 1, business: "Analytics enterprise", name: "Operating report", version: SERVICE_VERSIONS.analytics, priceUnits: "120000", price: "0.120000 tUSD8", description: "Deterministic totals, category summaries, duplicate detection, anomaly flags and downloadable HTML/JSON.", input: "CSV/JSON up to 10,000 rows; date, category, amount, description", output: "JSON and HTML report with input/output SHA-256 digests" },
  { id: "normalize-csv", businessId: 2, business: "Data preparation enterprise", name: "Normalize transaction data", version: SERVICE_VERSIONS.normalization, priceUnits: "45000", price: "0.045000 tUSD8", description: "Schema validation, explicit date/amount normalization and duplicate removal with a transformation manifest.", input: "CSV/JSON up to 10,000 rows", output: "Normalized JSON and manifest" },
  { id: "assurance-check", businessId: 3, business: "Assurance enterprise", name: "Independent assurance", version: SERVICE_VERSIONS.assurance, priceUnits: "25000", price: "0.025000 tUSD8", description: "Recomputes totals and checks required fields and manifest consistency.", input: "Assurance evidence JSON", output: "Machine-readable findings and result hash" }
];

const serviceWorkerId: Record<string, "normalization" | "analytics" | "assurance"> = {
  "normalize-csv": "normalization", "operating-report": "analytics", "assurance-check": "assurance"
};

// Deliberately local ABI fragments: the service API verifies the deployed contract without coupling to generated app ABIs.
const serviceKernelAbi = [
  { type: "function", name: "quotes", stateMutability: "view", inputs: [{ name: "quoteId", type: "bytes32" }], outputs: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "deadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "milestoneRecipient", type: "address" },
    { name: "salt", type: "bytes32" }, { name: "funded", type: "bool" }
  ] },
  { type: "function", name: "orders", stateMutability: "view", inputs: [{ name: "orderId", type: "bytes32" }], outputs: [
    { name: "quoteId", type: "bytes32" }, { name: "payer", type: "address" }, { name: "providerBusinessId", type: "uint256" },
    { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" }, { name: "milestoneRecipient", type: "address" },
    { name: "released", type: "uint256" }, { name: "refunded", type: "uint256" }, { name: "deadline", type: "uint64" },
    { name: "acceptanceEnd", type: "uint64" }, { name: "inputHash", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" },
    { name: "deliveredAt", type: "uint64" }, { name: "status", type: "uint8" }, { name: "milestoneAccepted", type: "bool" }
  ] },
  { type: "function", name: "businesses", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [
    { name: "owner", type: "address" }, { name: "vault", type: "address" }, { name: "nameHash", type: "bytes32" },
    { name: "creditCap", type: "uint256" }, { name: "openExposure", type: "uint256" }, { name: "pendingExposure", type: "uint256" },
    { name: "operator", type: "address" }, { name: "operatorExpiry", type: "uint64" }, { name: "operatorPerPurchaseCap", type: "uint256" },
    { name: "operatorExposureCap", type: "uint256" }, { name: "operatorEpoch", type: "uint256" }, { name: "active", type: "bool" }
  ] },
  { type: "function", name: "purchases", stateMutability: "view", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [
    { name: "debtorBusinessId", type: "uint256" }, { name: "creditorBusinessId", type: "uint256" }, { name: "amount", type: "uint256" },
    { name: "dueDate", type: "uint64" }, { name: "acceptBy", type: "uint64" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceDeadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }, { name: "reservedAmount", type: "uint256" },
    { name: "resolutionAmount", type: "uint256" }, { name: "immediate", type: "bool" }, { name: "debtorResolutionApproved", type: "bool" },
    { name: "creditorResolutionApproved", type: "bool" }, { name: "status", type: "uint8" }
  ] },
  { type: "function", name: "quoteServicePermission", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }, { name: "serviceId", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "quoteRecipientPermission", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }, { name: "recipient", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "token", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "quoteDigest", stateMutability: "view", inputs: [{ name: "terms", type: "tuple", components: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
  ] }], outputs: [{ name: "digest", type: "bytes32" }] },
  { type: "function", name: "fundOrder", stateMutability: "nonpayable", inputs: [{ name: "quoteId", type: "bytes32" }, { name: "orderId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "fundOrderWithQuote", stateMutability: "nonpayable", inputs: [
    { name: "terms", type: "tuple", components: [
      { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
      { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
      { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
      { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
    ] }, { name: "signature", type: "bytes" }, { name: "orderId", type: "bytes32" }
  ], outputs: [{ name: "quoteId", type: "bytes32" }] },
  { type: "function", name: "submitDelivery", stateMutability: "nonpayable", inputs: [{ name: "orderId", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }], outputs: [] },
  { type: "event", name: "OrderFunded", anonymous: false, inputs: [
    { indexed: true, name: "orderId", type: "bytes32" }, { indexed: true, name: "quoteId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
  ] },
  { type: "event", name: "DeliverySubmitted", anonymous: false, inputs: [
    { indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "deliveryHash", type: "bytes32" }
  ] },
  { type: "function", name: "approvedSuppliers", stateMutability: "view", inputs: [{ name: "debtor", type: "uint256" }, { name: "creditor", type: "uint256" }, { name: "serviceId", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "businessOfOwner", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deliverPurchase", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }], outputs: [] },
  { type: "function", name: "commitPurchaseV2", stateMutability: "nonpayable", inputs: [
    { name: "purchaseId", type: "bytes32" }, { name: "debtorBusinessId", type: "uint256" }, { name: "creditorBusinessId", type: "uint256" },
    { name: "amount", type: "uint256" }, { name: "acceptBy", type: "uint64" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceWindow", type: "uint64" }, { name: "dueDate", type: "uint64" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "immediate", type: "bool" }
  ], outputs: [] },
  { type: "function", name: "acceptDeliveredPurchase", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [] },
  { type: "event", name: "PurchaseCommitted", anonymous: false, inputs: [
    { indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: true, name: "debtor", type: "uint256" },
    { indexed: true, name: "creditor", type: "uint256" }, { indexed: false, name: "amount", type: "uint256" }
  ] },
  { type: "event", name: "PurchaseDelivered", anonymous: false, inputs: [
    { indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: false, name: "deliveryHash", type: "bytes32" }
  ] },
  { type: "event", name: "PurchaseCancelled", anonymous: false, inputs: [
    { indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: false, name: "releasedExposure", type: "uint256" }, { indexed: false, name: "releasedReserve", type: "uint256" }
  ] },
  { type: "event", name: "PurchaseResolved", anonymous: false, inputs: [
    { indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: false, name: "payment", type: "uint256" }, { indexed: false, name: "discharged", type: "uint256" }
  ] },
  { type: "event", name: "ObligationAccepted", anonymous: false, inputs: [
    { indexed: true, name: "obligationId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
  ] },
  { type: "event", name: "DirectSettlement", anonymous: false, inputs: [
    { indexed: true, name: "obligationId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
  ] },
  { type: "event", name: "MilestoneAccepted", anonymous: false, inputs: [
    { indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
  ] },
  { type: "event", name: "OrderCompleted", anonymous: false, inputs: [
    { indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
  ] },
  { type: "event", name: "OrderRefunded", anonymous: false, inputs: [
    { indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
  ] }
] as const;
const tokenConfigAbi = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] }
] as const;
const tokenTransferAbi = [{ type: "event", name: "Transfer", anonymous: false, inputs: [
  { indexed: true, name: "from", type: "address" }, { indexed: true, name: "to", type: "address" }, { indexed: false, name: "value", type: "uint256" }
] }] as const;
const commercialReserveAbi = [{ type: "function", name: "reservedImmediate", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] }] as const;
const vaultReserveAbi = [{ type: "function", name: "reserveFloor", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }] as const;
const tokenBalanceAbi = [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] }] as const;

const now = () => new Date().toISOString();
const json = (data: unknown, status = 200, origin = "*") => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": origin, "access-control-allow-headers": "content-type, authorization, idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS", "vary": "Origin" } });
const digest = async (text: string) => { const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)); return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join(""); };
const id = () => crypto.randomUUID();
const artifactIdFor = (jobId: string) => `artifact:${jobId}`;

export default { async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const requestOrigin = request.headers.get("origin") ?? "";
  const allowedOrigins = env.ALLOWED_ORIGINS === "*" ? ["*"] : env.ALLOWED_ORIGINS.split(",").map(value => value.trim()).filter(Boolean);
  const origin = allowedOrigins.includes("*") ? "*" : (allowedOrigins.includes(requestOrigin) ? requestOrigin : (allowedOrigins[0] ?? ""));
  if (requestOrigin && !allowedOrigins.includes("*") && !allowedOrigins.includes(requestOrigin)) return json({ error: "origin_not_allowed" }, 403, origin);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": origin, "access-control-allow-headers": "content-type, authorization, idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS", "vary": "Origin" } });
  const url = new URL(request.url);
  try {
    const financeReceipt = url.pathname.match(/^\/v1\/internal\/finance\/receipts\/(0x[0-9a-fA-F]{64})$/);
    const financeImport = url.pathname === "/v1/internal/finance/import";
    if ((financeReceipt || financeImport) && request.method === "POST") {
      const auth = request.headers.get("authorization") ?? "";
      if (!await authorizeFinance(auth, env.WORKER_AUTH_SECRET)) throw new ApiError(401, "finance_auth_required");
      if (!env.KERNEL_ADDRESS || !env.DEPLOY_BLOCK) throw new ApiError(503, "finance_unconfigured");
      try {
        if (financeImport) return json(await advanceFinanceImport(env), 200, origin);
        if (env.FINANCE_UNORDERED_IMPORT !== "true" || env.FINANCE_INDEX_IMPORT === "true")
          throw new ApiError(409, "finance_index_import_required");
        return json(await ingestFinanceReceipt(requireDb(env), (method, params) => rpc(env, method, params),
          financeConfig(env), financeReceipt![1].toLowerCase() as `0x${string}`), 200, origin);
      } catch (error) {
        if (error instanceof FinanceError) throw new ApiError(409, "finance_receipt_unavailable", error.message);
        throw error;
      }
    }
    if (url.pathname === "/v1/health" && request.method === "GET") return json({ ok: true, service: "mercery-api", now: now(), chainId: Number(env.CHAIN_ID), kernelAddress: env.KERNEL_ADDRESS ?? null, deployBlock: env.DEPLOY_BLOCK ?? null,
      capabilities: ["signed_quotes", "paid_service_jobs", "durable_idempotency", "authenticated_sessions", "supplier_purchase_workflows", "signed_financial_records", "owner_policy_approvals"] }, 200, origin);
    if (url.pathname === "/mcp") return await handleMcp(request, env, (method, params) => rpc(env, method, params));
    if (url.pathname === "/v1/chain/kernel-events" && request.method === "GET") {
      ctx.waitUntil(refreshReadModels(env).catch(error => {
        console.error("Kernel index refresh failed", error instanceof Error ? error.message : "unknown");
      }));
      ctx.waitUntil(advanceAutonomousCommercialRuns(env).catch(error => {
        console.error("Event-driven autonomous advancement failed", error instanceof Error ? error.message : "unknown");
      }));
      return json(await latestIndexedKernelEvents(requireDb(env), kernelIndexScope(env)), 200, origin);
    }
    if (url.pathname === "/v1/network" && request.method === "GET") return json(await network(env), 200, origin);
    const registryRoute = /^\/v1\/registry\/(services(?:\/0x[0-9a-f]{64})?|purchases\/0x[0-9a-f]{64}\/(prepare|confirm|artifact))$/.exec(url.pathname);
    if (registryRoute) return await handleExternalRegistry(request, env, origin, registryRoute[1]);
    if (url.pathname === "/v1/services" && request.method === "GET") return json({ services }, 200, origin);
    if (url.pathname === "/v1/auth/challenge" && request.method === "POST") return json(await createChallenge(request, env), 200, origin);
    if (url.pathname === "/v1/auth/revoke" && request.method === "POST") {
      const principal = await authenticate(request, env);
      await requireDb(env).prepare("UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL")
        .bind(now(), principal.sessionId).run();
      return json({ revoked: true }, 200, origin);
    }
    if (url.pathname === "/v1/auth/verify" && request.method === "POST") return json(await verifyChallenge(request, env), 200, origin);
    if (url.pathname === "/v1/quotes" && request.method === "POST") return await createSignedQuote(request, env, origin);
    const tickMatch = url.pathname.match(/^\/v1\/commercial\/(0x[0-9a-fA-F]{64})\/tick$/);
    if (tickMatch && request.method === "POST") {
      return await tickOwnerCommercialRun(tickMatch[1].toLowerCase(), request, env, origin);
    }
    const enrollmentMatch = url.pathname.match(/^\/v1\/commercial\/(0x[0-9a-fA-F]{64})$/);
    if (enrollmentMatch && request.method === "GET") {
      const principal = await authenticate(request, env);
      const status = await getOwnerRunStatus(requireDb(env), enrollmentMatch[1].toLowerCase(), principal.walletAddress);
      if (!status) throw new ApiError(404, "commercial_run_not_found");
      return json(status, 200, origin);
    }
    if (enrollmentMatch && request.method === "POST") {
      const principal = await authenticate(request, env);
      let body: unknown;
      try { body = JSON.parse(await readText(request, 8192)); }
      catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(400, "invalid_json"); }
      try {
        const db = requireDb(env);
        return json(await enrollOwnerRun(db, commercialChain(env, db), enrollmentMatch[1].toLowerCase(),
          principal.walletAddress, body, Math.floor(Date.now() / 1000)), 202, origin);
      } catch (error) {
        if (!(error instanceof CommercialEnrollmentError)) throw error;
        throw new ApiError({ invalid_terms: 400, owner_required: 403, order_unavailable: 404, terms_conflict: 409 }[error.code], error.code);
      }
    }
    if (url.pathname === "/v1/jobs/report" && request.method === "POST") return await reportJob(request, env, origin);
    if (url.pathname === "/v1/jobs/service" && request.method === "POST") return await serviceJob(request, env, origin);
    if (url.pathname === "/v1/purchase-intents" && (request.method === "GET" || request.method === "POST")) {
      return json(await supplierSubmissionIntent(request, env, url), 200, origin);
    }
    if (url.pathname === "/v1/jobs/purchase" && request.method === "POST") return await supplierPurchaseJob(request, env, origin);
    const paidOrderMatch = url.pathname.match(/^\/v1\/orders\/(0x[0-9a-fA-F]{64})\/workflow$/);
    if (paidOrderMatch && request.method === "GET") {
      const principal = await authenticate(request, env);
      const order = await requireDb(env).prepare(`SELECT job_id,service_id,funding_tx_hash FROM service_job_orders
        WHERE order_id=? AND lower(payer_address)=?`).bind(paidOrderMatch[1].toLowerCase(), principal.walletAddress)
        .first<{ job_id: string; service_id: string; funding_tx_hash: string }>();
      if (!order) throw new ApiError(404, "paid_order_workflow_not_found");
      return json({ ...await getJob(order.job_id, request, env), jobId: order.job_id,
        serviceId: order.service_id, fundingTxHash: order.funding_tx_hash }, 200, origin);
    }
    const purchaseWorkflowMatch = url.pathname.match(/^\/v1\/purchases\/(0x[0-9a-fA-F]{64})\/workflow$/);
    if (purchaseWorkflowMatch && request.method === "GET") return json(await getSupplierPurchaseWorkflow(purchaseWorkflowMatch[1].toLowerCase(), request, env), 200, origin);
    if (url.pathname === "/v1/financial/records" && request.method === "POST") return await createFinancialRecord(request, env, origin);
    if (url.pathname === "/v1/financial/records" && request.method === "GET") return json(await listFinancialRecords(request, env), 200, origin);
    if (url.pathname === "/v1/financial/head" && request.method === "GET") return json(await getFinancialHead(request, env), 200, origin);
    if (url.pathname === "/v1/financial/report" && request.method === "GET") return json(await financialReport(request, env), 200, origin);
    if (url.pathname === "/v1/approvals" && request.method === "POST") return await createOwnerApprovalRequest(request, env, origin);
    if (url.pathname === "/v1/approvals" && request.method === "GET") return json(await listOwnerApprovalRequests(request, env), 200, origin);
    const approvalMatch = url.pathname.match(/^\/v1\/approvals\/([^/]+)\/approve$/);
    if (approvalMatch && request.method === "POST") return await approveOwnerApprovalRequest(decodeURIComponent(approvalMatch[1]), request, env, origin);
    if (url.pathname === "/v1/chain/transactions" && request.method === "POST") return await trackTransaction(request, env, origin);
    const purgeMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)\/purge-input$/);
    if (purgeMatch && request.method === "POST") {
      return json(await purgeCompletedJobInput(decodeURIComponent(purgeMatch[1]), request, env), 200, origin);
    }
    const jobMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)$/);
    if (jobMatch && request.method === "GET") return json(await getJob(decodeURIComponent(jobMatch[1]), request, env), 200, origin);
    const artifactMatch = url.pathname.match(/^\/v1\/artifacts\/([^/]+)$/);
    if (artifactMatch && request.method === "GET") return await getArtifact(decodeURIComponent(artifactMatch[1]), request, env, origin);
    const txMatch = url.pathname.match(/^\/v1\/chain\/transactions\/(0x[0-9a-fA-F]{64})$/);
    if (txMatch && request.method === "GET") return json(await getTrackedTransaction(txMatch[1].toLowerCase(), request, env), 200, origin);
    if (url.pathname === "/v1/evidence" && request.method === "GET") return json({ chainId: Number(env.CHAIN_ID), token: env.TOKEN_ADDRESS, kernel: env.KERNEL_ADDRESS ?? null, explorer: env.EXPLORER_URL, confirmations: Number(env.CONFIRMATIONS), services }, 200, origin);
    return json({ error: "not_found", message: "MERCERY API route not found" }, 404, origin);
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.code, message: error.message }, error.status, origin);
    console.error(JSON.stringify({ event: "api_request_failed", path: url.pathname, error: error instanceof Error ? error.message : "unknown" }));
    return json({ error: "request_failed", message: "The request could not be completed" }, 500, origin);
  }
}, async scheduled(controller: ScheduledController, env: Env) {
  const startedAt = Date.now();
  let status = "ok";
  let advancedCount = 0;
  let reconciledCount = 0;
  let errorCode: string | null = null;
  try {
    await refreshReadModels(env);
    try { advancedCount = (await advanceAutonomousCommercialRuns(env)).length; }
    catch (error) { status = "partial"; errorCode = "autonomous_advancement_failed"; console.error("Autonomous commercial advancement failed", error instanceof Error ? error.message : "unknown"); }
    try { reconciledCount = (await reconcileScheduledCommercialRuns(env)).length; }
    catch (error) { status = "partial"; errorCode = errorCode ?? "commercial_reconciliation_failed"; console.error(JSON.stringify({ event: "commercial_scheduler_failed", error: error instanceof Error ? error.message : "unknown" })); }
  } catch (error) {
    status = "failed";
    errorCode = "scheduler_refresh_failed";
    console.error(JSON.stringify({ event: "commercial_scheduler_refresh_failed", error: error instanceof Error ? error.message : "unknown" }));
  }
  try {
    const db = requireDb(env);
    const finishedAt = Date.now();
    await db.batch([
      db.prepare(`INSERT INTO scheduler_heartbeats(id,cron,scheduled_at,started_at,finished_at,runtime_ms,status,advanced_count,reconciled_count,error_code,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).bind(
        crypto.randomUUID(), controller.cron || "*/10 * * * *", Math.floor(controller.scheduledTime / 1000),
        Math.floor(startedAt / 1000), Math.floor(finishedAt / 1000), finishedAt - startedAt, status,
        advancedCount, reconciledCount, errorCode, now()
      ),
      db.prepare(`DELETE FROM scheduler_heartbeats WHERE id NOT IN
        (SELECT id FROM scheduler_heartbeats ORDER BY scheduled_at DESC LIMIT 1000)`)
    ]);
  } catch (error) {
    console.error(JSON.stringify({ event: "scheduler_heartbeat_failed", error: error instanceof Error ? error.message : "unknown" }));
  }
} };

async function refreshReadModels(env: Env) {
  const result = await refreshKernelIndex(env);
  if (result && result.state !== "busy" && result.state !== "rewound" &&
      env.FINANCE_INDEX_IMPORT === "true" && env.KERNEL_ADDRESS && env.DEPLOY_BLOCK) {
    await advanceFinanceImport(env);
  }
}

async function refreshKernelIndex(env: Env) {
  const address = env.KERNEL_ADDRESS;
  const deployBlock = Number(env.DEPLOY_BLOCK);
  if (!address || !Number.isSafeInteger(deployBlock) || deployBlock <= 0) return;
  const toHexBlock = (block: number) => `0x${block.toString(16)}`;
  return advanceKernelIndex(requireDb(env), kernelIndexScope(env), address, deployBlock, {
    async confirmedHead() {
      const head = Number(BigInt(await rpc<string>(env, "eth_blockNumber", [])));
      return head - Math.max(2, Number(env.CONFIRMATIONS) || 2) + 1;
    },
    async hash(block) {
      const result = await rpc<{ hash: string } | null>(env, "eth_getBlockByNumber", [toHexBlock(block), false]);
      if (!result?.hash) throw new Error("Kernel index checkpoint block unavailable");
      return result.hash;
    },
    logs(from, to) {
      return rpc(env, "eth_getLogs", [{ address, fromBlock: toHexBlock(from), toBlock: toHexBlock(to) }]);
    }
  }, 240_000);
}

function financeConfig(env: Env) {
  return {
    kernel: env.KERNEL_ADDRESS as `0x${string}`, token: env.TOKEN_ADDRESS as `0x${string}`,
    chainId: env.CHAIN_ID, confirmations: BigInt(env.CONFIRMATIONS), deployBlock: BigInt(env.DEPLOY_BLOCK!),
  };
}

function advanceFinanceImport(env: Env) {
  return importIndexedFinance(requireDb(env), (method, params) => rpc(env, method, params), financeConfig(env));
}

function kernelIndexScope(env: Env) {
  return `${env.CHAIN_ID}:${env.KERNEL_ADDRESS?.toLowerCase()}`;
}


async function handleExternalRegistry(request: Request, env: Env, origin: string, route: string) {
  if (!env.KERNEL_ADDRESS) throw new ApiError(503, "kernel_address_not_configured");
  const registry = externalRegistry(requireDb(env), { chainId: Number(env.CHAIN_ID), kernel: env.KERNEL_ADDRESS }, {
    async business(id) {
      const tuple = await readKernelTuple(env, "businesses", [BigInt(id)]);
      return { owner: String(tuple[0]), active: Boolean(tuple[11]), operator: String(tuple[6]), operatorExpiry: BigInt(tuple[7] as bigint) };
    },
    async purchase(id) {
      const tuple = await readKernelTuple(env, "purchases", [id]);
      return { debtor: String(tuple[0]), supplier: String(tuple[1]), serviceId: String(tuple[8]).toLowerCase(),
        deadline: BigInt(tuple[5] as bigint), inputHash: String(tuple[9]).toLowerCase(),
        outputHash: String(tuple[10]).toLowerCase(), status: Number(tuple[16]) };
    },
    async verifyDelivery(hash, purchaseId, outputHash) {
      const tx = await rpc<RpcTransaction | null>(env, "eth_getTransactionByHash", [hash]);
      return Boolean(tx?.hash.toLowerCase() === hash &&
        (await inspectSupplierDelivery(env, hash, purchaseId, outputHash, tx.from)).status === "confirmed");
    }
  });
  const [resource, id, action] = route.split("/");
  const body = async (limit: number): Promise<unknown> => {
    try { return JSON.parse(await readText(request, limit)); }
    catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(400, "invalid_json"); }
  };
  try {
    if (resource === "services" && request.method === "GET") {
      if (id) return json(await registry.get(id), 200, origin);
      const query = new URL(request.url).searchParams;
      return json(await registry.list(query.get("businessId"), query.get("after")), 200, origin);
    }
    const principal = await authenticate(request, env);
    if (Number.parseInt(await rpc<string>(env, "eth_chainId", []), 16) !== Number(env.CHAIN_ID)) {
      throw new ApiError(503, "rpc_chain_id_mismatch");
    }
    if (resource === "services" && !id && request.method === "POST") {
      return json(await registry.publish(principal.walletAddress, await body(16384)), 201, origin);
    }
    if (resource === "purchases" && action === "prepare" && request.method === "POST") {
      return json(await registry.prepare(principal.walletAddress, id, await body(65536)), 200, origin);
    }
    if (resource === "purchases" && action === "confirm" && request.method === "POST") {
      const input = await body(1024) as { transactionHash?: unknown } | null;
      return json(await registry.confirm(principal.walletAddress, id, input?.transactionHash), 200, origin);
    }
    if (resource === "purchases" && action === "artifact" && request.method === "GET") {
      return json(await registry.artifact(principal.walletAddress, id), 200, origin);
    }
    throw new ApiError(405, "method_not_allowed");
  } catch (error) {
    if (error instanceof RegistryError) throw new ApiError(error.status, error.code);
    throw error;
  }
}

function requireDb(env: Env): D1Database {
  if (!env.DB) throw new ApiError(503, "database_unavailable");
  return env.DB;
}

async function readText(request: Request, limitBytes: number): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > limitBytes) throw new ApiError(413, "input_too_large");
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limitBytes) { await reader.cancel(); throw new ApiError(413, "input_too_large"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new ApiError(400, "invalid_utf8"); }
}

async function readJson<T>(request: Request, limitBytes = 64_000): Promise<T> {
  const text = await readText(request, limitBytes);
  try { return JSON.parse(text) as T; }
  catch { throw new ApiError(400, "invalid_json"); }
}

async function network(env: Env) {
  const response = await rpc<string>(env, "eth_chainId", []);
  const observedChainId = Number.parseInt(response, 16);
  return { chainId: observedChainId, rpcUrl: env.RPC_URL, token: env.TOKEN_ADDRESS, explorer: env.EXPLORER_URL, gasToken: "tQDAY", tokenDecimals: 6, canonical: observedChainId === Number(env.CHAIN_ID) };
}

async function createChallenge(request: Request, env: Env) {
  const db = requireDb(env);
  const body = await readJson<{ address?: string }>(request);
  if (!body.address || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) throw new ApiError(400, "invalid_wallet_address");
  const challengeId = id();
  const address = body.address.toLowerCase();
  const message = `MERCERY login\nAddress: ${address}\nChain: ${env.CHAIN_ID}\nChallenge: ${challengeId}`;
  const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  await db.prepare("INSERT INTO challenges (id,wallet_address,message,expires_at) VALUES (?,?,?,?)").bind(challengeId, address, message, expiresAt).run();
  return { challengeId, message, expiresAt };
}

async function verifyChallenge(request: Request, env: Env) {
  const db = requireDb(env);
  const body = await readJson<{ challengeId?: string; address?: `0x${string}`; signature?: `0x${string}` }>(request);
  if (!body.challengeId || !body.address || !body.signature || !/^0x[0-9a-fA-F]{40}$/.test(body.address)) throw new ApiError(400, "invalid_challenge_payload");
  const challenge = await db.prepare("SELECT message,wallet_address,expires_at FROM challenges WHERE id=? AND used_at IS NULL").bind(body.challengeId).first<{ message: string; wallet_address: string; expires_at: string }>();
  if (!challenge || Date.parse(challenge.expires_at) <= Date.now()) throw new ApiError(401, "challenge_expired_or_unknown");
  let recovered: string;
  try { recovered = (await recoverMessageAddress({ message: challenge.message, signature: body.signature })).toLowerCase(); }
  catch { throw new ApiError(401, "invalid_signature"); }
  if (recovered !== challenge.wallet_address.toLowerCase() || recovered !== body.address.toLowerCase()) throw new ApiError(401, "signature_address_mismatch");

  const timestamp = now();
  const sessionId = id();
  const sessionToken = randomToken();
  const tokenDigest = await digest(sessionToken);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO auth_challenge_claims (challenge_id,session_id,wallet_address,created_at)
      SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM challenges WHERE id=? AND wallet_address=? AND used_at IS NULL AND expires_at>?)`)
      .bind(body.challengeId, sessionId, recovered, timestamp, body.challengeId, recovered, timestamp),
    db.prepare(`UPDATE challenges SET used_at=? WHERE id=? AND used_at IS NULL
      AND EXISTS (SELECT 1 FROM auth_challenge_claims WHERE challenge_id=? AND session_id=?)`)
      .bind(timestamp, body.challengeId, body.challengeId, sessionId),
    db.prepare("INSERT OR IGNORE INTO users (id,wallet_address,created_at) VALUES (?,?,?)").bind(id(), recovered, timestamp),
    db.prepare(`INSERT INTO sessions (id,user_id,wallet_address,expires_at,created_at)
      SELECT ?,u.id,?,?,? FROM users u WHERE u.wallet_address=?
      AND EXISTS (SELECT 1 FROM auth_challenge_claims WHERE challenge_id=? AND session_id=?)`)
      .bind(sessionId, recovered, expiresAt, timestamp, recovered, body.challengeId, sessionId),
    db.prepare(`INSERT INTO session_credentials (session_id,token_digest,created_at)
      SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM sessions WHERE id=? AND wallet_address=? AND expires_at=?)`)
      .bind(sessionId, tokenDigest, timestamp, sessionId, recovered, expiresAt)
  ]);
  const created = await db.prepare("SELECT id FROM sessions WHERE id=?").bind(sessionId).first<{ id: string }>();
  if (!created) throw new ApiError(409, "challenge_already_used");
  return { sessionId, sessionToken, walletAddress: recovered, expiresAt };
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
}

async function authenticate(request: Request, env: Env): Promise<Principal> {
  const db = requireDb(env);
  const match = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{32,256})$/);
  if (!match) throw new ApiError(401, "authentication_required");
  const tokenDigest = await digest(match[1]);
  const session = await db.prepare(`SELECT s.id AS session_id,s.user_id,s.wallet_address
    FROM session_credentials c JOIN sessions s ON s.id=c.session_id
    WHERE c.token_digest=? AND s.revoked_at IS NULL AND s.expires_at>? LIMIT 1`)
    .bind(tokenDigest, now()).first<{ session_id: string; user_id: string; wallet_address: string }>();
  if (!session) throw new ApiError(401, "session_invalid_or_expired");
  return { userId: session.user_id, walletAddress: session.wallet_address.toLowerCase(), sessionId: session.session_id };
}

function requireIdempotencyKey(request: Request): string {
  const key = request.headers.get("idempotency-key");
  if (!key || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) throw new ApiError(400, "valid_idempotency_key_required");
  return key;
}

async function claimIdempotency(db: D1Database, actor: string, key: string, requestDigest: string, resourceId: string): Promise<
  | { kind: "acquired"; row: IdempotencyRow; leaseOwner: string; leaseUntil: string }
  | { kind: "busy"; row: IdempotencyRow }
  | { kind: "complete"; row: IdempotencyRow; response: Record<string, unknown> }
> {
  const timestamp = now();
  const leaseOwner = id();
  const leaseUntil = new Date(Date.now() + 2 * 60_000).toISOString();
  await db.prepare(`INSERT OR IGNORE INTO idempotency_keys
    (actor,key,request_digest,resource_id,created_at,state,lease_owner,lease_until,updated_at)
    VALUES (?,?,?,?,?,'processing',?,?,?)`)
    .bind(actor, key, requestDigest, resourceId, timestamp, leaseOwner, leaseUntil, timestamp).run();
  let row = await readIdempotency(db, actor, key);
  if (!row) throw new ApiError(503, "idempotency_state_unavailable");
  if (row.request_digest !== requestDigest) throw new ApiError(409, "idempotency_key_reused_with_different_request");
  if (row.state === "completed") {
    if (!row.response_json) throw new ApiError(409, "legacy_idempotency_record_unrecoverable");
    try { return { kind: "complete", row, response: JSON.parse(row.response_json) as Record<string, unknown> }; }
    catch { throw new ApiError(503, "idempotency_response_corrupt"); }
  }
  if (row.lease_owner === leaseOwner) return { kind: "acquired", row, leaseOwner, leaseUntil: row.lease_until ?? leaseUntil };
  if (row.lease_until && Date.parse(row.lease_until) > Date.now()) return { kind: "busy", row };
  const result = await db.prepare(`UPDATE idempotency_keys SET state='processing',lease_owner=?,lease_until=?,updated_at=?
    WHERE actor=? AND key=? AND request_digest=? AND state!='completed' AND (lease_until IS NULL OR lease_until<=?)`)
    .bind(leaseOwner, leaseUntil, timestamp, actor, key, requestDigest, timestamp).run();
  row = await readIdempotency(db, actor, key);
  if (Number(result.meta.changes ?? 0) > 0 && row?.lease_owner === leaseOwner) return { kind: "acquired", row, leaseOwner, leaseUntil: row.lease_until ?? leaseUntil };
  if (row?.state === "completed" && row.response_json) return { kind: "complete", row, response: JSON.parse(row.response_json) as Record<string, unknown> };
  if (!row) throw new ApiError(503, "idempotency_state_unavailable");
  return { kind: "busy", row };
}

async function readIdempotency(db: D1Database, actor: string, key: string) {
  return db.prepare("SELECT actor,key,request_digest,resource_id,state,response_json,lease_owner,lease_until FROM idempotency_keys WHERE actor=? AND key=?")
    .bind(actor, key).first<IdempotencyRow>();
}

async function releaseJobExecution(db: D1Database, jobId: string, actor: string, key: string, requestDigest: string, leaseOwner: string) {
  const timestamp = now();
  await db.batch([
    db.prepare(`UPDATE jobs SET state=CASE WHEN state='running' THEN 'queued' ELSE state END,
      lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_owner=? AND state!='completed'`)
      .bind(timestamp, jobId, leaseOwner),
    db.prepare(`UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=?
      WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?`)
      .bind(timestamp, timestamp, actor, key, requestDigest, leaseOwner)
  ]);
}

type FinancialLineRequest = { account?: string; direction?: "debit" | "credit"; amountUnits?: string; category?: string };
type FinancialRecordRequest = {
  businessId?: number;
  transactionHash?: string;
  logIndex?: number;
  previousHash?: string | null;
  recordedAt?: number;
  decision?: { policyVersion?: string; inputDigest?: string; reasonCode?: string; action?: unknown };
  entries?: FinancialLineRequest[];
  signature?: string;
};

async function supplierSubmissionIntent(request: Request, env: Env, url: URL) {
  const principal = await authenticate(request, env);
  const businessId = Number(url.searchParams.get("businessId"));
  const proposalKey = url.searchParams.get("key") ?? "";
  if (!Number.isSafeInteger(businessId) || businessId < 1 || !/^0x[0-9a-f]{64}$/.test(proposalKey)) {
    throw new ApiError(400, "invalid_purchase_intent");
  }
  const business = await readKernelTuple(env, "businesses", [BigInt(businessId)]);
  const owner = String(business[0]).toLowerCase() === principal.walletAddress;
  const operator = String(business[6]).toLowerCase() === principal.walletAddress &&
    BigInt(business[7] as bigint) > BigInt(Math.floor(Date.now() / 1000));
  if (!Boolean(business[11]) || (!owner && !operator)) throw new ApiError(404, "business_not_found");
  const db = requireDb(env);
  const scope = [Number(env.CHAIN_ID), env.KERNEL_ADDRESS!.toLowerCase(), businessId, proposalKey] as const;
  if (request.method === "POST") {
    const raw = await readText(request, 2048);
    let terms: Record<string, unknown>;
    try { terms = JSON.parse(raw); } catch { throw new ApiError(400, "invalid_purchase_intent"); }
    if (!terms || typeof terms !== "object" || Array.isArray(terms)) throw new ApiError(400, "invalid_purchase_intent");
    const purchaseId = String(terms.purchaseId);
    const names = ["evaluatedAt", "acceptBy", "deliveryDeadline", "acceptanceWindow", "dueDate"];
    if (!/^0x[0-9a-f]{64}$/.test(purchaseId) ||
      names.some(name => typeof terms[name] !== "string" || !/^[0-9]{1,15}$/.test(terms[name] as string))) {
      throw new ApiError(400, "invalid_purchase_intent");
    }
    const exactTerms = Object.fromEntries(names.map(name => [name, terms[name]]));
    await db.prepare(`INSERT INTO supplier_submission_intents
      (chain_id,kernel,business_id,proposal_key,purchase_id,terms_json,created_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(chain_id,kernel,business_id,proposal_key) DO NOTHING`)
      .bind(...scope, purchaseId, JSON.stringify(exactTerms), now()).run();
  }
  const row = await db.prepare(`SELECT purchase_id,terms_json FROM supplier_submission_intents
    WHERE chain_id=? AND kernel=? AND business_id=? AND proposal_key=?`).bind(...scope)
    .first<{ purchase_id: string; terms_json: string }>();
  return { intent: row ? { ...JSON.parse(row.terms_json), purchaseId: row.purchase_id } : null };
}

async function businessForOwner(env: Env, businessId: number, wallet: string) {
  if (!Number.isSafeInteger(businessId) || businessId < 1) throw new ApiError(400, "invalid_business_id");
  const business = await readKernelTuple(env, "businesses", [BigInt(businessId)]);
  const owner = String(business[0]).toLowerCase();
  if (owner === `0x${"0".repeat(40)}`) throw new ApiError(404, "business_not_found");
  if (owner !== wallet.toLowerCase()) throw new ApiError(404, "business_not_found");
  return { owner, vault: String(business[1]).toLowerCase(), active: Boolean(business[11]) };
}

async function getFinancialHead(request: Request, env: Env) {
  const principal = await authenticate(request, env);
  const businessId = Number(new URL(request.url).searchParams.get("businessId"));
  const business = await businessForOwner(env, businessId, principal.walletAddress);
  const head = await requireDb(env).prepare("SELECT sequence,last_hash,owner_address FROM financial_chain_heads WHERE business_id=?")
    .bind(businessId).first<{ sequence: number; last_hash: string | null; owner_address: string }>();
  if (head && head.owner_address.toLowerCase() !== business.owner) throw new ApiError(409, "financial_head_owner_mismatch");
  return { businessId, ownerAddress: business.owner, sequence: head?.sequence ?? 0, lastHash: head?.last_hash ?? null };
}

async function createFinancialRecord(request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const key = requireIdempotencyKey(request);
  const raw = await readText(request, 128_000);
  let body: FinancialRecordRequest;
  try { body = JSON.parse(raw) as FinancialRecordRequest; } catch { throw new ApiError(400, "invalid_json"); }
  const businessId = Number(body.businessId);
  if (!Number.isSafeInteger(businessId) || businessId < 1 || !/^0x[0-9a-fA-F]{64}$/.test(body.transactionHash ?? "")
    || !Number.isSafeInteger(body.logIndex) || (body.logIndex ?? -1) < 0 || !Array.isArray(body.entries)
    || body.entries.length < 2 || body.entries.length > 50 || !body.decision || !body.signature
    || !Number.isSafeInteger(body.recordedAt) || (body.recordedAt ?? 0) < 0) throw new ApiError(400, "invalid_financial_record");
  if (body.previousHash !== null && (typeof body.previousHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(body.previousHash))) {
    throw new ApiError(400, "invalid_previous_hash");
  }
  const policyVersion = body.decision.policyVersion;
  const inputDigest = body.decision.inputDigest;
  const reasonCode = body.decision.reasonCode;
  if (!policyVersion || policyVersion.length > 64 || !inputDigest || !/^0x[0-9a-fA-F]{64}$/.test(inputDigest)
    || !reasonCode || !/^[A-Za-z0-9._:-]{1,96}$/.test(reasonCode) || body.decision.action === undefined) {
    throw new ApiError(400, "invalid_decision_fields");
  }
  let debit = 0n; let credit = 0n;
  const lines = body.entries.map(line => {
    if (typeof line.account !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 .:_/-]{0,95}$/.test(line.account)
      || (line.direction !== "debit" && line.direction !== "credit") || !/^[1-9][0-9]{0,77}$/.test(line.amountUnits ?? "")
      || typeof line.category !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(line.category)) {
      throw new ApiError(400, "invalid_journal_line");
    }
    const amount = BigInt(line.amountUnits!);
    if (line.direction === "debit") debit += amount; else credit += amount;
    return { account: line.account.trim(), direction: line.direction, amountUnits: amount.toString(), category: line.category };
  });
  if (debit !== credit) throw new ApiError(400, "journal_not_balanced");

  const requestDigest = await digest(`POST\n/v1/financial/records\n${raw}`);
  const claim = await claimIdempotency(db, principal.userId, key, requestDigest, `financial:${id()}`);
  if (claim.kind === "complete") return json(claim.response, 200, origin);
  if (claim.kind === "busy") return json({ state: "processing", decisionId: claim.row.resource_id, retryAfterSeconds: 2 }, 202, origin);
  try {
    const business = await businessForOwner(env, businessId, principal.walletAddress);
    await db.prepare(`INSERT OR IGNORE INTO financial_chain_heads(business_id,owner_address,sequence,last_hash,updated_at)
      VALUES(?,?,0,NULL,?)`).bind(businessId, business.owner, now()).run();
    const head = await db.prepare("SELECT sequence,last_hash,owner_address FROM financial_chain_heads WHERE business_id=?")
      .bind(businessId).first<{ sequence: number; last_hash: string | null; owner_address: string }>();
    if (!head || head.owner_address.toLowerCase() !== business.owner) throw new ApiError(409, "financial_head_owner_mismatch");
    if ((head.last_hash?.toLowerCase() ?? null) !== (body.previousHash?.toLowerCase() ?? null)) throw new ApiError(409, "financial_chain_head_changed");
    const evidence = await verifyFinancialEvent(env, businessId, body.transactionHash!.toLowerCase(), body.logIndex!, business.owner);
    if (debit !== evidence.amount || credit !== evidence.amount) throw new ApiError(409, "journal_amount_does_not_match_chain_event");

    const sequence = head.sequence + 1;
    const decisionBody: DecisionBody = {
      enterpriseId: String(businessId), sequence, previousHash: head.last_hash,
      recordedAt: body.recordedAt!,
      policy: { version: policyVersion, reasonCode },
      input: { digest: inputDigest.toLowerCase(), chainId: Number(env.CHAIN_ID), kernel: env.KERNEL_ADDRESS!.toLowerCase(),
        transactionHash: evidence.tx.hash.toLowerCase(), blockNumber: Number(BigInt(evidence.receipt.blockNumber)), blockHash: evidence.receipt.blockHash.toLowerCase(),
        logIndex: evidence.logIndex, eventName: evidence.eventName, event: evidence.args },
      action: body.decision.action,
      outcome: { asset: env.TOKEN_ADDRESS.toLowerCase(), decimals: 6, amountUnits: evidence.amount.toString(), entries: lines }
    };
    const unsigned = await createDecisionRecord(decisionBody);
    const signedMessage = decisionSignaturePayload({ payloadHash: unsigned.payloadHash });
    let recovered: string;
    try { recovered = (await recoverMessageAddress({ message: signedMessage, signature: body.signature as `0x${string}` })).toLowerCase(); }
    catch { throw new ApiError(400, "invalid_decision_signature"); }
    if (recovered !== business.owner) throw new ApiError(403, "decision_signer_must_be_business_owner");
    const record = await createDecisionRecord(decisionBody, { scheme: "eip191", signer: recovered,
      signature: body.signature, signedPayloadHash: unsigned.payloadHash });
    const decisionId = claim.row.resource_id;
    const timestamp = now();
    const sourceEventJson = JSON.stringify(evidence.args, (_key, value) => typeof value === "bigint" ? value.toString() : value);
    const statements = [
      db.prepare(`UPDATE financial_chain_heads SET sequence=?,last_hash=?,updated_at=? WHERE business_id=? AND owner_address=? AND sequence=? AND (last_hash=? OR (last_hash IS NULL AND ? IS NULL))`)
        .bind(sequence, record.hash, timestamp, businessId, business.owner, head.sequence, head.last_hash, head.last_hash),
      db.prepare(`INSERT INTO decision_records(id,business_id,policy_version,input_digest,reason_code,action_json,signer,previous_hash,record_hash,created_at,
        sequence,owner_address,chain_id,source_tx,source_log_index,source_event_name,source_event_json,signature,payload_json,idempotency_actor,idempotency_key)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM financial_chain_heads WHERE business_id=? AND sequence=? AND last_hash=?)`)
        .bind(decisionId, businessId, policyVersion, inputDigest.toLowerCase(), reasonCode, JSON.stringify(body.decision.action), recovered,
          record.previousHash, record.hash, timestamp, sequence, business.owner, Number(env.CHAIN_ID), evidence.tx.hash.toLowerCase(), evidence.logIndex,
          evidence.eventName, sourceEventJson, body.signature, canonicalJson(record), principal.userId, key, businessId, sequence, record.hash),
      ...lines.map((line, index) => db.prepare(`INSERT INTO journal_entries(id,account,direction,amount_units,category,source_tx,source_event,created_at,
        business_id,decision_id,chain_id,source_log_index,source_event_name,owner_address,asset_address,decimals)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM decision_records WHERE id=? AND business_id=? AND sequence=?)`)
        .bind(`${decisionId}:${index}`, line.account, line.direction, line.amountUnits, line.category, evidence.tx.hash.toLowerCase(), `${evidence.eventName}:${evidence.logIndex}`, timestamp,
          businessId, decisionId, Number(env.CHAIN_ID), evidence.logIndex, evidence.eventName, business.owner, env.TOKEN_ADDRESS.toLowerCase(), 6, decisionId, businessId, sequence)),
      db.prepare(`INSERT OR IGNORE INTO chain_events(chain_id,contract_address,tx_hash,log_index,block_number,block_hash,event_name,payload_json,canonical)
        VALUES(?,?,?,?,?,?,?,?,1)`).bind(Number(env.CHAIN_ID), env.KERNEL_ADDRESS!.toLowerCase(), evidence.tx.hash.toLowerCase(), evidence.logIndex,
          Number(BigInt(evidence.receipt.blockNumber)), evidence.receipt.blockHash.toLowerCase(), evidence.eventName, sourceEventJson),
      db.prepare(`UPDATE idempotency_keys SET state='completed',response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=?
        WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?
          AND EXISTS(SELECT 1 FROM decision_records WHERE id=? AND business_id=? AND sequence=?)`)
        .bind(JSON.stringify({ decisionId, businessId, sequence, previousHash: record.previousHash, recordHash: record.hash, payloadHash: record.payloadHash,
          ownerAddress: business.owner, chainBinding: { chainId: Number(env.CHAIN_ID), transactionHash: evidence.tx.hash.toLowerCase(),
            blockNumber: Number(BigInt(evidence.receipt.blockNumber)), blockHash: evidence.receipt.blockHash.toLowerCase(), logIndex: evidence.logIndex,
            eventName: evidence.eventName, amountUnits: evidence.amount.toString(), canonical: true, confirmations: evidence.confirmations },
          journalEntries: lines.map((line, index) => ({ id: `${decisionId}:${index}`, ...line })), signature: body.signature }),
          timestamp, principal.userId, key, requestDigest, claim.leaseOwner, decisionId, businessId, sequence)
    ];
    const result = await db.batch(statements);
    if (Number(result[0]?.meta.changes ?? 0) !== 1 || Number(result[1]?.meta.changes ?? 0) !== 1) {
      await db.prepare("UPDATE idempotency_keys SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
        .bind(now(), principal.userId, key, claim.leaseOwner).run();
      throw new ApiError(409, "financial_chain_head_changed");
    }
    const completed = await readIdempotency(db, principal.userId, key);
    if (!completed?.response_json || completed.state !== "completed") throw new ApiError(503, "financial_record_persistence_failed");
    return json(JSON.parse(completed.response_json), 201, origin);
  } catch (error) {
    if (error instanceof Error && error.message.includes("decision_source_event_idx")) {
      await db.prepare("UPDATE idempotency_keys SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
        .bind(now(), principal.userId, key, claim.leaseOwner).run();
      throw new ApiError(409, "financial_source_event_already_recorded");
    }
    if (!(error instanceof ApiError && error.status === 409 && error.code === "financial_chain_head_changed")) {
      await db.prepare("UPDATE idempotency_keys SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND lease_owner=? AND state='processing'")
        .bind(now(), principal.userId, key, claim.leaseOwner).run();
    }
    throw error;
  }
}

async function verifyFinancialEvent(env: Env, businessId: number, txHash: string, logIndex: number, owner: string) {
  if (Number(env.CHAIN_ID) !== 44005 || !env.KERNEL_ADDRESS || Number.parseInt(await rpc<string>(env, "eth_chainId", []), 16) !== 44005) {
    throw new ApiError(503, "financial_chain_configuration_mismatch");
  }
  const kernelTokenData = await rpc<`0x${string}`>(env, "eth_call", [{ to: env.KERNEL_ADDRESS,
    data: encodeFunctionData({ abi: serviceKernelAbi, functionName: "token" }) }, "latest"]);
  if (String(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "token", data: kernelTokenData })).toLowerCase() !== env.TOKEN_ADDRESS.toLowerCase()) {
    throw new ApiError(503, "financial_token_configuration_mismatch");
  }
  const decimalsData = await rpc<`0x${string}`>(env, "eth_call", [{ to: env.TOKEN_ADDRESS,
    data: encodeFunctionData({ abi: tokenConfigAbi, functionName: "decimals" }) }, "latest"]);
  if (Number(decodeFunctionResult({ abi: tokenConfigAbi, functionName: "decimals", data: decimalsData })) !== 6) throw new ApiError(503, "financial_token_decimals_mismatch");
  const [tx, receipt] = await Promise.all([
    rpc<RpcTransaction | null>(env, "eth_getTransactionByHash", [txHash]), rpc<RpcReceipt | null>(env, "eth_getTransactionReceipt", [txHash])
  ]);
  if (!tx || !receipt || receipt.transactionHash.toLowerCase() !== txHash || tx.hash.toLowerCase() !== txHash
    || tx.to?.toLowerCase() !== env.KERNEL_ADDRESS.toLowerCase() || (receipt.to && receipt.to.toLowerCase() !== env.KERNEL_ADDRESS.toLowerCase())
    || (receipt.from && tx.from.toLowerCase() !== receipt.from.toLowerCase()) || receipt.status !== "0x1") throw new ApiError(409, "financial_source_transaction_not_successful");
  const blockNumber = BigInt(receipt.blockNumber);
  const [canonicalBlock, headHex] = await Promise.all([
    rpc<{ hash: string } | null>(env, "eth_getBlockByNumber", [receipt.blockNumber, false]), rpc<string>(env, "eth_blockNumber", [])
  ]);
  const confirmations = BigInt(headHex) >= blockNumber ? Number(BigInt(headHex) - blockNumber + 1n) : 0;
  if (!canonicalBlock?.hash || canonicalBlock.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new ApiError(409, "financial_source_receipt_noncanonical");
  if (confirmations < Math.max(1, Number(env.CONFIRMATIONS || 1))) throw new ApiError(409, "financial_source_receipt_unconfirmed");
  const log = receipt.logs.find(item => Number(BigInt(item.logIndex)) === logIndex);
  if (!log || log.address.toLowerCase() !== env.KERNEL_ADDRESS.toLowerCase()
    || log.transactionHash?.toLowerCase() !== txHash || log.blockHash?.toLowerCase() !== receipt.blockHash.toLowerCase()
    || (log.blockNumber && BigInt(log.blockNumber) !== blockNumber)) {
    throw new ApiError(409, "financial_source_event_not_in_receipt");
  }
  const supported = ["OrderFunded", "OrderCompleted", "OrderRefunded", "MilestoneAccepted", "PurchaseCommitted", "ObligationAccepted", "DirectSettlement", "PurchaseResolved", "PurchaseCancelled"] as const;
  const eventSignatures: Record<typeof supported[number], string> = {
    OrderFunded: "OrderFunded(bytes32,bytes32,uint256)", OrderCompleted: "OrderCompleted(bytes32,uint256)",
    OrderRefunded: "OrderRefunded(bytes32,uint256)", MilestoneAccepted: "MilestoneAccepted(bytes32,uint256)",
    PurchaseCommitted: "PurchaseCommitted(bytes32,uint256,uint256,uint256)", ObligationAccepted: "ObligationAccepted(bytes32,uint256)",
    DirectSettlement: "DirectSettlement(bytes32,uint256)", PurchaseResolved: "PurchaseResolved(bytes32,uint256,uint256)",
    PurchaseCancelled: "PurchaseCancelled(bytes32,uint256,uint256)"
  };
  let eventName: typeof supported[number] | undefined;
  let args: Record<string, unknown> | undefined;
  for (const name of supported) {
    if (log.topics[0]?.toLowerCase() !== keccak256(stringToHex(eventSignatures[name])).toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi: serviceKernelAbi, eventName: name, data: log.data,
        topics: log.topics as [`0x${string}`, ...`0x${string}`[]], strict: true });
      eventName = name; args = decoded.args as unknown as Record<string, unknown>; break;
    } catch { /* try next known event signature */ }
  }
  if (!eventName || !args) throw new ApiError(409, "financial_source_event_unsupported");
  let amount = 0n;
  const orderEvents = new Set(["OrderFunded", "OrderCompleted", "OrderRefunded", "MilestoneAccepted"]);
  const purchaseEvents = new Set(["PurchaseCommitted", "ObligationAccepted", "DirectSettlement", "PurchaseResolved", "PurchaseCancelled"]);
  let relatedPurchase: readonly unknown[] | null = null;
  let relatedOrder: readonly unknown[] | null = null;
  if (orderEvents.has(eventName)) {
    relatedOrder = await readKernelTuple(env, "orders", [String(args.orderId).toLowerCase()]);
    const providerId = BigInt(relatedOrder[2] as bigint);
    const payer = String(relatedOrder[1]).toLowerCase();
    const businessTuple = await readKernelTuple(env, "businesses", [BigInt(businessId)]);
    if (String(businessTuple[0]).toLowerCase() !== owner) throw new ApiError(403, "financial_event_business_mismatch");
    let linkedBusiness = eventName === "MilestoneAccepted"
      ? String(relatedOrder[5]).toLowerCase() === String(businessTuple[1]).toLowerCase() || providerId === BigInt(businessId)
      : providerId === BigInt(businessId);
    if (!linkedBusiness && eventName !== "MilestoneAccepted") {
      const data = encodeFunctionData({ abi: serviceKernelAbi, functionName: "businessOfOwner", args: [payer as `0x${string}`] });
      const value = await rpc<`0x${string}`>(env, "eth_call", [{ to: env.KERNEL_ADDRESS, data }, "latest"]);
      linkedBusiness = BigInt(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "businessOfOwner", data: value })) === BigInt(businessId);
    }
    if (!linkedBusiness) throw new ApiError(403, "financial_event_business_mismatch");
    amount = BigInt(args.amount as bigint);
  } else if (purchaseEvents.has(eventName)) {
    if (eventName === "PurchaseCommitted") {
      const debtor = BigInt(args.debtor as bigint); const creditor = BigInt(args.creditor as bigint);
      if (BigInt(businessId) !== debtor && BigInt(businessId) !== creditor) throw new ApiError(403, "financial_event_business_mismatch");
      const business = await readKernelTuple(env, "businesses", [BigInt(businessId)]);
      if (String(business[0]).toLowerCase() !== owner) throw new ApiError(403, "financial_event_business_mismatch");
      amount = BigInt(args.amount as bigint);
    } else {
      // Purchase and obligation event identifiers are the first indexed field in the canonical ABI.
      const purchaseId = String(args.purchaseId ?? args.obligationId ?? log.topics[1]).toLowerCase();
      relatedPurchase = await readKernelTuple(env, "purchases", [purchaseId as `0x${string}`]);
      const debtor = BigInt(relatedPurchase[0] as bigint); const creditor = BigInt(relatedPurchase[1] as bigint);
      if (BigInt(businessId) !== debtor && BigInt(businessId) !== creditor) throw new ApiError(403, "financial_event_business_mismatch");
      const business = await readKernelTuple(env, "businesses", [BigInt(businessId)]);
      if (String(business[0]).toLowerCase() !== owner) throw new ApiError(403, "financial_event_business_mismatch");
      amount = eventName === "PurchaseResolved" ? BigInt(args.payment as bigint)
        : eventName === "PurchaseCancelled" ? BigInt(args.releasedExposure as bigint)
        : BigInt(relatedPurchase[2] as bigint);
    }
  }
  if (amount <= 0n) throw new ApiError(409, "financial_event_amount_is_zero");
  if (["OrderFunded", "OrderRefunded", "MilestoneAccepted", "OrderCompleted", "DirectSettlement", "PurchaseResolved"].includes(eventName)) {
    let from: string; let to: string;
    if (orderEvents.has(eventName)) {
      from = env.KERNEL_ADDRESS.toLowerCase();
      if (eventName === "OrderFunded") { from = String(relatedOrder![1]).toLowerCase(); to = env.KERNEL_ADDRESS.toLowerCase(); }
      else if (eventName === "OrderRefunded") to = String(relatedOrder![1]).toLowerCase();
      else if (eventName === "MilestoneAccepted") to = String(relatedOrder![5]).toLowerCase();
      else {
        const provider = await readKernelTuple(env, "businesses", [BigInt(relatedOrder![2] as bigint)]);
        to = String(provider[1]).toLowerCase();
      }
    } else {
      const debtor = await readKernelTuple(env, "businesses", [BigInt(relatedPurchase![0] as bigint)]);
      const creditor = await readKernelTuple(env, "businesses", [BigInt(relatedPurchase![1] as bigint)]);
      from = String(debtor[1]).toLowerCase(); to = String(creditor[1]).toLowerCase();
    }
    let moved = 0n;
    for (const item of receipt.logs) {
      if (item.address.toLowerCase() !== env.TOKEN_ADDRESS.toLowerCase()) continue;
      try {
        const transfer = decodeEventLog({ abi: tokenTransferAbi, eventName: "Transfer", data: item.data,
          topics: item.topics as [`0x${string}`, ...`0x${string}`[]], strict: true }).args;
        const sender = transfer.from.toLowerCase(); const recipient = transfer.to.toLowerCase();
        if (sender === from && recipient === to) moved += transfer.value;
      } catch { /* unrelated token log */ }
    }
    if (moved !== amount) throw new ApiError(409, "financial_token_transfer_mismatch");
    if (blockNumber === 0n) throw new ApiError(409, "financial_balance_prestate_unavailable");
    const previousBlockTag = `0x${(blockNumber - 1n).toString(16)}`;
    const [fromBefore, fromAfter, toBefore, toAfter] = await Promise.all([
      tokenBalanceAt(env, from, previousBlockTag), tokenBalanceAt(env, from, receipt.blockNumber),
      tokenBalanceAt(env, to, previousBlockTag), tokenBalanceAt(env, to, receipt.blockNumber)
    ]);
    if (fromBefore - fromAfter !== amount || toAfter - toBefore !== amount) throw new ApiError(409, "financial_token_balance_effect_mismatch");
  } else {
    for (const transferLog of receipt.logs) {
      if (transferLog.address.toLowerCase() !== env.TOKEN_ADDRESS.toLowerCase()) continue;
      try {
        decodeEventLog({ abi: tokenTransferAbi, eventName: "Transfer", data: transferLog.data,
          topics: transferLog.topics as [`0x${string}`, ...`0x${string}`[]], strict: true });
        throw new ApiError(409, "financial_liability_event_has_token_transfer");
      } catch (error) {
        if (error instanceof ApiError) throw error;
        /* Ignore non-Transfer logs emitted by the configured token. */
      }
    }
  }
  return { eventName, args, amount, logIndex, tx, receipt, confirmations };
}

async function tokenBalanceAt(env: Env, address: string, blockTag: string): Promise<bigint> {
  const data = encodeFunctionData({ abi: tokenBalanceAbi, functionName: "balanceOf", args: [address as `0x${string}`] });
  const result = await rpc<`0x${string}`>(env, "eth_call", [{ to: env.TOKEN_ADDRESS, data }, blockTag]);
  return BigInt(decodeFunctionResult({ abi: tokenBalanceAbi, functionName: "balanceOf", data: result }));
}

async function verifyFinancialReadModel(db: D1Database, env: Env, businessId: number, owner: string) {
  const head = await db.prepare("SELECT sequence,last_hash,owner_address FROM financial_chain_heads WHERE business_id=?")
    .bind(businessId).first<{ sequence: number; last_hash: string | null; owner_address: string }>();
  if (!head || head.sequence === 0) {
    const count = await db.prepare("SELECT count(*) AS count FROM decision_records WHERE business_id=? AND sequence>0")
      .bind(businessId).first<{ count: number }>();
    if (Number(count?.count ?? 0) !== 0) throw new ApiError(503, "financial_record_integrity_failure", "no_head_records");
    return;
  }
  if (head.sequence > 10_000 || head.owner_address.toLowerCase() !== owner.toLowerCase()) throw new ApiError(503, "financial_record_integrity_failure", "head_owner_or_limit");
  const records = await db.prepare(`SELECT id,business_id,sequence,policy_version,input_digest,reason_code,action_json,signer,previous_hash,record_hash,
    owner_address,chain_id,source_tx,source_log_index,source_event_name,signature,payload_json
    FROM decision_records WHERE business_id=? AND sequence>0 ORDER BY sequence ASC LIMIT 10001`).bind(businessId)
    .all<{ id: string; business_id: number; sequence: number; policy_version: string; input_digest: string; reason_code: string; action_json: string;
      signer: string; previous_hash: string | null; record_hash: string; owner_address: string | null; chain_id: number | null; source_tx: string | null;
      source_log_index: number | null; source_event_name: string | null; signature: string | null; payload_json: string | null }>();
  if (records.results.length !== head.sequence) throw new ApiError(503, "financial_record_integrity_failure", "record_count");
  const ids = records.results.map(row => row.id);
  const entriesByRecord = new Map<string, { id: string; decision_id: string; account: string; direction: string; amount_units: string; category: string;
    owner_address: string | null; asset_address: string | null; decimals: number | null; chain_id: number | null; source_tx: string | null;
    source_log_index: number | null; source_event_name: string | null }[]>();
  for (let offset = 0; offset < ids.length; offset += 200) {
    const pageIds = ids.slice(offset, offset + 200);
    const entries = await db.prepare(`SELECT id,decision_id,account,direction,amount_units,category,owner_address,asset_address,decimals,chain_id,source_tx,
      source_log_index,source_event_name FROM journal_entries WHERE business_id=? AND decision_id IN (${pageIds.map(() => "?").join(",")}) ORDER BY decision_id,id`)
      .bind(businessId, ...pageIds).all<{ id: string; decision_id: string; account: string; direction: string; amount_units: string; category: string;
        owner_address: string | null; asset_address: string | null; decimals: number | null; chain_id: number | null; source_tx: string | null;
        source_log_index: number | null; source_event_name: string | null }>();
    for (const entry of entries.results) {
      const list = entriesByRecord.get(entry.decision_id) ?? [];
      list.push(entry); entriesByRecord.set(entry.decision_id, list);
    }
  }
  let previousHash: string | null = null;
  for (let index = 0; index < records.results.length; index++) {
    const row = records.results[index];
    if (Number(row.sequence) !== index + 1) throw new ApiError(503, "financial_record_integrity_failure", "sequence");
    if ((row.previous_hash?.toLowerCase() ?? null) !== (previousHash?.toLowerCase() ?? null)) {
      throw new ApiError(503, "financial_record_integrity_failure", "previous_hash");
    }
    let record: DecisionRecord;
    try { record = JSON.parse(row.payload_json ?? "") as DecisionRecord; }
    catch { throw new ApiError(503, "financial_record_integrity_failure", "payload_parse"); }
    const signature = record.walletSignature;
    if (!signature || signature.scheme !== "eip191" || !row.signature || signature.signature !== row.signature
      || signature.signer.toLowerCase() !== owner.toLowerCase() || row.signer.toLowerCase() !== owner.toLowerCase()
      || row.owner_address?.toLowerCase() !== owner.toLowerCase() || row.business_id !== businessId
      || row.chain_id !== Number(env.CHAIN_ID)
      || row.sequence !== record.sequence || (row.previous_hash?.toLowerCase() ?? null) !== (record.previousHash?.toLowerCase() ?? null)
      || row.record_hash.toLowerCase() !== record.hash.toLowerCase() || row.policy_version !== String((record.policy as { version?: unknown })?.version)
      || row.input_digest.toLowerCase() !== String((record.input as { digest?: unknown })?.digest).toLowerCase()
      || row.reason_code !== String((record.policy as { reasonCode?: unknown })?.reasonCode)
      || row.source_tx?.toLowerCase() !== String((record.input as { transactionHash?: unknown })?.transactionHash).toLowerCase()
      || row.source_log_index !== Number((record.input as { logIndex?: unknown })?.logIndex)
      || row.source_event_name !== String((record.input as { eventName?: unknown })?.eventName)) {
      throw new ApiError(503, "financial_record_integrity_failure", "row_payload_binding");
    }
    let recomputed: DecisionRecord;
    try {
      const body: DecisionBody = { enterpriseId: record.enterpriseId, sequence: record.sequence, previousHash: record.previousHash,
        recordedAt: record.recordedAt, policy: record.policy, input: record.input, action: record.action, outcome: record.outcome };
      recomputed = await createDecisionRecord(body, signature);
      const recovered = (await recoverMessageAddress({ message: decisionSignaturePayload({ payloadHash: recomputed.payloadHash }),
        signature: signature.signature as `0x${string}` })).toLowerCase();
      if (recovered !== owner.toLowerCase() || recomputed.hash.toLowerCase() !== record.hash.toLowerCase()
        || recomputed.payloadHash.toLowerCase() !== record.payloadHash.toLowerCase()) throw new Error("signature or digest mismatch");
    } catch { throw new ApiError(503, "financial_record_integrity_failure", "record_signature_or_hash"); }

    const recordEntries = (entriesByRecord.get(row.id) ?? []).slice().sort((a, b) => {
      const ai = Number(a.id.slice(a.id.lastIndexOf(":") + 1)); const bi = Number(b.id.slice(b.id.lastIndexOf(":") + 1));
      return ai - bi;
    });
    const signedEntries = (record.outcome as { entries?: unknown[]; amountUnits?: string }).entries;
    if (!Array.isArray(signedEntries) || signedEntries.length !== recordEntries.length || signedEntries.length < 2) {
      throw new ApiError(503, "financial_record_integrity_failure", "journal_count");
    }
    const journal = recordEntries.map(entry => ({ account: entry.account, direction: entry.direction, amountUnits: entry.amount_units, category: entry.category }));
    if (canonicalJson(journal) !== canonicalJson(signedEntries) || recordEntries.some(entry => entry.owner_address?.toLowerCase() !== owner.toLowerCase()
      || entry.asset_address?.toLowerCase() !== env.TOKEN_ADDRESS.toLowerCase() || entry.decimals !== 6 || entry.chain_id !== Number(env.CHAIN_ID)
      || entry.source_tx?.toLowerCase() !== row.source_tx?.toLowerCase() || entry.source_log_index !== row.source_log_index
      || entry.source_event_name !== row.source_event_name)) throw new ApiError(503, "financial_record_integrity_failure", "journal_binding");
    let debit = 0n; let credit = 0n;
    for (const entry of recordEntries) {
      if (!/^[1-9][0-9]{0,77}$/.test(entry.amount_units)) throw new ApiError(503, "financial_record_integrity_failure", "journal_amount_format");
      if (entry.direction === "debit") debit += BigInt(entry.amount_units);
      else if (entry.direction === "credit") credit += BigInt(entry.amount_units);
      else throw new ApiError(503, "financial_record_integrity_failure", "journal_direction");
    }
    if (debit !== credit || String((record.outcome as { amountUnits?: unknown }).amountUnits) !== debit.toString()) {
      throw new ApiError(503, "financial_record_integrity_failure", "journal_balance_or_amount");
    }
    previousHash = record.hash;
  }
  if (head.sequence !== records.results.at(-1)?.sequence || head.last_hash?.toLowerCase() !== previousHash?.toLowerCase()) {
    throw new ApiError(503, "financial_record_integrity_failure", "head_hash");
  }
}

async function listFinancialRecords(request: Request, env: Env) {
  const db = requireDb(env); const principal = await authenticate(request, env);
  const params = new URL(request.url).searchParams; const businessId = Number(params.get("businessId"));
  const business = await businessForOwner(env, businessId, principal.walletAddress);
  await verifyFinancialReadModel(db, env, businessId, business.owner);
  const rows = await db.prepare(`SELECT id,business_id,sequence,policy_version,input_digest,reason_code,action_json,signer,previous_hash,record_hash,created_at,
    chain_id,source_tx,source_log_index,source_event_name,source_event_json,signature,payload_json
    FROM decision_records WHERE business_id=? AND sequence>0 ORDER BY sequence DESC LIMIT 250`).bind(businessId)
    .all<Record<string, unknown> & { id: string }>();
  const records = [];
  for (const row of rows.results) {
    const entries = await db.prepare(`SELECT id,account,direction,amount_units AS amountUnits,category FROM journal_entries WHERE decision_id=? ORDER BY id`)
      .bind(row.id).all<Record<string, unknown>>();
    records.push({ ...row, action: parseJsonField(row.action_json), event: parseJsonField(row.source_event_json), payload: parseJsonField(row.payload_json), journalEntries: entries.results });
  }
  return { businessId, records };
}

async function financialReport(request: Request, env: Env) {
  const db = requireDb(env); const principal = await authenticate(request, env);
  const params = new URL(request.url).searchParams; const businessId = Number(params.get("businessId"));
  const business = await businessForOwner(env, businessId, principal.walletAddress);
  await verifyFinancialReadModel(db, env, businessId, business.owner);
  const from = params.get("from"); const to = params.get("to");
  if ((from && !Number.isFinite(Date.parse(from))) || (to && !Number.isFinite(Date.parse(to)))) throw new ApiError(400, "invalid_report_date");
  if (from && to && from > to) throw new ApiError(400, "invalid_report_range");
  const rows = await db.prepare(`SELECT j.account,j.direction,j.amount_units,j.category,j.created_at,j.source_tx,j.source_event_name,j.decision_id
    FROM journal_entries j JOIN decision_records d ON d.id=j.decision_id
    WHERE j.business_id=? AND d.sequence>0 AND (? IS NULL OR j.created_at>=?) AND (? IS NULL OR j.created_at<=?)
    ORDER BY j.created_at,j.id LIMIT 10000`).bind(businessId, from, from, to, to).all<{
      account: string; direction: string; amount_units: string; category: string; created_at: string; source_tx: string; source_event_name: string; decision_id: string
    }>();
  const accounts = new Map<string, { debit: bigint; credit: bigint }>(); const categories = new Map<string, { debit: bigint; credit: bigint }>();
  let debit = 0n; let credit = 0n;
  for (const row of rows.results) {
    const amount = BigInt(row.amount_units); const account = accounts.get(row.account) ?? { debit: 0n, credit: 0n };
    const category = categories.get(row.category) ?? { debit: 0n, credit: 0n };
    if (row.direction === "debit") { debit += amount; account.debit += amount; category.debit += amount; }
    else { credit += amount; account.credit += amount; category.credit += amount; }
    accounts.set(row.account, account); categories.set(row.category, category);
  }
  const head = await db.prepare("SELECT sequence,last_hash FROM financial_chain_heads WHERE business_id=?").bind(businessId)
    .first<{ sequence: number; last_hash: string | null }>();
  return { businessId, chainId: Number(env.CHAIN_ID), asset: { address: env.TOKEN_ADDRESS.toLowerCase(), symbol: "tUSD8", decimals: 6 },
    range: { from, to }, totals: { debits: debit.toString(), credits: credit.toString(), balanced: debit === credit },
    accounts: Object.fromEntries([...accounts].map(([name, total]) => [name, { debits: total.debit.toString(), credits: total.credit.toString(), netDebit: (total.debit - total.credit).toString() }])),
    categories: Object.fromEntries([...categories].map(([name, total]) => [name, { debits: total.debit.toString(), credits: total.credit.toString() }])),
    recordCount: new Set(rows.results.map(row => row.decision_id)).size, journalLineCount: rows.results.length,
    head: { sequence: head?.sequence ?? 0, lastHash: head?.last_hash ?? null }, records: rows.results.map(row => ({ decisionId: row.decision_id,
      transactionHash: row.source_tx, eventName: row.source_event_name, occurredAt: row.created_at })) };
}

type ApprovalTerms = { debtorBusinessId?: number; creditorBusinessId?: number; amountUnits?: string; serviceId?: string; inputHash?: string;
  immediate?: boolean; acceptBy?: number; deliveryDeadline?: number; acceptanceWindow?: number; dueDate?: number };

type StoredApprovalRow = { id: string; business_id: number; owner_address: string; requester_address: string; policy_version: string;
  policy_digest: string; input_digest: string; input_payload: string | null; reason_code: string; terms_json: string; terms_digest: string;
  approval_digest: string; status: string; approver_address: string | null; approval_signature: string | null };

async function verifyStoredApproval(row: StoredApprovalRow): Promise<ApprovalTerms> {
  const terms = parseJsonField(row.terms_json) as ApprovalTerms | null;
  if (!terms || !Number.isSafeInteger(terms.acceptBy) || !Number.isSafeInteger(terms.deliveryDeadline) || !Number.isSafeInteger(terms.dueDate)) {
    throw new ApiError(503, "approval_record_integrity_failure");
  }
  const computedTermsDigest = `0x${await digest(canonicalJson(terms))}`;
  if (computedTermsDigest.toLowerCase() !== row.terms_digest.toLowerCase()
    || (row.input_payload !== null && keccak256(stringToHex(row.input_payload)).toLowerCase() !== row.input_digest.toLowerCase())) {
    throw new ApiError(503, "approval_record_integrity_failure");
  }
  const computedApprovalDigest = `0x${await digest(canonicalJson({ requestId: row.id, businessId: row.business_id,
    ownerAddress: row.owner_address.toLowerCase(), requesterAddress: row.requester_address.toLowerCase(), policyVersion: row.policy_version,
    policyDigest: row.policy_digest.toLowerCase(), inputDigest: row.input_digest.toLowerCase(), inputPayload: row.input_payload,
    reasonCode: row.reason_code, termsDigest: computedTermsDigest }))}`;
  if (computedApprovalDigest.toLowerCase() !== row.approval_digest.toLowerCase()) throw new ApiError(503, "approval_record_integrity_failure");
  if (row.status === "approved") {
    if (!row.approver_address || !row.approval_signature || row.approver_address.toLowerCase() !== row.owner_address.toLowerCase()) {
      throw new ApiError(503, "approval_record_integrity_failure");
    }
    let signer: string;
    try { signer = (await recoverMessageAddress({ message: `MERCERY_POLICY_APPROVAL_V1:${row.approval_digest}`, signature: row.approval_signature as `0x${string}` })).toLowerCase(); }
    catch { throw new ApiError(503, "approval_record_integrity_failure"); }
    if (signer !== row.owner_address.toLowerCase()) throw new ApiError(503, "approval_record_integrity_failure");
  } else if (row.status !== "pending") throw new ApiError(503, "approval_record_integrity_failure");
  return terms;
}

async function createOwnerApprovalRequest(request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env); const principal = await authenticate(request, env); const key = requireIdempotencyKey(request);
  const payloadLimit = Number(env.INPUT_LIMIT_BYTES) || 2_000_000;
  const raw = await readText(request, payloadLimit + 64_000);
  let body: { businessId?: number; policyVersion?: string; policyDigest?: string; inputDigest?: string; inputPayload?: string; reasonCode?: string; terms?: ApprovalTerms };
  try { body = JSON.parse(raw) as typeof body; } catch { throw new ApiError(400, "invalid_json"); }
  const businessId = Number(body.businessId); const terms = body.terms;
  if (!Number.isSafeInteger(businessId) || businessId < 1 || !body.policyVersion || body.policyVersion.length > 64
    || !/^0x[0-9a-fA-F]{64}$/.test(body.policyDigest ?? "") || !/^0x[0-9a-fA-F]{64}$/.test(body.inputDigest ?? "")
    || (body.inputPayload !== undefined && (typeof body.inputPayload !== "string" || new TextEncoder().encode(body.inputPayload).byteLength > payloadLimit))
    || !body.reasonCode || !/^[A-Za-z0-9._:-]{1,96}$/.test(body.reasonCode) || !terms
    || terms.debtorBusinessId !== businessId || !Number.isSafeInteger(terms.creditorBusinessId) || Number(terms.creditorBusinessId) < 1
    || terms.creditorBusinessId === businessId || !/^[1-9][0-9]{0,77}$/.test(terms.amountUnits ?? "")
    || !/^0x[0-9a-fA-F]{64}$/.test(terms.serviceId ?? "") || !/^0x[0-9a-fA-F]{64}$/.test(terms.inputHash ?? "")
    || typeof terms.immediate !== "boolean" || !Number.isSafeInteger(terms.acceptBy) || !Number.isSafeInteger(terms.deliveryDeadline)
    || !Number.isSafeInteger(terms.acceptanceWindow) || !Number.isSafeInteger(terms.dueDate) || (terms.acceptanceWindow ?? 0) <= 0
    || (terms.acceptBy ?? 0) <= 0 || (terms.deliveryDeadline ?? 0) < (terms.acceptBy ?? 0) || (terms.dueDate ?? 0) < (terms.deliveryDeadline ?? 0)) {
    throw new ApiError(400, "invalid_owner_approval_request");
  }
  const business = await readKernelTuple(env, "businesses", [BigInt(businessId)]);
  const owner = String(business[0]).toLowerCase(); const operator = String(business[6]).toLowerCase();
  const operatorExpiry = BigInt(business[7] as bigint);
  if (!Boolean(business[11])) throw new ApiError(409, "business_inactive");
  if (principal.walletAddress !== owner && !(principal.walletAddress === operator && BigInt(Math.floor(Date.now() / 1000)) < operatorExpiry)) {
    throw new ApiError(403, "business_participant_required");
  }
  const policyDigest = body.policyDigest!.toLowerCase(); const inputDigest = body.inputDigest!.toLowerCase();
  if (terms.inputHash!.toLowerCase() !== inputDigest
    || (body.inputPayload !== undefined && keccak256(stringToHex(body.inputPayload)).toLowerCase() !== inputDigest)) {
    throw new ApiError(409, "approval_input_digest_mismatch");
  }
  const termsJson = canonicalJson(terms); const termsDigest = `0x${await digest(termsJson)}`;
  const requestDigest = await digest(`POST\n/v1/approvals\n${raw}`);
  const claim = await claimIdempotency(db, principal.userId, key, requestDigest, id());
  if (claim.kind === "complete") return json(claim.response, 200, origin);
  if (claim.kind === "busy") return json({ approvalRequestId: claim.row.resource_id, state: "processing", retryAfterSeconds: 2 }, 202, origin);
  try {
    if ((terms.acceptBy ?? 0) <= Math.floor(Date.now() / 1000)) throw new ApiError(409, "approval_terms_expired");
    const requestId = claim.row.resource_id;
    const approvalDigest = `0x${await digest(canonicalJson({ requestId, businessId, ownerAddress: owner, requesterAddress: principal.walletAddress,
      policyVersion: body.policyVersion, policyDigest, inputDigest,
      inputPayload: body.inputPayload ?? null, reasonCode: body.reasonCode, termsDigest }))}`;
    const response = { approvalRequestId: requestId, businessId, status: "pending", policyVersion: body.policyVersion,
      policyDigest, inputDigest, ...(body.inputPayload === undefined ? {} : { inputPayload: body.inputPayload }), reasonCode: body.reasonCode,
      terms, termsDigest, approvalDigest, ownerAddress: owner, requesterAddress: principal.walletAddress,
      approvalMessage: `MERCERY_POLICY_APPROVAL_V1:${approvalDigest}` };
    const timestamp = now();
    const result = await db.batch([
      db.prepare(`INSERT INTO owner_approval_requests(id,business_id,owner_address,requester_address,requester_user_id,policy_version,policy_digest,input_digest,input_payload,
        reason_code,terms_json,terms_digest,approval_digest,status,idempotency_actor,idempotency_key,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?)`)
        .bind(requestId, businessId, owner, principal.walletAddress, principal.userId, body.policyVersion, policyDigest, inputDigest,
          body.inputPayload ?? null, body.reasonCode, termsJson, termsDigest, approvalDigest, principal.userId, key, timestamp, timestamp),
      db.prepare(`UPDATE idempotency_keys SET state='completed',response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=?
        WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?
          AND EXISTS(SELECT 1 FROM owner_approval_requests WHERE id=? AND approval_digest=?)`)
        .bind(JSON.stringify(response), timestamp, principal.userId, key, requestDigest, claim.leaseOwner, requestId, approvalDigest)
    ]);
    if (Number(result[0]?.meta.changes ?? 0) !== 1) throw new ApiError(409, "approval_request_persistence_conflict");
    return json(response, 201, origin);
  } catch (error) {
    await db.prepare("UPDATE idempotency_keys SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
      .bind(now(), principal.userId, key, claim.leaseOwner).run();
    throw error;
  }
}

async function listOwnerApprovalRequests(request: Request, env: Env) {
  const db = requireDb(env); const principal = await authenticate(request, env);
  const businessId = Number(new URL(request.url).searchParams.get("businessId"));
  if (!Number.isSafeInteger(businessId) || businessId < 1) throw new ApiError(400, "invalid_business_id");
  const business = await readKernelTuple(env, "businesses", [BigInt(businessId)]);
  const owner = String(business[0]).toLowerCase();
  if (owner === `0x${"0".repeat(40)}`) throw new ApiError(404, "business_not_found");
  const rows = await db.prepare(`SELECT id,business_id,owner_address,requester_address,policy_version,policy_digest,input_digest,input_payload,reason_code,terms_json,terms_digest,
    approval_digest,status,approver_address,approval_signature,approved_at,created_at,updated_at FROM owner_approval_requests
    WHERE business_id=? AND (lower(owner_address)=? OR lower(requester_address)=?) ORDER BY created_at DESC LIMIT 250`)
    .bind(businessId, principal.walletAddress, principal.walletAddress).all<StoredApprovalRow & Record<string, unknown>>();
  const requests = [];
  for (const row of rows.results) {
    const terms = await verifyStoredApproval(row);
    requests.push({ ...row, inputPayload: row.input_payload, terms });
  }
  return { businessId, requests };
}

async function approveOwnerApprovalRequest(requestId: string, request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env); const principal = await authenticate(request, env); const key = requireIdempotencyKey(request);
  const raw = await readText(request, 16_000);
  let body: { approvalDigest?: string; signature?: string };
  try { body = JSON.parse(raw) as typeof body; } catch { throw new ApiError(400, "invalid_json"); }
  if (!/^0x[0-9a-fA-F]{64}$/.test(body.approvalDigest ?? "") || !/^0x[0-9a-fA-F]{130}$/.test(body.signature ?? "")) {
    throw new ApiError(400, "invalid_approval_signature_request");
  }
  const submittedApprovalDigest = body.approvalDigest!.toLowerCase();
  const row = await db.prepare(`SELECT id,business_id,owner_address,requester_address,policy_version,policy_digest,input_digest,input_payload,reason_code,terms_json,
    terms_digest,approval_digest,status,approver_address,approval_signature FROM owner_approval_requests WHERE id=?`)
    .bind(requestId).first<StoredApprovalRow>();
  if (!row) throw new ApiError(404, "approval_request_not_found");
  await businessForOwner(env, row.business_id, principal.walletAddress);
  const terms = await verifyStoredApproval(row);
  if (row.owner_address.toLowerCase() !== principal.walletAddress || row.approval_digest.toLowerCase() !== submittedApprovalDigest) {
    throw new ApiError(409, "approval_digest_or_owner_mismatch");
  }
  if (row.status === "pending" && (terms.acceptBy ?? 0) <= Math.floor(Date.now() / 1000)) throw new ApiError(409, "approval_terms_expired");
  const requestDigest = await digest(`POST\n/v1/approvals/${requestId}/approve\n${raw}`);
  const claim = await claimIdempotency(db, principal.userId, key, requestDigest, requestId);
  if (claim.kind === "complete") return json(claim.response, 200, origin);
  if (claim.kind === "busy") return json({ approvalRequestId: requestId, status: row.status, retryAfterSeconds: 2 }, 202, origin);
  if (row.status !== "pending") {
    await db.prepare("UPDATE idempotency_keys SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
      .bind(now(), principal.userId, key, claim.leaseOwner).run();
    throw new ApiError(409, "approval_request_not_pending");
  }
  let signer: string;
  try { signer = (await recoverMessageAddress({ message: `MERCERY_POLICY_APPROVAL_V1:${row.approval_digest}`, signature: body.signature as `0x${string}` })).toLowerCase(); }
  catch {
    await db.prepare("UPDATE idempotency_keys SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
      .bind(now(), principal.userId, key, claim.leaseOwner).run();
    throw new ApiError(400, "invalid_owner_approval_signature");
  }
  if (signer !== row.owner_address.toLowerCase() || signer !== principal.walletAddress) {
    await db.prepare("UPDATE idempotency_keys SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
      .bind(now(), principal.userId, key, claim.leaseOwner).run();
    throw new ApiError(403, "approval_must_be_signed_by_business_owner");
  }
  const response = { approvalRequestId: requestId, businessId: row.business_id, status: "approved", ownerAddress: signer,
    termsDigest: row.terms_digest, approvalDigest: row.approval_digest, approvalSignature: body.signature, approvedAt: now() };
  const timestamp = now();
  const result = await db.batch([
    db.prepare(`UPDATE owner_approval_requests SET status='approved',approver_address=?,approval_signature=?,approved_at=?,updated_at=?
      WHERE id=? AND business_id=? AND lower(owner_address)=? AND approval_digest=? AND status='pending'`)
      .bind(signer, body.signature, timestamp, timestamp, requestId, row.business_id, signer, row.approval_digest),
    db.prepare(`UPDATE idempotency_keys SET state='completed',response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=?
      WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?
        AND EXISTS(SELECT 1 FROM owner_approval_requests WHERE id=? AND status='approved' AND approval_signature=?)`)
      .bind(JSON.stringify(response), timestamp, principal.userId, key, requestDigest, claim.leaseOwner, requestId, body.signature)
  ]);
  if (Number(result[0]?.meta.changes ?? 0) !== 1) {
    await db.prepare("UPDATE idempotency_keys SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
      .bind(now(), principal.userId, key, claim.leaseOwner).run();
    throw new ApiError(409, "approval_request_not_pending");
  }
  return json(response, 200, origin);
}

function parseJsonField(value: unknown) { if (typeof value !== "string") return null; try { return JSON.parse(value) as unknown; } catch { return null; } }

async function reportJob(request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const key = requireIdempotencyKey(request);
  const limit = Number(env.INPUT_LIMIT_BYTES || 2_000_000);
  const raw = await readText(request, limit);
  let body: { input?: string; inputType?: "csv" | "json"; orderId?: string };
  try { body = JSON.parse(raw) as typeof body; } catch { throw new ApiError(400, "invalid_json"); }
  if (typeof body.input !== "string" || body.input.length === 0) throw new ApiError(400, "input_required");
  if (body.inputType !== undefined && body.inputType !== "csv" && body.inputType !== "json") throw new ApiError(400, "invalid_input_type");
  if (body.orderId !== undefined) {
    const order = await db.prepare("SELECT id FROM orders WHERE id=? AND lower(wallet_address)=?").bind(body.orderId, principal.walletAddress).first<{ id: string }>();
    if (!order) throw new ApiError(404, "owned_order_not_found");
  }
  const requestDigest = await digest(`POST\n/v1/jobs/report\n${raw}`);
  const lease = await claimIdempotency(db, principal.userId, key, requestDigest, id());
  if (lease.kind === "complete") return await renderStoredReport(db, lease.response, principal, origin);
  if (lease.kind === "busy") return json({ jobId: lease.row.resource_id, state: "in_progress", retryAfterSeconds: 2 }, 202, origin);

  const jobId = lease.row.resource_id;
  const timestamp = now();
  const inputDigest = await digest(body.input);
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO jobs (id,order_id,service_version_id,state,input_digest,created_at,updated_at)
      VALUES (?,?,?,'queued',?,?,?)`).bind(jobId, body.orderId ?? null, "report-1.0.0", inputDigest, timestamp, timestamp),
    db.prepare(`INSERT OR IGNORE INTO job_inputs (job_id,user_id,owner_address,input_text,input_type,created_at)
      VALUES (?,?,?,?,?,?)`).bind(jobId, principal.userId, principal.walletAddress, body.input, body.inputType ?? "csv", timestamp),
    db.prepare(`INSERT OR IGNORE INTO job_tenants (job_id,user_id,wallet_address,created_at)
      VALUES (?,?,?,?)`).bind(jobId, principal.userId, principal.walletAddress, timestamp)
  ]);
  const job = await db.prepare(`SELECT j.* FROM jobs j JOIN job_tenants t ON t.job_id=j.id
    WHERE j.id=? AND t.user_id=? AND lower(t.wallet_address)=?`).bind(jobId, principal.userId, principal.walletAddress).first<JobRow>();
  const savedInput = await db.prepare("SELECT user_id,owner_address,input_text,input_type FROM job_inputs WHERE job_id=?").bind(jobId).first<{ user_id: string; owner_address: string; input_text: string; input_type: "csv" | "json" }>();
  if (!job || !savedInput || savedInput.user_id !== principal.userId || job.input_digest !== inputDigest) throw new ApiError(409, "job_recovery_payload_mismatch");
  let response: Record<string, unknown>;
  try {
    response = await executeReportJob(db, env, principal, job, savedInput, lease.leaseOwner, lease.leaseUntil);
  } catch (error) {
    await releaseJobExecution(db, job.id, principal.userId, key, requestDigest, lease.leaseOwner);
    throw error;
  }
  if (response.state === "completed") return await renderStoredReport(db, response, principal, origin);
  return json(response, 202, origin);
}

type QuoteTermsValue = {
  providerBusinessId: bigint; payer: `0x${string}`; serviceId: `0x${string}`; inputHash: `0x${string}`;
  price: bigint; milestoneAmount: bigint; milestoneRecipient: `0x${string}`; tokenAddress: `0x${string}`;
  deliveryDeadline: bigint; acceptanceWindow: bigint; salt: `0x${string}`;
};
type QuoteRequest = { serviceId?: string; input?: string; inputType?: "csv" | "json"; payer?: string };

const quoteTermsTypes = {
  QuoteTerms: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
  ]
} as const;

async function createSignedQuote(request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const key = requireIdempotencyKey(request);
  const raw = await readText(request, Number(env.INPUT_LIMIT_BYTES || 2_000_000));
  let body: QuoteRequest;
  try { body = JSON.parse(raw) as QuoteRequest; } catch { throw new ApiError(400, "invalid_json"); }
  const service = services.find(item => item.id === body.serviceId);
  if (!service) throw new ApiError(400, "unsupported_service_id");
  if (typeof body.input !== "string" || body.input.length === 0) throw new ApiError(400, "input_required");
  if (body.inputType !== "csv" && body.inputType !== "json") throw new ApiError(400, "invalid_input_type");
  if (service.id === "assurance-check" && body.inputType !== "json") throw new ApiError(400, "assurance_requires_json_input");
  if (body.payer && (!/^0x[0-9a-fA-F]{40}$/.test(body.payer) || body.payer.toLowerCase() !== principal.walletAddress)) {
    throw new ApiError(403, "quote_payer_must_match_authenticated_wallet");
  }
  const requestDigest = await digest(`POST\n/v1/quotes\n${raw}`);
  const claim = await claimIdempotency(db, principal.userId, key, requestDigest, `quote-request:${id()}`);
  if (claim.kind === "complete") return json(claim.response, 200, origin);
  if (claim.kind === "busy") return json({ quoteRequestId: claim.row.resource_id, state: "processing", retryAfterSeconds: 2, funded: false, paymentStatus: "not_funded" }, 202, origin);
  try {
    const chainId = Number(env.CHAIN_ID);
    if (chainId !== 44005 || !env.KERNEL_ADDRESS || !/^0x[0-9a-fA-F]{40}$/.test(env.KERNEL_ADDRESS)) throw new ApiError(503, "quote_network_configuration_invalid");
    if (!/^0x[0-9a-fA-F]{40}$/.test(env.TOKEN_ADDRESS)) throw new ApiError(503, "quote_token_configuration_invalid");
    const kernel = env.KERNEL_ADDRESS.toLowerCase() as `0x${string}`;
    const tokenAddress = env.TOKEN_ADDRESS.toLowerCase() as `0x${string}`;
    const observedChain = Number.parseInt(await rpc<string>(env, "eth_chainId", []), 16);
    if (observedChain !== chainId) throw new ApiError(503, "rpc_chain_id_mismatch");
    const onchainTokenData = await rpc<`0x${string}`>(env, "eth_call", [{ to: kernel, data: encodeFunctionData({ abi: serviceKernelAbi, functionName: "token" }) }, "latest"]);
    const onchainToken = String(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "token", data: onchainTokenData })).toLowerCase();
    if (onchainToken !== tokenAddress) throw new ApiError(503, "configured_token_does_not_match_kernel");
    const decimalsData = await rpc<`0x${string}`>(env, "eth_call", [{ to: tokenAddress, data: encodeFunctionData({ abi: tokenConfigAbi, functionName: "decimals" }) }, "latest"]);
    if (Number(decodeFunctionResult({ abi: tokenConfigAbi, functionName: "decimals", data: decimalsData })) !== 6) throw new ApiError(503, "configured_token_decimals_mismatch");

    const signerKey = service.id === "operating-report" ? env.SERVICE_A_PRIVATE_KEY
      : service.id === "normalize-csv" ? env.SERVICE_B_PRIVATE_KEY : env.SERVICE_C_PRIVATE_KEY;
    if (!signerKey || !/^(0x)?[0-9a-fA-F]{64}$/.test(signerKey)) throw new ApiError(503, "quote_signer_not_configured");
    const normalizedKey = (signerKey.startsWith("0x") ? signerKey : `0x${signerKey}`) as `0x${string}`;
    const signer = privateKeyToAccount(normalizedKey);
    const business = await readKernelTuple(env, "businesses", [BigInt(service.businessId)]);
    const providerOwner = String(business[0]).toLowerCase();
    const operator = String(business[6]).toLowerCase();
    const operatorExpiry = BigInt(business[7] as bigint);
    const perPurchaseCap = BigInt(business[8] as bigint);
    const active = Boolean(business[11]);
    if (!active) throw new ApiError(409, "quote_provider_inactive");

    const serviceHash = keccak256(stringToHex(service.id));
    const milestoneAmount = service.id === "operating-report" ? 20_000n : 0n;
    const zeroAddress = "0x0000000000000000000000000000000000000000" as const;
    let milestoneRecipient: `0x${string}` = zeroAddress;
    if (milestoneAmount > 0n) {
      if (!env.QUOTE_ASSURANCE_RECIPIENT || !/^0x[0-9a-fA-F]{40}$/.test(env.QUOTE_ASSURANCE_RECIPIENT) || /^0x0{40}$/i.test(env.QUOTE_ASSURANCE_RECIPIENT)) {
        throw new ApiError(503, "quote_assurance_recipient_not_configured");
      }
      milestoneRecipient = env.QUOTE_ASSURANCE_RECIPIENT.toLowerCase() as `0x${string}`;
    }
    const unixNow = Math.floor(Date.now() / 1000);
    const terms: QuoteTermsValue = {
      providerBusinessId: BigInt(service.businessId), payer: principal.walletAddress as `0x${string}`,
      serviceId: serviceHash, inputHash: keccak256(stringToHex(body.input)), price: BigInt(service.priceUnits),
      milestoneAmount, milestoneRecipient, tokenAddress,
      deliveryDeadline: BigInt(unixNow + 24 * 60 * 60), acceptanceWindow: 2n * 60n * 60n,
      salt: randomBytes32()
    };
    if (terms.inputHash === `0x${"0".repeat(64)}` || terms.salt === `0x${"0".repeat(64)}`) throw new ApiError(500, "quote_hash_or_salt_invalid");
    const typedData = {
      domain: { name: "MERCERY CommerceKernel", version: "2", chainId, verifyingContract: kernel },
      types: quoteTermsTypes, primaryType: "QuoteTerms" as const, message: terms
    };
    const localDigest = hashTypedData(typedData);
    const chainDigestData = await rpc<`0x${string}`>(env, "eth_call", [{
      to: kernel, data: encodeFunctionData({ abi: serviceKernelAbi, functionName: "quoteDigest", args: [terms] })
    }, "latest"]);
    const chainDigest = String(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "quoteDigest", data: chainDigestData })).toLowerCase();
    if (chainDigest !== localDigest.toLowerCase()) throw new ApiError(503, "quote_eip712_digest_mismatch");

    if (signer.address.toLowerCase() !== providerOwner) {
      if (signer.address.toLowerCase() !== operator || BigInt(unixNow) >= operatorExpiry || terms.price > perPurchaseCap) {
        throw new ApiError(403, "quote_signer_not_authorized_for_provider");
      }
      const servicePermissionData = await rpc<`0x${string}`>(env, "eth_call", [{ to: kernel,
        data: encodeFunctionData({ abi: serviceKernelAbi, functionName: "quoteServicePermission", args: [terms.providerBusinessId, terms.serviceId] }) }, "latest"]);
      if (!Boolean(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "quoteServicePermission", data: servicePermissionData }))) {
        throw new ApiError(403, "quote_operator_service_permission_missing");
      }
      if (milestoneAmount > 0n) {
        const recipientPermissionData = await rpc<`0x${string}`>(env, "eth_call", [{ to: kernel,
          data: encodeFunctionData({ abi: serviceKernelAbi, functionName: "quoteRecipientPermission", args: [terms.providerBusinessId, terms.milestoneRecipient] }) }, "latest"]);
        if (!Boolean(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "quoteRecipientPermission", data: recipientPermissionData }))) {
          throw new ApiError(403, "quote_operator_recipient_permission_missing");
        }
      }
    }
    const signature = await signer.signTypedData(typedData);
    const wireTerms = {
      providerBusinessId: terms.providerBusinessId.toString(), payer: terms.payer, serviceId: terms.serviceId, inputHash: terms.inputHash,
      price: terms.price.toString(), milestoneAmount: terms.milestoneAmount.toString(), milestoneRecipient: terms.milestoneRecipient,
      tokenAddress: terms.tokenAddress, deliveryDeadline: terms.deliveryDeadline.toString(), acceptanceWindow: terms.acceptanceWindow.toString(), salt: terms.salt
    };
    const response = {
      state: "signed", quoteId: localDigest, digest: localDigest, terms: wireTerms, signature, signer: signer.address,
      domain: { name: "MERCERY CommerceKernel", version: "2", chainId, verifyingContract: kernel }, primaryType: "QuoteTerms",
      service: { id: service.id, version: service.version }, inputDigest: await digest(body.input), inputType: body.inputType,
      chainId, kernelAddress: kernel, tokenAddress, tokenDecimals: 6,
      funded: false, paymentStatus: "not_funded",
      fundingNote: "This response is a signed quote only. No funding or payment is asserted."
    };
    const timestamp = now();
    const expiry = new Date(Number(terms.deliveryDeadline) * 1000).toISOString();
    await db.batch([
      db.prepare(`INSERT INTO quotes(id,service_version_id,payer_address,terms_hash,price_units,expires_at,chain_id,kernel_address,created_at,
        service_id,input_digest,input_hash,typed_terms_json,signature,typed_digest,signer_address,salt)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(localDigest.toLowerCase(), service.version, principal.walletAddress, localDigest.toLowerCase(), terms.price.toString(), expiry,
          chainId, kernel, timestamp, service.id, await digest(body.input), terms.inputHash, JSON.stringify(wireTerms), signature,
          localDigest.toLowerCase(), signer.address.toLowerCase(), terms.salt),
      db.prepare(`UPDATE idempotency_keys SET state='completed',resource_id=?,response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=?
        WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?`)
        .bind(localDigest.toLowerCase(), JSON.stringify(response), timestamp, principal.userId, key, requestDigest, claim.leaseOwner)
    ]);
    return json(response, 201, origin);
  } catch (error) {
    await db.prepare(`UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=?
      WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?`)
      .bind(now(), now(), principal.userId, key, requestDigest, claim.leaseOwner).run();
    throw error;
  }
}

function randomBytes32(): `0x${string}` {
  const bytes = new Uint8Array(32);
  do { crypto.getRandomValues(bytes); } while (bytes.every(byte => byte === 0));
  return `0x${[...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

type ServiceRequest = { orderId?: string; fundingTxHash?: string; serviceId?: string; input?: string; inputType?: "csv" | "json" };
type StoredServiceInput = { user_id: string; owner_address: string; input_text: string; input_type: "csv" | "json" };

async function serviceJob(request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const key = requireIdempotencyKey(request);
  const raw = await readText(request, Number(env.INPUT_LIMIT_BYTES || 2_000_000));
  let body: ServiceRequest;
  try { body = JSON.parse(raw) as ServiceRequest; } catch { throw new ApiError(400, "invalid_json"); }
  if (!body.orderId || !/^0x[0-9a-fA-F]{64}$/.test(body.orderId)) throw new ApiError(400, "invalid_order_id");
  if (!body.fundingTxHash || !/^0x[0-9a-fA-F]{64}$/.test(body.fundingTxHash)) throw new ApiError(400, "invalid_funding_transaction_hash");
  if (!body.serviceId || !serviceWorkerId[body.serviceId]) throw new ApiError(400, "unsupported_service_id");
  if (typeof body.input !== "string" || body.input.length === 0) throw new ApiError(400, "input_required");
  if (body.inputType !== "csv" && body.inputType !== "json") throw new ApiError(400, "invalid_input_type");
  if (body.serviceId === "assurance-check" && body.inputType !== "json") throw new ApiError(400, "assurance_requires_json_input");

  const normalizedBody = { ...body, orderId: body.orderId.toLowerCase(), fundingTxHash: body.fundingTxHash.toLowerCase() };
  const inputDigest = await digest(body.input);
  const requestDigest = await digest(`POST\n/v1/jobs/service\n${raw}`);
  const candidateJobId = id();
  const claim = await claimIdempotency(db, principal.userId, key, requestDigest, candidateJobId);
  if (claim.kind === "complete") return json(withServiceArtifactUrl(claim.response), 200, origin);
  if (claim.kind === "busy") return json(servicePending(claim.row.resource_id, normalizedBody.orderId, body.serviceId), 202, origin);
  let activeJobId = claim.row.resource_id;

  try {
    // The idempotency key is claimed before network work, but the on-chain funding proof must pass before a job is persisted or an adapter runs.
    const verified = await verifyOrderFunding(env, principal.walletAddress, normalizedBody);
    const existing = await db.prepare(`SELECT order_id,job_id,payer_address,service_id,input_digest,funding_tx_hash
      FROM service_job_orders WHERE order_id=?`).bind(normalizedBody.orderId).first<{
        order_id: string; job_id: string; payer_address: string; service_id: string; input_digest: string; funding_tx_hash: string;
      }>();
    if (existing && (existing.payer_address.toLowerCase() !== principal.walletAddress || existing.service_id !== body.serviceId
      || existing.input_digest !== inputDigest || existing.funding_tx_hash.toLowerCase() !== normalizedBody.fundingTxHash)) {
      throw new ApiError(409, "order_already_bound_to_different_service_job");
    }
    if (!existing && verified.orderStatus !== 1) throw new ApiError(409, "order_not_ready_for_service");
    const timestamp = now();
    if (!existing) {
      await persistServiceJob(db, env, principal, normalizedBody, body.serviceId, inputDigest, verified, candidateJobId, timestamp);
    }
    const mapping = await db.prepare(`SELECT order_id,job_id,payer_address,service_id,input_digest,funding_tx_hash
      FROM service_job_orders WHERE order_id=?`).bind(normalizedBody.orderId).first<{
        order_id: string; job_id: string; payer_address: string; service_id: string; input_digest: string; funding_tx_hash: string;
      }>();
    if (!mapping) throw new ApiError(503, "service_job_claim_unavailable");
    if (mapping.payer_address.toLowerCase() !== principal.walletAddress || mapping.service_id !== body.serviceId || mapping.input_digest !== inputDigest
      || mapping.funding_tx_hash.toLowerCase() !== normalizedBody.fundingTxHash) throw new ApiError(409, "order_already_bound_to_different_service_job");
    const jobId = mapping.job_id;
    activeJobId = jobId;
    if (jobId !== candidateJobId) {
      await db.prepare(`UPDATE idempotency_keys SET resource_id=?,updated_at=? WHERE actor=? AND key=? AND request_digest=? AND lease_owner=?`)
        .bind(jobId, timestamp, principal.userId, key, requestDigest, claim.leaseOwner).run();
    }
    const job = await db.prepare("SELECT * FROM jobs WHERE id=?").bind(jobId).first<JobRow>();
    const saved = await db.prepare("SELECT user_id,owner_address,input_text,input_type FROM job_inputs WHERE job_id=?")
      .bind(jobId).first<StoredServiceInput>();
    if (!job) throw new ApiError(503, "service_job_record_unavailable");
    if (job.state === "completed") {
      const response = await serviceResponse(db, jobId);
      await completeIdempotency(db, principal.userId, key, requestDigest, jobId, claim.leaseOwner, response);
      return json(response, 200, origin);
    }
    if (!saved || saved.user_id !== principal.userId || saved.owner_address.toLowerCase() !== principal.walletAddress || job.input_digest !== inputDigest) {
      throw new ApiError(409, "service_job_recovery_payload_mismatch");
    }
    const result = await executeServiceJob(db, env, principal, job, saved, body.serviceId, normalizedBody, claim.leaseOwner, principal.userId, key, requestDigest);
    return json(result, result.state === "completed" ? 200 : 202, origin);
  } catch (error) {
    await releaseJobExecution(db, activeJobId, principal.userId, key, requestDigest, claim.leaseOwner);
    throw error;
  }
}

type PurchaseWorkflowRequest = { purchaseId?: string; input?: string; inputType?: "csv" | "json" };
type SupplierPurchaseState = { purchaseId: string; jobId: string; debtorBusinessId: number; supplierBusinessId: number; serviceId: string;
  inputHash: string; inputDigest: string; amount: bigint; status: number; supplierOwner: string; supplierOperator: string; operatorExpiry: bigint;
  debtorOwner: string; participants: string[] };
type SupplierAttempt = { attempt_id: string; attempt_number: number; purchase_id: string; operator_address: string; delivery_hash: string;
  tx_hash: string; signed_transaction: string; nonce: number; status: string };

async function supplierPurchaseJob(request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env); const principal = await authenticate(request, env); const key = requireIdempotencyKey(request);
  const raw = await readText(request, Number(env.INPUT_LIMIT_BYTES || 2_000_000));
  let body: PurchaseWorkflowRequest;
  try { body = JSON.parse(raw) as PurchaseWorkflowRequest; } catch { throw new ApiError(400, "invalid_json"); }
  if (!body.purchaseId || !/^0x[0-9a-fA-F]{64}$/.test(body.purchaseId) || typeof body.input !== "string" || !body.input.length
    || (body.inputType !== "csv" && body.inputType !== "json")) throw new ApiError(400, "invalid_supplier_workflow_request");
  const purchaseId = body.purchaseId.toLowerCase();
  const requestDigest = await digest(`POST\n/v1/jobs/purchase\n${raw}`);
  const jobIdCandidate = id();
  const claim = await claimIdempotency(db, principal.userId, key, requestDigest, jobIdCandidate);
  if (claim.kind === "complete") {
    await requireCurrentPurchaseParticipant(db, env, claim.row.resource_id, principal.walletAddress);
    return json(claim.response, 200, origin);
  }
  if (claim.kind === "busy") return json({ jobId: claim.row.resource_id, purchaseId, state: "in_progress", retryAfterSeconds: 2 }, 202, origin);
  let activeJobId = claim.row.resource_id;
  try {
    const inputDigest = await digest(body.input);
    const existing = await db.prepare(`SELECT purchase_id,job_id,debtor_business_id,supplier_business_id,service_id,input_hash,input_digest,state
      ,delivery_hash FROM supplier_purchase_workflows WHERE purchase_id=?`).bind(purchaseId).first<Record<string, unknown> & { job_id: string; input_digest: string; service_id: string; delivery_hash: string | null }>();
    const purchase = await verifySupplierPurchase(env, principal.walletAddress, purchaseId, body.input, body.inputType,
      existing?.delivery_hash ?? undefined);
    if (existing && (existing.input_digest !== inputDigest || existing.service_id !== purchase.serviceId)) throw new ApiError(409, "purchase_already_bound_to_different_job");
    const jobId = existing?.job_id ?? await persistSupplierPurchase(db, principal, purchase, body, inputDigest, jobIdCandidate);
    activeJobId = jobId;
    if (jobId !== jobIdCandidate) await db.prepare(`UPDATE idempotency_keys SET resource_id=?,updated_at=? WHERE actor=? AND key=? AND request_digest=? AND lease_owner=?`)
      .bind(jobId, now(), principal.userId, key, requestDigest, claim.leaseOwner).run();
    const job = await db.prepare("SELECT * FROM jobs WHERE id=?").bind(jobId).first<JobRow>();
    const saved = await db.prepare("SELECT user_id,owner_address,input_text,input_type FROM job_inputs WHERE job_id=?").bind(jobId).first<StoredServiceInput>();
    if (!job || !saved || saved.input_text !== body.input || saved.input_type !== body.inputType || job.input_digest !== inputDigest) {
      throw new ApiError(409, "supplier_job_recovery_payload_mismatch");
    }
    const response = await executeSupplierPurchase(db, env, principal, job, saved, purchase, claim.leaseOwner, principal.userId, key, requestDigest);
    return json(response, response.state === "completed" ? 200 : 202, origin);
  } catch (error) {
    await releaseJobExecution(db, activeJobId, principal.userId, key, requestDigest, claim.leaseOwner);
    throw error;
  }
}

async function verifySupplierPurchase(env: Env, sessionWallet: string, purchaseId: string, input: string, inputType: "csv" | "json", expectedDeliveryHash?: string): Promise<SupplierPurchaseState> {
  if (Number(env.CHAIN_ID) !== 44005 || !env.KERNEL_ADDRESS || Number.parseInt(await rpc<string>(env, "eth_chainId", []), 16) !== 44005) {
    throw new ApiError(503, "purchase_chain_configuration_mismatch");
  }
  const tuple = await readKernelTuple(env, "purchases", [purchaseId as `0x${string}`]);
  const debtorBusinessId = Number(tuple[0] as bigint); const supplierBusinessId = Number(tuple[1] as bigint);
  const amount = BigInt(tuple[2] as bigint); const serviceHash = String(tuple[8]).toLowerCase(); const inputHash = String(tuple[9]).toLowerCase();
  const deliveryHash = String(tuple[10]).toLowerCase(); const status = Number(tuple[16]);
  if (BigInt(tuple[5] as bigint) <= BigInt(Math.floor(Date.now() / 1000)) && status === 2) throw new ApiError(409, "purchase_delivery_deadline_expired");
  const service = services.find(item => item.businessId === supplierBusinessId && keccak256(stringToHex(item.id)).toLowerCase() === serviceHash);
  if (!service || !serviceWorkerId[service.id]) throw new ApiError(409, "purchase_service_unsupported");
  if (service.id === "assurance-check" && inputType !== "json") throw new ApiError(400, "assurance_requires_json_input");
  if (keccak256(stringToHex(input)).toLowerCase() !== inputHash) throw new ApiError(409, "purchase_input_hash_mismatch");
  const supplierAccepted = status === 2 && deliveryHash === `0x${"0".repeat(64)}`;
  const deliveryRecovery = status === 3 && Boolean(expectedDeliveryHash) && deliveryHash === expectedDeliveryHash!.toLowerCase();
  if ((!supplierAccepted && !deliveryRecovery) || amount <= 0n) throw new ApiError(409, "purchase_not_supplier_accepted");
  const [debtor, supplier] = await Promise.all([
    readKernelTuple(env, "businesses", [BigInt(debtorBusinessId)]), readKernelTuple(env, "businesses", [BigInt(supplierBusinessId)])
  ]);
  if (!Boolean(debtor[11]) || !Boolean(supplier[11])) throw new ApiError(409, "purchase_business_inactive");
  const debtorOwner = String(debtor[0]).toLowerCase(); const supplierOwner = String(supplier[0]).toLowerCase();
  const currentTime = BigInt(Math.floor(Date.now() / 1000));
  const debtorOperator = String(debtor[6]).toLowerCase(); const debtorExpiry = BigInt(debtor[7] as bigint);
  const supplierOperator = String(supplier[6]).toLowerCase(); const operatorExpiry = BigInt(supplier[7] as bigint);
  const debtorActor = sessionWallet.toLowerCase() === debtorOwner || (sessionWallet.toLowerCase() === debtorOperator && currentTime < debtorExpiry);
  const supplierActor = sessionWallet.toLowerCase() === supplierOwner || (sessionWallet.toLowerCase() === supplierOperator && currentTime < operatorExpiry);
  if (!debtorActor && !supplierActor) throw new ApiError(403, "business_participant_required");
  const approvalData = encodeFunctionData({ abi: serviceKernelAbi, functionName: "approvedSuppliers", args: [BigInt(debtorBusinessId), BigInt(supplierBusinessId), serviceHash as `0x${string}`] });
  const approvedData = await rpc<`0x${string}`>(env, "eth_call", [{ to: env.KERNEL_ADDRESS, data: approvalData }, "latest"]);
  if (!Boolean(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "approvedSuppliers", data: approvedData }))) throw new ApiError(409, "supplier_not_approved_for_service");
  const participants = [...new Set([debtorOwner, supplierOwner, ...(debtorOperator !== `0x${"0".repeat(40)}` && currentTime < debtorExpiry ? [debtorOperator] : []),
    ...(supplierOperator !== `0x${"0".repeat(40)}` && currentTime < operatorExpiry ? [supplierOperator] : [])])];
  return { purchaseId, jobId: "", debtorBusinessId, supplierBusinessId, serviceId: service.id, inputHash, inputDigest: await digest(input),
    amount, status, supplierOwner, supplierOperator, operatorExpiry, debtorOwner, participants };
}

async function persistSupplierPurchase(db: D1Database, principal: Principal, purchase: SupplierPurchaseState, body: PurchaseWorkflowRequest, inputDigest: string, candidateJobId: string): Promise<string> {
  const service = services.find(item => item.id === purchase.serviceId)!; const timestamp = now();
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO jobs(id,service_version_id,state,input_digest,created_at,updated_at,workflow_kind,service_id)
      VALUES(?,?,'queued',?,?,?,'supplier_purchase',?)`).bind(candidateJobId, service.version, inputDigest, timestamp, timestamp, service.id),
    db.prepare(`INSERT OR IGNORE INTO supplier_purchase_workflows(purchase_id,job_id,debtor_business_id,supplier_business_id,service_id,input_hash,input_digest,state,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,'queued',?,?)`).bind(purchase.purchaseId, candidateJobId, purchase.debtorBusinessId, purchase.supplierBusinessId, purchase.serviceId,
      purchase.inputHash, inputDigest, timestamp, timestamp),
    db.prepare(`INSERT OR IGNORE INTO job_inputs(job_id,user_id,owner_address,input_text,input_type,created_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM supplier_purchase_workflows WHERE purchase_id=? AND job_id=?)`)
      .bind(candidateJobId, principal.userId, principal.walletAddress, body.input!, body.inputType!, timestamp, purchase.purchaseId, candidateJobId),
    db.prepare(`INSERT OR IGNORE INTO job_tenants(job_id,user_id,wallet_address,created_at)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM supplier_purchase_workflows WHERE purchase_id=? AND job_id=?)`)
      .bind(candidateJobId, principal.userId, principal.walletAddress, timestamp, purchase.purchaseId, candidateJobId),
    ...purchase.participants.map(wallet => db.prepare(`INSERT OR IGNORE INTO job_participants(job_id,wallet_address,role,created_at)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM supplier_purchase_workflows WHERE purchase_id=? AND job_id=?)`)
      .bind(candidateJobId, wallet, wallet === purchase.supplierOwner ? "supplier" : "payer", timestamp, purchase.purchaseId, candidateJobId)),
    db.prepare(`DELETE FROM jobs WHERE id=? AND NOT EXISTS(SELECT 1 FROM supplier_purchase_workflows WHERE purchase_id=? AND job_id=?)`)
      .bind(candidateJobId, purchase.purchaseId, candidateJobId)
  ]);
  const canonical = await db.prepare(`SELECT purchase_id,job_id,debtor_business_id,supplier_business_id,service_id,input_hash,input_digest
    FROM supplier_purchase_workflows WHERE purchase_id=?`).bind(purchase.purchaseId)
    .first<{ purchase_id: string; job_id: string; debtor_business_id: number; supplier_business_id: number; service_id: string; input_hash: string; input_digest: string }>();
  if (!canonical) throw new ApiError(503, "supplier_workflow_claim_unavailable");
  if (canonical.debtor_business_id !== purchase.debtorBusinessId || canonical.supplier_business_id !== purchase.supplierBusinessId
    || canonical.service_id !== purchase.serviceId || canonical.input_hash.toLowerCase() !== purchase.inputHash.toLowerCase()
    || canonical.input_digest !== inputDigest) throw new ApiError(409, "purchase_already_bound_to_different_job");
  return canonical.job_id;
}

async function executeSupplierPurchase(db: D1Database, env: Env, principal: Principal, job: JobRow, saved: StoredServiceInput,
  originalPurchase: SupplierPurchaseState, leaseOwner: string, idemActor: string, idemKey: string, requestDigest: string) {
  const timestamp = now();
  const claimed = await db.prepare(`UPDATE jobs SET state='running',lease_owner=?,lease_until=?,updated_at=? WHERE id=? AND workflow_kind='supplier_purchase'
    AND state!='completed' AND (lease_until IS NULL OR lease_until<=? OR lease_owner=?)`)
    .bind(leaseOwner, new Date(Date.now() + 2 * 60_000).toISOString(), timestamp, job.id, timestamp, leaseOwner).run();
  if (Number(claimed.meta.changes ?? 0) === 0) {
    const current = await db.prepare("SELECT state FROM jobs WHERE id=?").bind(job.id).first<{ state: string }>();
    if (current?.state === "completed") {
      const response = await supplierWorkflowStatus(db, env, job.id);
      if (response.state === "completed") await completeIdempotency(db, idemActor, idemKey, requestDigest, job.id, leaseOwner, response);
      return response;
    }
    await db.prepare(`UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=?
      WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?`)
      .bind(now(), now(), idemActor, idemKey, requestDigest, leaseOwner).run();
    return supplierPending(job.id, originalPurchase.purchaseId);
  }
  const savedWorkflow = await db.prepare("SELECT delivery_hash,state FROM supplier_purchase_workflows WHERE job_id=?").bind(job.id)
    .first<{ delivery_hash: string | null; state: string }>();
  const purchase = await verifySupplierPurchase(env, principal.walletAddress, originalPurchase.purchaseId, saved.input_text, saved.input_type,
    job.output_digest ? `0x${job.output_digest.replace(/^0x/, "")}` : savedWorkflow?.delivery_hash ?? undefined);
  if (purchase.inputDigest !== job.input_digest) throw new ApiError(409, "supplier_job_input_integrity_failure");
  let result: Awaited<ReturnType<typeof runOperatingReport>> | Awaited<ReturnType<typeof runNormalization>> | Awaited<ReturnType<typeof runAssurance>> | null = null;
  if (!job.output_digest) {
    try {
      if (purchase.serviceId === "normalize-csv") result = await runNormalization(saved.input_text, saved.input_type);
      else if (purchase.serviceId === "operating-report") result = await runOperatingReport(saved.input_text, saved.input_type);
      else result = await runAssurance(saved.input_text);
    } catch (error) {
      await db.prepare("UPDATE jobs SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_owner=?").bind(now(), job.id, leaseOwner).run();
      throw new ApiError(422, "supplier_service_input_rejected", error instanceof Error ? error.message.slice(0, 250) : "adapter rejected input");
    }
    if (result.inputDigest !== job.input_digest) throw new ApiError(409, "supplier_adapter_input_digest_mismatch");
    for (const [index, artifact] of result.artifacts.entries()) {
      await db.prepare(`INSERT OR IGNORE INTO artifacts(id,job_id,owner_address,content_type,size_bytes,digest,body,created_at)
        VALUES(?,?,?,?,?,?,?,?)`).bind(`${job.id}:${index}`, job.id, purchase.supplierOwner, artifact.mediaType,
        new TextEncoder().encode(artifact.content).byteLength, artifact.sha256, artifact.content, now()).run();
    }
    const summary = { purchaseId: purchase.purchaseId, serviceId: purchase.serviceId, serviceVersion: result.service.version,
      inputDigest: result.inputDigest, outputDigest: result.outputDigest, result: result, artifacts: result.artifacts.map((artifact, index) => ({
        id: `${job.id}:${index}`, name: artifact.name, contentType: artifact.mediaType, digest: artifact.sha256,
        artifactUrl: `/v1/artifacts/${encodeURIComponent(`${job.id}:${index}`)}` })) };
    const summaryBody = JSON.stringify(summary); const summaryDigest = await digest(summaryBody);
    await db.batch([
      db.prepare(`INSERT OR IGNORE INTO artifacts(id,job_id,owner_address,content_type,size_bytes,digest,body,created_at) VALUES(?,?,?,'application/json',?,?,?,?)`)
        .bind(`${job.id}:result`, job.id, purchase.supplierOwner, new TextEncoder().encode(summaryBody).byteLength, summaryDigest, summaryBody, now()),
      db.prepare(`UPDATE jobs SET output_digest=?,state='delivering',updated_at=? WHERE id=? AND lease_owner=?`).bind(result.outputDigest, now(), job.id, leaseOwner),
      db.prepare(`UPDATE supplier_purchase_workflows SET state='artifacts_complete',delivery_hash=?,updated_at=? WHERE job_id=?`)
        .bind(`0x${result.outputDigest}`, now(), job.id)
    ]);
  }
  const outputDigest = job.output_digest ?? result?.outputDigest;
  if (!outputDigest || !/^[0-9a-f]{64}$/i.test(outputDigest)) throw new ApiError(503, "supplier_artifact_unavailable");
  const deliveryHash = `0x${outputDigest}` as `0x${string}`;
  const delivery = await submitSupplierDelivery(db, env, job.id, purchase, deliveryHash);
  if (delivery.status !== "confirmed") {
    await db.batch([
      db.prepare(`UPDATE jobs SET state='delivery_pending',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?`).bind(now(), job.id),
      db.prepare(`UPDATE supplier_purchase_workflows SET state='delivery_pending',updated_at=? WHERE job_id=?`).bind(now(), job.id),
      db.prepare(`UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=? WHERE actor=? AND key=? AND request_digest=?`)
        .bind(now(), now(), idemActor, idemKey, requestDigest)
    ]);
    return supplierPending(job.id, purchase.purchaseId, delivery.status);
  }
  const artifactRows = await db.prepare("SELECT id,content_type,digest,size_bytes FROM artifacts WHERE job_id=? ORDER BY id").bind(job.id)
    .all<{ id: string; content_type: string; digest: string; size_bytes: number }>();
  const artifacts = artifactRows.results.map(item => ({ id: item.id, contentType: item.content_type, digest: item.digest, sizeBytes: item.size_bytes,
    artifactUrl: `/v1/artifacts/${encodeURIComponent(item.id)}` }));
  const workflowResponse = { jobId: job.id, purchaseId: purchase.purchaseId, serviceId: purchase.serviceId, state: "completed",
    inputDigest: job.input_digest, outputDigest, delivery: { transactionHash: delivery.txHash, eventName: "PurchaseDelivered", logIndex: delivery.logIndex,
      blockNumber: delivery.blockNumber, blockHash: delivery.blockHash, canonical: true, confirmations: delivery.confirmations },
    artifactUrl: `/v1/artifacts/${encodeURIComponent(`${job.id}:result`)}`, artifacts, deliveryStatus: "confirmed",
    debtorMayAccept: true, payoutStatus: "not_observed", payoutAsserted: false };
  const t = now();
  const savedAttempt = await db.prepare("SELECT attempt_id FROM supplier_delivery_attempts WHERE tx_hash=?").bind(delivery.txHash).first<{ attempt_id: string }>();
  await db.batch([
    db.prepare(`UPDATE supplier_delivery_attempts SET status='confirmed',receipt_json=?,block_number=?,block_hash=?,confirmations=?,last_error=NULL,updated_at=? WHERE tx_hash=?`)
      .bind(JSON.stringify(delivery.receipt), delivery.blockNumber, delivery.blockHash, delivery.confirmations, t, delivery.txHash),
    db.prepare(`UPDATE supplier_purchase_workflows SET state='delivered',delivery_tx_hash=?,delivery_log_index=?,receipt_json=?,block_number=?,block_hash=?,confirmations=?,updated_at=? WHERE job_id=?`)
      .bind(delivery.txHash, delivery.logIndex, JSON.stringify(delivery.receipt), delivery.blockNumber, delivery.blockHash, delivery.confirmations, t, job.id),
    db.prepare(`UPDATE jobs SET state='completed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=?`).bind(t, job.id),
    db.prepare(`UPDATE idempotency_keys SET state='completed',response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=? WHERE actor=? AND key=? AND request_digest=? AND lease_owner=?`)
      .bind(JSON.stringify(workflowResponse), t, idemActor, idemKey, requestDigest, leaseOwner)
  ]);
  return workflowResponse;
}

function supplierPending(jobId: string, purchaseId: string, deliveryStatus = "in_progress") {
  return { jobId, purchaseId, state: "delivery_pending", deliveryStatus, retryAfterSeconds: 2, debtorMayAccept: false,
    payoutStatus: "not_observed", payoutAsserted: false };
}

async function submitSupplierDelivery(db: D1Database, env: Env, jobId: string, purchase: SupplierPurchaseState, deliveryHash: `0x${string}`) {
  const keyText = purchase.serviceId === "operating-report" ? env.SERVICE_A_PRIVATE_KEY
    : purchase.serviceId === "normalize-csv" ? env.SERVICE_B_PRIVATE_KEY : env.SERVICE_C_PRIVATE_KEY;
  if (!keyText || !/^(0x)?[0-9a-fA-F]{64}$/.test(keyText)) return { status: "operator_key_unavailable" as const };
  const account = privateKeyToAccount((keyText.startsWith("0x") ? keyText : `0x${keyText}`) as `0x${string}`);
  const [supplier, contractPurchase] = await Promise.all([
    readKernelTuple(env, "businesses", [BigInt(purchase.supplierBusinessId)]), readKernelTuple(env, "purchases", [purchase.purchaseId as `0x${string}`])
  ]);
  const nowSec = BigInt(Math.floor(Date.now() / 1000)); const operatorExpiry = BigInt(supplier[7] as bigint);
  if (String(supplier[6]).toLowerCase() !== account.address.toLowerCase() || operatorExpiry <= nowSec || !Boolean(supplier[11])) return { status: "operator_authorization_invalid" as const };
  if (String(contractPurchase[8]).toLowerCase() !== keccak256(stringToHex(purchase.serviceId)).toLowerCase()
    || String(contractPurchase[9]).toLowerCase() !== purchase.inputHash.toLowerCase()) return { status: "purchase_terms_changed" as const };
  const onchainHash = String(contractPurchase[10]).toLowerCase(); const contractStatus = Number(contractPurchase[16]);
  if (contractStatus === 3 && onchainHash === deliveryHash.toLowerCase()) {
    const priorAttempt = await latestSupplierAttempt(db, jobId);
    if (priorAttempt) {
      const check = await inspectSupplierDelivery(env, priorAttempt.tx_hash, purchase.purchaseId, deliveryHash, account.address);
      if (check.status === "confirmed") return check;
    }
    const located = await findSupplierDeliveryEvent(env, purchase.purchaseId, deliveryHash, account.address);
    if (located) return located;
    return { status: "delivery_event_not_reconciled" as const };
  }
  if (contractStatus !== 2 || onchainHash !== `0x${"0".repeat(64)}`) return { status: "purchase_no_longer_supplier_accepted" as const };
  let attempt = await latestSupplierAttempt(db, jobId);
  if (attempt && attempt.delivery_hash.toLowerCase() !== deliveryHash.toLowerCase()) return { status: "delivery_digest_conflict" as const };
  if (attempt?.status === "confirmed") {
    const checked = await inspectSupplierDelivery(env, attempt.tx_hash, purchase.purchaseId, deliveryHash, account.address);
    if (checked.status === "confirmed") return checked;
  }
  if (attempt && ["failed", "invalid"].includes(attempt.status)) attempt = null;
  if (attempt) {
    const prior = await inspectSupplierDelivery(env, attempt.tx_hash, purchase.purchaseId, deliveryHash, account.address);
    if (prior.status === "confirmed") return prior;
    if (prior.status !== "failed") {
      try { await rpc<string>(env, "eth_sendRawTransaction", [attempt.signed_transaction]); } catch { /* same signed hash may already be in the mempool */ }
      const after = await inspectSupplierDelivery(env, attempt.tx_hash, purchase.purchaseId, deliveryHash, account.address);
      if (after.status === "confirmed" || after.status !== "failed") return after;
      await db.prepare("UPDATE supplier_delivery_attempts SET status='failed',last_error=?,updated_at=? WHERE attempt_id=?")
        .bind(after.error ?? "receipt_failed", now(), attempt.attempt_id).run();
      attempt = null;
    }
  }
  if (!attempt) {
    const kernel = env.KERNEL_ADDRESS!.toLowerCase() as `0x${string}`;
    const data = encodeFunctionData({ abi: serviceKernelAbi, functionName: "deliverPurchase", args: [purchase.purchaseId as `0x${string}`, deliveryHash] });
    let nonce: number; let gasPriceHex: string; let gasHex: string;
    try { [nonce, gasPriceHex, gasHex] = await Promise.all([reserveOperatorNonce(env, db, account.address),
      rpc<string>(env, "eth_gasPrice", []), rpc<string>(env, "eth_estimateGas", [{ from: account.address, to: kernel, data, value: "0x0" }])]); }
    catch { return { status: "operator_gas_or_rpc_unavailable" as const };
    }
    const gasPrice = BigInt(gasPriceHex); const estimated = BigInt(gasHex); const gas = estimated + estimated / 5n + 10_000n;
    const signed = await account.signTransaction({ chainId: Number(env.CHAIN_ID), nonce, gas, gasPrice, to: kernel, value: 0n, data, type: "legacy" });
    const txHash = keccak256(signed).toLowerCase();
    const max = await db.prepare("SELECT COALESCE(MAX(attempt_number),0) AS n FROM supplier_delivery_attempts WHERE job_id=?").bind(jobId).first<{ n: number }>();
    const attemptNumber = Number(max?.n ?? 0) + 1; const attemptId = id(); const timestamp = now();
    await db.prepare(`INSERT INTO supplier_delivery_attempts(attempt_id,job_id,attempt_number,purchase_id,operator_address,delivery_hash,tx_hash,signed_transaction,nonce,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,'prepared',?,?)`).bind(attemptId, jobId, attemptNumber, purchase.purchaseId, account.address.toLowerCase(), deliveryHash.toLowerCase(),
      txHash, signed, nonce, timestamp, timestamp).run();
    attempt = { attempt_id: attemptId, attempt_number: attemptNumber, purchase_id: purchase.purchaseId, operator_address: account.address.toLowerCase(),
      delivery_hash: deliveryHash.toLowerCase(), tx_hash: txHash, signed_transaction: signed, nonce, status: "prepared" };
  }
  try { const sent = await rpc<string>(env, "eth_sendRawTransaction", [attempt.signed_transaction]);
    if (sent.toLowerCase() !== attempt.tx_hash.toLowerCase()) return { status: "broadcast_hash_mismatch" as const };
  } catch { /* Reconcile the persisted signed bytes and exact hash below. */ }
  const checked = await inspectSupplierDelivery(env, attempt.tx_hash, purchase.purchaseId, deliveryHash, account.address);
  await db.prepare("UPDATE supplier_delivery_attempts SET status=?,receipt_json=?,block_number=?,block_hash=?,confirmations=?,last_error=?,updated_at=? WHERE attempt_id=?")
    .bind(checked.status, checked.receipt ? JSON.stringify(checked.receipt) : null, checked.blockNumber ?? null, checked.blockHash ?? null,
      checked.confirmations ?? 0, checked.error ?? null, now(), attempt.attempt_id).run();
  return checked;
}

async function latestSupplierAttempt(db: D1Database, jobId: string) {
  return db.prepare(`SELECT attempt_id,attempt_number,purchase_id,operator_address,delivery_hash,tx_hash,signed_transaction,nonce,status
    FROM supplier_delivery_attempts WHERE job_id=? ORDER BY attempt_number DESC LIMIT 1`).bind(jobId).first<SupplierAttempt>();
}

async function inspectSupplierDelivery(env: Env, txHash: string, purchaseId: string, deliveryHash: string, operator: string) {
  if (Number(env.CHAIN_ID) !== 44005 || Number.parseInt(await rpc<string>(env, "eth_chainId", []), 16) !== Number(env.CHAIN_ID)) {
    return { status: "invalid" as const, txHash, receipt: null as RpcReceipt | null, error: "chain_id_mismatch" };
  }
  let receipt: RpcReceipt | null; let tx: RpcTransaction | null;
  try {
    [receipt, tx] = await Promise.all([rpc<RpcReceipt | null>(env, "eth_getTransactionReceipt", [txHash]), rpc<RpcTransaction | null>(env, "eth_getTransactionByHash", [txHash])]);
  } catch { return { status: "pending" as const, txHash, receipt: null as RpcReceipt | null, error: "rpc_unavailable" }; }
  if (!receipt) return { status: "pending" as const, txHash, receipt: null as RpcReceipt | null };
  if (receipt.status !== "0x1") return { status: "failed" as const, txHash, receipt, error: "receipt_reverted" };
  if (receipt.transactionHash.toLowerCase() !== txHash.toLowerCase() || !tx || tx.from.toLowerCase() !== operator.toLowerCase()
    || tx.to?.toLowerCase() !== env.KERNEL_ADDRESS?.toLowerCase()) return { status: "invalid" as const, txHash, receipt, error: "sender_or_target_mismatch" };
  try {
    const decoded = decodeFunctionData({ abi: serviceKernelAbi, data: (tx.input ?? "0x") as `0x${string}` });
    if (decoded.functionName !== "deliverPurchase" || String(decoded.args[0]).toLowerCase() !== purchaseId.toLowerCase()
      || String(decoded.args[1]).toLowerCase() !== deliveryHash.toLowerCase()) return { status: "invalid" as const, txHash, receipt, error: "delivery_calldata_mismatch" };
  } catch { return { status: "invalid" as const, txHash, receipt, error: "delivery_calldata_invalid" };
  }
  let block: { hash: string } | null; let head: string;
  try { [block, head] = await Promise.all([rpc<{ hash: string } | null>(env, "eth_getBlockByNumber", [receipt.blockNumber, false]), rpc<string>(env, "eth_blockNumber", [])]); }
  catch { return { status: "pending" as const, txHash, receipt, error: "rpc_unavailable" }; }
  if (!block?.hash || block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) return { status: "reorged" as const, txHash, receipt };
  const confirmations = BigInt(head) >= BigInt(receipt.blockNumber) ? Number(BigInt(head) - BigInt(receipt.blockNumber) + 1n) : 0;
  if (confirmations < Math.max(1, Number(env.CONFIRMATIONS || 1))) return { status: "included" as const, txHash, receipt, confirmations };
  let matching: { logIndex: number }[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== env.KERNEL_ADDRESS?.toLowerCase()) continue;
    try {
      const event = decodeEventLog({ abi: serviceKernelAbi, eventName: "PurchaseDelivered", data: log.data, topics: log.topics as [`0x${string}`, ...`0x${string}`[]], strict: true }).args;
      if (event.purchaseId.toLowerCase() === purchaseId.toLowerCase() && event.deliveryHash.toLowerCase() === deliveryHash.toLowerCase()) matching.push({ logIndex: Number(BigInt(log.logIndex)) });
    } catch { /* ignore unrelated logs */ }
  }
  if (matching.length !== 1) return { status: "invalid" as const, txHash, receipt, confirmations, error: "purchase_delivery_event_missing_or_ambiguous" };
  const state = await readKernelTuple(env, "purchases", [purchaseId as `0x${string}`]);
  // Delivery evidence remains valid after the debtor accepts, settles, clears, or resolves
  // the obligation. The delivery hash is immutable; a later lifecycle state must not make
  // the already paid supplier artifact disappear from the authenticated workspace.
  const purchaseStatus = Number(state[16]);
  if (![3, 4, 5, 6, 7, 8].includes(purchaseStatus) || String(state[10]).toLowerCase() !== deliveryHash.toLowerCase()) {
    return { status: "invalid" as const, txHash, receipt, confirmations, error: "onchain_purchase_state_mismatch" };
  }
  return { status: "confirmed" as const, txHash, receipt, confirmations, logIndex: matching[0].logIndex,
    blockNumber: Number(BigInt(receipt.blockNumber)), blockHash: receipt.blockHash.toLowerCase(), purchaseStatus };
}

async function findSupplierDeliveryEvent(env: Env, purchaseId: string, deliveryHash: string, operator: string) {
  const topic = keccak256(stringToHex("PurchaseDelivered(bytes32,bytes32)"));
  let logs: RpcLog[];
  try { logs = await getLogsInBoundedRanges(env, { address: env.KERNEL_ADDRESS!, fromBlock: `0x${BigInt(env.DEPLOY_BLOCK || "0").toString(16)}`,
    toBlock: "latest", topics: [topic, purchaseId] }); }
  catch { return null; }
  for (const log of logs.slice().reverse()) {
    if (log.address.toLowerCase() !== env.KERNEL_ADDRESS?.toLowerCase() || !log.transactionHash) continue;
    try {
      const args = decodeEventLog({ abi: serviceKernelAbi, eventName: "PurchaseDelivered", data: log.data, topics: log.topics as [`0x${string}`, ...`0x${string}`[]], strict: true }).args;
      if (args.purchaseId.toLowerCase() !== purchaseId.toLowerCase() || args.deliveryHash.toLowerCase() !== deliveryHash.toLowerCase()) continue;
      const checked = await inspectSupplierDelivery(env, log.transactionHash, purchaseId, deliveryHash, operator);
      if (checked.status === "confirmed") return checked;
    } catch { /* stale/noncanonical log */ }
  }
  return null;
}

function servicePending(jobId: string, orderId: string, serviceId: string, deliveryStatus?: string) {
  return {
    jobId, orderId, serviceId, state: "in_progress", retryAfterSeconds: 2,
    ...(deliveryStatus ? { deliveryStatus } : {}),
    payoutStatus: "not_observed", payoutAsserted: false,
    payoutNote: "This API verifies order funding and runs the service; it does not observe or assert any supplier payout."
  };
}

async function persistServiceJob(
  db: D1Database, env: Env, principal: Principal, request: { orderId: string; fundingTxHash: string; input?: string; inputType?: "csv" | "json" },
  serviceId: string, inputDigest: string, funding: VerifiedFunding, jobId: string, timestamp: string
) {
  const service = services.find(item => item.id === serviceId);
  if (!service || typeof request.input !== "string" || !request.inputType) throw new ApiError(400, "invalid_service_request");
  const serviceVersion = service.version;
  const receiptJson = JSON.stringify(funding.receipt);
  const transactionJson = JSON.stringify(funding.tx);
  const fundedLog = funding.receipt.logs[funding.fundedLogIndex];
  const statements = [
    db.prepare(`INSERT OR IGNORE INTO service_job_orders(order_id,job_id,payer_address,service_id,input_digest,funding_tx_hash,created_at)
      VALUES(?,?,?,?,?,?,?)`).bind(request.orderId, jobId, principal.walletAddress, serviceId, inputDigest, request.fundingTxHash, timestamp),
    db.prepare(`INSERT OR IGNORE INTO jobs(id,order_id,service_version_id,state,input_digest,created_at,updated_at,workflow_kind,service_id,funding_tx_hash)
      SELECT ?,?,?, 'queued',?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM service_job_orders WHERE order_id=? AND job_id=?)`)
      .bind(jobId, request.orderId, serviceVersion, inputDigest, timestamp, timestamp, "service", serviceId, request.fundingTxHash, request.orderId, jobId),
    db.prepare(`INSERT OR IGNORE INTO job_inputs(job_id,user_id,owner_address,input_text,input_type,created_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM service_job_orders WHERE order_id=? AND job_id=?)`)
      .bind(jobId, principal.userId, principal.walletAddress, request.input, request.inputType, timestamp, request.orderId, jobId),
    db.prepare(`INSERT OR IGNORE INTO job_tenants(job_id,user_id,wallet_address,created_at)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM service_job_orders WHERE order_id=? AND job_id=?)`)
      .bind(jobId, principal.userId, principal.walletAddress, timestamp, request.orderId, jobId),
    db.prepare(`INSERT OR IGNORE INTO job_participants(job_id,wallet_address,role,created_at)
      SELECT ?,?,'payer',? WHERE EXISTS(SELECT 1 FROM service_job_orders WHERE order_id=? AND job_id=?)`)
      .bind(jobId, principal.walletAddress, timestamp, request.orderId, jobId),
    db.prepare(`INSERT OR IGNORE INTO job_participants(job_id,wallet_address,role,created_at)
      SELECT ?,?,'supplier',? WHERE EXISTS(SELECT 1 FROM service_job_orders WHERE order_id=? AND job_id=?)`)
      .bind(jobId, funding.providerOwner, timestamp, request.orderId, jobId),
    db.prepare(`INSERT OR IGNORE INTO service_job_funding(job_id,chain_id,kernel_address,token_address,order_id,quote_id,payer_address,amount_units,tx_hash,block_number,block_hash,confirmations,receipt_json,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM service_job_orders WHERE order_id=? AND job_id=?)`)
      .bind(jobId, Number(env.CHAIN_ID), env.KERNEL_ADDRESS!.toLowerCase(), env.TOKEN_ADDRESS.toLowerCase(), request.orderId, funding.quoteId, principal.walletAddress, funding.amount.toString(), request.fundingTxHash,
        Number(funding.blockNumber), funding.blockHash, funding.confirmations, receiptJson, timestamp, request.orderId, jobId),
    db.prepare(`INSERT OR IGNORE INTO chain_transactions(chain_id,tx_hash,owner_address,request_digest,state,transaction_json,receipt_json,block_number,block_hash,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM service_job_orders WHERE order_id=? AND job_id=?)`)
      .bind(Number(env.CHAIN_ID), request.fundingTxHash, principal.walletAddress, inputDigest, "succeeded", transactionJson, receiptJson, Number(funding.blockNumber), funding.blockHash, timestamp, timestamp, request.orderId, jobId),
    db.prepare(`INSERT OR IGNORE INTO chain_events(chain_id,contract_address,tx_hash,log_index,block_number,block_hash,event_name,payload_json,canonical)
      SELECT ?,?,?,?,?,?,'OrderFunded',?,1 WHERE EXISTS(SELECT 1 FROM service_job_orders WHERE order_id=? AND job_id=?)`)
      .bind(Number(env.CHAIN_ID), env.KERNEL_ADDRESS!.toLowerCase(), request.fundingTxHash, Number(BigInt(fundedLog.logIndex)), Number(funding.blockNumber), funding.blockHash,
        JSON.stringify({ orderId: request.orderId, quoteId: funding.quoteId, amount: funding.amount.toString() }), request.orderId, jobId)
  ];
  await db.batch(statements);
  const persisted = await db.prepare("SELECT job_id FROM service_job_orders WHERE order_id=?").bind(request.orderId).first<{ job_id: string }>();
  if (!persisted) throw new ApiError(503, "service_job_claim_unavailable");
}

async function verifyOrderFunding(env: Env, payerAddress: string, request: ServiceRequest & { orderId: string; fundingTxHash: string }): Promise<VerifiedFunding> {
  if (!env.KERNEL_ADDRESS || !/^0x[0-9a-fA-F]{40}$/.test(env.KERNEL_ADDRESS)) throw new ApiError(503, "kernel_address_not_configured");
  const kernel = env.KERNEL_ADDRESS.toLowerCase() as `0x${string}`;
  const token = env.TOKEN_ADDRESS.toLowerCase() as `0x${string}`;
  const orderId = request.orderId.toLowerCase() as `0x${string}`;
  const txHash = request.fundingTxHash.toLowerCase() as `0x${string}`;
  const serviceHash = keccak256(stringToHex(request.serviceId ?? ""));
  const inputHash = keccak256(stringToHex(request.input ?? ""));
  const chainId = Number.parseInt(await rpc<string>(env, "eth_chainId", []), 16);
  if (chainId !== Number(env.CHAIN_ID)) throw new ApiError(503, "rpc_chain_id_mismatch");
  const [tx, receipt] = await Promise.all([
    rpc<RpcTransaction | null>(env, "eth_getTransactionByHash", [txHash]),
    rpc<RpcReceipt | null>(env, "eth_getTransactionReceipt", [txHash])
  ]);
  if (!tx || !receipt) throw new ApiError(409, "funding_receipt_missing");
  if (receipt.transactionHash.toLowerCase() !== txHash) throw new ApiError(502, "funding_receipt_hash_mismatch");
  if (receipt.status !== "0x1") throw new ApiError(409, "funding_receipt_failed");
  if (tx.from.toLowerCase() !== payerAddress.toLowerCase() || (receipt.from && receipt.from.toLowerCase() !== payerAddress.toLowerCase())) {
    throw new ApiError(403, "funding_payer_mismatch");
  }
  if (tx.to?.toLowerCase() !== kernel) throw new ApiError(409, "funding_transaction_wrong_contract");
  let callData: ReturnType<typeof decodeFunctionData<typeof serviceKernelAbi>>;
  try { callData = decodeFunctionData({ abi: serviceKernelAbi, data: (tx.input ?? "0x") as `0x${string}` }); }
  catch { throw new ApiError(409, "funding_transaction_not_fund_order"); }
  let callQuoteId: string;
  let signedTerms: QuoteTermsValue | null = null;
  const callArgs = callData.args as readonly unknown[];
  if (callData.functionName === "fundOrder") {
    callQuoteId = String(callArgs[0]).toLowerCase();
    if (String(callArgs[1]).toLowerCase() !== orderId) throw new ApiError(409, "funding_order_id_mismatch");
  } else if (callData.functionName === "fundOrderWithQuote") {
    signedTerms = normalizeDecodedQuoteTerms(callArgs[0]);
    const signature = String(callArgs[1] ?? "");
    if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new ApiError(409, "signed_quote_signature_invalid");
    if (String(callArgs[2]).toLowerCase() !== orderId) throw new ApiError(409, "funding_order_id_mismatch");
    callQuoteId = (await quoteDigestFromChain(env, signedTerms)).toLowerCase();
  } else throw new ApiError(409, "funding_transaction_not_fund_order");

  const receiptBlock = BigInt(receipt.blockNumber);
  const [canonicalBlock, headHex] = await Promise.all([
    rpc<{ hash: string } | null>(env, "eth_getBlockByNumber", [receipt.blockNumber, false]),
    rpc<string>(env, "eth_blockNumber", [])
  ]);
  if (!canonicalBlock?.hash || canonicalBlock.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new ApiError(409, "funding_receipt_noncanonical");
  const head = BigInt(headHex);
  const confirmations = head >= receiptBlock ? Number(head - receiptBlock + 1n) : 0;
  const required = Math.max(1, Number(env.CONFIRMATIONS || 1));
  if (confirmations < required) throw new ApiError(409, "funding_receipt_unconfirmed");

  const fundedMatches: { log: RpcLog; quoteId: string; amount: bigint }[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== kernel) continue;
    try {
      const decoded = decodeEventLog({ abi: serviceKernelAbi, eventName: "OrderFunded", data: log.data, topics: log.topics as [ `0x${string}`, ...`0x${string}`[] ], strict: true });
      const args = decoded.args as { orderId: string; quoteId: string; amount: bigint };
      if (args.orderId.toLowerCase() === orderId) fundedMatches.push({ log, quoteId: args.quoteId.toLowerCase(), amount: BigInt(args.amount) });
    } catch { /* Other kernel events, or malformed unrelated topics, are ignored. */ }
  }
  if (fundedMatches.length !== 1) throw new ApiError(409, "order_funded_event_missing_or_ambiguous");
  const funded = fundedMatches[0];
  if (funded.quoteId !== callQuoteId) throw new ApiError(409, "funding_quote_id_mismatch");

  const orderTuple = await readKernelTuple(env, "orders", [orderId]);
  const orderQuoteId = String(orderTuple[0]).toLowerCase();
  const orderPayer = String(orderTuple[1]).toLowerCase();
  const providerBusinessId = BigInt(orderTuple[2] as bigint);
  const orderPrice = BigInt(orderTuple[3] as bigint);
  const orderMilestoneAmount = BigInt(orderTuple[4] as bigint);
  const orderMilestoneRecipient = String(orderTuple[5]).toLowerCase();
  const orderInputHash = String(orderTuple[10]).toLowerCase();
  const orderDeliveryHash = String(orderTuple[11]).toLowerCase() as `0x${string}`;
  const orderStatus = Number(orderTuple[13]);
  if (orderPrice === 0n || orderQuoteId !== funded.quoteId || orderPayer !== payerAddress.toLowerCase() || orderPrice !== funded.amount) {
    throw new ApiError(409, "funded_order_state_mismatch");
  }
  if (orderInputHash !== inputHash) throw new ApiError(409, "order_input_digest_mismatch");
  const quoteTuple = await readKernelTuple(env, "quotes", [funded.quoteId as `0x${string}`]);
  const quoteProvider = BigInt(quoteTuple[0] as bigint);
  const quotePayer = String(quoteTuple[1]).toLowerCase();
  const quoteServiceHash = String(quoteTuple[2]).toLowerCase();
  const quoteInputHash = String(quoteTuple[3]).toLowerCase();
  const quotePrice = BigInt(quoteTuple[4] as bigint);
  const quoteMilestoneAmount = BigInt(quoteTuple[5] as bigint);
  const quoteDeadline = BigInt(quoteTuple[6] as bigint);
  const quoteAcceptanceWindow = BigInt(quoteTuple[7] as bigint);
  const quoteMilestoneRecipient = String(quoteTuple[8]).toLowerCase();
  const quoteSalt = String(quoteTuple[9]).toLowerCase();
  const quoteFunded = Boolean(quoteTuple[10]);
  const catalogService = services.find(item => item.id === request.serviceId);
  if (!quoteFunded || quoteProvider !== providerBusinessId || quotePayer !== payerAddress.toLowerCase() || quotePrice !== orderPrice
    || !catalogService || quoteProvider !== BigInt(catalogService.businessId)
    || quoteServiceHash !== serviceHash.toLowerCase() || quoteInputHash !== inputHash || quoteInputHash !== orderInputHash
    || orderMilestoneAmount !== quoteMilestoneAmount || orderMilestoneRecipient !== quoteMilestoneRecipient) {
    throw new ApiError(409, "quote_terms_do_not_bind_service_input_and_payer");
  }
  if (signedTerms && (signedTerms.providerBusinessId !== quoteProvider || signedTerms.payer.toLowerCase() !== quotePayer
    || signedTerms.serviceId.toLowerCase() !== quoteServiceHash || signedTerms.inputHash.toLowerCase() !== quoteInputHash
    || signedTerms.price !== quotePrice || signedTerms.milestoneAmount !== quoteMilestoneAmount
    || signedTerms.milestoneRecipient.toLowerCase() !== quoteMilestoneRecipient || signedTerms.tokenAddress.toLowerCase() !== token
    || signedTerms.deliveryDeadline !== quoteDeadline || signedTerms.acceptanceWindow !== quoteAcceptanceWindow
    || signedTerms.salt.toLowerCase() !== quoteSalt)) {
    throw new ApiError(409, "signed_calldata_terms_do_not_match_onchain_quote");
  }
  if (orderStatus === 0 || orderStatus === 5) throw new ApiError(409, "order_not_executable");

  const transferAmounts: bigint[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== token) continue;
    try {
      const decoded = decodeEventLog({ abi: tokenTransferAbi, eventName: "Transfer", data: log.data, topics: log.topics as [ `0x${string}`, ...`0x${string}`[] ], strict: true });
      const args = decoded.args as { from: string; to: string; value: bigint };
      if (args.from.toLowerCase() === payerAddress.toLowerCase() && args.to.toLowerCase() === kernel) transferAmounts.push(BigInt(args.value));
    } catch { /* Ignore non-Transfer token events. */ }
  }
  if (transferAmounts.length !== 1 || transferAmounts[0] !== orderPrice) throw new ApiError(409, "funding_token_transfer_not_verified");
  const businessTuple = await readKernelTuple(env, "businesses", [providerBusinessId]);
  const providerOwner = String(businessTuple[0]).toLowerCase() as `0x${string}`;
  if (!/^0x[0-9a-f]{40}$/.test(providerOwner) || /^0x0{40}$/.test(providerOwner)) throw new ApiError(409, "order_provider_owner_invalid");
  return {
    orderId, quoteId: funded.quoteId as `0x${string}`, amount: orderPrice, blockNumber: receiptBlock,
    blockHash: receipt.blockHash as `0x${string}`, confirmations, receipt, tx, providerOwner, serviceHash, inputHash,
    orderStatus, fundedLogIndex: receipt.logs.indexOf(funded.log), providerBusinessId,
    milestoneAmount: quoteMilestoneAmount, milestoneRecipient: quoteMilestoneRecipient as `0x${string}`,
    deliveryDeadline: quoteDeadline, acceptanceWindow: quoteAcceptanceWindow, deliveryHash: orderDeliveryHash
  };
}

async function tickOwnerCommercialRun(orderId: string, request: Request, env: Env, origin: string) {
  const principal = await authenticate(request, env);
  const db = requireDb(env);
  const status = await getOwnerRunStatus(db, orderId, principal.walletAddress);
  if (!status) throw new ApiError(404, "commercial_run_not_found");
  await businessForOwner(env, Number(status.businessId), principal.walletAddress);
  const raw = await readText(request, 2048);
  let proof: TickProof;
  try { proof = parseTickProof(JSON.parse(raw)); }
  catch { throw new ApiError(400, "invalid_commercial_purchase_proof"); }
  const timestamp = now();
  const stageIndex = proof.stageIndex ?? 0;
  await db.prepare(`INSERT INTO commercial_tick_proofs_v2(chain_id,kernel,order_id,stage_index,purchase_id,commitment_tx_hash,commitment_log_index,
      acceptance_tx_hash,acceptance_log_index,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(order_id,stage_index) DO UPDATE SET purchase_id=excluded.purchase_id,commitment_tx_hash=excluded.commitment_tx_hash,
      commitment_log_index=excluded.commitment_log_index,acceptance_tx_hash=excluded.acceptance_tx_hash,
      acceptance_log_index=excluded.acceptance_log_index,updated_at=excluded.updated_at
    WHERE commercial_tick_proofs_v2.chain_id=excluded.chain_id AND commercial_tick_proofs_v2.kernel=excluded.kernel`)
    .bind(Number(env.CHAIN_ID), env.KERNEL_ADDRESS!.toLowerCase(), orderId, stageIndex, proof.purchaseId,
      proof.commitment.txHash, proof.commitment.logIndex, proof.acceptance?.txHash ?? null,
      proof.acceptance?.logIndex ?? null, timestamp, timestamp).run();
  const businessId = Number(status.businessId);
  const driver = commercialDriverFor(env, db, businessId, principal.walletAddress, proof,
    { request, origin, allowBroadcast: true });
  const ports = commercialPorts(db, commercialChain(env, db), driver, "tUSD8");
  const saved = await checkpointCommercialRun(db, orderId, ports, Math.floor(Date.now() / 1000));
  return json({ saved, run: await getOwnerRunStatus(db, orderId, principal.walletAddress) }, 200, origin);
}

type CommercialDriverOptions = { request?: Request; origin?: string; allowBroadcast: boolean; internal?: boolean };

function commercialDriverFor(env: Env, db: D1Database, businessId: number, actorWallet: string,
  proof: TickProof, options: CommercialDriverOptions) {
  return reconciledProcurement(proof, {
    async purchase(candidate) {
      const [source, tuple] = await Promise.all([
        verifyFinancialEvent(env, businessId, candidate.commitment.txHash, candidate.commitment.logIndex, actorWallet),
        readKernelTuple(env, "purchases", [candidate.purchaseId])
      ]);
      if (source.eventName !== "PurchaseCommitted" || String(source.args.purchaseId).toLowerCase() !== candidate.purchaseId ||
          source.args.debtor !== tuple[0] || source.args.creditor !== tuple[1] || source.amount !== tuple[2]) {
        throw new ApiError(409, "commercial_commitment_mismatch");
      }
      const service = services.find(item => BigInt(item.businessId) === tuple[1] &&
        keccak256(stringToHex(item.id)).toLowerCase() === String(tuple[8]).toLowerCase());
      return { debtor: String(tuple[0]), supplier: String(tuple[1]), amount: source.amount,
        service: service?.id ?? "", input: String(tuple[9]).toLowerCase(),
        expiresAt: Number(tuple[5]), immediate: Boolean(tuple[13]), status: Number(tuple[16]) };
    },
    async bind(purchaseId, order) {
      const actor = `commercial:${env.CHAIN_ID}:${env.KERNEL_ADDRESS!.toLowerCase()}`;
      await db.prepare(`INSERT INTO idempotency_keys(actor,key,request_digest,resource_id,created_at)
        VALUES(?,?,?,?,?) ON CONFLICT(actor,key) DO NOTHING`).bind(actor, purchaseId, order, order, now()).run();
      const saved = await db.prepare("SELECT resource_id FROM idempotency_keys WHERE actor=? AND key=?")
        .bind(actor, purchaseId).first<{ resource_id: string }>();
      if (saved?.resource_id !== order) throw new ApiError(409, "commercial_purchase_already_bound");
    },
    async deliver(purchaseId, input) {
      if (!options.allowBroadcast) return;
      if (options.internal) {
        await runAutonomousSupplierPurchase(db, env, actorWallet, purchaseId, input);
        return;
      }
      if (!options.request || !options.origin) return;
      const headers = new Headers(options.request.headers);
      headers.delete("content-length"); headers.set("content-type", "application/json");
      headers.set("idempotency-key", `commercial-delivery-${purchaseId}`);
      let inputType: "csv" | "json" = "csv";
      try { JSON.parse(input); inputType = "json"; } catch { /* CSV input */ }
      await supplierPurchaseJob(new Request(new URL("/v1/jobs/purchase", options.request.url), {
        method: "POST", headers, body: JSON.stringify({ purchaseId, input, inputType })
      }), env, options.origin);
    },
    async accepted(candidate, amount) {
      const acceptance = candidate.acceptance;
      if (!acceptance) return null;
      const source = await verifyFinancialEvent(env, businessId, acceptance.txHash, acceptance.logIndex, actorWallet);
      if (source.eventName !== "ObligationAccepted" ||
          source.receipt.logs.find(log => Number(BigInt(log.logIndex)) === acceptance.logIndex)?.topics[1]?.toLowerCase() !== candidate.purchaseId ||
          source.amount !== amount) throw new ApiError(409, "commercial_acceptance_mismatch");
      const workflow = await db.prepare("SELECT job_id FROM supplier_purchase_workflows WHERE purchase_id=?")
        .bind(candidate.purchaseId).first<{ job_id: string }>();
      if (!workflow) return null;
      const delivery = await supplierWorkflowStatus(db, env, workflow.job_id);
      if (delivery.state !== "completed" || !delivery.delivery?.canonical) return null;
      const artifact = await db.prepare("SELECT body,digest FROM artifacts WHERE id=? AND job_id=?")
        .bind(`${workflow.job_id}:0`, workflow.job_id).first<{ body: string; digest: string }>();
      if (!artifact || await digest(artifact.body) !== artifact.digest ||
          !delivery.artifacts?.some(item => item.id === `${workflow.job_id}:0` && item.contentType.startsWith("text/csv"))) {
        throw new ApiError(409, "commercial_artifact_integrity_failure");
      }
      return artifact.body;
    }
  });
}

type AutonomousRunRow = {
  order_id: string; business_id: string; state_json: string; revision: number;
};

type AutonomousIntentRow = {
  order_id: string; stage_index: number; purchase_id: string; business_id: string; supplier_business_id: string; service_id: string;
  input_hash: string; amount_units: string; accept_by: number; delivery_deadline: number; acceptance_window: number;
  due_date: number; immediate: number; quote_signature: string; operator_address: string; nonce: number;
  tx_hash: string; signed_transaction: string; state: string; log_index: number | null;
};

const autonomousStages = ["normalize-csv", "operating-report", "assurance-check"] as const;

async function recordAutonomousException(db: D1Database, orderId: string, reason: string, details: Record<string, unknown> = {}) {
  await db.prepare(`INSERT INTO commercial_observations(order_id,observed_at,facts_json,exception)
    VALUES(?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET observed_at=excluded.observed_at,
      facts_json=excluded.facts_json,exception=excluded.exception`)
    .bind(orderId, Math.floor(Date.now() / 1000), JSON.stringify({ autonomous: true, ...details }), reason).run();
}

function operatorAccountFor(keyText: string | undefined) {
  if (!keyText || !/^(0x)?[0-9a-fA-F]{64}$/.test(keyText)) return null;
  const key = (keyText.startsWith("0x") ? keyText : `0x${keyText}`) as `0x${string}`;
  return privateKeyToAccount(key);
}

async function reserveOperatorNonce(env: Env, db: D1Database, operatorAddress: string): Promise<number> {
  const pendingHex = await rpc<string>(env, "eth_getTransactionCount", [operatorAddress, "pending"]);
  let candidate = BigInt(pendingHex);
  for (let attempt = 0; attempt < 32; attempt++) {
    const timestamp = now();
    const reservationId = crypto.randomUUID();
    const result = await db.prepare(`INSERT OR IGNORE INTO operator_nonce_reservations
      (chain_id,operator_address,nonce,reservation_id,state,created_at,updated_at)
      VALUES(?,?,?,?, 'reserved',?,?)`)
      .bind(Number(env.CHAIN_ID), operatorAddress.toLowerCase(), Number(candidate), reservationId, timestamp, timestamp).run();
    if (Number(result.meta.changes ?? 0) === 1) return Number(candidate);
    candidate += 1n;
  }
  throw new ApiError(503, "operator_nonce_capacity_exhausted");
}

/**
 * Resolve a narrowly scoped autonomous signer from the live on-chain grant.
 * The relayer secret is preferred, but existing service operator secrets may
 * also be used when their derived address is exactly the debtor's active
 * operator. This never treats a wallet's owner mapping as the authority.
 */
function autonomousOperatorForBusiness(env: Env, business: readonly unknown[]) {
  const granted = String(business[6]).toLowerCase();
  const candidates = [env.RELAYER_PRIVATE_KEY, env.SERVICE_A_PRIVATE_KEY, env.SERVICE_B_PRIVATE_KEY, env.SERVICE_C_PRIVATE_KEY];
  for (const key of candidates) {
    const account = operatorAccountFor(key);
    if (account && account.address.toLowerCase() === granted) return account;
  }
  return null;
}

async function signedAutonomousTerms(env: Env, providerBusinessId: number, payer: string, serviceId: string,
  inputHash: `0x${string}`, amount: bigint, deliveryDeadline: bigint, acceptanceWindow: bigint, salt: `0x${string}`, providerKey: string) {
  const provider = operatorAccountFor(providerKey);
  if (!provider || !env.KERNEL_ADDRESS) throw new ApiError(503, "provider_operator_unavailable");
  const terms = {
    providerBusinessId: BigInt(providerBusinessId), payer: payer as `0x${string}`,
    serviceId: keccak256(stringToHex(serviceId)), inputHash, price: amount, milestoneAmount: 0n,
    milestoneRecipient: "0x0000000000000000000000000000000000000000" as `0x${string}`,
    tokenAddress: env.TOKEN_ADDRESS as `0x${string}`, deliveryDeadline,
    acceptanceWindow, salt
  };
  const typed = {
    domain: { name: "MERCERY CommerceKernel", version: "2", chainId: Number(env.CHAIN_ID), verifyingContract: env.KERNEL_ADDRESS as `0x${string}` },
    types: { QuoteTerms: [
      { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
      { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
      { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
      { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
    ] }, primaryType: "QuoteTerms" as const, message: terms
  } as const;
  const signature = await provider.signTypedData(typed);
  const recovered = await recoverAddress({ hash: hashTypedData(typed), signature });
  if (recovered.toLowerCase() !== provider.address.toLowerCase()) throw new ApiError(503, "provider_quote_signature_invalid");
  return { terms, signature, provider: provider.address.toLowerCase() };
}

async function autonomousCommitmentReceipt(env: Env, row: AutonomousIntentRow, owner: string) {
  let tx: RpcTransaction | null; let receipt: RpcReceipt | null;
  try {
    [tx, receipt] = await Promise.all([
      rpc<RpcTransaction | null>(env, "eth_getTransactionByHash", [row.tx_hash]),
      rpc<RpcReceipt | null>(env, "eth_getTransactionReceipt", [row.tx_hash])
    ]);
  } catch { return { status: "pending" as const }; }
  if (!tx || !receipt) return { status: "pending" as const };
  if (receipt.status !== "0x1") return { status: "failed" as const, error: "commitment_receipt_reverted" };
  if (tx.from.toLowerCase() !== row.operator_address.toLowerCase() || tx.to?.toLowerCase() !== env.KERNEL_ADDRESS?.toLowerCase()) {
    return { status: "invalid" as const, error: "commitment_sender_or_target_mismatch" };
  }
  const block = await rpc<{ hash: string } | null>(env, "eth_getBlockByNumber", [receipt.blockNumber, false]);
  const head = await rpc<string>(env, "eth_blockNumber", []);
  const confirmations = BigInt(head) >= BigInt(receipt.blockNumber) ? Number(BigInt(head) - BigInt(receipt.blockNumber) + 1n) : 0;
  if (!block?.hash || block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) return { status: "reorged" as const };
  if (confirmations < Math.max(1, Number(env.CONFIRMATIONS || 1))) return { status: "pending" as const };
  let matches: { logIndex: number }[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== env.KERNEL_ADDRESS?.toLowerCase()) continue;
    try {
      const args = decodeEventLog({ abi: serviceKernelAbi, eventName: "PurchaseCommitted", data: log.data,
        topics: log.topics as [`0x${string}`, ...`0x${string}`[]], strict: true }).args;
      if (args.purchaseId.toLowerCase() === row.purchase_id.toLowerCase() && BigInt(args.debtor) === BigInt(row.business_id)
        && BigInt(args.creditor) === BigInt(row.supplier_business_id) && BigInt(args.amount) === BigInt(row.amount_units)) {
        matches.push({ logIndex: Number(BigInt(log.logIndex)) });
      }
    } catch { /* unrelated log */ }
  }
  if (matches.length !== 1) return { status: "invalid" as const, error: "commitment_event_missing_or_ambiguous" };
  await verifyFinancialEvent(env, Number(row.business_id), row.tx_hash, matches[0].logIndex, owner);
  return { status: "confirmed" as const, logIndex: matches[0].logIndex, confirmations };
}

async function prepareAutonomousCommitment(env: Env, db: D1Database, run: AutonomousRunRow, input: string,
  service: typeof services[number], stageIndex: number, terms: { expiresAt: number; suppliers: string[]; maximumUnits: string; maximumCumulativeUnits?: string; minimumMarginBps: number }) {
  const debtorId = Number(run.business_id);
  const debtor = await readKernelTuple(env, "businesses", [BigInt(debtorId)]);
  const operator = autonomousOperatorForBusiness(env, debtor);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!operator || String(debtor[6]).toLowerCase() !== operator.address.toLowerCase() || !Boolean(debtor[11]) || BigInt(debtor[7] as bigint) <= BigInt(nowSeconds)) {
    await recordAutonomousException(db, run.order_id, "owner_operator_authority_unconfigured", { businessId: run.business_id });
    return null;
  }
  if (!terms.suppliers.includes(String(service.businessId))) {
    await recordAutonomousException(db, run.order_id, "supplier_not_in_persistent_policy", { supplierBusinessId: service.businessId });
    return null;
  }
  const provider = await readKernelTuple(env, "businesses", [BigInt(service.businessId)]);
  const providerKey = providerKeyForService(env, service.id);
  const providerOperator = operatorAccountFor(providerKey);
  if (!providerOperator || String(provider[6]).toLowerCase() !== providerOperator.address.toLowerCase() || !Boolean(provider[11]) || BigInt(provider[7] as bigint) <= BigInt(nowSeconds)) {
    await recordAutonomousException(db, run.order_id, "supplier_operator_authority_unconfigured", { supplierBusinessId: service.businessId });
    return null;
  }
  const serviceHash = keccak256(stringToHex(service.id));
  const [approvalData, permissionData] = await Promise.all([
    rpc<`0x${string}`>(env, "eth_call", [{ to: env.KERNEL_ADDRESS, data: encodeFunctionData({ abi: serviceKernelAbi, functionName: "approvedSuppliers", args: [BigInt(debtorId), BigInt(service.businessId), serviceHash] }) }, "latest"]),
    rpc<`0x${string}`>(env, "eth_call", [{ to: env.KERNEL_ADDRESS, data: encodeFunctionData({ abi: serviceKernelAbi, functionName: "quoteServicePermission", args: [BigInt(service.businessId), serviceHash] }) }, "latest"])
  ]);
  if (!Boolean(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "approvedSuppliers", data: approvalData }))) {
    await recordAutonomousException(db, run.order_id, "supplier_not_approved_for_service", { supplierBusinessId: service.businessId, serviceId: service.id });
    return null;
  }
  if (!Boolean(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "quoteServicePermission", data: permissionData }))) {
    await recordAutonomousException(db, run.order_id, "supplier_service_permission_missing", { supplierBusinessId: service.businessId, serviceId: service.id });
    return null;
  }
  const inputHash = keccak256(stringToHex(input));
  const purchaseId = keccak256(stringToHex(`MERCERY_AUTONOMOUS:${env.CHAIN_ID}:${env.KERNEL_ADDRESS?.toLowerCase()}:${run.order_id}:${stageIndex}:${service.id}:${inputHash}`));
  const existing = await db.prepare("SELECT * FROM commercial_commitment_intents_v2 WHERE order_id=? AND stage_index=?")
    .bind(run.order_id, stageIndex).first<AutonomousIntentRow>();
  if (existing) {
    const checked = await autonomousCommitmentReceipt(env, existing, String(debtor[0]));
    if (checked.status === "confirmed") {
      await db.prepare("UPDATE commercial_commitment_intents_v2 SET state='confirmed',log_index=?,updated_at=? WHERE order_id=? AND stage_index=?")
        .bind(checked.logIndex, now(), run.order_id, stageIndex).run();
      await db.prepare(`INSERT INTO commercial_tick_proofs_v2(chain_id,kernel,order_id,stage_index,purchase_id,commitment_tx_hash,commitment_log_index,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(order_id,stage_index) DO UPDATE SET purchase_id=excluded.purchase_id,commitment_tx_hash=excluded.commitment_tx_hash,
          commitment_log_index=excluded.commitment_log_index,updated_at=excluded.updated_at`)
        .bind(Number(env.CHAIN_ID), env.KERNEL_ADDRESS!.toLowerCase(), run.order_id, stageIndex, existing.purchase_id, existing.tx_hash, checked.logIndex, now(), now()).run();
      return existing;
    }
    if (checked.status === "pending" || checked.status === "reorged") {
      try { await rpc<string>(env, "eth_sendRawTransaction", [existing.signed_transaction]); } catch { /* exact bytes are reconciled on the next tick */ }
      return existing;
    }
    await recordAutonomousException(db, run.order_id, checked.error ?? "autonomous_commitment_failed", { purchaseId: existing.purchase_id });
    return null;
  }
  const amount = BigInt(service.priceUnits);
  const order = await commercialChain(env, db).order(run.order_id);
  if (!order?.active) return null;
  const enrollment = await db.prepare("SELECT terms_json FROM commercial_enrollments WHERE order_id=?").bind(run.order_id).first<{ terms_json: string }>();
  if (!enrollment) return null;
  const parsedTerms = terms;
  if (typeof parsedTerms.maximumCumulativeUnits !== "string" || !/^[1-9][0-9]{0,17}$/.test(parsedTerms.maximumCumulativeUnits)) {
    await recordAutonomousException(db, run.order_id, "commercial_policy_cumulative_limit_unverified");
    return null;
  }
  const treasury = await commercialChain(env, db).treasury(run.business_id);
  const money = (atomicUnits: bigint) => ({ asset: "tUSD8", decimals: 6, atomicUnits });
  const policy = { id: keccak256(stringToHex(enrollment.terms_json)), version: 1, asset: "tUSD8", decimals: 6,
    expiresAt: parsedTerms.expiresAt, minimumMarginBps: parsedTerms.minimumMarginBps, maximumPerOrder: money(BigInt(parsedTerms.maximumUnits)),
    maximumCumulativeSpend: money(BigInt(parsedTerms.maximumCumulativeUnits)), approvedSuppliers: parsedTerms.suppliers,
    approvedServices: autonomousStages as readonly string[] };
  const decision = evaluateEnterprisePolicy(policy, {
    enterpriseId: run.business_id, evaluatedAt: nowSeconds, orderId: run.order_id, supplierId: String(service.businessId), serviceId: service.id,
    paymentMode: "deferred", estimatedRevenue: money(order.revenue), estimatedCost: money(amount), orderSpendToDate: money(treasury.orderSpendToDate),
    requestedImmediateReservation: money(0n), cash: money(treasury.cash), reserves: money(treasury.reserves),
    immediateReservations: money(treasury.pending), payables: money(treasury.payable), cumulativeSpend: money(treasury.cumulativeSpend)
  });
  if (decision.status !== "allow") {
    await recordAutonomousException(db, run.order_id, decision.status === "deny" ? "autonomous_policy_denied" : "owner_approval_required",
      { rules: decision.rules, availableCash: decision.outcome.availableCashBefore.atomicUnits.toString(), amount: amount.toString() });
    return null;
  }
  // The ten-minute trigger is a lower bound, not a delivery deadline. Leave
  // enough time for supplier consent, one retry and canonical confirmation.
  const acceptBy = BigInt(nowSeconds + 1800); const deliveryDeadline = BigInt(nowSeconds + 5400); const acceptanceWindow = 1800n; const dueDate = BigInt(nowSeconds + 86400);
  const quote = await signedAutonomousTerms(env, service.businessId, String(debtor[0]), service.id, inputHash, amount, deliveryDeadline, acceptanceWindow,
    keccak256(stringToHex(`${purchaseId}:quote`)), providerKey!);
  const data = encodeFunctionData({ abi: serviceKernelAbi, functionName: "commitPurchaseV2", args: [purchaseId, BigInt(debtorId), BigInt(service.businessId), amount,
    acceptBy, deliveryDeadline, acceptanceWindow, dueDate, quote.terms.serviceId, inputHash, false] });
  let nonce: number; let gasPriceHex: string; let gasHex: string;
  try { [nonce, gasPriceHex, gasHex] = await Promise.all([
    reserveOperatorNonce(env, db, operator.address), rpc<string>(env, "eth_gasPrice", []),
    rpc<string>(env, "eth_estimateGas", [{ from: operator.address, to: env.KERNEL_ADDRESS, data, value: "0x0" }])
  ]); } catch { await recordAutonomousException(db, run.order_id, "autonomous_commitment_rpc_unavailable"); return null; }
  const estimated = BigInt(gasHex);
  const signed = await operator.signTransaction({ chainId: Number(env.CHAIN_ID), nonce, gas: estimated + estimated / 5n + 10_000n,
    gasPrice: BigInt(gasPriceHex), to: env.KERNEL_ADDRESS as `0x${string}`, value: 0n, data, type: "legacy" });
  const txHash = keccak256(signed).toLowerCase(); const timestamp = now();
  await db.prepare(`INSERT INTO commercial_commitment_intents_v2(order_id,stage_index,purchase_id,business_id,supplier_business_id,service_id,input_hash,amount_units,
    accept_by,delivery_deadline,acceptance_window,due_date,immediate,quote_signature,operator_address,nonce,tx_hash,signed_transaction,state,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'prepared',?,?)`)
    .bind(run.order_id, stageIndex, purchaseId, run.business_id, String(service.businessId), service.id, inputHash, amount.toString(), Number(acceptBy), Number(deliveryDeadline), Number(acceptanceWindow), Number(dueDate), 0,
      quote.signature, operator.address.toLowerCase(), nonce, txHash, signed, timestamp, timestamp).run();
  try { await rpc<string>(env, "eth_sendRawTransaction", [signed]); } catch { /* the persisted bytes are the recovery source */ }
  const persisted = await db.prepare("SELECT * FROM commercial_commitment_intents_v2 WHERE order_id=? AND stage_index=?")
    .bind(run.order_id, stageIndex).first<AutonomousIntentRow>();
  if (persisted) {
    const checked = await autonomousCommitmentReceipt(env, persisted, String(debtor[0]));
    if (checked.status === "confirmed") {
      await db.prepare("UPDATE commercial_commitment_intents_v2 SET state='confirmed',log_index=?,updated_at=? WHERE order_id=? AND stage_index=?")
        .bind(checked.logIndex, now(), run.order_id, stageIndex).run();
      await db.prepare(`INSERT INTO commercial_tick_proofs_v2(chain_id,kernel,order_id,stage_index,purchase_id,commitment_tx_hash,commitment_log_index,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(order_id,stage_index) DO UPDATE SET purchase_id=excluded.purchase_id,commitment_tx_hash=excluded.commitment_tx_hash,
          commitment_log_index=excluded.commitment_log_index,updated_at=excluded.updated_at`)
        .bind(Number(env.CHAIN_ID), env.KERNEL_ADDRESS!.toLowerCase(), run.order_id, stageIndex, purchaseId, txHash, checked.logIndex, now(), now()).run();
    }
  }
  return persisted ?? null;
}

async function advanceAutonomousCommercialRuns(env: Env) {
  if (!env.KERNEL_ADDRESS) return [];
  const db = requireDb(env); const timestamp = Math.floor(Date.now() / 1000);
  const rows = await db.prepare(`SELECT r.order_id FROM commercial_runs r
    JOIN commercial_enrollments e ON e.order_id=r.order_id
    WHERE r.next_run<=? AND r.lease_until<=?
    ORDER BY r.next_run,r.order_id LIMIT 10`).bind(timestamp, timestamp).all<{ order_id: string }>();
  const outcomes: { orderId: string; status: string }[] = [];
  for (const candidate of rows.results) {
    const lease = crypto.randomUUID();
    const run = await db.prepare(`UPDATE commercial_runs SET lease_token=?, lease_until=?
      WHERE order_id=? AND next_run<=? AND lease_until<=? RETURNING order_id,business_id,state_json,revision`)
      .bind(lease, timestamp + 120, candidate.order_id, timestamp, timestamp).first<AutonomousRunRow>();
    if (!run) { outcomes.push({ orderId: candidate.order_id, status: "busy" }); continue; }
    try {
      const state = JSON.parse(run.state_json) as { input: string; results: { artifact: string; settledCost: string; nextInput?: string }[]; blocked?: string };
      if (state.blocked || state.results.length >= autonomousStages.length) { outcomes.push({ orderId: run.order_id, status: "idle" }); continue; }
      const enrollment = await db.prepare("SELECT terms_json FROM commercial_enrollments WHERE order_id=?").bind(run.order_id).first<{ terms_json: string }>();
      if (!enrollment) continue;
      const terms = JSON.parse(enrollment.terms_json) as { expiresAt: number; maximumUnits: string; maximumCumulativeUnits?: string; minimumMarginBps: number; suppliers: string[] };
      const input = state.results.at(-1)?.nextInput ?? state.results.at(-1)?.artifact ?? state.input;
      const service = services.find(item => item.id === autonomousStages[state.results.length]);
      if (!service) continue;
      // The funded flagship order already pays for the analytics service. It is
      // performed by the buyer enterprise as bounded internal work, while
      // normalization and assurance remain genuine external procurements. This
      // avoids a prohibited self-purchase and keeps the dependency plan below
      // the 0.120000 tUSD8 customer revenue.
      if (service.id === "operating-report") {
        const order = await commercialChain(env, db).order(run.order_id);
        if (!order?.assuranceInput) {
          await recordAutonomousException(db, run.order_id, "commercial_assurance_input_unverified");
          continue;
        }
        const inputType: "csv" | "json" = (() => { try { JSON.parse(input); return "json"; } catch { return "csv"; } })();
        const report = await runOperatingReport(input, inputType);
        const updatedState = { input: state.input, results: [...state.results, { artifact: report.html, settledCost: "0", nextInput: order.assuranceInput }] };
        const saved = await db.prepare(`UPDATE commercial_runs SET state_json=?,revision=revision+1,next_run=?
          WHERE order_id=? AND revision=? AND lease_token=?`)
          .bind(JSON.stringify(updatedState), timestamp, run.order_id, run.revision, lease).run();
        outcomes.push({ orderId: run.order_id, status: saved.meta.changes === 1 ? "internal_stage_completed" : "busy" });
        continue;
      }
      const result = await prepareAutonomousCommitment(env, db, run, input, service, state.results.length, terms);
      outcomes.push({ orderId: run.order_id, status: result ? "prepared_or_reconciled" : "escalated_or_waiting" });
    } catch (error) {
      await recordAutonomousException(db, run.order_id, "autonomous_tick_failed", { message: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
      outcomes.push({ orderId: run.order_id, status: "retry" });
    } finally {
      await db.prepare(`UPDATE commercial_runs SET lease_token=NULL,lease_until=0,next_run=? WHERE order_id=? AND lease_token=?`)
        .bind(timestamp + 60, run.order_id, lease).run();
    }
  }
  return outcomes;
}

async function runAutonomousSupplierPurchase(db: D1Database, env: Env, debtorOwner: string, purchaseId: string, input: string) {
  const inputType: "csv" | "json" = (() => { try { JSON.parse(input); return "json"; } catch { return "csv"; } })();
  const existing = await db.prepare(`SELECT purchase_id,job_id,debtor_business_id,supplier_business_id,service_id,input_hash,input_digest,state,delivery_hash
    FROM supplier_purchase_workflows WHERE purchase_id=?`).bind(purchaseId).first<Record<string, unknown> & { job_id: string; input_digest: string; service_id: string; delivery_hash: string | null }>();
  const purchase = await verifySupplierPurchase(env, debtorOwner, purchaseId, input, inputType, existing?.delivery_hash ?? undefined);
  const principal: Principal = { userId: `autonomous:${purchase.debtorBusinessId}`, walletAddress: debtorOwner.toLowerCase(), sessionId: "autonomous" };
  const jobId = existing?.job_id ?? await persistSupplierPurchase(db, principal, purchase, { purchaseId, input, inputType }, purchase.inputDigest, id());
  const job = await db.prepare("SELECT * FROM jobs WHERE id=?").bind(jobId).first<JobRow>();
  const saved = await db.prepare("SELECT user_id,owner_address,input_text,input_type FROM job_inputs WHERE job_id=?").bind(jobId).first<StoredServiceInput>();
  if (!job || !saved) throw new ApiError(503, "autonomous_supplier_job_unavailable");
  if (job.state === "completed") return;
  const actor = principal.userId; const idemKey = `autonomous-delivery-${purchaseId}`; const requestDigest = await digest(`autonomous\n${purchaseId}\n${purchase.inputDigest}`); const leaseOwner = `autonomous-${purchaseId}`;
  await db.prepare(`INSERT OR IGNORE INTO idempotency_keys(actor,key,request_digest,resource_id,state,lease_owner,lease_until,created_at,updated_at)
    VALUES(?,?,?,?, 'processing',?,?,?,?)`).bind(actor, idemKey, requestDigest, jobId, leaseOwner, new Date(Date.now() + 120000).toISOString(), now(), now()).run();
  return executeSupplierPurchase(db, env, principal, job, saved, purchase, leaseOwner, actor, idemKey, requestDigest);
}

async function reconcileScheduledCommercialRuns(env: Env) {
  const db = requireDb(env); const kernel = env.KERNEL_ADDRESS?.toLowerCase();
  if (!kernel) return [];
    const rows = await db.prepare(`SELECT r.order_id,r.business_id,p.stage_index,p.purchase_id,p.commitment_tx_hash,p.commitment_log_index,
      p.acceptance_tx_hash,p.acceptance_log_index,e.owner_address
    FROM commercial_runs r JOIN commercial_tick_proofs_v2 p ON p.order_id=r.order_id
      JOIN commercial_enrollments e ON e.order_id=r.order_id
    WHERE r.lease_until<=? AND p.chain_id=? AND p.kernel=?
    ORDER BY r.next_run,r.order_id LIMIT 10`).bind(Math.floor(Date.now() / 1000), Number(env.CHAIN_ID), kernel).all<{
      order_id: string; business_id: string; stage_index: number; purchase_id: string; commitment_tx_hash: string; commitment_log_index: number;
      acceptance_tx_hash: string | null; acceptance_log_index: number | null; owner_address: string;
    }>();
  const outcomes: { orderId: string; status: string }[] = [];
  for (const row of rows.results) {
    const proof: TickProof = { purchaseId: row.purchase_id, stageIndex: row.stage_index, commitment: { txHash: row.commitment_tx_hash, logIndex: row.commitment_log_index },
      ...(row.acceptance_tx_hash && row.acceptance_log_index !== null ? { acceptance: { txHash: row.acceptance_tx_hash, logIndex: row.acceptance_log_index } } : {}) };
    try {
      const driver = commercialDriverFor(env, db, Number(row.business_id), row.owner_address, proof, { allowBroadcast: true, internal: true });
      const ports = commercialPorts(db, commercialChain(env, db), driver, "tUSD8");
      // A confirmed commitment is a durable handoff. Reconcile it immediately,
      // even when the advancement pass has moved next_run into its backoff
      // window. The proof and lease still bound the work to this stage.
      const saved = await checkpointCommercialRun(db, row.order_id, ports, Math.floor(Date.now() / 1000), true);
      outcomes.push({ orderId: row.order_id, status: saved ? "reconciled" : "busy" });
    } catch (error) {
      outcomes.push({ orderId: row.order_id, status: error instanceof Error ? error.message.slice(0, 80) : "retry" });
    }
  }
  return outcomes;
}

function commercialChain(env: Env, db: D1Database): CommercialChain {
  return {
    async order(id) {
      const saved = await db.prepare(`SELECT o.payer_address,o.funding_tx_hash,o.service_id,i.input_text
        FROM service_job_orders o JOIN job_inputs i ON i.job_id=o.job_id WHERE o.order_id=?`)
        .bind(id).first<{ payer_address: string; funding_tx_hash: string; service_id: string; input_text: string }>();
      if (!saved) return null;
      const funded = await verifyOrderFunding(env, saved.payer_address, {
        orderId: id, fundingTxHash: saved.funding_tx_hash, serviceId: saved.service_id, input: saved.input_text
      });
      const business = await readKernelTuple(env, "businesses", [funded.providerBusinessId]);
      // The assurance adapter uses an integer amount field. Preserve the
      // canonical tUSD8 base units here rather than rounding a 6-decimal value
      // into fiat cents.
      const assuranceCents = Number(funded.amount);
      const assuranceInput = JSON.stringify({
        transactions: [{ id: saved.funding_tx_hash.toLowerCase(), amountCents: assuranceCents, receiptStatus: "0x1", canonical: true, txHash: saved.funding_tx_hash.toLowerCase() }],
        transferEvents: [{ transactionId: saved.funding_tx_hash.toLowerCase(), from: saved.payer_address.toLowerCase(), to: env.KERNEL_ADDRESS!.toLowerCase(), amountCents: assuranceCents, canonical: true }],
        journals: [{ transactionId: saved.funding_tx_hash.toLowerCase(), debitCents: assuranceCents, creditCents: assuranceCents }],
        balanceEffects: []
      });
      return { owner: String(business[0]), businessId: String(funded.providerBusinessId), input: saved.input_text,
        revenue: funded.amount - (funded.milestoneRecipient.toLowerCase() === String(business[1]).toLowerCase()
          ? 0n : funded.milestoneAmount), active: Boolean(business[11]) && [1, 3].includes(funded.orderStatus) &&
          funded.deliveryDeadline > BigInt(Math.floor(Date.now() / 1000)), assuranceInput };
    },
    async treasury(id) {
      const business = await readKernelTuple(env, "businesses", [BigInt(id)]);
      const [cash, reserved, reserveFloor] = await Promise.all([
        tokenBalanceAt(env, String(business[1]), "latest"),
        rpc<`0x${string}`>(env, "eth_call", [{ to: env.KERNEL_ADDRESS,
          data: encodeFunctionData({ abi: commercialReserveAbi, functionName: "reservedImmediate", args: [BigInt(id)] }) }, "latest"])
        ,rpc<`0x${string}`>(env, "eth_call", [{ to: String(business[1]),
          data: encodeFunctionData({ abi: vaultReserveAbi, functionName: "reserveFloor" }) }, "latest"])
      ]);
      const pending = decodeFunctionResult({ abi: commercialReserveAbi, functionName: "reservedImmediate", data: reserved });
      const reserves = decodeFunctionResult({ abi: vaultReserveAbi, functionName: "reserveFloor", data: reserveFloor });
      let cumulativeSpend = 0n;
      const rows = await db.prepare(`SELECT amount_units FROM journal_entries
          WHERE business_id=? AND category='supplier_service_expense' AND direction='debit' ORDER BY created_at DESC LIMIT 10000`)
          .bind(Number(id)).all<{ amount_units: string }>();
      if (rows.results.some(row => !/^[0-9]+$/.test(row.amount_units))) throw new ApiError(503, "commercial_expenditure_unverified");
      for (const row of rows.results) cumulativeSpend += BigInt(row.amount_units);
      const openExposure = BigInt(business[4] as bigint);
      const payable = BigInt(business[4] as bigint);
      // A journal is authoritative when present. Until an event-derived supplier
      // expense exists, retain the on-chain exposure as a conservative lower bound
      // instead of silently presenting zero cumulative expenditure to the controller.
      if (cumulativeSpend < openExposure) cumulativeSpend = openExposure;
      let orderSpendToDate = 0n;
      const run = await db.prepare("SELECT state_json FROM commercial_runs WHERE order_id IN (SELECT order_id FROM service_job_orders WHERE payer_address IN (SELECT owner_address FROM businesses WHERE id=?)) ORDER BY next_run DESC LIMIT 1")
          .bind(Number(id)).first<{ state_json: string }>();
      if (run) {
        const state = JSON.parse(run.state_json) as { results?: { settledCost?: string }[] };
        for (const result of state.results ?? []) {
          if (!/^[0-9]+$/.test(String(result.settledCost))) throw new ApiError(503, "commercial_order_spend_unverified");
          orderSpendToDate += BigInt(String(result.settledCost));
        }
      }
      return { cash, pending: BigInt(pending), payable, reserves: BigInt(reserves), cumulativeSpend, orderSpendToDate };
    }
  };
}

function decodedField(value: unknown, index: number, name: string): unknown {
  if (Array.isArray(value)) return value[index];
  if (value && typeof value === "object") return (value as Record<string, unknown>)[name];
  return undefined;
}

function normalizeDecodedQuoteTerms(value: unknown): QuoteTermsValue {
  try {
    const normalized = {
      providerBusinessId: BigInt(decodedField(value, 0, "providerBusinessId") as bigint),
      payer: String(decodedField(value, 1, "payer")).toLowerCase() as `0x${string}`,
      serviceId: String(decodedField(value, 2, "serviceId")).toLowerCase() as `0x${string}`,
      inputHash: String(decodedField(value, 3, "inputHash")).toLowerCase() as `0x${string}`,
      price: BigInt(decodedField(value, 4, "price") as bigint),
      milestoneAmount: BigInt(decodedField(value, 5, "milestoneAmount") as bigint),
      milestoneRecipient: String(decodedField(value, 6, "milestoneRecipient")).toLowerCase() as `0x${string}`,
      tokenAddress: String(decodedField(value, 7, "tokenAddress")).toLowerCase() as `0x${string}`,
      deliveryDeadline: BigInt(decodedField(value, 8, "deliveryDeadline") as bigint),
      acceptanceWindow: BigInt(decodedField(value, 9, "acceptanceWindow") as bigint),
      salt: String(decodedField(value, 10, "salt")).toLowerCase() as `0x${string}`
    };
    if (!/^0x[0-9a-f]{40}$/.test(normalized.payer) || !/^0x[0-9a-f]{40}$/.test(normalized.tokenAddress)
      || !/^0x[0-9a-f]{40}$/.test(normalized.milestoneRecipient) || !/^0x[0-9a-f]{64}$/.test(normalized.serviceId)
      || !/^0x[0-9a-f]{64}$/.test(normalized.inputHash) || !/^0x[0-9a-f]{64}$/.test(normalized.salt)) throw new Error("malformed typed terms");
    return normalized;
  } catch { throw new ApiError(409, "signed_quote_terms_invalid"); }
}

async function quoteDigestFromChain(env: Env, terms: QuoteTermsValue): Promise<string> {
  const data = encodeFunctionData({ abi: serviceKernelAbi, functionName: "quoteDigest", args: [terms] });
  const result = await rpc<`0x${string}`>(env, "eth_call", [{ to: env.KERNEL_ADDRESS, data }, "latest"]);
  return String(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "quoteDigest", data: result }));
}

async function readKernelTuple(env: Env, functionName: "orders" | "quotes" | "businesses" | "purchases", args: readonly unknown[]): Promise<readonly unknown[]> {
  let data: `0x${string}`;
  if (functionName === "orders") data = encodeFunctionData({ abi: serviceKernelAbi, functionName, args: args as readonly [`0x${string}`] });
  else if (functionName === "quotes") data = encodeFunctionData({ abi: serviceKernelAbi, functionName, args: args as readonly [`0x${string}`] });
  else if (functionName === "purchases") data = encodeFunctionData({ abi: serviceKernelAbi, functionName, args: args as readonly [`0x${string}`] });
  else data = encodeFunctionData({ abi: serviceKernelAbi, functionName, args: args as readonly [bigint] });
  let result: `0x${string}`;
  try { result = await rpc<`0x${string}`>(env, "eth_call", [{ to: env.KERNEL_ADDRESS, data }, "latest"]); }
  catch { throw new ApiError(409, "onchain_order_or_quote_unavailable"); }
  return decodeFunctionResult({ abi: serviceKernelAbi, functionName, data: result }) as readonly unknown[];
}

async function executeServiceJob(
  db: D1Database, env: Env, principal: Principal, job: JobRow, saved: StoredServiceInput, serviceId: string,
  requestBody: ServiceRequest & { orderId: string; fundingTxHash: string }, leaseOwner: string, actor: string, idemKey: string, requestDigest: string
) {
  const timestamp = now();
  const claimed = await db.prepare(`UPDATE jobs SET state='running',lease_owner=?,lease_until=?,updated_at=?
    WHERE id=? AND workflow_kind='service' AND state!='completed'
      AND (lease_owner IS NULL OR lease_until IS NULL OR lease_until<=? OR lease_owner=?)`)
    .bind(leaseOwner, new Date(Date.now() + 2 * 60_000).toISOString(), timestamp, job.id, timestamp, leaseOwner).run();
  if (Number(claimed.meta.changes ?? 0) === 0) {
    const current = await db.prepare("SELECT state FROM jobs WHERE id=?").bind(job.id).first<{ state: string }>();
    if (current?.state === "completed") return serviceResponse(db, job.id);
    await db.prepare(`UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=?
      WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?`)
      .bind(now(), now(), actor, idemKey, requestDigest, leaseOwner).run();
    return servicePending(job.id, requestBody.orderId, serviceId);
  }
  const storedInputDigest = await digest(saved.input_text);
  if (storedInputDigest !== job.input_digest || storedInputDigest !== await digest(requestBody.input ?? "")
    || saved.owner_address.toLowerCase() !== principal.walletAddress || saved.input_type !== requestBody.inputType) {
    throw new ApiError(409, "service_job_input_integrity_failure");
  }
  // Recheck receipt canonicality immediately before doing work, including after a lease recovery.
  let funding: VerifiedFunding;
  try { funding = await verifyOrderFunding(env, principal.walletAddress, { ...requestBody, input: saved.input_text, inputType: saved.input_type }); }
  catch (error) {
    await db.batch([
      db.prepare("UPDATE jobs SET state='queued',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_owner=?").bind(now(), job.id, leaseOwner),
      db.prepare("UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
        .bind(now(), now(), actor, idemKey, leaseOwner)
    ]);
    throw error;
  }
  if (job.output_digest) {
    return finishServiceDelivery(db, env, principal, job, serviceId, requestBody, funding, leaseOwner, actor, idemKey, requestDigest);
  }
  let result: Awaited<ReturnType<typeof runOperatingReport>> | Awaited<ReturnType<typeof runNormalization>> | Awaited<ReturnType<typeof runAssurance>>;
  try {
    if (serviceId === "normalize-csv") result = await runNormalization(saved.input_text, saved.input_type);
    else if (serviceId === "operating-report") result = await runOperatingReport(saved.input_text, saved.input_type);
    else result = await runAssurance(saved.input_text);
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 300) : "service adapter rejected input";
    await db.batch([
      db.prepare("UPDATE jobs SET state='failed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_owner=?").bind(now(), job.id, leaseOwner),
      db.prepare("UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
        .bind(now(), now(), actor, idemKey, leaseOwner)
    ]);
    throw new ApiError(422, "service_input_rejected", reason);
  }
  if (result.inputDigest !== storedInputDigest || result.service.inputDigest !== storedInputDigest) throw new ApiError(409, "service_adapter_input_digest_mismatch");
  const descriptors: { id: string; name: string; contentType: string; digest: string; sizeBytes: number; artifactUrl: string }[] = [];
  const persistedArtifacts: { id: string; contentType: string; digest: string; sizeBytes: number; body: string }[] = [];
  for (let index = 0; index < result.artifacts.length; index++) {
    const artifact = result.artifacts[index];
    const artifactId = `${job.id}:${index}`;
    const sizeBytes = new TextEncoder().encode(artifact.content).byteLength;
    descriptors.push({ id: artifactId, name: artifact.name, contentType: artifact.mediaType, digest: artifact.sha256, sizeBytes, artifactUrl: `/v1/artifacts/${encodeURIComponent(artifactId)}` });
    persistedArtifacts.push({ id: artifactId, contentType: artifact.mediaType, digest: artifact.sha256, sizeBytes, body: artifact.content });
  }
  const summary = makeServiceSummary(serviceId, result, descriptors);
  const summaryBody = JSON.stringify(summary, null, 2) + "\n";
  const summaryId = `${job.id}:result`;
  const summaryDigest = await digest(summaryBody);
  const summarySize = new TextEncoder().encode(summaryBody).byteLength;
  descriptors.push({ id: summaryId, name: "service-result.json", contentType: "application/json", digest: summaryDigest, sizeBytes: summarySize, artifactUrl: `/v1/artifacts/${encodeURIComponent(summaryId)}` });
  persistedArtifacts.push({ id: summaryId, contentType: "application/json", digest: summaryDigest, sizeBytes: summarySize, body: summaryBody });

  const statementList = persistedArtifacts.map(artifact => db.prepare(`INSERT OR IGNORE INTO artifacts(id,job_id,owner_address,content_type,size_bytes,digest,body,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).bind(artifact.id, job.id, principal.walletAddress, artifact.contentType, artifact.sizeBytes, artifact.digest, artifact.body, timestamp));
  await db.batch([
    ...statementList,
    db.prepare(`UPDATE jobs SET state='delivering',output_digest=?,updated_at=? WHERE id=? AND state='running' AND lease_owner=?`)
      .bind(result.outputDigest, timestamp, job.id, leaseOwner),
  ]);
  return finishServiceDelivery(db, env, principal, job, serviceId, requestBody, funding, leaseOwner, actor, idemKey, requestDigest);
}

function makeServiceSummary(serviceId: string, result: { service: { version: string }; inputDigest: string; outputDigest: string; [key: string]: unknown }, artifacts: unknown[]) {
  const common = { serviceId, serviceVersion: result.service.version, inputDigest: result.inputDigest, outputDigest: result.outputDigest, artifacts };
  if (serviceId === "normalize-csv") return { ...common, rowCount: result.rowCount, duplicateRowsRemoved: result.duplicateRowsRemoved };
  if (serviceId === "operating-report") return { ...common, rowCount: result.rowCount, duplicateRowsRemoved: result.duplicateRowsRemoved, totalCents: result.totalCents, totalsByCategory: result.totalsByCategory, anomalies: result.anomalies };
  return { ...common, verdict: result.verdict, transactionCount: result.transactionCount, findings: result.findings, summary: result.summary };
}

type ServiceOutput = {
  summary: Record<string, unknown>;
  descriptors: { id: string; name: string; contentType: string; digest: string; sizeBytes: number; artifactUrl: string }[];
};
type DeliveryAttempt = {
  attempt_id: string; attempt_number: number; order_id: string; operator_address: string; delivery_hash: string;
  tx_hash: string; signed_transaction: string; nonce: number; status: string; receipt_json: string | null;
};
type DeliveryCheck = { status: "pending" | "failed" | "reorged" | "included" | "invalid" | "confirmed"; receipt: RpcReceipt | null; tx: RpcTransaction | null; confirmations: number; logIndex?: number; error?: string };

async function readServiceOutput(db: D1Database, jobId: string): Promise<ServiceOutput> {
  const summaryArtifact = await db.prepare("SELECT body,digest FROM artifacts WHERE id=?").bind(`${jobId}:result`).first<{ body: string; digest: string }>();
  if (!summaryArtifact || await digest(summaryArtifact.body) !== summaryArtifact.digest) throw new ApiError(503, "durable_service_result_unavailable");
  let summary: Record<string, unknown>;
  try { summary = JSON.parse(summaryArtifact.body) as Record<string, unknown>; } catch { throw new ApiError(503, "durable_service_result_corrupt"); }
  const workerDescriptors = Array.isArray(summary.artifacts) ? summary.artifacts as ServiceOutput["descriptors"] : [];
  const resultRow = await db.prepare("SELECT content_type,digest,size_bytes FROM artifacts WHERE id=?").bind(`${jobId}:result`)
    .first<{ content_type: string; digest: string; size_bytes: number }>();
  if (!resultRow) throw new ApiError(503, "durable_service_result_unavailable");
  const resultDescriptor = { id: `${jobId}:result`, name: "service-result.json", contentType: resultRow.content_type, digest: resultRow.digest,
    sizeBytes: resultRow.size_bytes, artifactUrl: `/v1/artifacts/${encodeURIComponent(`${jobId}:result`)}` };
  return { summary, descriptors: [...workerDescriptors, resultDescriptor] };
}

function providerKeyForService(env: Env, serviceId: string): string | undefined {
  if (serviceId === "operating-report") return env.SERVICE_A_PRIVATE_KEY;
  if (serviceId === "normalize-csv") return env.SERVICE_B_PRIVATE_KEY;
  if (serviceId === "assurance-check") return env.SERVICE_C_PRIVATE_KEY;
  return undefined;
}

async function finishServiceDelivery(
  db: D1Database, env: Env, principal: Principal, job: JobRow, serviceId: string,
  requestBody: ServiceRequest & { orderId: string; fundingTxHash: string }, funding: VerifiedFunding,
  leaseOwner: string, actor: string, idemKey: string, requestDigest: string
) {
  const pause = async (status: string) => {
    await db.batch([
      db.prepare("UPDATE jobs SET state='delivery_pending',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_owner=?")
        .bind(now(), job.id, leaseOwner),
      db.prepare("UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=? WHERE actor=? AND key=? AND lease_owner=?")
        .bind(now(), now(), actor, idemKey, leaseOwner)
    ]);
    return servicePending(job.id, requestBody.orderId, serviceId, status);
  };
  const output = await readServiceOutput(db, job.id);
  const freshJob = await db.prepare("SELECT output_digest FROM jobs WHERE id=?").bind(job.id).first<{ output_digest: string | null }>();
  const deliveryHash = `0x${String(freshJob?.output_digest ?? job.output_digest ?? "")}` as `0x${string}`;
  if (!/^0x[0-9a-f]{64}$/.test(deliveryHash)) throw new ApiError(503, "service_output_digest_invalid");
  const service = services.find(item => item.id === serviceId);
  const keyText = providerKeyForService(env, serviceId);
  if (!service || !keyText || !/^(0x)?[0-9a-fA-F]{64}$/.test(keyText)) return pause("operator_unavailable");
  const key = (keyText.startsWith("0x") ? keyText : `0x${keyText}`) as `0x${string}`;
  const operatorAccount = privateKeyToAccount(key);
  const kernel = env.KERNEL_ADDRESS!.toLowerCase() as `0x${string}`;
  const business = await readKernelTuple(env, "businesses", [funding.providerBusinessId]);
  const providerOwner = String(business[0]).toLowerCase();
  const operator = String(business[6]).toLowerCase();
  const operatorExpiry = BigInt(business[7] as bigint);
  const providerActive = Boolean(business[11]);
  const currentTime = BigInt(Math.floor(Date.now() / 1000));
  if (!providerActive || operator !== operatorAccount.address.toLowerCase() || currentTime >= operatorExpiry || providerOwner !== funding.providerOwner) {
    return pause("operator_authorization_invalid");
  }
  const servicePermissionData = await rpc<`0x${string}`>(env, "eth_call", [{ to: kernel,
    data: encodeFunctionData({ abi: serviceKernelAbi, functionName: "quoteServicePermission", args: [funding.providerBusinessId, funding.serviceHash] }) }, "latest"]);
  if (!Boolean(decodeFunctionResult({ abi: serviceKernelAbi, functionName: "quoteServicePermission", data: servicePermissionData }))) {
    return pause("operator_service_permission_missing");
  }

  const orderTuple = await readKernelTuple(env, "orders", [funding.orderId]);
  const latestQuote = String(orderTuple[0]).toLowerCase();
  const latestPayer = String(orderTuple[1]).toLowerCase();
  const latestProviderId = BigInt(orderTuple[2] as bigint);
  const latestPrice = BigInt(orderTuple[3] as bigint);
  const latestMilestone = BigInt(orderTuple[4] as bigint);
  const latestRecipient = String(orderTuple[5]).toLowerCase();
  const latestInputHash = String(orderTuple[10]).toLowerCase();
  const onchainDeliveryHash = String(orderTuple[11]).toLowerCase();
  const latestStatus = Number(orderTuple[13]);
  if (latestQuote !== funding.quoteId || latestPayer !== principal.walletAddress || latestProviderId !== funding.providerBusinessId
    || latestPrice !== funding.amount || latestMilestone !== funding.milestoneAmount || latestRecipient !== funding.milestoneRecipient.toLowerCase()
    || latestInputHash !== funding.inputHash || funding.deliveryDeadline <= 0n || funding.acceptanceWindow <= 0n) {
    return pause("provider_job_order_terms_mismatch");
  }
  if (onchainDeliveryHash !== `0x${"0".repeat(64)}`) {
    if (onchainDeliveryHash !== deliveryHash.toLowerCase()) return pause("different_delivery_already_recorded");
    const found = await findCanonicalDeliveryEvent(env, funding.orderId, deliveryHash, operatorAccount.address);
    if (found?.status === "confirmed" && found.tx && found.receipt) {
      return finalizeServiceDelivery(db, env, principal, job, serviceId, requestBody, funding, output, deliveryHash, found,
        null, leaseOwner, actor, idemKey, requestDigest);
    }
    const latestAttempt = await latestDeliveryAttempt(db, job.id);
    if (latestAttempt) {
      const checked = await inspectDeliveryReceipt(env, latestAttempt.tx_hash, funding.orderId, deliveryHash, operatorAccount.address);
      if (checked.status === "confirmed") return finalizeServiceDelivery(db, env, principal, job, serviceId, requestBody, funding, output, deliveryHash,
        checked, latestAttempt, leaseOwner, actor, idemKey, requestDigest);
      if (checked.status === "failed") await updateDeliveryAttempt(db, latestAttempt.attempt_id, checked, checked.status);
    }
    return pause("awaiting_canonical_delivery_receipt");
  }
  if (latestStatus !== 1 && latestStatus !== 3) return pause("order_state_not_deliverable");

  let attempt = await latestDeliveryAttempt(db, job.id);
  if (attempt && attempt.delivery_hash.toLowerCase() !== deliveryHash.toLowerCase()) return pause("delivery_attempt_digest_mismatch");
  if (attempt?.status === "failed") attempt = null;
  if (attempt?.status === "invalid") return pause("delivery_reconciliation_required");
  if (attempt?.status === "confirmed") {
    const checked = await inspectDeliveryReceipt(env, attempt.tx_hash, funding.orderId, deliveryHash, operatorAccount.address);
    if (checked.status === "confirmed") return finalizeServiceDelivery(db, env, principal, job, serviceId, requestBody, funding, output, deliveryHash,
      checked, attempt, leaseOwner, actor, idemKey, requestDigest);
  }
  if (attempt && ["prepared", "pending", "included", "reorged"].includes(attempt.status)) {
    const prior = await inspectDeliveryReceipt(env, attempt.tx_hash, funding.orderId, deliveryHash, operatorAccount.address);
    if (prior.status === "confirmed") return finalizeServiceDelivery(db, env, principal, job, serviceId, requestBody, funding, output, deliveryHash,
      prior, attempt, leaseOwner, actor, idemKey, requestDigest);
    if (prior.status === "failed") {
      await updateDeliveryAttempt(db, attempt.attempt_id, prior, "failed");
      attempt = null;
    } else if (prior.status === "included" || prior.status === "reorged" || prior.status === "invalid") {
      await updateDeliveryAttempt(db, attempt.attempt_id, prior, prior.status);
      return pause(prior.status === "included" ? "awaiting_delivery_confirmations" : "delivery_reconciliation_required");
    }
  }
  if (!attempt) {
    const calldata = encodeFunctionData({ abi: serviceKernelAbi, functionName: "submitDelivery", args: [funding.orderId, deliveryHash] });
    let nonce: number;
    let gasPriceHex: string;
    let gasHex: string;
    try {
      [nonce, gasPriceHex, gasHex] = await Promise.all([
        reserveOperatorNonce(env, db, operatorAccount.address),
        rpc<string>(env, "eth_gasPrice", []),
        rpc<string>(env, "eth_estimateGas", [{ from: operatorAccount.address, to: kernel, data: calldata, value: "0x0" }])
      ]);
    } catch { return pause("operator_gas_or_rpc_unavailable"); }
    const gasPrice = BigInt(gasPriceHex);
    const estimated = BigInt(gasHex);
    const gas = estimated + estimated / 5n + 10_000n;
    let signedTransaction: `0x${string}`;
    try {
      signedTransaction = await operatorAccount.signTransaction({ chainId: Number(env.CHAIN_ID), nonce, gas, gasPrice, to: kernel, value: 0n, data: calldata, type: "legacy" });
    } catch { return pause("operator_transaction_signing_failed"); }
    const txHash = keccak256(signedTransaction);
    const maxAttempt = await db.prepare("SELECT COALESCE(MAX(attempt_number),0) AS n FROM service_job_delivery_attempts WHERE job_id=?")
      .bind(job.id).first<{ n: number }>();
    const attemptId = id();
    const timestamp = now();
    const attemptNumber = Number(maxAttempt?.n ?? 0) + 1;
    await db.prepare(`INSERT INTO service_job_delivery_attempts(attempt_id,job_id,attempt_number,order_id,operator_address,delivery_hash,tx_hash,signed_transaction,nonce,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,'prepared',?,?)`)
      .bind(attemptId, job.id, attemptNumber, funding.orderId, operatorAccount.address.toLowerCase(), deliveryHash.toLowerCase(), txHash.toLowerCase(), signedTransaction, nonce, timestamp, timestamp).run();
    attempt = { attempt_id: attemptId, attempt_number: attemptNumber, order_id: funding.orderId, operator_address: operatorAccount.address.toLowerCase(),
      delivery_hash: deliveryHash.toLowerCase(), tx_hash: txHash.toLowerCase(), signed_transaction: signedTransaction, nonce, status: "prepared", receipt_json: null };
  }

  try {
    const broadcastHash = await rpc<string>(env, "eth_sendRawTransaction", [attempt.signed_transaction]);
    if (broadcastHash.toLowerCase() !== attempt.tx_hash.toLowerCase()) {
      await db.prepare("UPDATE service_job_delivery_attempts SET status='invalid',last_error='broadcast_hash_mismatch',updated_at=? WHERE attempt_id=?")
        .bind(now(), attempt.attempt_id).run();
      return pause("delivery_broadcast_hash_mismatch");
    }
    await db.prepare("UPDATE service_job_delivery_attempts SET status='pending',last_error=NULL,updated_at=? WHERE attempt_id=? AND status='prepared'")
      .bind(now(), attempt.attempt_id).run();
  } catch {
    await db.prepare("UPDATE service_job_delivery_attempts SET status='pending',last_error='broadcast_response_ambiguous',updated_at=? WHERE attempt_id=? AND status='prepared'")
      .bind(now(), attempt.attempt_id).run();
  }
  const checked = await inspectDeliveryReceipt(env, attempt.tx_hash, funding.orderId, deliveryHash, operatorAccount.address);
  if (checked.status === "confirmed") return finalizeServiceDelivery(db, env, principal, job, serviceId, requestBody, funding, output, deliveryHash,
    checked, attempt, leaseOwner, actor, idemKey, requestDigest);
  await updateDeliveryAttempt(db, attempt.attempt_id, checked, checked.status);
  return pause(checked.status === "failed" ? "delivery_transaction_failed" : checked.status === "included" ? "awaiting_delivery_confirmations" : "delivery_transaction_pending");
}

async function latestDeliveryAttempt(db: D1Database, jobId: string) {
  return db.prepare(`SELECT attempt_id,attempt_number,order_id,operator_address,delivery_hash,tx_hash,signed_transaction,nonce,status,receipt_json
    FROM service_job_delivery_attempts WHERE job_id=? ORDER BY attempt_number DESC LIMIT 1`)
    .bind(jobId).first<DeliveryAttempt>();
}

async function updateDeliveryAttempt(db: D1Database, attemptId: string, checked: DeliveryCheck, status: string) {
  await db.prepare(`UPDATE service_job_delivery_attempts SET status=?,receipt_json=?,block_number=?,block_hash=?,confirmations=?,last_error=?,updated_at=? WHERE attempt_id=?`)
    .bind(status, checked.receipt ? JSON.stringify(checked.receipt) : null, checked.receipt ? Number(BigInt(checked.receipt.blockNumber)) : null,
      checked.receipt?.blockHash ?? null, checked.confirmations, checked.error ?? null, now(), attemptId).run();
}

async function inspectDeliveryReceipt(env: Env, txHash: string, orderId: string, deliveryHash: string, operator: string): Promise<DeliveryCheck> {
  let receipt: RpcReceipt | null;
  let tx: RpcTransaction | null;
  try {
    [receipt, tx] = await Promise.all([
      rpc<RpcReceipt | null>(env, "eth_getTransactionReceipt", [txHash]),
      rpc<RpcTransaction | null>(env, "eth_getTransactionByHash", [txHash])
    ]);
  } catch { return { status: "pending", receipt: null, tx: null, confirmations: 0, error: "rpc_unavailable" }; }
  if (!receipt) return { status: "pending", receipt: null, tx, confirmations: 0 };
  if (receipt.transactionHash.toLowerCase() !== txHash.toLowerCase()) return { status: "invalid", receipt, tx, confirmations: 0, error: "receipt_hash_mismatch" };
  if (receipt.status !== "0x1") return { status: "failed", receipt, tx, confirmations: 0, error: "receipt_reverted" };
  if (!tx || tx.from.toLowerCase() !== operator.toLowerCase() || tx.to?.toLowerCase() !== env.KERNEL_ADDRESS?.toLowerCase()) {
    return { status: "invalid", receipt, tx, confirmations: 0, error: "delivery_sender_or_target_mismatch" };
  }
  try {
    const call = decodeFunctionData({ abi: serviceKernelAbi, data: (tx.input ?? "0x") as `0x${string}` });
    const args = call.args as readonly unknown[];
    if (call.functionName !== "submitDelivery" || String(args[0]).toLowerCase() !== orderId.toLowerCase() || String(args[1]).toLowerCase() !== deliveryHash.toLowerCase()) {
      return { status: "invalid", receipt, tx, confirmations: 0, error: "delivery_calldata_mismatch" };
    }
  } catch { return { status: "invalid", receipt, tx, confirmations: 0, error: "delivery_calldata_invalid" }; }
  const receiptBlock = BigInt(receipt.blockNumber);
  let canonical: { hash: string } | null;
  let latestHex: string;
  try {
    [canonical, latestHex] = await Promise.all([
      rpc<{ hash: string } | null>(env, "eth_getBlockByNumber", [receipt.blockNumber, false]),
      rpc<string>(env, "eth_blockNumber", [])
    ]);
  } catch { return { status: "pending", receipt, tx, confirmations: 0, error: "rpc_unavailable" }; }
  if (!canonical?.hash || canonical.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) return { status: "reorged", receipt, tx, confirmations: 0 };
  const head = BigInt(latestHex);
  const confirmations = head >= receiptBlock ? Number(head - receiptBlock + 1n) : 0;
  const required = Math.max(1, Number(env.CONFIRMATIONS || 1));
  if (confirmations < required) return { status: "included", receipt, tx, confirmations };
  const matching: RpcLog[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== env.KERNEL_ADDRESS?.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi: serviceKernelAbi, eventName: "DeliverySubmitted", data: log.data,
        topics: log.topics as [`0x${string}`, ...`0x${string}`[]], strict: true });
      const args = decoded.args as { orderId: string; deliveryHash: string };
      if (args.orderId.toLowerCase() === orderId.toLowerCase() && args.deliveryHash.toLowerCase() === deliveryHash.toLowerCase()) matching.push(log);
    } catch { /* Ignore unrelated logs. */ }
  }
  if (matching.length !== 1) return { status: "invalid", receipt, tx, confirmations, error: "delivery_event_missing_or_ambiguous" };
  return { status: "confirmed", receipt, tx, confirmations, logIndex: Number(BigInt(matching[0].logIndex)) };
}

async function findCanonicalDeliveryEvent(env: Env, orderId: string, deliveryHash: string, operator: string): Promise<DeliveryCheck | null> {
  const eventTopic = keccak256(stringToHex("DeliverySubmitted(bytes32,bytes32)"));
  const fromBlock = `0x${BigInt(env.DEPLOY_BLOCK || "0").toString(16)}`;
  let logs: RpcLog[];
  try {
    logs = await getLogsInBoundedRanges(env, { address: env.KERNEL_ADDRESS!, fromBlock, toBlock: "latest", topics: [eventTopic, orderId] });
  } catch { return null; }
  for (const log of logs.slice().reverse()) {
    if (log.address.toLowerCase() !== env.KERNEL_ADDRESS?.toLowerCase() || !log.transactionHash) continue;
    try {
      const decoded = decodeEventLog({ abi: serviceKernelAbi, eventName: "DeliverySubmitted", data: log.data,
        topics: log.topics as [`0x${string}`, ...`0x${string}`[]], strict: true });
      const args = decoded.args as { orderId: string; deliveryHash: string };
      if (args.orderId.toLowerCase() !== orderId.toLowerCase() || args.deliveryHash.toLowerCase() !== deliveryHash.toLowerCase()) continue;
      return await inspectDeliveryReceipt(env, log.transactionHash, orderId, deliveryHash, operator);
    } catch { /* Ignore malformed or unrelated entries. */ }
  }
  return null;
}

async function finalizeServiceDelivery(
  db: D1Database, env: Env, principal: Principal, job: JobRow, serviceId: string,
  requestBody: ServiceRequest & { orderId: string; fundingTxHash: string }, funding: VerifiedFunding, output: ServiceOutput,
  deliveryHash: string, checked: DeliveryCheck, attempt: DeliveryAttempt | null, leaseOwner: string,
  actor: string, idemKey: string, requestDigest: string
) {
  if (checked.status !== "confirmed" || !checked.tx || !checked.receipt || checked.logIndex === undefined) throw new ApiError(409, "delivery_not_canonically_confirmed");
  const timestamp = now();
  if (!attempt) {
    const max = await db.prepare("SELECT COALESCE(MAX(attempt_number),0) AS n FROM service_job_delivery_attempts WHERE job_id=?").bind(job.id).first<{ n: number }>();
    const txNonce = checked.tx.nonce ? Number(BigInt(checked.tx.nonce)) : 0;
    const attemptId = id();
    await db.prepare(`INSERT OR IGNORE INTO service_job_delivery_attempts(attempt_id,job_id,attempt_number,order_id,operator_address,delivery_hash,tx_hash,signed_transaction,nonce,status,receipt_json,block_number,block_hash,confirmations,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,'confirmed',?,?,?,?,?,?)`)
      .bind(attemptId, job.id, Number(max?.n ?? 0) + 1, funding.orderId, checked.tx.from.toLowerCase(), deliveryHash.toLowerCase(), checked.tx.hash.toLowerCase(),
        "0x", txNonce, JSON.stringify(checked.receipt), Number(BigInt(checked.receipt.blockNumber)), checked.receipt.blockHash, checked.confirmations, timestamp, timestamp).run();
    attempt = await latestDeliveryAttempt(db, job.id);
  }
  if (!attempt) throw new ApiError(503, "delivery_attempt_persistence_failed");
  const fundingRow = await db.prepare("SELECT amount_units,block_number,block_hash,confirmations FROM service_job_funding WHERE job_id=?")
    .bind(job.id).first<{ amount_units: string; block_number: number; block_hash: string; confirmations: number }>();
  const response = {
    jobId: job.id, orderId: requestBody.orderId, serviceId, serviceVersion: job.service_version_id, state: "completed",
    artifactUrl: `/v1/artifacts/${encodeURIComponent(`${job.id}:result`)}`,
    inputDigest: job.input_digest, outputDigest: deliveryHash.slice(2),
    funding: { verified: true, chainId: Number(env.CHAIN_ID), transactionHash: requestBody.fundingTxHash, orderId: requestBody.orderId,
      quoteId: funding.quoteId, amountUnits: fundingRow?.amount_units ?? funding.amount.toString(), blockNumber: fundingRow?.block_number ?? Number(funding.blockNumber),
      blockHash: fundingRow?.block_hash ?? funding.blockHash, confirmations: fundingRow?.confirmations ?? funding.confirmations, canonical: true },
    artifacts: output.descriptors, result: output.summary,
    delivery: { status: "confirmed", transactionHash: checked.tx.hash, deliveryHash, canonical: true, confirmations: checked.confirmations,
      receiptStatus: "success", blockNumber: Number(BigInt(checked.receipt.blockNumber)), blockHash: checked.receipt.blockHash,
      event: "DeliverySubmitted" },
    payoutStatus: "not_observed", payoutAsserted: false,
    payoutNote: "This API verifies order funding, runs the service, and records delivery; it does not observe or assert any supplier payout."
  };
  await db.batch([
    db.prepare(`UPDATE service_job_delivery_attempts SET status='confirmed',receipt_json=?,block_number=?,block_hash=?,confirmations=?,last_error=NULL,updated_at=? WHERE attempt_id=?`)
      .bind(JSON.stringify(checked.receipt), Number(BigInt(checked.receipt.blockNumber)), checked.receipt.blockHash, checked.confirmations, timestamp, attempt.attempt_id),
    db.prepare(`UPDATE jobs SET state='completed',lease_owner=NULL,lease_until=NULL,updated_at=? WHERE id=? AND lease_owner=?`)
      .bind(timestamp, job.id, leaseOwner),
    db.prepare("DELETE FROM job_inputs WHERE job_id=?").bind(job.id),
    db.prepare(`UPDATE idempotency_keys SET state='completed',resource_id=?,response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=?
      WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?`)
      .bind(job.id, JSON.stringify(response), timestamp, actor, idemKey, requestDigest, leaseOwner),
    db.prepare(`INSERT OR IGNORE INTO chain_transactions(chain_id,tx_hash,owner_address,request_digest,state,transaction_json,receipt_json,block_number,block_hash,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(Number(env.CHAIN_ID), checked.tx.hash.toLowerCase(), checked.tx.from.toLowerCase(), job.input_digest, "succeeded", JSON.stringify(checked.tx),
        JSON.stringify(checked.receipt), Number(BigInt(checked.receipt.blockNumber)), checked.receipt.blockHash, timestamp, timestamp),
    db.prepare(`INSERT OR IGNORE INTO chain_events(chain_id,contract_address,tx_hash,log_index,block_number,block_hash,event_name,payload_json,canonical)
      VALUES(?,?,?,?,?,?, 'DeliverySubmitted',?,1)`)
      .bind(Number(env.CHAIN_ID), env.KERNEL_ADDRESS!.toLowerCase(), checked.tx.hash.toLowerCase(), checked.logIndex,
        Number(BigInt(checked.receipt.blockNumber)), checked.receipt.blockHash, JSON.stringify({ orderId: requestBody.orderId, deliveryHash }))
  ]);
  return response;
}

async function serviceResponse(db: D1Database, jobId: string) {
  const idem = await db.prepare("SELECT response_json FROM idempotency_keys WHERE resource_id=? AND state='completed' ORDER BY updated_at DESC LIMIT 1").bind(jobId).first<{ response_json: string | null }>();
  if (idem?.response_json) {
    try { return withServiceArtifactUrl(JSON.parse(idem.response_json) as Record<string, unknown>); } catch { /* Rebuild metadata from persisted artifacts below. */ }
  }
  const job = await db.prepare("SELECT id,order_id,service_id,service_version_id,input_digest,output_digest,state,funding_tx_hash FROM jobs WHERE id=?").bind(jobId)
    .first<{ id: string; order_id: string | null; service_id: string | null; service_version_id: string; input_digest: string; output_digest: string | null; state: string; funding_tx_hash: string | null }>();
  if (!job || job.state !== "completed") throw new ApiError(503, "completed_service_job_unavailable");
  const artifacts = await db.prepare("SELECT id,content_type,digest,size_bytes FROM artifacts WHERE job_id=? ORDER BY id").bind(jobId).all<{ id: string; content_type: string; digest: string; size_bytes: number }>();
  const descriptors = artifacts.results.map(row => ({ id: row.id, name: row.id.endsWith(":result") ? "service-result.json" : row.id.split(":").slice(-1)[0], contentType: row.content_type, digest: row.digest, sizeBytes: row.size_bytes, artifactUrl: `/v1/artifacts/${encodeURIComponent(row.id)}` }));
  return { jobId, orderId: job.order_id, serviceId: job.service_id, serviceVersion: job.service_version_id, state: "completed",
    artifactUrl: `/v1/artifacts/${encodeURIComponent(`${jobId}:result`)}`, inputDigest: job.input_digest,
    outputDigest: job.output_digest, artifacts: descriptors, payoutStatus: "not_observed", payoutAsserted: false,
    payoutNote: "This API verifies order funding and runs the service; it does not observe or assert any supplier payout." };
}

function withServiceArtifactUrl(response: Record<string, unknown>) {
  if (response.state !== "completed" || typeof response.jobId !== "string") return response;
  const resultId = `${response.jobId}:result`;
  const hasResult = Array.isArray(response.artifacts) && response.artifacts.some(item =>
    Boolean(item) && typeof item === "object" && (item as Record<string, unknown>).id === resultId);
  return hasResult || typeof response.artifactUrl === "string"
    ? { ...response, artifactUrl: `/v1/artifacts/${encodeURIComponent(resultId)}` }
    : response;
}

async function completeIdempotency(db: D1Database, actor: string, key: string, requestDigest: string, resourceId: string, leaseOwner: string, response: unknown) {
  await db.prepare(`UPDATE idempotency_keys SET state='completed',response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=?
    WHERE actor=? AND key=? AND request_digest=? AND resource_id=? AND state='processing' AND lease_owner=?`)
    .bind(JSON.stringify(response), now(), actor, key, requestDigest, resourceId, leaseOwner).run();
}

async function executeReportJob(db: D1Database, env: Env, principal: Principal, job: JobRow, savedInput: { user_id: string; owner_address: string; input_text: string; input_type: "csv" | "json" }, leaseOwner: string, leaseUntil: string) {
  const timestamp = now();
  const claimed = await db.prepare(`UPDATE jobs SET state='running',lease_owner=?,lease_until=?,updated_at=?
    WHERE id=? AND state!='completed' AND (state='queued' OR lease_until IS NULL OR lease_until<=? OR lease_owner=?)`)
    .bind(leaseOwner, leaseUntil, timestamp, job.id, timestamp, leaseOwner).run();
  if (Number(claimed.meta.changes ?? 0) === 0) {
    const current = await db.prepare("SELECT state,lease_until FROM jobs WHERE id=?").bind(job.id).first<{ state: string; lease_until: string | null }>();
    if (current?.state === "completed") return await storedReportMetadata(db, job.id);
    return { jobId: job.id, state: "in_progress", retryAfterSeconds: 2 };
  }
  const inputDigest = await digest(savedInput.input_text);
  if (inputDigest !== job.input_digest || savedInput.owner_address.toLowerCase() !== principal.walletAddress) throw new ApiError(409, "job_input_integrity_failure");
  const result = await runOperatingReport(savedInput.input_text, savedInput.input_type);
  if (result.inputDigest !== inputDigest) throw new ApiError(500, "job_input_digest_mismatch");
  const artifactId = artifactIdFor(job.id);
  const outputBody = JSON.stringify(result);
  const artifactDigest = await digest(outputBody);
  const metadata = { jobId: job.id, state: "completed", artifactId, artifactUrl: `/v1/artifacts/${encodeURIComponent(artifactId)}` };
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO artifacts (id,job_id,owner_address,content_type,size_bytes,digest,body,created_at)
      VALUES (?,?,?,'application/json',?,?,?,?)`)
      .bind(artifactId, job.id, principal.walletAddress, new TextEncoder().encode(outputBody).byteLength, artifactDigest, outputBody, timestamp),
    db.prepare(`UPDATE jobs SET state='completed',output_digest=?,lease_owner=NULL,lease_until=NULL,updated_at=?
      WHERE id=? AND state='running' AND lease_owner=?`).bind(result.outputDigest, timestamp, job.id, leaseOwner),
    db.prepare(`UPDATE idempotency_keys SET state='completed',response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=?
      WHERE actor=? AND resource_id=? AND state='processing' AND lease_owner=?`)
      .bind(JSON.stringify(metadata), timestamp, principal.userId, job.id, leaseOwner),
    db.prepare(`DELETE FROM job_inputs WHERE job_id=? AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND state='completed')`).bind(job.id, job.id)
  ]);
  const current = await readIdempotencyByResource(db, principal.userId, job.id);
  if (current?.state !== "completed" || !current.response_json) return { jobId: job.id, state: "in_progress", retryAfterSeconds: 2 };
  return JSON.parse(current.response_json) as Record<string, unknown>;
}

async function readIdempotencyByResource(db: D1Database, actor: string, resourceId: string) {
  return db.prepare("SELECT actor,key,request_digest,resource_id,state,response_json,lease_owner,lease_until FROM idempotency_keys WHERE actor=? AND resource_id=? ORDER BY created_at DESC LIMIT 1")
    .bind(actor, resourceId).first<IdempotencyRow>();
}

async function readExpiredIdempotencyByResource(db: D1Database, actor: string, resourceId: string) {
  return db.prepare(`SELECT actor,key,request_digest,resource_id,state,response_json,lease_owner,lease_until
    FROM idempotency_keys WHERE actor=? AND resource_id=? AND state='processing'
      AND (lease_until IS NULL OR lease_until<=?) ORDER BY created_at ASC LIMIT 1`)
    .bind(actor, resourceId, now()).first<IdempotencyRow>();
}

async function storedReportMetadata(db: D1Database, jobId: string) {
  const row = await db.prepare("SELECT id FROM artifacts WHERE job_id=? ORDER BY created_at DESC LIMIT 1").bind(jobId).first<{ id: string }>();
  if (!row) throw new ApiError(503, "completed_job_artifact_missing");
  return { jobId, state: "completed", artifactId: row.id, artifactUrl: `/v1/artifacts/${encodeURIComponent(row.id)}` };
}

async function parseStoredReportArtifact(body: string, storedDigest: string, outputDigest: string | null) {
  let artifact: Record<string, unknown>;
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid report artifact");
    artifact = parsed as Record<string, unknown>;
  } catch { throw new ApiError(503, "stored_artifact_corrupt"); }
  const artifactOutputDigest = typeof artifact.outputDigest === "string" ? artifact.outputDigest.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(artifactOutputDigest) || (outputDigest && artifactOutputDigest !== outputDigest.toLowerCase())) {
    throw new ApiError(503, "artifact_digest_mismatch");
  }
  if (await digest(body) === storedDigest.toLowerCase()) return artifact;

  // Earlier report rows stored the worker's semantic output digest instead of the
  // digest of the serialized artifact. Validate those rows against the original
  // worker envelope so historical deliverables remain readable without weakening
  // integrity checks for current rows.
  if (storedDigest.toLowerCase() !== artifactOutputDigest) throw new ApiError(503, "artifact_digest_mismatch");
  const service = artifact.service as Record<string, unknown> | undefined;
  const version = artifact.version;
  const inputDigest = artifact.inputDigest;
  const artifacts = artifact.artifacts;
  if (!service || typeof service.id !== "string" || typeof service.version !== "string"
    || service.version !== version || typeof inputDigest !== "string" || !Array.isArray(artifacts)) {
    throw new ApiError(503, "artifact_digest_mismatch");
  }
  const artifactMetadata: { name: string; mediaType: string; sha256: string }[] = [];
  for (const item of artifacts) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new ApiError(503, "artifact_digest_mismatch");
    const row = item as Record<string, unknown>;
    if (typeof row.name !== "string" || typeof row.mediaType !== "string" || typeof row.sha256 !== "string"
      || typeof row.content !== "string" || (await digest(row.content)).toLowerCase() !== row.sha256.toLowerCase()) {
      throw new ApiError(503, "artifact_digest_mismatch");
    }
    artifactMetadata.push({ name: row.name, mediaType: row.mediaType, sha256: row.sha256 });
  }
  const { service: _service, version: _version, inputDigest: _inputDigest, outputDigest: _outputDigest, artifacts: _artifacts, ...result } = artifact;
  const envelope = JSON.stringify({ service: service.id, version, result, artifacts: artifactMetadata });
  if (await digest(envelope) !== artifactOutputDigest || service.outputDigest !== artifactOutputDigest
    || service.inputDigest !== inputDigest) throw new ApiError(503, "artifact_digest_mismatch");
  return artifact;
}

async function renderStoredReport(db: D1Database, metadata: Record<string, unknown>, principal: Principal, origin: string): Promise<Response> {
  const artifactId = typeof metadata.artifactId === "string" ? metadata.artifactId : "";
  const row = artifactId ? await db.prepare(`SELECT a.body,a.digest,a.size_bytes,a.expires_at,j.output_digest
    FROM artifacts a JOIN jobs j ON j.id=a.job_id JOIN job_tenants t ON t.job_id=j.id
    WHERE a.id=? AND t.user_id=? AND lower(t.wallet_address)=?`)
    .bind(artifactId, principal.userId, principal.walletAddress).first<{ body: string; digest: string; size_bytes: number; expires_at: string | null; output_digest: string | null }>() : null;
  if (!row) throw new ApiError(503, "completed_job_artifact_missing");
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) throw new ApiError(503, "completed_job_artifact_expired");
  if (new TextEncoder().encode(row.body).byteLength !== row.size_bytes) throw new ApiError(503, "artifact_size_mismatch");
  const artifact = await parseStoredReportArtifact(row.body, row.digest, row.output_digest);
  return json({ ...metadata, artifact }, 200, origin);
}

async function purgeCompletedJobInput(jobId: string, request: Request, env: Env) {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const job = await db.prepare(`SELECT j.state,j.workflow_kind FROM jobs j JOIN job_tenants t ON t.job_id=j.id
    WHERE j.id=? AND t.user_id=? AND lower(t.wallet_address)=?`)
    .bind(jobId, principal.userId, principal.walletAddress).first<{ state: string; workflow_kind: string }>();
  if (!job) throw new ApiError(404, "job_not_found");
  if (job.state !== "completed") throw new ApiError(409, "job_requires_input_for_recovery");
  if (job.workflow_kind === "supplier_purchase") await requireCurrentPurchaseParticipant(db, env, jobId, principal.walletAddress);
  await db.prepare(`DELETE FROM job_inputs WHERE job_id=? AND user_id=? AND lower(owner_address)=?
    AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND state='completed')`)
    .bind(jobId, principal.userId, principal.walletAddress, jobId).run();
  const retained = await db.prepare("SELECT job_id FROM job_inputs WHERE job_id=?").bind(jobId).first();
  return { jobId, retainedInput: Boolean(retained) };
}

async function requireCurrentPurchaseParticipant(db: D1Database, env: Env, jobId: string, wallet: string) {
  const workflow = await db.prepare("SELECT purchase_id FROM supplier_purchase_workflows WHERE job_id=?")
    .bind(jobId).first<{ purchase_id: string }>();
  if (!workflow) throw new ApiError(404, "purchase_workflow_not_found");
  const purchase = await readKernelTuple(env, "purchases", [workflow.purchase_id]);
  const businesses = await Promise.all([0, 1].map(index => readKernelTuple(env, "businesses", [BigInt(purchase[index] as bigint)])));
  const time = BigInt(Math.floor(Date.now() / 1000));
  const authorized = businesses.some(business => String(business[0]).toLowerCase() === wallet ||
    (Boolean(business[11]) && String(business[6]).toLowerCase() === wallet && BigInt(business[7] as bigint) > time));
  if (!authorized) throw new ApiError(404, "purchase_workflow_not_found");
}

async function getJob(jobId: string, request: Request, env: Env) {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const job = await db.prepare(`SELECT j.* FROM jobs j WHERE j.id=? AND (
      EXISTS(SELECT 1 FROM job_tenants t WHERE t.job_id=j.id AND t.user_id=? AND lower(t.wallet_address)=?)
      OR EXISTS(SELECT 1 FROM job_participants p WHERE p.job_id=j.id AND lower(p.wallet_address)=?)
    )`).bind(jobId, principal.userId, principal.walletAddress, principal.walletAddress).first<JobRow>();
  if (!job) throw new ApiError(404, "job_not_found");
  if (job.workflow_kind === "supplier_purchase") {
    await requireCurrentPurchaseParticipant(db, env, job.id, principal.walletAddress);
    if (job.state === "completed") return await supplierWorkflowStatus(db, env, job.id);
    const saved = await db.prepare("SELECT user_id,owner_address,input_text,input_type FROM job_inputs WHERE job_id=?").bind(jobId)
      .first<StoredServiceInput>();
    if (saved && saved.user_id === principal.userId && saved.owner_address.toLowerCase() === principal.walletAddress) {
      const idem = await readExpiredIdempotencyByResource(db, principal.userId, jobId);
      if (idem?.state === "processing") {
        const claim = await claimIdempotency(db, principal.userId, idem.key, idem.request_digest, jobId);
        if (claim.kind === "acquired") {
          const workflow = await db.prepare("SELECT purchase_id,delivery_hash FROM supplier_purchase_workflows WHERE job_id=?").bind(jobId)
            .first<{ purchase_id: string; delivery_hash: string | null }>();
          if (!workflow) throw new ApiError(503, "supplier_workflow_state_unavailable");
          const purchase = await verifySupplierPurchase(env, principal.walletAddress, workflow.purchase_id, saved.input_text, saved.input_type,
            job.output_digest ? `0x${job.output_digest.replace(/^0x/, "")}` : workflow.delivery_hash ?? undefined);
          try {
            return await executeSupplierPurchase(db, env, principal, job, saved, purchase, claim.leaseOwner, principal.userId, idem.key, idem.request_digest);
          } catch (error) {
            await releaseJobExecution(db, jobId, principal.userId, idem.key, idem.request_digest, claim.leaseOwner);
            throw error;
          }
        }
      }
    }
    const workflow = await db.prepare("SELECT purchase_id FROM supplier_purchase_workflows WHERE job_id=?").bind(jobId).first<{ purchase_id: string }>();
    return supplierPending(jobId, workflow?.purchase_id ?? "");
  }
  if (job.workflow_kind === "service") {
    if (job.state === "completed") return { ...await serviceResponse(db, jobId), createdAt: job.created_at, updatedAt: job.updated_at };
    // Only the authenticated payer can resume execution. Other participants may inspect job state and artifacts.
    const saved = await db.prepare("SELECT user_id,owner_address,input_text,input_type FROM job_inputs WHERE job_id=?").bind(jobId).first<StoredServiceInput>();
    if (saved && saved.user_id === principal.userId && saved.owner_address.toLowerCase() === principal.walletAddress) {
      const idem = await readExpiredIdempotencyByResource(db, principal.userId, jobId);
      if (idem?.state === "processing") {
        const claim = await claimIdempotency(db, principal.userId, idem.key, idem.request_digest, jobId);
        if (claim.kind === "acquired") {
          const requestBody = { orderId: job.order_id ?? "", fundingTxHash: job.funding_tx_hash ?? "", serviceId: job.service_id ?? "",
            input: saved.input_text, inputType: saved.input_type };
          try {
            return await executeServiceJob(db, env, principal, job, saved, requestBody.serviceId, requestBody, claim.leaseOwner,
              principal.userId, idem.key, idem.request_digest);
          } catch (error) {
            await releaseJobExecution(db, jobId, principal.userId, idem.key, idem.request_digest, claim.leaseOwner);
            throw error;
          }
        }
      }
    }
    return servicePending(jobId, job.order_id ?? "", job.service_id ?? "");
  }
  if (job.state !== "completed") {
    const idem = await readIdempotencyByResource(db, principal.userId, jobId);
    if (idem?.state === "processing" && (!idem.lease_until || Date.parse(idem.lease_until) <= Date.now())) {
      const claim = await claimIdempotency(db, principal.userId, idem.key, idem.request_digest, jobId);
      if (claim.kind === "acquired") {
        const saved = await db.prepare("SELECT user_id,owner_address,input_text,input_type FROM job_inputs WHERE job_id=?").bind(jobId).first<{ user_id: string; owner_address: string; input_text: string; input_type: "csv" | "json" }>();
        if (saved && saved.user_id === principal.userId) {
          try { return await executeReportJob(db, env, principal, job, saved, claim.leaseOwner, claim.leaseUntil); }
          catch (error) {
            await releaseJobExecution(db, jobId, principal.userId, idem.key, idem.request_digest, claim.leaseOwner);
            throw error;
          }
        }
      }
    }
    return { jobId, state: job.state, inputDigest: job.input_digest, createdAt: job.created_at, updatedAt: job.updated_at, retryAfterSeconds: 2 };
  }
  const metadata = await storedReportMetadata(db, jobId);
  return { ...metadata, inputDigest: job.input_digest, outputDigest: job.output_digest, createdAt: job.created_at, updatedAt: job.updated_at };
}

async function getSupplierPurchaseWorkflow(purchaseId: string, request: Request, env: Env) {
  const db = requireDb(env); const principal = await authenticate(request, env);
  const workflow = await db.prepare(`SELECT w.job_id FROM supplier_purchase_workflows w WHERE w.purchase_id=? AND (
    EXISTS(SELECT 1 FROM job_participants p WHERE p.job_id=w.job_id AND lower(p.wallet_address)=?) OR
    EXISTS(SELECT 1 FROM job_tenants t WHERE t.job_id=w.job_id AND t.user_id=? AND lower(t.wallet_address)=?))`)
    .bind(purchaseId, principal.walletAddress, principal.userId, principal.walletAddress).first<{ job_id: string }>();
  if (!workflow) throw new ApiError(404, "purchase_workflow_not_found");
  return getJob(workflow.job_id, request, env);
}

async function supplierWorkflowStatus(db: D1Database, env: Env, jobId: string) {
  const [job, workflow, attempt, artifacts] = await Promise.all([
    db.prepare("SELECT input_digest,output_digest,created_at,updated_at,state FROM jobs WHERE id=?").bind(jobId).first<{ input_digest: string; output_digest: string | null; created_at: string; updated_at: string; state: string }>(),
    db.prepare("SELECT purchase_id,service_id,delivery_hash,delivery_tx_hash FROM supplier_purchase_workflows WHERE job_id=?").bind(jobId).first<{ purchase_id: string; service_id: string; delivery_hash: string | null; delivery_tx_hash: string | null }>(),
    latestSupplierAttempt(db, jobId),
    db.prepare("SELECT id,content_type,digest,size_bytes FROM artifacts WHERE job_id=? ORDER BY id").bind(jobId).all<{ id: string; content_type: string; digest: string; size_bytes: number }>()
  ]);
  if (!job || !workflow) throw new ApiError(503, "supplier_workflow_state_unavailable");
  let delivery: Record<string, unknown> | null = null;
  if (job.output_digest && attempt) {
    const checked = await inspectSupplierDelivery(env, attempt.tx_hash, workflow.purchase_id, `0x${job.output_digest.replace(/^0x/, "")}`, attempt.operator_address);
    if (checked.status === "confirmed") delivery = { transactionHash: checked.txHash, eventName: "PurchaseDelivered", logIndex: checked.logIndex,
      blockNumber: checked.blockNumber, blockHash: checked.blockHash, confirmations: checked.confirmations, canonical: true,
      purchaseStatus: checked.purchaseStatus };
    else return { jobId, purchaseId: workflow.purchase_id, serviceId: workflow.service_id, state: "delivery_pending", deliveryStatus: checked.status,
      inputDigest: job.input_digest, outputDigest: job.output_digest, debtorMayAccept: false, payoutStatus: "not_observed", payoutAsserted: false };
  }
  const descriptors = artifacts.results.map(item => ({ id: item.id, contentType: item.content_type, digest: item.digest, sizeBytes: item.size_bytes,
    artifactUrl: `/v1/artifacts/${encodeURIComponent(item.id)}` }));
  return { jobId, purchaseId: workflow.purchase_id, serviceId: workflow.service_id, state: delivery ? "completed" : job.state,
    inputDigest: job.input_digest, outputDigest: job.output_digest, delivery, artifacts: descriptors,
    debtorMayAccept: delivery?.purchaseStatus === 3, payoutStatus: "not_observed", payoutAsserted: false, createdAt: job.created_at, updatedAt: job.updated_at };
}

async function getArtifact(artifactId: string, request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const artifact = await db.prepare(`SELECT a.content_type,a.body,a.digest,a.size_bytes,a.created_at,a.expires_at,j.workflow_kind,j.output_digest,j.id AS job_id
    FROM artifacts a JOIN jobs j ON j.id=a.job_id
    WHERE a.id=? AND (
      (j.workflow_kind IN ('service','supplier_purchase') AND EXISTS(SELECT 1 FROM job_participants p WHERE p.job_id=j.id AND lower(p.wallet_address)=?))
      OR (j.workflow_kind!='service' AND a.owner_address=? AND EXISTS(SELECT 1 FROM job_tenants t WHERE t.job_id=j.id AND t.user_id=? AND lower(t.wallet_address)=?))
    ) AND (a.expires_at IS NULL OR a.expires_at>?)`)
    .bind(artifactId, principal.walletAddress, principal.walletAddress, principal.userId, principal.walletAddress, now())
    .first<{ content_type: string; body: string; digest: string; size_bytes: number; created_at: string; expires_at: string | null; workflow_kind: string; output_digest: string | null; job_id: string }>();
  if (!artifact) throw new ApiError(404, "artifact_not_found");
  if (artifact.workflow_kind === "supplier_purchase") await requireCurrentPurchaseParticipant(db, env, artifact.job_id, principal.walletAddress);
  if (new TextEncoder().encode(artifact.body).byteLength !== artifact.size_bytes) throw new ApiError(503, "artifact_size_mismatch");
  if (artifact.workflow_kind === "service" || artifact.workflow_kind === "supplier_purchase") {
    if (await digest(artifact.body) !== artifact.digest) throw new ApiError(503, "artifact_digest_mismatch");
    return json({ artifactId, contentType: artifact.content_type, digest: artifact.digest, sizeBytes: artifact.size_bytes, createdAt: artifact.created_at, content: artifact.body }, 200, origin);
  }
  const report = await parseStoredReportArtifact(artifact.body, artifact.digest, artifact.output_digest);
  return json({ artifactId, contentType: artifact.content_type, digest: artifact.digest, sizeBytes: artifact.size_bytes, createdAt: artifact.created_at, artifact: report }, 200, origin);
}

async function trackTransaction(request: Request, env: Env, origin: string): Promise<Response> {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const key = requireIdempotencyKey(request);
  const raw = await readText(request, 4096);
  let body: { txHash?: string };
  try { body = JSON.parse(raw) as { txHash?: string }; } catch { throw new ApiError(400, "invalid_json"); }
  if (!body.txHash || !/^0x[0-9a-fA-F]{64}$/.test(body.txHash)) throw new ApiError(400, "invalid_transaction_hash");
  const txHash = body.txHash.toLowerCase();
  const requestDigest = await digest(`POST\n/v1/chain/transactions\n${raw}`);
  const resourceId = `chain:${Number(env.CHAIN_ID)}:${txHash}`;
  const lease = await claimIdempotency(db, principal.userId, key, requestDigest, resourceId);
  if (lease.kind === "complete") {
    const row = await db.prepare("SELECT owner_address FROM chain_transactions WHERE chain_id=? AND tx_hash=?")
      .bind(Number(env.CHAIN_ID), txHash).first<{ owner_address: string }>();
    if (!row || row.owner_address.toLowerCase() !== principal.walletAddress) throw new ApiError(404, "transaction_not_found");
    const result = await reconcileTransaction(db, env, Number(env.CHAIN_ID), txHash, principal.walletAddress);
    const response = { ...result, explorerUrl: `${env.EXPLORER_URL.replace(/\/$/, "")}/tx/${txHash}` };
    await db.prepare(`UPDATE idempotency_keys SET response_json=?,updated_at=? WHERE actor=? AND key=? AND request_digest=? AND state='completed'`)
      .bind(JSON.stringify(response), now(), principal.userId, key, requestDigest).run();
    return json(response, 200, origin);
  }
  if (lease.kind === "busy") return json({ transactionHash: txHash, state: "reconciliation_in_progress" }, 202, origin);
  try {
    const timestamp = now();
    await db.prepare(`INSERT OR IGNORE INTO chain_transactions
      (chain_id,tx_hash,owner_address,request_digest,state,created_at,updated_at)
      VALUES (?,?,?,?,'unknown',?,?)`)
      .bind(Number(env.CHAIN_ID), txHash, principal.walletAddress, requestDigest, timestamp, timestamp).run();
    const row = await db.prepare("SELECT owner_address FROM chain_transactions WHERE chain_id=? AND tx_hash=?").bind(Number(env.CHAIN_ID), txHash).first<{ owner_address: string }>();
    if (!row) throw new ApiError(503, "transaction_record_unavailable");
    if (row.owner_address.toLowerCase() !== principal.walletAddress) {
      const [observedTx, observedReceipt] = await Promise.all([
        rpc<RpcTransaction | null>(env, "eth_getTransactionByHash", [txHash]),
        rpc<RpcReceipt | null>(env, "eth_getTransactionReceipt", [txHash])
      ]);
      const observedSender = observedTx?.from ?? observedReceipt?.from;
      if (!observedSender || observedSender.toLowerCase() !== principal.walletAddress) throw new ApiError(409, "transaction_hash_owned_by_another_wallet");
      await db.prepare("UPDATE chain_transactions SET owner_address=?,request_digest=?,state='unknown',last_error=NULL,updated_at=? WHERE chain_id=? AND tx_hash=?")
        .bind(principal.walletAddress, requestDigest, now(), Number(env.CHAIN_ID), txHash).run();
    }
    const result = await reconcileTransaction(db, env, Number(env.CHAIN_ID), txHash, principal.walletAddress);
    const response = { ...result, explorerUrl: `${env.EXPLORER_URL.replace(/\/$/, "")}/tx/${txHash}` };
    await db.prepare(`UPDATE idempotency_keys SET state='completed',response_json=?,lease_owner=NULL,lease_until=NULL,updated_at=?
      WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?`)
      .bind(JSON.stringify(response), now(), principal.userId, key, requestDigest, lease.leaseOwner).run();
    return json(response, 200, origin);
  } catch (error) {
    await db.prepare(`UPDATE idempotency_keys SET lease_owner=NULL,lease_until=?,updated_at=?
      WHERE actor=? AND key=? AND request_digest=? AND state='processing' AND lease_owner=?`)
      .bind(now(), now(), principal.userId, key, requestDigest, lease.leaseOwner).run();
    throw error;
  }
}

async function getTrackedTransaction(txHash: string, request: Request, env: Env) {
  const db = requireDb(env);
  const principal = await authenticate(request, env);
  const row = await db.prepare("SELECT owner_address FROM chain_transactions WHERE chain_id=? AND tx_hash=?")
    .bind(Number(env.CHAIN_ID), txHash).first<{ owner_address: string }>();
  if (!row || row.owner_address.toLowerCase() !== principal.walletAddress) throw new ApiError(404, "transaction_not_found");
  return reconcileTransaction(db, env, Number(env.CHAIN_ID), txHash, principal.walletAddress);
}

async function reconcileTransaction(db: D1Database, env: Env, chainId: number, txHash: string, ownerAddress: string) {
  let observedChain: number;
  let transaction: RpcTransaction | null;
  let receipt: RpcReceipt | null;
  let canonical = false;
  let confirmations = 0;
  try {
    observedChain = Number.parseInt(await rpc<string>(env, "eth_chainId", []), 16);
    if (observedChain !== chainId) throw new ApiError(503, "rpc_chain_id_mismatch");
    [transaction, receipt] = await Promise.all([
      rpc<RpcTransaction | null>(env, "eth_getTransactionByHash", [txHash]),
      rpc<RpcReceipt | null>(env, "eth_getTransactionReceipt", [txHash])
    ]);
    if (transaction && transaction.hash.toLowerCase() !== txHash.toLowerCase()) throw new ApiError(502, "rpc_transaction_hash_mismatch");
    if (receipt) {
      const receiptBlock = BigInt(receipt.blockNumber);
      const [block, headHex] = await Promise.all([
        rpc<{ hash: string } | null>(env, "eth_getBlockByNumber", [receipt.blockNumber, false]),
        rpc<string>(env, "eth_blockNumber", [])
      ]);
      const latestBlock = BigInt(headHex);
      confirmations = latestBlock >= receiptBlock ? Number(latestBlock - receiptBlock + 1n) : 0;
      canonical = Boolean(block?.hash && block.hash.toLowerCase() === receipt.blockHash.toLowerCase());
      if (transaction?.blockNumber && transaction.blockNumber.toLowerCase() !== receipt.blockNumber.toLowerCase()) canonical = false;
      if (transaction?.blockHash && transaction.blockHash.toLowerCase() !== receipt.blockHash.toLowerCase()) canonical = false;
    }
  } catch (error) {
    const code = error instanceof ApiError ? error.code : "rpc_unavailable";
    await db.prepare("UPDATE chain_transactions SET last_error=?,updated_at=? WHERE chain_id=? AND tx_hash=? AND lower(owner_address)=?")
      .bind(code, now(), chainId, txHash, ownerAddress.toLowerCase()).run();
    throw error;
  }
  if (transaction && transaction.from.toLowerCase() !== ownerAddress.toLowerCase()) {
    await db.prepare("UPDATE chain_transactions SET owner_address=?,state='sender_mismatch',transaction_json=?,last_error='sender_mismatch',updated_at=? WHERE chain_id=? AND tx_hash=?")
      .bind(transaction.from.toLowerCase(), JSON.stringify({ hash: transaction.hash, from: transaction.from, to: transaction.to, nonce: transaction.nonce, blockNumber: transaction.blockNumber, blockHash: transaction.blockHash }), now(), chainId, txHash).run();
    throw new ApiError(409, "transaction_sender_mismatch");
  }
  if (receipt && receipt.transactionHash.toLowerCase() !== txHash) throw new ApiError(502, "rpc_receipt_hash_mismatch");
  if (receipt?.from && receipt.from.toLowerCase() !== ownerAddress.toLowerCase()) {
    await db.prepare("UPDATE chain_transactions SET owner_address=?,state='sender_mismatch',receipt_json=?,last_error='sender_mismatch',updated_at=? WHERE chain_id=? AND tx_hash=?")
      .bind(receipt.from.toLowerCase(), JSON.stringify(receipt), now(), chainId, txHash).run();
    throw new ApiError(409, "transaction_sender_mismatch");
  }
  let state = transaction ? "pending" : "unknown";
  if (receipt) {
    const required = Math.max(1, Number(env.CONFIRMATIONS || 1));
    if (!canonical) state = "reorged";
    else if (confirmations < required) state = "included";
    else state = receipt.status === "0x1" ? "succeeded" : "failed";
  }
  const transactionJson = transaction ? JSON.stringify({ hash: transaction.hash, from: transaction.from, to: transaction.to, nonce: transaction.nonce, blockNumber: transaction.blockNumber, blockHash: transaction.blockHash }) : null;
  await db.prepare(`UPDATE chain_transactions SET state=?,transaction_json=?,receipt_json=?,block_number=?,block_hash=?,last_error=NULL,updated_at=?
    WHERE chain_id=? AND tx_hash=? AND lower(owner_address)=?`)
    .bind(state, transactionJson, receipt ? JSON.stringify(receipt) : null, receipt ? Number.parseInt(receipt.blockNumber, 16) : null, receipt?.blockHash ?? null, now(), chainId, txHash, ownerAddress.toLowerCase()).run();
  return { chainId, transactionHash: txHash, state, sender: transaction?.from ?? ownerAddress, confirmations, requiredConfirmations: Math.max(1, Number(env.CONFIRMATIONS || 1)), canonical, blockNumber: receipt ? Number.parseInt(receipt.blockNumber, 16) : null, blockHash: receipt?.blockHash ?? null, receiptStatus: receipt?.status === "0x1" ? "success" : receipt ? "reverted" : null, receipt };
}

async function rpc<T>(env: Env, method: string, params: unknown[]): Promise<T> {
  let response: Response;
  try {
    response = await fetch(env.RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  } catch { throw new ApiError(503, "rpc_unavailable"); }
  if (!response.ok) throw new ApiError(503, "rpc_unavailable");
  let envelope: JsonRpcEnvelope<T>;
  try { envelope = await response.json() as JsonRpcEnvelope<T>; } catch { throw new ApiError(503, "invalid_rpc_response"); }
  if (envelope.error) throw new ApiError(503, "rpc_error", envelope.error.message);
  if (envelope.result === undefined) throw new ApiError(503, "invalid_rpc_response");
  return envelope.result;
}

async function getLogsInBoundedRanges(env: Env, filter: { address: string; fromBlock: string; toBlock?: string; topics?: readonly string[] }): Promise<RpcLog[]> {
  const from = BigInt(filter.fromBlock);
  const to = filter.toBlock === undefined || filter.toBlock === "latest"
    ? BigInt(await rpc<string>(env, "eth_blockNumber", []))
    : BigInt(filter.toBlock);
  if (from > to) return [];
  const logs: RpcLog[] = [];
  const maxRange = 1000n;
  for (let start = from; start <= to;) {
    const end = start + maxRange - 1n < to ? start + maxRange - 1n : to;
    const page = await rpc<RpcLog[]>(env, "eth_getLogs", [{ ...filter, fromBlock: `0x${start.toString(16)}`, toBlock: `0x${end.toString(16)}` }]);
    logs.push(...page);
    start = end + 1n;
  }
  return logs.sort((left, right) => {
    const blockOrder = BigInt(left.blockNumber ?? "0x0") - BigInt(right.blockNumber ?? "0x0");
    if (blockOrder !== 0n) return blockOrder < 0n ? -1 : 1;
    const logOrder = BigInt(left.logIndex) - BigInt(right.logIndex);
    return logOrder < 0n ? -1 : logOrder > 0n ? 1 : 0;
  });
}
