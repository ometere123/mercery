"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CommercialRunPanel } from "./commercial-run-panel";
import { DeveloperIntegration } from "./developer-integration";
import { useCallback, useEffect, useState } from "react";
import {
  createPublicClient, createWalletClient, custom, encodePacked, formatUnits, http, keccak256, parseEventLogs,
  parseUnits, recoverMessageAddress, recoverTypedDataAddress, stringToHex, type Address, type Hash, type Hex
} from "viem";
import { addresses, chain, explorerAddress, explorerTx, formatTusd8, kernelAbi, tokenAbi } from "@mercery/protocol";
import { orderFundedEventAbi, transferEventAbi, vaultAbi, workspaceKernelAbi } from "./workspace-abi";
import { evaluateEnterprisePolicy, type ControllerDecision, type EnterprisePolicy } from "../../../../packages/commerce/src/controller";
import { money } from "../../../../packages/commerce/src/money";
import { createDecisionRecord, decisionSignaturePayload, verifyDecisionChain } from "../../../../packages/commerce/src/decisions";

declare global {
  interface Window {
    ethereum?: {
      request(args: { method: string; params?: unknown[] }): Promise<unknown>;
      on?(event: string, listener: (...args: unknown[]) => void): void;
      removeListener?(event: string, listener: (...args: unknown[]) => void): void;
    };
  }
}

export type Workspace = "Exchange" | "Orders" | "Enterprise" | "Treasury" | "Clearing" | "Records" | "Developer";
type Service = { id: string; business: string; businessId: number; name: string; version: string; priceUnits: string; price: string; description: string; input: string; output: string };
type Session = { sessionId: string; sessionToken: string; walletAddress: Address; expiresAt: string };
type StoredOrder = { orderId: Hash; quoteId: Hash; payer: Address; createdAt: string; buyerSalt?: Hash; txHash?: Hash; state?: string; paidWorkflowState?: string; serviceId?: string; jobId?: string; outputDigest?: string; canonicalFunding?: boolean; signedQuote?: SignedQuoteTerms; quoteSignature?: Hex };
type StoredArtifact = { jobId: string; artifactId?: string; createdAt: string; outputDigest: string; artifact: Record<string, unknown>; serviceId?: string; orderId?: Hash; purchaseId?: Hash; purchaseInputHash?: Hash; fundingTxHash?: Hash };
type PurchaseInput = { input: string; inputType: "csv" | "json"; serviceId: string; inputHash: Hash };
type TxRecord = { kind: string; hash: Hash; submittedAt: string; state: "submitted" | "confirmed"; note?: string; trackedState?: string; trackedReceipt?: { canonical: boolean; receiptStatus: string | null; blockNumber: number | null; confirmations: number; sender: string } };
type Enterprise = { id: number; owner: Address; vault: Address; creditCap: bigint; openExposure: bigint; pendingExposure: bigint; operator: Address; operatorExpiry: bigint; operatorPerPurchaseCap: bigint; operatorExposureCap: bigint; operatorCumulativeCap: bigint; operatorCumulativeCommitted: bigint; reservedImmediate: bigint; active: boolean; reserveFloor: bigint; freeCash: bigint };
type ChainRecord = { eventName: string; blockNumber: bigint; logIndex?: number; transactionHash?: Hash; args: Record<string, unknown> };
type FinancialHead = { businessId: number; ownerAddress: Address; sequence: number; lastHash: Hash | null };
type FinancialRecord = Record<string, unknown> & { id: string; sequence: number; record_hash: string; source_tx: string; source_log_index: number; source_event_name: string; payload?: Record<string, unknown>; journalEntries?: Array<Record<string, unknown>> };
type FinancialReport = { businessId: number; chainId: number; asset: { address: string; symbol: string; decimals: number }; totals: { debits: string; credits: string; balanced: boolean }; categories: Record<string, { debits: string; credits: string }>; head: { sequence: number; lastHash: string | null }; recordCount: number; journalLineCount: number };
type PendingControllerApproval = { key: string; baseKey: string; requester: Address; purchaseId: Hash; digest: Hash; decision: ControllerDecision; signature?: Hex; approvalRequestId?: string; approvalDigest?: Hash; approvalMessage?: string; termsDigest?: Hash; approvalSignature?: Hex; durableStatus?: "pending" | "approved"; owner: Address; estimatedRevenue: string; amount: string; serviceId: string; immediate: boolean; input: string; inputType: "csv" | "json"; inputHash: Hash; evaluatedAt: bigint; acceptBy: bigint; deliveryDeadline: bigint; acceptanceWindow: bigint; dueDate: bigint };
type OwnerApprovalRecord = { id: string; business_id: number; owner_address: string; requester_address: string; policy_version: string; policy_digest: string; input_digest: string; input_payload?: string; inputPayload?: string; reason_code: string; terms: Record<string, unknown>; terms_digest: string; approval_digest: string; status: "pending" | "approved"; approver_address?: string; approval_signature?: string; approved_at?: string; created_at?: string };
type Purchase = { id: Hash; debtor: number; creditor: number; amount: bigint; dueDate: bigint; acceptBy: bigint; deliveryDeadline: bigint; acceptanceDeadline: bigint; acceptanceWindow: bigint; serviceId: Hash; inputHash: Hash; deliveryHash: Hash; reservedAmount: bigint; resolutionAmount: bigint; immediate: boolean; debtorResolutionApproved: boolean; creditorResolutionApproved: boolean; status: number };
type BatchApprovalFact = { approved: boolean; stale: boolean; recordedEpoch: bigint };
type QuoteTerms = { providerBusinessId: number; payer: Address; serviceId: Hash; inputHash: Hash; price: bigint; milestoneAmount: bigint; deadline: bigint; acceptanceWindow: bigint; milestoneRecipient: Address; salt: Hash; funded: boolean };
type SignedQuoteTerms = { providerBusinessId: bigint; payer: Address; serviceId: Hash; inputHash: Hash; price: bigint; milestoneAmount: bigint; milestoneRecipient: Address; tokenAddress: Address; deliveryDeadline: bigint; acceptanceWindow: bigint; salt: Hash };
type PaidInput = { serviceId: string; input: string; inputType: "csv" | "json" };

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "";
const deploymentBlock = BigInt(process.env.NEXT_PUBLIC_DEPLOY_BLOCK ?? "5322020");
const kernelAddress = (process.env.NEXT_PUBLIC_KERNEL_ADDRESS ?? addresses.kernel) as Address;
const publicClient = createPublicClient({ chain, transport: http(process.env.NEXT_PUBLIC_RPC_URL ?? chain.rpcUrls.default.http[0]) });
async function kernelLogsSinceDeployment() {
  const latest = await publicClient.getBlockNumber();
  const logs = [];
  for (let fromBlock = deploymentBlock; fromBlock <= latest;) {
    const toBlock = fromBlock + 999n < latest ? fromBlock + 999n : latest;
    logs.push(...await publicClient.getLogs({ address: kernelAddress, fromBlock, toBlock }));
    fromBlock = toBlock + 1n;
  }
  return logs;
}
async function findOrderFundingTransaction(orderId: Hash) {
  const latest = await publicClient.getBlockNumber();
  for (let fromBlock = deploymentBlock; fromBlock <= latest;) {
    const toBlock = fromBlock + 999n < latest ? fromBlock + 999n : latest;
    const logs = await publicClient.getLogs({ address: kernelAddress, event: orderFundedEventAbi[0], args: { orderId }, fromBlock, toBlock });
    if (logs.length > 1) throw new Error(`Multiple OrderFunded events were returned for order ${orderId}.`);
    if (logs.length === 1) return logs[0].transactionHash;
    fromBlock = toBlock + 1n;
  }
  return undefined;
}
const workspaces: Workspace[] = ["Exchange", "Orders", "Enterprise", "Treasury", "Clearing", "Records", "Developer"];
const workspacePaths: Record<Workspace, string> = {
  Exchange: "/exchange", Orders: "/orders", Enterprise: "/enterprise", Treasury: "/treasury", Clearing: "/clearing", Records: "/records", Developer: "/developer"
};
const workspaceFromPath = (pathname: string): Workspace | undefined => {
  const entry = Object.entries(workspacePaths).find(([, path]) => pathname === path || pathname.startsWith(`${path}/`));
  return entry?.[0] as Workspace | undefined;
};
const api = (path: string) => `${apiUrl.replace(/\/$/, "")}${path}`;
const short = (value?: string, size = 10) => value ? `${value.slice(0, size)}…${value.slice(-5)}` : "Not available";
const randomBytes32 = (): Hash => `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("")}` as Hash;
const walletClient = () => {
  if (!window.ethereum) throw new Error("No injected EVM wallet was found.");
  return createWalletClient({ chain, transport: custom(window.ethereum) });
};
const orderStorageKey = (address: Address) => `mercery:orders:${address.toLowerCase()}`;
const quoteStorageKey = (address: Address) => `mercery:quotes:${address.toLowerCase()}`;
const artifactStorageKey = (address: Address) => `mercery:artifacts:${address.toLowerCase()}`;
const txStorageKey = (address: Address) => `mercery:wallet-transactions:${address.toLowerCase()}`;
const workflowStorageKey = (address: Address, orderId: Hash) => `mercery:paid-workflow:${address.toLowerCase()}:${orderId.toLowerCase()}`;
const purchaseInputStorageKey = (address: Address, purchaseId: Hash) => `mercery:purchase-input:${address.toLowerCase()}:${purchaseId.toLowerCase()}`;
const signedQuoteType = [{ name: "QuoteTerms", type: "tuple", components: [
  { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
  { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
  { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
  { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
] }] as const;
const quoteTypedDataTypes = { QuoteTerms: [
  { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
  { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
  { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
  { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
] } as const;
const statusNames = ["None", "Committed", "Supplier accepted", "Delivered", "Accepted", "Direct settled", "Cleared", "Cancelled", "Resolved"];
const orderStatusNames = ["None", "Funded", "Delivered", "Partially accepted", "Completed", "Refunded"];
const businessName = (id: number) => ["", "Analytics enterprise", "Data preparation enterprise", "Assurance enterprise"][id] ?? `Enterprise ${id}`;
const inputTypeOf = (input: string): "csv" | "json" => {
  const value = input.trimStart();
  if (value.startsWith("{") || value.startsWith("[")) {
    try { JSON.parse(input); return "json"; } catch { throw new Error("Input begins like JSON but is not valid JSON."); }
  }
  return "csv";
};
const bytes32Digest = (value: string, name: string) => {
  const hex = value.replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error(`${name} is not a 32-byte hexadecimal digest.`);
  return `0x${hex}` as Hash;
};
const isAddress = (value: string) => /^0x[0-9a-fA-F]{40}$/.test(value);
const sha256Hex = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
};
type JobArtifactDescriptor = { id?: unknown; name?: unknown; contentType?: unknown; digest?: unknown; artifactUrl?: unknown; url?: unknown };
const normalizedDigest = (value: unknown) => String(value ?? "").replace(/^0x/i, "").toLowerCase();
function selectJobArtifact(job: Record<string, unknown>): JobArtifactDescriptor {
  const result = job.result && typeof job.result === "object" ? job.result as Record<string, unknown> : undefined;
  const candidates: JobArtifactDescriptor[] = [];
  const collect = (container: Record<string, unknown> | undefined) => {
    if (!container) return;
    if (typeof container.artifactUrl === "string") candidates.push({ artifactUrl: container.artifactUrl, id: container.artifactId, name: container.artifactName, contentType: container.contentType, digest: container.digest });
    if (Array.isArray(container.artifacts)) candidates.push(...container.artifacts.filter((item): item is JobArtifactDescriptor => Boolean(item) && typeof item === "object"));
    if (container.artifact && typeof container.artifact === "object") candidates.push(container.artifact as JobArtifactDescriptor);
    if ((container.id || container.name) && (container.url || container.artifactUrl)) candidates.push(container as JobArtifactDescriptor);
  };
  collect(job);
  collect(result);
  const withUrl = candidates.filter(item => typeof item.artifactUrl === "string" || typeof item.url === "string" || typeof item.id === "string");
  const selected = withUrl.find(item => /application\/json/i.test(String(item.contentType ?? "")) && /(result|\.json|:result)/i.test(`${String(item.name ?? "")} ${String(item.id ?? "")}`))
    ?? withUrl.find(item => /application\/json/i.test(String(item.contentType ?? "")))
    ?? withUrl.find(item => /(result|\.json|:result)/i.test(`${String(item.name ?? "")} ${String(item.id ?? "")}`))
    ?? withUrl[0];
  if (selected) return selected;
  if (typeof job.artifactUrl === "string") return { artifactUrl: job.artifactUrl, id: job.artifactId, digest: job.digest };
  throw new Error("Completed job has no protected artifact descriptor.");
}
async function retrieveJobArtifact(job: Record<string, unknown>, sessionToken: string) {
  const descriptor = selectJobArtifact(job);
  const descriptorId = String(descriptor.id ?? "");
  const rawUrl = String(descriptor.artifactUrl ?? descriptor.url ?? (descriptorId ? `/v1/artifacts/${encodeURIComponent(descriptorId)}` : ""));
  if (!rawUrl.startsWith("/v1/artifacts/")) throw new Error("Job artifact descriptor has an invalid protected artifact path.");
  const stored = await responseJson(await fetch(api(rawUrl), { headers: { authorization: `Bearer ${sessionToken}` } })) as Record<string, unknown>;
  const storedDigest = normalizedDigest(stored.digest);
  const expectedDescriptorDigest = normalizedDigest(descriptor.digest);
  const expectedJobDigest = normalizedDigest(job.outputDigest);
  let artifact: Record<string, unknown>;
  let verifiedDigest = "";
  if (typeof stored.content === "string") {
    verifiedDigest = await sha256Hex(stored.content);
    if (!storedDigest || verifiedDigest !== storedDigest) throw new Error("Protected artifact content does not match the Worker response digest.");
    if (expectedDescriptorDigest && verifiedDigest !== expectedDescriptorDigest) throw new Error("Protected artifact content does not match the selected JSON/result descriptor digest.");
    try {
      const parsed = JSON.parse(stored.content) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("JSON artifact is not an object.");
      artifact = parsed as Record<string, unknown>;
    } catch (error) { throw new Error(`Protected JSON artifact could not be parsed: ${getError(error)}`); }
  } else if (stored.artifact && typeof stored.artifact === "object" && !Array.isArray(stored.artifact)) {
    artifact = stored.artifact as Record<string, unknown>;
    const artifactOutputDigest = normalizedDigest(artifact.outputDigest);
    verifiedDigest = storedDigest || artifactOutputDigest;
    if (!verifiedDigest) throw new Error("Protected artifact response has no digest to verify.");
    if (storedDigest && artifactOutputDigest && storedDigest !== artifactOutputDigest) throw new Error("Protected artifact output digest does not match the Worker response digest.");
    if (expectedDescriptorDigest && expectedDescriptorDigest !== verifiedDigest && expectedDescriptorDigest !== artifactOutputDigest) throw new Error("Protected artifact does not match the selected descriptor digest.");
  } else throw new Error("Protected artifact response contains no JSON result.");
  const artifactOutputDigest = normalizedDigest(artifact.outputDigest);
  if (expectedJobDigest && artifactOutputDigest && expectedJobDigest !== artifactOutputDigest) throw new Error("Protected artifact output digest does not match the completed job.");
  if (artifactOutputDigest) bytes32Digest(artifactOutputDigest, "Protected artifact output digest");
  return { artifact, artifactId: String(stored.artifactId ?? descriptor.id ?? job.artifactId ?? ""), createdAt: String(stored.createdAt ?? job.createdAt ?? new Date().toISOString()), digest: artifactOutputDigest || verifiedDigest };
}
const financialEventAmount = (row: ChainRecord): bigint => {
  const raw = row.eventName === "PurchaseResolved" ? row.args.payment
    : row.eventName === "PurchaseCancelled" ? row.args.releasedExposure : row.args.amount;
  try { return BigInt(raw as bigint | string | number); } catch { return 0n; }
};
const chainRecordKey = (row: ChainRecord) => `${row.transactionHash?.toLowerCase() ?? ""}:${row.logIndex ?? -1}`;
const financialEventNames = new Set(["OrderFunded", "OrderCompleted", "OrderRefunded", "MilestoneAccepted", "PurchaseCommitted", "ObligationAccepted", "DirectSettlement", "PurchaseResolved", "PurchaseCancelled"]);

function saveJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value, (_property, item) =>
      typeof item === "bigint" ? { "$mercery:bigint": item.toString() } : item));
  } catch { /* Private browsing can disable storage. */ }
}
function loadJson<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value, (_property, item) => {
      if (item && typeof item === "object" && Object.keys(item).length === 1
        && typeof item["$mercery:bigint"] === "string" && /^-?\d+$/.test(item["$mercery:bigint"])) {
        return BigInt(item["$mercery:bigint"]);
      }
      return item;
    }) as T : fallback;
  } catch { return fallback; }
}
function getError(error: unknown) {
  if (error instanceof Error) return error.message.replace(/^ContractFunctionExecutionError: /, "");
  return "The wallet action failed. Confirm the chain and account, then retry.";
}
async function responseJson(response: Response) {
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error(String(body.message ?? body.error ?? `Request failed (${response.status})`));
  return body;
}
function orderValues(value: unknown) {
  const fields = value as readonly unknown[];
  return {
    quoteId: String(fields[0]) as Hash, payer: String(fields[1]) as Address, providerBusinessId: Number(fields[2]),
    price: BigInt(fields[3] as bigint), milestoneAmount: BigInt(fields[4] as bigint), milestoneRecipient: String(fields[5]) as Address,
    released: BigInt(fields[6] as bigint), refunded: BigInt(fields[7] as bigint), deadline: BigInt(fields[8] as bigint),
    acceptanceEnd: BigInt(fields[9] as bigint), inputHash: String(fields[10]) as Hash, deliveryHash: String(fields[11]) as Hash,
    deliveredAt: BigInt(fields[12] as bigint), status: Number(fields[13]), milestoneAccepted: Boolean(fields[14])
  };
}
function quoteValues(value: unknown): QuoteTerms {
  const fields = value as readonly unknown[];
  return {
    providerBusinessId: Number(fields[0]), payer: String(fields[1]) as Address, serviceId: String(fields[2]) as Hash,
    inputHash: String(fields[3]) as Hash, price: BigInt(fields[4] as bigint), milestoneAmount: BigInt(fields[5] as bigint),
    deadline: BigInt(fields[6] as bigint), acceptanceWindow: BigInt(fields[7] as bigint), milestoneRecipient: String(fields[8]) as Address,
    salt: String(fields[9]) as Hash, funded: Boolean(fields[10])
  };
}
function signedQuoteValues(value: unknown): SignedQuoteTerms {
  if (!value || typeof value !== "object") throw new Error("Quote API returned no exact terms object.");
  const row = value as Record<string, unknown>;
  const terms: SignedQuoteTerms = {
    providerBusinessId: BigInt(String(row.providerBusinessId)), payer: String(row.payer) as Address,
    serviceId: String(row.serviceId) as Hash, inputHash: String(row.inputHash) as Hash,
    price: BigInt(String(row.price)), milestoneAmount: BigInt(String(row.milestoneAmount)),
    milestoneRecipient: String(row.milestoneRecipient) as Address, tokenAddress: String(row.tokenAddress) as Address,
    deliveryDeadline: BigInt(String(row.deliveryDeadline)), acceptanceWindow: BigInt(String(row.acceptanceWindow)), salt: String(row.salt) as Hash
  };
  bytes32Digest(terms.serviceId, "Quote service ID"); bytes32Digest(terms.inputHash, "Quote input digest"); bytes32Digest(terms.salt, "Quote salt");
  return terms;
}
function enterpriseValues(id: number, value: unknown, reserveFloor: bigint, freeCash: bigint): Enterprise {
  const fields = value as readonly unknown[];
  return {
    id, owner: String(fields[0]) as Address, vault: String(fields[1]) as Address, creditCap: BigInt(fields[3] as bigint),
    openExposure: BigInt(fields[4] as bigint), pendingExposure: BigInt(fields[5] as bigint), operator: String(fields[6]) as Address,
    operatorExpiry: BigInt(fields[7] as bigint), operatorPerPurchaseCap: BigInt(fields[8] as bigint), operatorExposureCap: BigInt(fields[9] as bigint),
    active: Boolean(fields[11]), reserveFloor, freeCash, operatorCumulativeCap: 0n, operatorCumulativeCommitted: 0n, reservedImmediate: 0n
  };
}

export function WorkspaceApp({ initialWorkspace }: { initialWorkspace: Workspace }) {
  const pathname = usePathname();
  const router = useRouter();
  const workspace = workspaceFromPath(pathname) ?? initialWorkspace;
  const [account, setAccount] = useState<Address>();
  const [networkOk, setNetworkOk] = useState(false);
  const [kernelV2Ready, setKernelV2Ready] = useState(false);
  const [kernelV2Checked, setKernelV2Checked] = useState(false);
  const [tokenBalance, setTokenBalance] = useState(0n);
  const [gasBalance, setGasBalance] = useState(0n);
  const [totalEscrow, setTotalEscrow] = useState(0n);
  const [services, setServices] = useState<Service[]>([]);
  const [apiHealth, setApiHealth] = useState<Record<string, unknown>>();
  const [networkInfo, setNetworkInfo] = useState<Record<string, unknown>>();
  const [evidence, setEvidence] = useState<Record<string, unknown>>();
  const [session, setSession] = useState<Session>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reportInput, setReportInput] = useState("");
  const [reportResult, setReportResult] = useState<Record<string, unknown>>();
  const [recentJobId, setRecentJobId] = useState("");
  const [recoverJobId, setRecoverJobId] = useState("");
  const [artifacts, setArtifacts] = useState<StoredArtifact[]>([]);
  const [txs, setTxs] = useState<TxRecord[]>([]);
  const [trackingTx, setTrackingTx] = useState<string>();
  const [enterprises, setEnterprises] = useState<Enterprise[]>([]);
  const [ownedBusinessId, setOwnedBusinessId] = useState(0);
  const [operatorBusinessIds, setOperatorBusinessIds] = useState<number[]>([]);
  const [supplierApproved, setSupplierApproved] = useState(false);
  const [quoteServiceAllowed, setQuoteServiceAllowed] = useState(false);
  const [quoteRecipientAllowed, setQuoteRecipientAllowed] = useState(false);
  const [selectedServiceId, setSelectedServiceId] = useState("");
  const [payerAddress, setPayerAddress] = useState("");
  const [quotePrice, setQuotePrice] = useState("");
  const [quoteId, setQuoteId] = useState("");
  const [quoteInput, setQuoteInput] = useState("");
  const [orderInput, setOrderInput] = useState("");
  const [quoteTerms, setQuoteTerms] = useState<QuoteTerms>();
  const [signedQuote, setSignedQuote] = useState<SignedQuoteTerms>();
  const [quoteSignature, setQuoteSignature] = useState<Hex>();
  const [paidWorkflowStatus, setPaidWorkflowStatus] = useState("");
  const [serviceRouteStatus, setServiceRouteStatus] = useState<"unknown" | "available" | "missing">("unknown");
  const [quoteRouteStatus, setQuoteRouteStatus] = useState<"unknown" | "available" | "missing">("unknown");
  const [quoteMilestone, setQuoteMilestone] = useState("0");
  const [milestoneRecipient, setMilestoneRecipient] = useState("");
  const [quoteDeliveryHours, setQuoteDeliveryHours] = useState("24");
  const [quoteAcceptanceWindow, setQuoteAcceptanceWindow] = useState("86400");
  const [enterpriseName, setEnterpriseName] = useState("");
  const [orderId, setOrderId] = useState("");
  const [orderLookup, setOrderLookup] = useState("");
  const [orderDetails, setOrderDetails] = useState<ReturnType<typeof orderValues>>();
  const [orders, setOrders] = useState<StoredOrder[]>([]);
  const [businessesState, setBusinessesState] = useState({ creditCap: "", reserveFloor: "", deposit: "", withdrawal: "", operator: "", perPurchase: "", exposure: "", cumulative: "", operatorExpiry: "", supplierId: "", supplierServiceId: "operating-report" });
  const [chainRecords, setChainRecords] = useState<ChainRecord[]>([]);
  const [financialHead, setFinancialHead] = useState<FinancialHead>();
  const [financialRecords, setFinancialRecords] = useState<FinancialRecord[]>([]);
  const [financialReportData, setFinancialReportData] = useState<FinancialReport>();
  const [financialChainValid, setFinancialChainValid] = useState<boolean | null>(null);
  const [financialEventSelection, setFinancialEventSelection] = useState("");
  const [financialPolicyVersion, setFinancialPolicyVersion] = useState("1");
  const [financialReasonCode, setFinancialReasonCode] = useState("commercial_activity");
  const [financialMemo, setFinancialMemo] = useState("");
  const [financialDebitAccount, setFinancialDebitAccount] = useState("Commercial activity");
  const [financialCreditAccount, setFinancialCreditAccount] = useState("tUSD8 clearing");
  const [financialCategory, setFinancialCategory] = useState("operating_expense");
  const [obligations, setObligations] = useState<Purchase[]>([]);
  const [selectedObligations, setSelectedObligations] = useState<Hash[]>([]);
  const [batchExpiry, setBatchExpiry] = useState(String(Math.floor(Date.now() / 1000) + 3600));
  const [batchSalt, setBatchSalt] = useState<Hash>(randomBytes32);
  const [batchHash, setBatchHash] = useState<Hash>();
  const [batchCalculationKey, setBatchCalculationKey] = useState("");
  const [batchApprovalFacts, setBatchApprovalFacts] = useState<Record<number, BatchApprovalFact>>({});
  const [withdrawTo, setWithdrawTo] = useState("");
  const [purchaseAmount, setPurchaseAmount] = useState("");
  const [purchaseRevenue, setPurchaseRevenue] = useState("0.000000");
  const [purchaseInput, setPurchaseInput] = useState("");
  const [purchaseImmediate, setPurchaseImmediate] = useState(false);
  const [controllerDecision, setControllerDecision] = useState<ControllerDecision>();
  const [pendingControllerApproval, setPendingControllerApproval] = useState<PendingControllerApproval>();
  const [controllerHardBlock, setControllerHardBlock] = useState("");
  const [lastControllerDecisionHash, setLastControllerDecisionHash] = useState<Hash>();
  const [ownerApprovalRequests, setOwnerApprovalRequests] = useState<OwnerApprovalRecord[]>([]);
  const [resolutionPayment, setResolutionPayment] = useState("");

  const selectedService = services.find(service => service.id === selectedServiceId) ?? services[0];
  const activeEnterprise = enterprises.find(item => item.id === ownedBusinessId);
  const quoteEnterprise = enterprises.find(item => item.id === ownedBusinessId) ?? enterprises.find(item => operatorBusinessIds.includes(item.id));
  const purchasingEnterprise = enterprises.find(item => item.id === ownedBusinessId || operatorBusinessIds.includes(item.id));
  const canActFor = (businessId: number) => ownedBusinessId === businessId || operatorBusinessIds.includes(businessId);
  const currentPurchaseApprovalKey = (() => {
    if (!purchasingEnterprise || !selectedService || !purchaseInput.trim()) return "";
    try {
      const amount = parseUnits(purchaseAmount || selectedService.price, 6);
      const revenue = parseUnits(purchaseRevenue || "0", 6);
      return [purchasingEnterprise.id, selectedService.businessId, selectedService.id, keccak256(stringToHex(purchaseInput)).toLowerCase(), amount.toString(), revenue.toString(), purchaseImmediate].join(":");
    } catch { return ""; }
  })();
  const pendingControllerMatchesForm = Boolean(pendingControllerApproval && currentPurchaseApprovalKey && pendingControllerApproval.baseKey === currentPurchaseApprovalKey);
  const approvalBusinessId = purchasingEnterprise?.id ?? 0;
  const sortedSelectedObligations = [...selectedObligations].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
  const currentBatchCalculationKey = `${sortedSelectedObligations.join(":")}|${batchExpiry}|${batchSalt.toLowerCase()}`;
  const currentPaidOrder = orders.find(item => item.orderId.toLowerCase() === orderId.toLowerCase());
  const currentOrderArtifact = artifacts.find(item => item.orderId?.toLowerCase() === orderId.toLowerCase() && item.fundingTxHash && item.outputDigest);
  const currentOrderArtifactReady = Boolean(currentPaidOrder?.canonicalFunding && currentOrderArtifact?.fundingTxHash?.toLowerCase() === currentPaidOrder?.txHash?.toLowerCase());
  const currentBatchParticipants = [...new Set(obligations.filter(row => sortedSelectedObligations.some(id => id.toLowerCase() === row.id.toLowerCase())).flatMap(row => [row.debtor, row.creditor]))].sort((a, b) => a - b);
  const batchTermsCurrent = Boolean(batchHash && batchCalculationKey === currentBatchCalculationKey);
  const batchApprovalsReady = batchTermsCurrent && currentBatchParticipants.length > 0 && currentBatchParticipants.every(id => batchApprovalFacts[id]?.approved && !batchApprovalFacts[id]?.stale);
  const artifactForPurchase = (purchase: Purchase) => artifacts.find(item => item.purchaseId?.toLowerCase() === purchase.id.toLowerCase()
    && item.purchaseInputHash?.toLowerCase() === purchase.inputHash.toLowerCase()
    && item.outputDigest.toLowerCase() === purchase.deliveryHash.toLowerCase()
    && item.serviceId && keccak256(stringToHex(item.serviceId)).toLowerCase() === purchase.serviceId.toLowerCase());
  const requireSession = () => {
    if (!account || !session?.sessionToken || session.walletAddress.toLowerCase() !== account.toLowerCase() || Date.parse(session.expiresAt) <= Date.now()) {
      throw new Error("Sign in with the connected wallet to use authenticated service jobs and artifact recovery.");
    }
    return session;
  };

  useEffect(() => {
    const stored = sessionStorage.getItem("mercery:session");
    if (stored) {
      try {
        const restored = JSON.parse(stored) as Session;
        if (Date.parse(restored.expiresAt) > Date.now()) setSession(restored);
        else sessionStorage.removeItem("mercery:session");
      } catch { sessionStorage.removeItem("mercery:session"); }
    }
  }, []);

  useEffect(() => {
    if (!session?.sessionToken || !approvalBusinessId) { setOwnerApprovalRequests([]); return; }
    let active = true;
    fetch(api(`/v1/approvals?businessId=${approvalBusinessId}`), { headers: { authorization: `Bearer ${session.sessionToken}` } })
      .then(responseJson)
      .then(body => { if (active) setOwnerApprovalRequests(Array.isArray(body.requests) ? body.requests as OwnerApprovalRecord[] : []); })
      .catch(() => { if (active) setOwnerApprovalRequests([]); });
    return () => { active = false; };
  }, [session?.sessionToken, approvalBusinessId]);

  useEffect(() => {
    if (!apiUrl) { setNotice("The coordination API URL is not configured in this build."); return; }
    Promise.allSettled([
      fetch(api("/v1/services")).then(responseJson),
      fetch(api("/v1/health")).then(responseJson),
      fetch(api("/v1/network")).then(responseJson),
      fetch(api("/v1/evidence")).then(responseJson)
    ]).then(([serviceResult, healthResult, networkResult, evidenceResult]) => {
      if (serviceResult.status === "fulfilled") {
        const list = serviceResult.value.services as Service[] ?? [];
        setServices(list);
        if (list[0]) { setSelectedServiceId(list[0].id); setQuotePrice(formatUnits(BigInt(list[0].priceUnits), 6)); }
      }
      if (healthResult.status === "fulfilled") setApiHealth(healthResult.value);
      if (networkResult.status === "fulfilled") setNetworkInfo(networkResult.value);
      if (evidenceResult.status === "fulfilled") setEvidence(evidenceResult.value);
    });
  }, []);

  const refreshEnterprise = useCallback(async (address: Address) => {
    try {
      const v2Probe = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "reservedImmediate", args: [1n] }).catch(() => null);
      const v2Ready = v2Probe !== null;
      setKernelV2Checked(true);
      setKernelV2Ready(v2Ready);
      const [ownerBusiness, nextBusinessId] = await Promise.all([
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "businessOfOwner", args: [address] }),
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "nextBusinessId" })
      ]);
      const ownerId = Number(ownerBusiness);
      const businessCount = Math.max(0, Number(nextBusinessId) - 1);
      const businessIds = [...new Set([...Array.from({ length: Math.min(businessCount, 100) }, (_, index) => index + 1), ...(ownerId ? [ownerId] : [])])];
      const rows = await Promise.all(businessIds.map(async id => {
          const [business, vaultAddress] = await Promise.all([
            publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "businesses", args: [BigInt(id)] }),
            publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "vaultOf", args: [BigInt(id)] })
          ]);
          const [floor, freeCash] = await Promise.all([
            publicClient.readContract({ address: vaultAddress, abi: vaultAbi, functionName: "reserveFloor" }),
            publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "freeCash", args: [BigInt(id)] })
          ]);
          const [reserved, cumulative, cumulativeSpent] = v2Ready ? await Promise.all([
            publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "reservedImmediate", args: [BigInt(id)] }),
            publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "operatorCumulativeCap", args: [BigInt(id)] }),
            publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "operatorCumulativeCommitted", args: [BigInt(id)] })
          ]) : [0n, 0n, 0n];
          return { ...enterpriseValues(id, business, floor, freeCash), reservedImmediate: reserved, operatorCumulativeCap: cumulative, operatorCumulativeCommitted: cumulativeSpent };
      }));
      setOwnedBusinessId(ownerId);
      setEnterprises(rows);
      const timestamp = BigInt(Math.floor(Date.now() / 1000));
      setOperatorBusinessIds(rows.filter(row => row.active && row.operator.toLowerCase() === address.toLowerCase() && row.operatorExpiry > timestamp).map(row => row.id));
      const mine = rows.find(row => row.id === ownerId);
      if (mine) {
        setBusinessesState(previous => ({ ...previous, creditCap: formatUnits(mine.creditCap, 6), reserveFloor: formatUnits(mine.reserveFloor, 6), cumulative: formatUnits(mine.operatorCumulativeCap, 6), supplierId: String(mine.id === 1 ? 2 : 1) }));
        setWithdrawTo(address);
        setMilestoneRecipient(mine.vault);
      }
    } catch (error) { setNotice(`Could not load business vault state: ${getError(error)}`); }
  }, []);

  const refreshWallet = useCallback(async (address = account) => {
    if (!address) return;
    try {
      const [token, gas, observedChainId, rpcChainId, escrow] = await Promise.all([
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [address] }),
        publicClient.getBalance({ address }),
        window.ethereum ? window.ethereum.request({ method: "eth_chainId" }).then(value => Number.parseInt(String(value), 16)) : publicClient.getChainId(),
        publicClient.getChainId(),
        publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "totalEscrow" })
      ]);
      setTokenBalance(token); setGasBalance(gas); setTotalEscrow(escrow); setNetworkOk(observedChainId === chain.id && rpcChainId === chain.id);
      await refreshEnterprise(address);
    } catch { setNotice("Aevum reads are temporarily unavailable. No financial action is reported as complete."); }
  }, [account, refreshEnterprise]);

  // App Router transitions replace the workspace client tree. Rehydrate the
  // connected wallet from the provider so a route change never silently
  // drops authority or turns a resumable order into an anonymous session.
  useEffect(() => {
    let active = true;
    const restoreWallet = async () => {
      if (!window.ethereum) return;
      // Only restore an authority that this app explicitly connected in this
      // browser tab. Initial page load must still require a user gesture.
      const savedWallet = sessionStorage.getItem("mercery:wallet");
      if (!savedWallet) return;
      try {
        const addressesFromWallet = await window.ethereum.request({ method: "eth_accounts" }) as string[];
        const address = addressesFromWallet[0] as Address | undefined;
        if (!active || !address || address.toLowerCase() !== savedWallet.toLowerCase()) return;
        const chainId = Number.parseInt(String(await window.ethereum.request({ method: "eth_chainId" })), 16);
        setAccount(address);
        setNetworkOk(chainId === chain.id);
        sessionStorage.setItem("mercery:wallet", address);
        await refreshWallet(address);
      } catch {
        // A locked wallet is intentionally treated as disconnected. The
        // explicit Connect wallet action remains the recovery path.
      }
    };
    void restoreWallet();
    return () => { active = false; };
  }, [refreshWallet]);

  useEffect(() => {
    if (!account) return;
    setTxs(loadJson<TxRecord[]>(txStorageKey(account), []));
      const savedOrders = loadJson<StoredOrder[]>(orderStorageKey(account), []);
    setOrders(savedOrders);
    const quotes = loadJson<Hash[]>(quoteStorageKey(account), []);
    const resumableQuote = savedOrders.find(item => item.signedQuote && item.quoteSignature);
    setQuoteId(resumableQuote?.quoteId ?? quotes[0] ?? "");
    if (resumableQuote?.signedQuote && resumableQuote.quoteSignature) {
      setSignedQuote(resumableQuote.signedQuote); setQuoteSignature(resumableQuote.quoteSignature); setOrderId(resumableQuote.orderId); setOrderLookup(resumableQuote.orderId);
      if (resumableQuote.serviceId) setSelectedServiceId(resumableQuote.serviceId);
      const payload = sessionStorage.getItem(workflowStorageKey(account, resumableQuote.orderId));
      if (payload) {
        try { setOrderInput((JSON.parse(payload) as PaidInput).input); } catch { setOrderInput(""); }
      }
    } else { setSignedQuote(undefined); setQuoteSignature(undefined); }
    setArtifacts(loadJson<StoredArtifact[]>(artifactStorageKey(account), []));
    void refreshWallet(account);
    const timer = window.setInterval(() => { void refreshWallet(account); }, 20000);
    const onAccountsChanged = (...args: unknown[]) => {
      const next = (args[0] as string[] | undefined)?.[0] as Address | undefined;
      setAccount(next);
      if (next) sessionStorage.setItem("mercery:wallet", next); else sessionStorage.removeItem("mercery:wallet");
      setSession(undefined);
      setReportResult(undefined); setRecentJobId(""); setRecoverJobId(""); setReportInput("");
      setPayerAddress(""); setOrderDetails(undefined); setOrderId(""); setOrderLookup("");
      sessionStorage.removeItem("mercery:session");
      if (next) void refreshWallet(next);
    };
    const onChainChanged = (...args: unknown[]) => {
      const nextChainId = Number.parseInt(String(args[0] ?? "0x0"), 16);
      setNetworkOk(nextChainId === chain.id);
      setNotice(nextChainId === chain.id ? "Wallet network is Aevum 44005." : `Wallet changed to chain ${nextChainId}. Switch back to Aevum 44005 before signing.`);
      if (account) void refreshWallet(account);
    };
    window.ethereum?.on?.("accountsChanged", onAccountsChanged);
    window.ethereum?.on?.("chainChanged", onChainChanged);
    return () => { clearInterval(timer); window.ethereum?.removeListener?.("accountsChanged", onAccountsChanged); window.ethereum?.removeListener?.("chainChanged", onChainChanged); };
  }, [account, refreshWallet]);

  useEffect(() => {
    if (!activeEnterprise || !businessesState.supplierId || !businessesState.supplierServiceId) { setSupplierApproved(false); return; }
    const creditorId = BigInt(businessesState.supplierId);
    if (creditorId === BigInt(activeEnterprise.id)) { setSupplierApproved(false); return; }
    publicClient.readContract({
      address: kernelAddress, abi: workspaceKernelAbi, functionName: "approvedSuppliers",
      args: [BigInt(activeEnterprise.id), creditorId, keccak256(stringToHex(businessesState.supplierServiceId))]
    }).then(setSupplierApproved).catch(() => setSupplierApproved(false));
  }, [activeEnterprise?.id, businessesState.supplierId, businessesState.supplierServiceId]);

  useEffect(() => {
    if (!quoteEnterprise || !selectedServiceId) { setQuoteServiceAllowed(false); setQuoteRecipientAllowed(false); return; }
    const serviceHash = keccak256(stringToHex(selectedServiceId));
    const recipient = isAddress(milestoneRecipient) ? milestoneRecipient as Address : undefined;
    Promise.all([
      publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quoteServicePermission", args: [BigInt(quoteEnterprise.id), serviceHash] }),
      recipient ? publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quoteRecipientPermission", args: [BigInt(quoteEnterprise.id), recipient] }) : Promise.resolve(false)
    ]).then(([serviceAllowed, recipientAllowed]) => {
      setQuoteServiceAllowed(serviceAllowed);
      setQuoteRecipientAllowed(recipientAllowed);
    }).catch(() => { setQuoteServiceAllowed(false); setQuoteRecipientAllowed(false); });
  }, [quoteEnterprise?.id, selectedServiceId, milestoneRecipient]);

  const addTx = (next: TxRecord) => {
    setTxs(previous => {
      const updated = [next, ...previous.filter(row => row.hash !== next.hash)].slice(0, 60);
      if (account) saveJson(txStorageKey(account), updated);
      return updated;
    });
  };

  const saveOrderRecord = (updated: StoredOrder) => {
    setOrders(previous => {
      const next = [updated, ...previous.filter(item => item.orderId.toLowerCase() !== updated.orderId.toLowerCase())].slice(0, 60);
      saveJson(orderStorageKey(updated.payer), next);
      return next;
    });
  };

  const reconcileTx = async (hash: Hash, alreadyTracked: boolean) => {
    if (!session?.sessionToken || !account || session.walletAddress.toLowerCase() !== account.toLowerCase()) { setNotice("Sign in with this wallet before using durable transaction reconciliation."); return; }
    setTrackingTx(hash); setNotice("");
    try {
      const headers: Record<string, string> = { authorization: `Bearer ${session.sessionToken}` };
      let response: Response;
      if (alreadyTracked) response = await fetch(api(`/v1/chain/transactions/${hash}`), { headers });
      else response = await fetch(api("/v1/chain/transactions"), {
        method: "POST", headers: { ...headers, "content-type": "application/json", "idempotency-key": `tx-${hash.slice(2)}` }, body: JSON.stringify({ txHash: hash })
      });
      const result = await responseJson(response);
      const state = String(result.state ?? "unknown");
      const trackedReceipt = {
        canonical: Boolean(result.canonical), receiptStatus: typeof result.receiptStatus === "string" ? result.receiptStatus : null,
        blockNumber: typeof result.blockNumber === "number" ? result.blockNumber : null,
        confirmations: Number(result.confirmations ?? 0), sender: String(result.sender ?? "")
      };
      setTxs(previous => {
        const next = previous.map(item => item.hash === hash ? { ...item, trackedState: state, trackedReceipt } : item);
        if (account) saveJson(txStorageKey(account), next); return next;
      });
      setNotice(`Worker receipt reconciliation for ${hash}: ${state}; ${String(result.confirmations ?? 0)} confirmation(s), canonical=${String(result.canonical ?? false)}.`);
    } catch (error) { setNotice(`Transaction reconciliation failed: ${getError(error)}`); }
    finally { setTrackingTx(undefined); }
  };

  const confirm = async (kind: string, hash: Hash, note?: string) => {
    addTx({ kind, hash, submittedAt: new Date().toISOString(), state: "submitted", note });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction reverted: ${explorerTx(hash)}`);
    addTx({ kind, hash, submittedAt: new Date().toISOString(), state: "confirmed", note });
    await refreshWallet();
    return receipt;
  };

  const execute = async (kind: string, run: () => Promise<Hash>, note?: string) => {
    setBusy(true); setNotice("");
    try {
      if (!account) throw new Error("Connect a wallet first.");
      if (!networkOk) throw new Error("Switch the connected wallet to QDay Aevum Testnet (44005) first.");
      const hash = await run();
      await confirm(kind, hash, note);
      setNotice(`${kind} confirmed on Aevum. Transaction: ${hash}`);
      return hash;
    } catch (error) { setNotice(getError(error)); return undefined; }
    finally { setBusy(false); }
  };

  const switchToAevum = async () => {
    if (!window.ethereum) throw new Error("Install or unlock an EVM wallet to select Aevum.");
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xabe5" }] });
    } catch (error) {
      const code = (error as { code?: number }).code;
      if (code !== 4902) throw new Error("The wallet did not switch to QDay Aevum Testnet (44005).");
      await window.ethereum.request({ method: "wallet_addEthereumChain", params: [{
        chainId: "0xabe5", chainName: chain.name,
        nativeCurrency: chain.nativeCurrency, rpcUrls: [chain.rpcUrls.default.http[0]],
        blockExplorerUrls: [chain.blockExplorers.default.url]
      }] });
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xabe5" }] });
    }
    const chainId = Number.parseInt(String(await window.ethereum.request({ method: "eth_chainId" })), 16);
    if (chainId !== chain.id) throw new Error(`Wallet still reports chain ${chainId}; expected QDay Aevum 44005.`);
    setNetworkOk(true);
    if (account) await refreshWallet(account);
    return chainId;
  };

  const connect = async () => {
    setBusy(true); setNotice("");
    try {
      if (!window.ethereum) throw new Error("Install or unlock an EVM wallet to connect.");
      const addressesFromWallet = await window.ethereum.request({ method: "eth_requestAccounts" }) as string[];
      const address = addressesFromWallet[0] as Address | undefined;
      if (!address) throw new Error("The wallet returned no account.");
      let chainId = Number.parseInt(String(await window.ethereum.request({ method: "eth_chainId" })), 16);
      if (chainId !== chain.id) chainId = await switchToAevum();
      setAccount(address); setNetworkOk(chainId === chain.id);
      sessionStorage.setItem("mercery:wallet", address);
      if (session && session.walletAddress.toLowerCase() !== address.toLowerCase()) { sessionStorage.removeItem("mercery:session"); setSession(undefined); }
      await refreshWallet(address);
      if (chainId === chain.id) setNotice("Wallet connected to Aevum. Sign in separately to create a coordination session.");
    } catch (error) { setNotice(getError(error)); }
    finally { setBusy(false); }
  };

  const signIn = async () => {
    setBusy(true); setNotice("");
    try {
      if (!apiUrl) throw new Error("The authenticated coordination API URL is not configured.");
      if (!account || !networkOk) throw new Error("Connect a wallet on Aevum before signing in.");
      const challenge = await responseJson(await fetch(api("/v1/auth/challenge"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: account }) }));
      const signature = await walletClient().signMessage({ account, message: String(challenge.message) });
      const result = await responseJson(await fetch(api("/v1/auth/verify"), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ challengeId: challenge.challengeId, address: account, signature })
      })) as unknown as Session;
      if (result.walletAddress?.toLowerCase() !== account.toLowerCase() || !result.sessionToken || Date.parse(result.expiresAt) <= Date.now()) throw new Error("The API returned a session that does not match this wallet or is already expired.");
      setSession(result);
      sessionStorage.setItem("mercery:session", JSON.stringify(result));
      setNotice(`Wallet signature accepted; coordination session expires ${new Date(result.expiresAt).toLocaleString()}.`);
    } catch (error) { setNotice(`Wallet sign-in failed: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const signOut = async () => {
    if (!session) return;
    setBusy(true);
    try {
      const response = await fetch(api("/v1/auth/revoke"), {
        method: "POST",
        headers: { authorization: `Bearer ${session.sessionToken}` },
      });
      if (response.status !== 401) await responseJson(response);
      sessionStorage.removeItem("mercery:session");
      setSession(undefined);
      setNotice("Coordination session ended.");
    } catch (error) {
      setNotice(`Could not end the session. Retry sign-out. ${getError(error)}`);
    } finally { setBusy(false); }
  };

  const runReport = async (newRun = false) => {
    setBusy(true); setNotice(""); setReportResult(undefined);
    try {
      if (!reportInput.trim()) throw new Error("Paste CSV or JSON input before running the analytics service.");
      if (!session?.sessionToken || !account) throw new Error("Sign in with your wallet before submitting a durable report job.");
      const inputType = reportInput.trimStart().startsWith("{") || reportInput.trimStart().startsWith("[") ? "json" : "csv";
      const idemStorageKey = `mercery:report-idem:${account.toLowerCase()}:${keccak256(stringToHex(`${inputType}:${reportInput}`))}`;
      let idempotencyKey = localStorage.getItem(idemStorageKey);
      if (newRun || !idempotencyKey) { idempotencyKey = `report-${crypto.randomUUID()}`; localStorage.setItem(idemStorageKey, idempotencyKey); }
      const headers = { "content-type": "application/json", authorization: `Bearer ${session.sessionToken}`, "idempotency-key": idempotencyKey };
      let result = await responseJson(await fetch(api("/v1/jobs/report"), {
        method: "POST", headers,
        body: JSON.stringify({ input: reportInput, inputType })
      }));
      const jobId = String(result.jobId ?? "");
      if (!jobId) throw new Error("The Worker did not return a durable job ID.");
      setRecoverJobId(jobId); setRecentJobId(jobId);
      for (let attempt = 0; result.state !== "completed" && attempt < 8; attempt++) {
        await new Promise(resolve => window.setTimeout(resolve, 1200));
        result = await responseJson(await fetch(api(`/v1/jobs/${encodeURIComponent(jobId)}`), { headers: { authorization: `Bearer ${session.sessionToken}` } }));
      }
      if (result.state !== "completed") throw new Error(`Job ${jobId} remains ${String(result.state)}. Use Records → Recover job to resume it without submitting a second job.`);
      const recovered = await retrieveJobArtifact(result, session.sessionToken);
      const artifact = recovered.artifact;
      const record = { jobId, artifactId: recovered.artifactId || String(result.artifactId ?? ""), createdAt: recovered.createdAt, outputDigest: recovered.digest, artifact };
      setReportResult(artifact);
      setArtifacts(previous => {
        const next = [record, ...previous.filter(item => item.jobId !== record.jobId)].slice(0, 30);
        saveJson(artifactStorageKey(account), next); return next;
      });
      setNotice(`Authenticated report job ${record.jobId} completed. Its protected artifact was retrieved from the Worker; the idempotency key is retained for safe retry of the same input.`);
    } catch (error) { setNotice(`Analytics runtime failed: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const recoverJob = async (jobId = recoverJobId) => {
    if (!session?.sessionToken || !account) { setNotice("Sign in with the wallet that created the job to recover it."); return; }
    if (!jobId.trim()) { setNotice("Enter the durable Worker job ID."); return; }
    setBusy(true); setNotice("");
    try {
      let job = await responseJson(await fetch(api(`/v1/jobs/${encodeURIComponent(jobId.trim())}`), { headers: { authorization: `Bearer ${session.sessionToken}` } }));
      for (let attempt = 0; job.state !== "completed" && attempt < 8; attempt++) {
        await new Promise(resolve => window.setTimeout(resolve, 1200));
        job = await responseJson(await fetch(api(`/v1/jobs/${encodeURIComponent(jobId.trim())}`), { headers: { authorization: `Bearer ${session.sessionToken}` } }));
      }
      if (job.state !== "completed") throw new Error(`Job remains ${String(job.state)}. Retry recovery after the reported lease window.`);
      const recovered = await retrieveJobArtifact(job, session.sessionToken);
      const artifact = recovered.artifact;
      const item: StoredArtifact = { jobId: String(job.jobId), artifactId: recovered.artifactId, createdAt: recovered.createdAt, outputDigest: recovered.digest, artifact };
      setReportResult(artifact); setRecoverJobId(item.jobId); setRecentJobId(item.jobId);
      setArtifacts(previous => { const next = [item, ...previous.filter(record => record.jobId !== item.jobId)].slice(0, 30); saveJson(artifactStorageKey(account), next); return next; });
      setNotice(`Recovered job ${item.jobId} and fetched its authenticated artifact from D1.`);
    } catch (error) { setNotice(`Job recovery failed: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const registerBusinessForSelf = async () => {
    if (!account || !networkOk || !kernelV2Ready) { setNotice("Connect to the active CommerceKernel on Aevum before registering."); return; }
    if (!enterpriseName.trim()) { setNotice("Enter an enterprise name. Only its hash is written on-chain."); return; }
    const hash = await execute("Register enterprise for this wallet", () => walletClient().writeContract({
      address: kernelAddress, abi: workspaceKernelAbi, functionName: "registerBusinessForSelf",
      args: [keccak256(stringToHex(enterpriseName.trim()))], account
    }));
    if (hash) { setEnterpriseName(""); setNotice(`Enterprise registration confirmed in ${hash}. Its owner and vault are being reloaded from Aevum.`); }
  };

  const setQuotePermission = async (kind: "service" | "recipient", allowed: boolean) => {
    if (!activeEnterprise || !account || activeEnterprise.owner.toLowerCase() !== account.toLowerCase()) { setNotice("Only the enterprise owner can change quote permissions."); return; }
    try {
      let hash: Hash | undefined;
      if (kind === "service") {
        if (!selectedService) throw new Error("Choose a catalog service first.");
        const serviceId = keccak256(stringToHex(selectedService.id));
        hash = await execute(`${allowed ? "Allow" : "Revoke"} quote service`, () => walletClient().writeContract({
          address: kernelAddress, abi: workspaceKernelAbi, functionName: "setQuoteServicePermission",
          args: [BigInt(activeEnterprise.id), serviceId, allowed], account
        }));
        if (hash) setQuoteServiceAllowed(allowed);
      } else {
        if (!isAddress(milestoneRecipient)) throw new Error("Enter a valid milestone recipient address first.");
        hash = await execute(`${allowed ? "Allow" : "Revoke"} milestone recipient`, () => walletClient().writeContract({
          address: kernelAddress, abi: workspaceKernelAbi, functionName: "setQuoteRecipientPermission",
          args: [BigInt(activeEnterprise.id), milestoneRecipient as Address, allowed], account
        }));
        if (hash) setQuoteRecipientAllowed(allowed);
      }
    } catch (error) { setNotice(`Quote permission update failed: ${getError(error)}`); }
  };

  const checkPaidServiceRoute = async () => {
    try {
      const authenticated = requireSession();
      const response = await fetch(api("/v1/health"), { headers: { authorization: `Bearer ${authenticated.sessionToken}` } });
      const body = await responseJson(response);
      const capabilities = Array.isArray(body.capabilities) ? body.capabilities.map(String) : [];
      const available = capabilities.includes("paid_service_jobs");
      setServiceRouteStatus(available ? "available" : "missing");
      if (!available) throw new Error("The Worker health response does not advertise paid_service_jobs. Checkout remains blocked before tUSD8 approval until the canonical paid-job route is deployed and advertised.");
      setNotice("Worker health advertises paid service jobs. Paid requests will be sent only after canonical funding reconciliation.");
    } catch (error) { setNotice(`Paid service route check: ${getError(error)}`); }
  };

  const checkQuoteRoute = async () => {
    try {
      const authenticated = requireSession();
      const response = await fetch(api("/v1/health"), { headers: { authorization: `Bearer ${authenticated.sessionToken}` } });
      const body = await responseJson(response);
      const capabilities = Array.isArray(body.capabilities) ? body.capabilities.map(String) : [];
      const available = capabilities.includes("signed_quotes");
      setQuoteRouteStatus(available ? "available" : "missing");
      if (!available) throw new Error("The Worker health response does not advertise signed_quotes. Customer checkout cannot obtain exact signed terms until POST /v1/quotes is deployed.");
      setNotice("Worker health advertises signed EIP-712 quotes. The quote request will submit your exact service and input.");
    } catch (error) { setNotice(`Signed quote route check: ${getError(error)}`); }
  };

  const createQuote = async () => {
    if (!kernelV2Ready) { setNotice("The corrected kernel is not detected at the configured address. Quote creation is disabled until deployment configuration points to its active address."); return; }
    if (!account || !networkOk || !quoteEnterprise) { setNotice("Connect an enterprise owner or currently authorized operator wallet on Aevum."); return; }
    if (!quoteEnterprise.active) { setNotice("This provider enterprise is inactive and cannot issue a quote."); return; }
    if (!selectedService || !isAddress(payerAddress)) { setNotice("Choose a catalog service and enter a valid customer wallet address."); return; }
    if (!quoteInput.trim()) { setNotice("Enter the exact CSV or JSON input the buyer will submit. Its digest is part of the quote."); return; }
    let price: bigint; let milestone: bigint; let acceptanceWindow: bigint; let deliveryHours: bigint;
    try {
      inputTypeOf(quoteInput);
      price = parseUnits(quotePrice, 6); milestone = parseUnits(quoteMilestone || "0", 6);
      acceptanceWindow = BigInt(quoteAcceptanceWindow); deliveryHours = BigInt(quoteDeliveryHours);
    } catch (error) { setNotice(`Quote terms are invalid: ${getError(error)}`); return; }
    if (price <= 0n || milestone > price || acceptanceWindow <= 0n || deliveryHours <= 0n) { setNotice("Price must be positive; milestone cannot exceed price; delivery and review windows must be positive."); return; }
    if (milestone > 0n && !isAddress(milestoneRecipient)) { setNotice("A valid immutable milestone recipient is required when the milestone is nonzero."); return; }
    if (quoteEnterprise.id !== ownedBusinessId) {
      if (!quoteServiceAllowed) { setNotice("The enterprise owner must allow this service before its operator can quote it."); return; }
      if (price > quoteEnterprise.operatorPerPurchaseCap) { setNotice(`Operator quote exceeds the on-chain per-purchase cap of ${formatTusd8(quoteEnterprise.operatorPerPurchaseCap)}.`); return; }
      if (milestone > 0n && !quoteRecipientAllowed) { setNotice("The enterprise owner must allow this exact milestone recipient before the operator can quote it."); return; }
    }
    const serviceHash = keccak256(stringToHex(selectedService.id));
    const inputHash = keccak256(stringToHex(quoteInput));
    const deliveryDeadline = BigInt(Math.floor(Date.now() / 1000)) + deliveryHours * 3600n;
    setBusy(true); setNotice("");
    try {
      const salt = randomBytes32();
      const hash = await walletClient().writeContract({
        address: kernelAddress, abi: workspaceKernelAbi, functionName: "createQuoteV2",
        args: [BigInt(quoteEnterprise.id), payerAddress as Address, serviceHash, inputHash, price, milestone, (milestone > 0n ? milestoneRecipient : "0x0000000000000000000000000000000000000000") as Address, deliveryDeadline, acceptanceWindow, salt], account
      });
      const receipt = await confirm("Create payer-specific quote", hash, `${formatTusd8(price)} for ${selectedService.name}`);
      const parsed = parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "QuoteCreated", strict: false });
      const created = (parsed[0]?.args as { quoteId?: Hash; providerBusinessId?: bigint; price?: bigint } | undefined)?.quoteId;
      if (!created) throw new Error(`Confirmed quote transaction has no QuoteCreated event. Inspect ${explorerTx(hash)}`);
      const terms = quoteValues(await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quotes", args: [created] }));
      if (terms.payer.toLowerCase() !== payerAddress.toLowerCase() || terms.serviceId.toLowerCase() !== serviceHash.toLowerCase() || terms.inputHash.toLowerCase() !== inputHash.toLowerCase() || terms.price !== price || terms.milestoneAmount !== milestone || terms.milestoneRecipient.toLowerCase() !== (milestone > 0n ? milestoneRecipient.toLowerCase() : "0x0000000000000000000000000000000000000000") || terms.deadline !== deliveryDeadline || terms.acceptanceWindow !== acceptanceWindow || terms.salt !== salt) throw new Error(`Quote transaction ${hash} confirmed, but its on-chain terms do not match the request.`);
      setQuoteId(created); setQuoteTerms(terms); setSignedQuote(undefined); setQuoteSignature(undefined); setOrderId("");
      saveJson(quoteStorageKey(account), [created, ...loadJson<Hash[]>(quoteStorageKey(account), []).filter(id => id !== created)].slice(0, 30));
      setNotice(`Exact quote ${created} is live for ${short(payerAddress)}: ${formatTusd8(price)}, ${selectedService.name}, delivery by ${new Date(Number(deliveryDeadline) * 1000).toLocaleString()}, and fixed milestone recipient ${terms.milestoneRecipient}.`);
    } catch (error) { setNotice(getError(error)); }
    finally { setBusy(false); }
  };

  const requestSignedQuote = async () => {
    if (!account || !networkOk || !kernelV2Ready) { setNotice("Connect the payer wallet to the configured CommerceKernel on Aevum first."); return; }
    if (!selectedService) { setNotice("Choose a listed service before requesting a quote."); return; }
    setBusy(true); setNotice("");
    try {
      const authenticated = requireSession();
      const inputType = inputTypeOf(orderInput);
      if (!orderInput.trim()) throw new Error("Enter the exact CSV or JSON input for this paid job.");
      const attemptStorageKey = `mercery:quote-attempt:${account.toLowerCase()}:${selectedService.id}:${keccak256(stringToHex(`${inputType}:${orderInput}`)).slice(2)}`;
      let requestKey = localStorage.getItem(attemptStorageKey);
      if (!requestKey) { requestKey = `quote-${crypto.randomUUID()}`; localStorage.setItem(attemptStorageKey, requestKey); }
      let response: Response | undefined;
      for (let attempt = 0; attempt < 7; attempt++) {
        response = await fetch(api("/v1/quotes"), {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${authenticated.sessionToken}`, "idempotency-key": requestKey },
          body: JSON.stringify({ serviceId: selectedService.id, input: orderInput, inputType })
        });
        if (response.status !== 202) break;
        if (attempt < 6) await new Promise(resolve => window.setTimeout(resolve, 1200));
      }
      if (!response) throw new Error("Quote API returned no response.");
      if (response.status === 202) throw new Error("Quote request is still processing. Retry this same input to resume the same idempotent request.");
      let result: Record<string, unknown>;
      try { result = await responseJson(response); }
      catch (error) {
        if (response.status === 404 && getError(error).includes("route not found")) {
          setQuoteRouteStatus("missing");
          throw new Error("The authenticated Worker does not implement POST /v1/quotes. Checkout is blocked before any tUSD8 approval or transfer.");
        }
        throw error;
      }
      const quoteEnvelope = result.quote && typeof result.quote === "object" ? result.quote as Record<string, unknown> : result;
      const terms = signedQuoteValues(quoteEnvelope.terms ?? result.terms ?? quoteEnvelope);
      const signature = String(quoteEnvelope.signature ?? result.signature ?? "") as Hex;
      if (!/^0x[0-9a-fA-F]{130,}$/.test(signature)) throw new Error("Quote API returned no valid EIP-712 signature.");
      const inputHash = keccak256(stringToHex(orderInput));
      const serviceHash = keccak256(stringToHex(selectedService.id));
      if (typeof result.inputDigest === "string" && result.inputDigest.replace(/^0x/i, "").toLowerCase() !== await sha256Hex(orderInput)) throw new Error("Quote API's SHA-256 input digest does not match the exact input submitted.");
      if (terms.payer.toLowerCase() !== account.toLowerCase()) throw new Error("Signed quote payer does not match the authenticated wallet.");
      if (terms.tokenAddress.toLowerCase() !== addresses.token.toLowerCase()) throw new Error("Signed quote specifies a token other than canonical tUSD8.");
      if (terms.serviceId.toLowerCase() !== serviceHash.toLowerCase()) throw new Error("Signed quote service ID does not match the selected catalog service.");
      if (terms.inputHash.toLowerCase() !== inputHash.toLowerCase()) throw new Error("Signed quote input digest does not match the submitted exact input.");
      if (terms.price <= 0n || terms.milestoneAmount > terms.price || terms.acceptanceWindow <= 0n || terms.deliveryDeadline <= BigInt(Math.floor(Date.now() / 1000))) throw new Error("Signed quote contains invalid price, milestone, or deadline terms.");
      if (terms.milestoneAmount > 0n && !isAddress(terms.milestoneRecipient)) throw new Error("Signed quote has no valid fixed milestone recipient.");
      const zero = "0x0000000000000000000000000000000000000000";
      if (terms.milestoneAmount === 0n && terms.milestoneRecipient.toLowerCase() !== zero) throw new Error("A zero-value milestone quote must not specify a payout recipient.");
      const provider = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "businesses", args: [terms.providerBusinessId] }) as readonly unknown[];
      if (String(provider[0]).toLowerCase() === zero || !Boolean(provider[11])) throw new Error("Quote provider is missing or inactive on the configured kernel.");
      const signer = await recoverTypedDataAddress({
        domain: { name: "MERCERY CommerceKernel", version: "2", chainId: chain.id, verifyingContract: kernelAddress },
        types: quoteTypedDataTypes, primaryType: "QuoteTerms", message: terms, signature
      });
      const owner = String(provider[0]).toLowerCase();
      const operator = String(provider[6]).toLowerCase();
      if (signer.toLowerCase() !== owner) {
        const block = await publicClient.getBlock();
        if (signer.toLowerCase() !== operator || BigInt(block.timestamp) >= BigInt(provider[7] as bigint)) throw new Error("Quote signer is neither the provider owner nor its currently authorized operator.");
        const [servicePermission, recipientPermission] = await Promise.all([
          publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quoteServicePermission", args: [terms.providerBusinessId, terms.serviceId] }),
          terms.milestoneAmount > 0n ? publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quoteRecipientPermission", args: [terms.providerBusinessId, terms.milestoneRecipient] }) : Promise.resolve(true)
        ]);
        if (!servicePermission || !recipientPermission || terms.price > BigInt(provider[8] as bigint)) throw new Error("Operator quote exceeds the owner-approved service, recipient, or per-purchase permissions.");
      }
      const canonicalQuoteId = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quoteDigest", args: [terms] });
      const apiQuoteId = String(quoteEnvelope.quoteId ?? result.quoteId ?? result.digest ?? "");
      if (apiQuoteId && apiQuoteId.toLowerCase() !== canonicalQuoteId.toLowerCase()) throw new Error("API quote ID differs from the kernel's EIP-712 canonical digest.");
      const returnedDomain = result.domain as Record<string, unknown> | undefined;
      if (result.chainId !== undefined && Number(result.chainId) !== chain.id) throw new Error("Quote API reports a different Aevum chain ID.");
      if (returnedDomain && (Number(returnedDomain.chainId) !== chain.id || String(returnedDomain.verifyingContract).toLowerCase() !== kernelAddress.toLowerCase())) throw new Error("Quote EIP-712 domain does not match the configured CommerceKernel and Aevum chain.");
      if (result.kernelAddress && String(result.kernelAddress).toLowerCase() !== kernelAddress.toLowerCase()) throw new Error("Quote API is configured for a different CommerceKernel address.");
      if (result.tokenAddress && String(result.tokenAddress).toLowerCase() !== addresses.token.toLowerCase()) throw new Error("Quote API is configured for a different tUSD8 token address.");
      if (result.tokenDecimals !== undefined && Number(result.tokenDecimals) !== 6) throw new Error("Quote API token decimals do not match tUSD8's six decimals.");
      const prior = loadJson<StoredOrder[]>(orderStorageKey(account), []).find(item => item.quoteId.toLowerCase() === canonicalQuoteId.toLowerCase());
      const buyerSalt = prior?.buyerSalt ?? randomBytes32();
      const newOrderId = prior?.orderId ?? keccak256(encodePacked(["bytes32", "address", "bytes32"], [canonicalQuoteId, account, buyerSalt]));
      const order: StoredOrder = { ...prior, orderId: newOrderId, quoteId: canonicalQuoteId, payer: account, createdAt: prior?.createdAt ?? new Date().toISOString(), buyerSalt, state: prior?.state ?? "Signed quote ready", serviceId: selectedService.id, signedQuote: terms, quoteSignature: signature };
      saveOrderRecord(order);
      sessionStorage.setItem(workflowStorageKey(account, newOrderId), JSON.stringify({ serviceId: selectedService.id, input: orderInput, inputType } satisfies PaidInput));
      localStorage.removeItem(attemptStorageKey);
      setQuoteRouteStatus("available"); setSignedQuote(terms); setQuoteSignature(signature); setQuoteId(canonicalQuoteId); setQuoteTerms(undefined);
      setOrderId(newOrderId); setOrderLookup(newOrderId); setPaidWorkflowStatus("Signed quote verified; no tokens have moved.");
      saveJson(quoteStorageKey(account), [canonicalQuoteId, ...loadJson<Hash[]>(quoteStorageKey(account), []).filter(item => item !== canonicalQuoteId)].slice(0, 30));
      setNotice(`Provider signature and kernel digest verified. Exact quote: ${formatTusd8(terms.price)}, fixed milestone recipient ${terms.milestoneRecipient}, delivery deadline ${new Date(Number(terms.deliveryDeadline) * 1000).toLocaleString()}. Order ID ${newOrderId} is unique to these terms and this buyer.`);
    } catch (error) { setNotice(`Quote request failed: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const reconcileFunding = async (hash: Hash, payer: Address) => {
    const authenticated = requireSession();
    if (authenticated.walletAddress.toLowerCase() !== payer.toLowerCase()) throw new Error("The signed session wallet does not match the payer on the funding transaction.");
    let result: Record<string, unknown> = {};
    for (let attempt = 0; attempt < 7; attempt++) {
      const response = attempt === 0
        ? await fetch(api("/v1/chain/transactions"), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${authenticated.sessionToken}`, "idempotency-key": `funding-${hash.slice(2)}` }, body: JSON.stringify({ txHash: hash }) })
        : await fetch(api(`/v1/chain/transactions/${hash}`), { headers: { authorization: `Bearer ${authenticated.sessionToken}` } });
      result = await responseJson(response);
      const state = String(result.state ?? "");
      const receipt = result.receipt as Record<string, unknown> | undefined;
      if (state === "succeeded" && result.canonical === true && result.receiptStatus === "success" && String(result.sender).toLowerCase() === payer.toLowerCase() && String(receipt?.transactionHash).toLowerCase() === hash.toLowerCase()) return result;
      if (["failed", "reorged", "sender_mismatch"].includes(state) || result.receiptStatus === "reverted") throw new Error(`Worker reconciliation rejected funding receipt ${hash}: ${state || String(result.receiptStatus)}.`);
      if (attempt < 6) await new Promise(resolve => window.setTimeout(resolve, 1200));
    }
    throw new Error(`Funding transaction ${hash} is not yet a successful canonical receipt. Paid service execution is paused; resume this same order after confirmation.`);
  };

  const runPaidWorkflow = async (order: StoredOrder, payload: PaidInput) => {
    if (!order.txHash) throw new Error("This order has no funding transaction hash to reconcile.");
    const authenticated = requireSession();
    if (authenticated.walletAddress.toLowerCase() !== order.payer.toLowerCase()) throw new Error("Sign in with the original payer wallet to recover this paid service job.");
    const service = services.find(item => item.id === payload.serviceId);
    if (!service) throw new Error(`Service ${payload.serviceId} is not in the current API catalog.`);
    const terms = order.signedQuote ?? (order.quoteId.toLowerCase() === quoteId.toLowerCase() ? signedQuote : undefined);
    if (terms && keccak256(stringToHex(payload.input)).toLowerCase() !== terms.inputHash.toLowerCase()) throw new Error("The saved service input no longer matches the signed quote digest.");
    setPaidWorkflowStatus("Checking canonical funding receipt…");
    const receipt = await reconcileFunding(order.txHash, order.payer);
    const trackedReceipt = receipt.receipt as Record<string, unknown>;
    addTx({ kind: "Canonical paid order funding", hash: order.txHash, submittedAt: order.createdAt, state: "confirmed", note: `${order.orderId} · ${formatTusd8(orderDetails?.price ?? 0n)}`, trackedState: String(receipt.state), trackedReceipt: { canonical: true, receiptStatus: "success", blockNumber: typeof receipt.blockNumber === "number" ? receipt.blockNumber : null, confirmations: Number(receipt.confirmations ?? 0), sender: String(receipt.sender) } });
    let savedOrder: StoredOrder = { ...order, canonicalFunding: true, serviceId: payload.serviceId, paidWorkflowState: "funding canonical; service job pending", state: "Paid · canonical funding receipt verified" };
    saveOrderRecord(savedOrder);
    setPaidWorkflowStatus("Funding receipt is canonical; submitting the paid service job…");
    const requestBody = { orderId: order.orderId, fundingTxHash: order.txHash, serviceId: payload.serviceId, input: payload.input, inputType: payload.inputType };
    const response = await fetch(api("/v1/jobs/service"), {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${authenticated.sessionToken}`, "idempotency-key": `service-${order.orderId.slice(2)}` },
      body: JSON.stringify(requestBody)
    });
    let result: Record<string, unknown>;
    try { result = await responseJson(response); }
    catch (error) {
      if (response.status === 404 && getError(error).includes("route not found")) {
        setServiceRouteStatus("missing");
        savedOrder = { ...savedOrder, paidWorkflowState: "blocked: POST /v1/jobs/service is not deployed" };
        saveOrderRecord(savedOrder);
        throw new Error(`Payment is confirmed and remains in escrow, but the Worker lacks POST /v1/jobs/service. The order ${order.orderId} is saved; no second funding transaction was submitted.`);
      }
      savedOrder = { ...savedOrder, paidWorkflowState: `recoverable service submission error: ${getError(error)}` };
      saveOrderRecord(savedOrder);
      throw error;
    }
    setServiceRouteStatus("available");
    const jobId = String(result.jobId ?? "");
    if (!jobId) throw new Error("Paid service endpoint responded without a durable job ID. The original idempotency key and funding transaction are retained.");
    savedOrder = { ...savedOrder, jobId, paidWorkflowState: String(result.state ?? "queued") };
    saveOrderRecord(savedOrder); setRecoverJobId(jobId); setRecentJobId(jobId);
    let job = result;
    for (let attempt = 0; job.state !== "completed" && attempt < 12; attempt++) {
      await new Promise(resolve => window.setTimeout(resolve, 1200));
      job = await responseJson(await fetch(api(`/v1/jobs/${encodeURIComponent(jobId)}`), { headers: { authorization: `Bearer ${authenticated.sessionToken}` } }));
    }
    if (job.state !== "completed") {
      saveOrderRecord({ ...savedOrder, paidWorkflowState: `job ${String(job.state)}; resumable as ${jobId}` });
      throw new Error(`Paid job ${jobId} remains ${String(job.state)}. The order and funding receipt are saved; resume from Orders or Records.`);
    }
    const recovered = await retrieveJobArtifact(job, authenticated.sessionToken);
    const artifact = recovered.artifact;
    const serviceFact = artifact.service as Record<string, unknown> | undefined;
    if (serviceFact?.id && serviceFact.id !== payload.serviceId) throw new Error(`Artifact service ID ${String(serviceFact.id)} does not match the paid quote service ${payload.serviceId}.`);
    const outputDigest = String(artifact.outputDigest ?? job.outputDigest ?? recovered.digest ?? "");
    bytes32Digest(outputDigest, "Paid artifact output digest");
    const item: StoredArtifact = {
      jobId, artifactId: recovered.artifactId || String(job.artifactId ?? ""), createdAt: recovered.createdAt,
      outputDigest, artifact, serviceId: payload.serviceId, orderId: order.orderId, fundingTxHash: order.txHash
    };
    setArtifacts(previous => { const next = [item, ...previous.filter(record => record.jobId !== jobId)].slice(0, 50); saveJson(artifactStorageKey(order.payer), next); return next; });
    setReportResult(artifact); setRecoverJobId(jobId); setRecentJobId(jobId); setPaidWorkflowStatus(`Paid job ${jobId} completed; artifact digest ${outputDigest}`);
    savedOrder = { ...savedOrder, jobId, outputDigest, paidWorkflowState: "completed; artifact retrieved", state: "Paid job completed" };
    saveOrderRecord(savedOrder);
    setNotice(`Paid service verified for order ${order.orderId}: canonical funding ${order.txHash}, durable job ${jobId}, and protected artifact digest ${outputDigest}.`);
  };

  const fundStoredOrder = async (order: StoredOrder, payload: PaidInput, terms: SignedQuoteTerms, signature: Hex) => {
    if (!account || !networkOk) throw new Error("Switch the connected wallet and RPC to Aevum 44005 first.");
    if (order.payer.toLowerCase() !== account.toLowerCase() || terms.payer.toLowerCase() !== account.toLowerCase()) throw new Error("This signed quote and order belong to another payer wallet.");
    if (terms.tokenAddress.toLowerCase() !== addresses.token.toLowerCase() || terms.price <= 0n) throw new Error("Signed quote does not specify canonical tUSD8 and a positive price.");
    if (keccak256(stringToHex(payload.serviceId)).toLowerCase() !== terms.serviceId.toLowerCase() || keccak256(stringToHex(payload.input)).toLowerCase() !== terms.inputHash.toLowerCase()) throw new Error("Service input differs from the signed quote terms.");
    const canonicalQuoteId = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quoteDigest", args: [terms] });
    if (canonicalQuoteId.toLowerCase() !== order.quoteId.toLowerCase()) throw new Error("Saved order is not derived from these exact signed quote terms.");
    const signer = await recoverTypedDataAddress({
      domain: { name: "MERCERY CommerceKernel", version: "2", chainId: chain.id, verifyingContract: kernelAddress },
      types: quoteTypedDataTypes, primaryType: "QuoteTerms", message: terms, signature
    });
    const provider = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "businesses", args: [terms.providerBusinessId] }) as readonly unknown[];
    const block = await publicClient.getBlock();
    if (!Boolean(provider[11]) || String(provider[0]).toLowerCase() === "0x0000000000000000000000000000000000000000") throw new Error("Quote provider is missing or inactive.");
    if (signer.toLowerCase() !== String(provider[0]).toLowerCase()) {
      const [servicePermission, recipientPermission] = await Promise.all([
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quoteServicePermission", args: [terms.providerBusinessId, terms.serviceId] }),
        terms.milestoneAmount > 0n ? publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quoteRecipientPermission", args: [terms.providerBusinessId, terms.milestoneRecipient] }) : Promise.resolve(true)
      ]);
      if (signer.toLowerCase() !== String(provider[6]).toLowerCase() || BigInt(block.timestamp) >= BigInt(provider[7] as bigint) || !servicePermission || !recipientPermission || terms.price > BigInt(provider[8] as bigint)) throw new Error("Quote signer is no longer authorized for this service, recipient, or amount.");
    }
    const rawQuote = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quotes", args: [canonicalQuoteId] });
    const quote = quoteValues(rawQuote);
    const existing = orderValues(await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "orders", args: [order.orderId] }));
    if (existing.price > 0n) {
      if (existing.quoteId.toLowerCase() !== canonicalQuoteId.toLowerCase() || existing.payer.toLowerCase() !== account.toLowerCase() || existing.price !== terms.price || existing.inputHash.toLowerCase() !== terms.inputHash.toLowerCase()) throw new Error("Saved order ID is already bound to different on-chain terms.");
      let fundingHash = order.txHash;
      if (!fundingHash) {
        fundingHash = await findOrderFundingTransaction(order.orderId);
      }
      if (!fundingHash) throw new Error("Order exists but its original OrderFunded receipt could not be found; no additional charge was attempted.");
      const recovered = { ...order, txHash: fundingHash, signedQuote: terms, quoteSignature: signature, serviceId: payload.serviceId, state: orderStatusNames[existing.status] };
      saveOrderRecord(recovered); setOrderDetails(existing); setOrderId(order.orderId); setOrderLookup(order.orderId);
      if (existing.status === 5) throw new Error(`Order ${order.orderId} is refunded. It cannot start or resume paid service execution.`);
      await runPaidWorkflow(recovered, payload);
      return;
    }
    if (quote.price > 0n && quote.funded) throw new Error("This signed quote was funded under another order ID. No second transfer was attempted; recover the matching OrderFunded event.");
    if (terms.deliveryDeadline <= BigInt(block.timestamp)) throw new Error("Signed quote funding deadline has passed.");
    if (terms.acceptanceWindow <= 0n || terms.milestoneAmount > terms.price) throw new Error("Signed quote milestone or acceptance terms are invalid.");
    if (await publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "decimals" }) !== 6) throw new Error("Canonical tUSD8 decimals did not match 6; funding is blocked.");
    if (order.txHash) {
      const priorReceipt = await publicClient.getTransactionReceipt({ hash: order.txHash }).catch(() => null);
      if (priorReceipt?.status === "success") throw new Error("Funding receipt succeeded but the order getter is empty. No second charge was attempted; inspect the receipt and retry recovery.");
      if (!priorReceipt) {
        const priorTransaction = await publicClient.getTransaction({ hash: order.txHash }).catch(() => null);
        if (priorTransaction) throw new Error(`Funding transaction ${order.txHash} is pending. Wait for its receipt before resuming this same order ID.`);
      }
    }
    const [balanceBefore, escrowBefore, kernelBalanceBefore, allowance] = await Promise.all([
      publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [account] }),
      publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "totalEscrow" }),
      publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [kernelAddress] }),
      publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "allowance", args: [account, kernelAddress] })
    ]);
    if (balanceBefore < terms.price) throw new Error(`Insufficient tUSD8: need ${formatTusd8(terms.price)}, wallet has ${formatTusd8(balanceBefore)}.`);
    if (allowance !== terms.price) {
      const approval = await walletClient().writeContract({ address: addresses.token, abi: tokenAbi, functionName: "approve", args: [kernelAddress, terms.price], account });
      await confirm("Approve exact tUSD8 amount", approval, formatTusd8(terms.price));
    }
    const submittedHash = await walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "fundOrderWithQuote", args: [terms, signature, order.orderId], account });
    const submitted: StoredOrder = { ...order, txHash: submittedHash, signedQuote: terms, quoteSignature: signature, serviceId: payload.serviceId, state: "Funding submitted; canonicality pending", paidWorkflowState: "waiting for canonical receipt" };
    saveOrderRecord(submitted);
    const receipt = await confirm("Fund signed quote", submittedHash, `${formatTusd8(terms.price)} · ${order.orderId}`);
    const transferLogs = parseEventLogs({ abi: transferEventAbi, logs: receipt.logs, eventName: "Transfer", strict: false });
    const orderLogs = parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "OrderFunded", strict: false });
    const transfer = transferLogs.find(log => log.address.toLowerCase() === addresses.token.toLowerCase() && String((log.args as { from?: string }).from).toLowerCase() === account.toLowerCase() && String((log.args as { to?: string }).to).toLowerCase() === kernelAddress.toLowerCase() && BigInt((log.args as { value: bigint }).value) === terms.price);
    const fundedEvent = orderLogs.find(log => String((log.args as { orderId?: string }).orderId).toLowerCase() === order.orderId.toLowerCase() && String((log.args as { quoteId?: string }).quoteId).toLowerCase() === canonicalQuoteId.toLowerCase() && BigInt((log.args as { amount: bigint }).amount) === terms.price);
    if (!transfer || !fundedEvent) throw new Error(`Receipt succeeded but exact token Transfer and OrderFunded events were not both present. Inspect ${explorerTx(submittedHash)}`);
    const [balanceAfter, escrowAfter, kernelBalanceAfter, loaded, savedQuote] = await Promise.all([
      publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [account] }),
      publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "totalEscrow" }),
      publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [kernelAddress] }),
      publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "orders", args: [order.orderId] }),
      publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "quotes", args: [canonicalQuoteId] })
    ]);
    const loadedOrder = orderValues(loaded); const storedQuote = quoteValues(savedQuote);
    if (balanceBefore - balanceAfter !== terms.price || escrowAfter - escrowBefore !== terms.price || kernelBalanceAfter - kernelBalanceBefore !== terms.price || loadedOrder.payer.toLowerCase() !== account.toLowerCase() || loadedOrder.quoteId.toLowerCase() !== canonicalQuoteId.toLowerCase() || loadedOrder.price !== terms.price || loadedOrder.inputHash.toLowerCase() !== terms.inputHash.toLowerCase() || loadedOrder.milestoneRecipient.toLowerCase() !== terms.milestoneRecipient.toLowerCase() || storedQuote.funded !== true) throw new Error(`Funding ${submittedHash} emitted expected events but token balances, escrow, or immutable order terms did not reconcile exactly.`);
    const observed = { ...submitted, state: "Receipt observed; canonicality pending", paidWorkflowState: "awaiting authenticated canonical receipt" };
    saveOrderRecord(observed); setOrderDetails(loadedOrder); setOrderId(order.orderId); setOrderLookup(order.orderId);
    setNotice(`Local receipt ${submittedHash} and balance deltas reconcile to ${formatTusd8(terms.price)}. Mercery will report funding as paid only after the Worker confirms a successful canonical receipt.`);
    await runPaidWorkflow(observed, payload);
  };

  const fundQuote = async () => {
    if (!kernelV2Ready) { setNotice("The configured kernel does not expose the corrected quote/order ABI. Funding is disabled until the active address is configured."); return; }
    if (serviceRouteStatus !== "available") { setNotice("Confirm that Worker health advertises paid_service_jobs before funding. No token approval or transfer has been submitted."); return; }
    if (!account || !/^0x[0-9a-fA-F]{64}$/.test(quoteId)) { setNotice("Request and verify a signed payer-specific quote before funding."); return; }
    setBusy(true); setNotice("");
    try {
      const authenticated = requireSession();
      if (authenticated.walletAddress.toLowerCase() !== account.toLowerCase()) throw new Error("Sign in with the payer wallet before funding so the paid artifact can be recovered.");
      if (!networkOk) throw new Error("Switch to QDay Aevum 44005 before funding.");
      const savedOrder = loadJson<StoredOrder[]>(orderStorageKey(account), []).find(row => row.quoteId.toLowerCase() === quoteId.toLowerCase());
      const activeSignedQuote = signedQuote ?? savedOrder?.signedQuote;
      const activeSignature = quoteSignature ?? savedOrder?.quoteSignature;
      if (!activeSignedQuote || !activeSignature) throw new Error("This quote has no locally recovered provider signature. Request a signed quote again before funding.");
      const service = services.find(item => item.id === selectedServiceId);
      if (!service || service.id !== services.find(item => keccak256(stringToHex(item.id)).toLowerCase() === activeSignedQuote.serviceId.toLowerCase())?.id) throw new Error("Selected service does not match the signed quote.");
      const payload: PaidInput = { serviceId: service.id, input: orderInput, inputType: inputTypeOf(orderInput) };
      if (!payload.input.trim() || keccak256(stringToHex(payload.input)).toLowerCase() !== activeSignedQuote.inputHash.toLowerCase()) throw new Error("Input differs from the immutable signed quote commitment.");
      const order = savedOrder;
      if (!order) throw new Error("This signed quote has no saved buyer-salted order ID. Request the quote again to create and persist an order identity.");
      const updated = { ...order, signedQuote: activeSignedQuote, quoteSignature: activeSignature, serviceId: service.id };
      saveOrderRecord(updated); sessionStorage.setItem(workflowStorageKey(account, order.orderId), JSON.stringify(payload));
      setOrderId(order.orderId); setOrderLookup(order.orderId);
      await fundStoredOrder(updated, payload, activeSignedQuote, activeSignature);
    } catch (error) { setNotice(`Order funding/recovery: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const recoverOrder = async (value = orderLookup) => {
    if (!kernelV2Ready) { setNotice("Order recovery is unavailable because the configured kernel does not expose the order getter yet."); return; }
    if (!/^0x[0-9a-fA-F]{64}$/.test(value)) { setNotice("Enter the complete bytes32 order ID."); return; }
    setBusy(true); setNotice("");
    try {
      const id = value as Hash;
      const loaded = orderValues(await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "orders", args: [id] }));
      if (loaded.price === 0n) {
        setOrderDetails(undefined);
        throw new Error("No funded order exists at this ID yet. Its saved quote and order identity remain available; use the funding action to resume with the same ID only after checking any pending wallet transaction.");
      }
      if (!account || loaded.payer.toLowerCase() !== account.toLowerCase()) throw new Error("This order belongs to another payer wallet; connect that wallet to recover its artifact or exercise acceptance/refund rights.");
      setOrderId(id); setOrderLookup(id); setOrderDetails(loaded);
      const saved = loadJson<StoredOrder[]>(orderStorageKey(account), []).find(item => item.orderId.toLowerCase() === id.toLowerCase());
      let fundingHash = saved?.txHash;
      if (!fundingHash) {
        fundingHash = await findOrderFundingTransaction(id);
      }
      const recovered: StoredOrder = { ...saved, orderId: id, quoteId: loaded.quoteId, payer: loaded.payer, createdAt: saved?.createdAt ?? new Date().toISOString(), txHash: fundingHash, serviceId: saved?.serviceId, jobId: saved?.jobId, outputDigest: saved?.outputDigest, canonicalFunding: saved?.canonicalFunding, signedQuote: saved?.signedQuote, quoteSignature: saved?.quoteSignature, paidWorkflowState: saved?.paidWorkflowState ?? "original artifact metadata lookup needed", state: orderStatusNames[loaded.status] };
      if (recovered.signedQuote) { setSignedQuote(recovered.signedQuote); setQuoteSignature(recovered.quoteSignature); setQuoteId(recovered.quoteId); }
      if (recovered.serviceId) setSelectedServiceId(recovered.serviceId);
      saveOrderRecord(recovered);
      let resumed = false;
      if (fundingHash) {
        addTx({ kind: "Recovered order funding", hash: fundingHash, submittedAt: recovered.createdAt, state: "confirmed", note: id });
        const payloadRaw = sessionStorage.getItem(workflowStorageKey(account, id));
        if (payloadRaw && session?.sessionToken && session.walletAddress.toLowerCase() === account.toLowerCase()) {
          await runPaidWorkflow(recovered, JSON.parse(payloadRaw) as PaidInput);
          resumed = true;
        } else if (session?.sessionToken && session.walletAddress.toLowerCase() === account.toLowerCase()) {
          const protectedHeaders = { authorization: `Bearer ${session.sessionToken}` };
          const result = await fetch(api(recovered.jobId ? `/v1/jobs/${encodeURIComponent(recovered.jobId)}` : `/v1/orders/${id}/workflow`), { headers: protectedHeaders });
          const job = result.status === 404 ? {} : await responseJson(result);
          if (job.fundingTxHash && String(job.fundingTxHash).toLowerCase() !== fundingHash.toLowerCase()) throw new Error("Saved job funding does not match the recovered order.");
          if (typeof job.jobId === "string") recovered.jobId = job.jobId;
          if (typeof job.serviceId === "string" && !recovered.serviceId) recovered.serviceId = job.serviceId;
          if (job.state === "completed" && recovered.jobId) {
            await reconcileFunding(fundingHash, loaded.payer);
            if (job.serviceId && recovered.serviceId && String(job.serviceId) !== recovered.serviceId) throw new Error("Recovered paid job service does not match the saved order.");
            const fetched = await retrieveJobArtifact(job, session.sessionToken);
            const artifact = fetched.artifact;
            const item: StoredArtifact = { jobId: recovered.jobId, artifactId: fetched.artifactId, createdAt: fetched.createdAt, outputDigest: fetched.digest, artifact, serviceId: recovered.serviceId, orderId: id, fundingTxHash: fundingHash };
            bytes32Digest(item.outputDigest, "Recovered artifact output digest");
            setArtifacts(previous => { const next = [item, ...previous.filter(record => record.jobId !== item.jobId)].slice(0, 50); saveJson(artifactStorageKey(account), next); return next; });
            setReportResult(artifact); setPaidWorkflowStatus(`Recovered paid artifact ${item.outputDigest}`);
            saveOrderRecord({ ...recovered, canonicalFunding: true }); resumed = true;
          }
        }
      }
      if (!resumed) setNotice(`Recovered order ${id} from Aevum. Status ${orderStatusNames[loaded.status]}, original quote ${loaded.quoteId}, immutable milestone recipient ${loaded.milestoneRecipient}, remaining escrow ${formatTusd8(loaded.price - loaded.released - loaded.refunded)}.${fundingHash ? " Its original funding event was found; authenticated artifact recovery still needs its saved job details." : " Funding event lookup is still required."}`);
    } catch (error) { setNotice(`Order recovery: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const orderAction = async (functionName: "submitDelivery" | "acceptMilestone" | "acceptFinal" | "claimExpired") => {
    if (!account || !orderId) { setNotice("Recover or fund an order first."); return; }
    if (!networkOk || !kernelV2Ready) { setNotice("Connect to the active CommerceKernel on Aevum before changing an order."); return; }
    try {
      const id = orderId as Hash;
      const before = orderValues(await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "orders", args: [id] }));
      if (functionName === "submitDelivery") {
        const provider = enterprises.find(item => item.id === before.providerBusinessId);
        if (!provider || (account.toLowerCase() !== provider.owner.toLowerCase() && !(provider.operator.toLowerCase() === account.toLowerCase() && provider.operatorExpiry > BigInt(Math.floor(Date.now() / 1000))))) throw new Error("Only the provider owner or active operator can submit this order's delivery.");
        if (!currentOrderArtifactReady || !currentOrderArtifact) throw new Error("No paid, authenticated artifact tied to this exact order is ready. Delivery uses only the returned artifact digest.");
        const digest = bytes32Digest(String(currentOrderArtifact.artifact.outputDigest ?? currentOrderArtifact.outputDigest), "Returned artifact output digest");
        const hash = await execute("Submit verified artifact delivery", () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName, args: [id, digest], account }), digest);
        if (hash) await recoverOrder(id);
        return;
      }
      if (account.toLowerCase() !== before.payer.toLowerCase()) throw new Error("Only the payer wallet can accept order work or claim its refund.");
      const expectedAmount = functionName === "acceptMilestone" ? before.milestoneAmount
        : functionName === "acceptFinal" ? before.price - before.released
        : before.price - before.released - before.refunded;
      if (expectedAmount <= 0n) throw new Error("This order has no positive amount to release or refund in the current state.");
      const receiver = functionName === "acceptMilestone" ? before.milestoneRecipient
        : functionName === "claimExpired" ? before.payer
        : await publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "vaultOf", args: [BigInt(before.providerBusinessId)] });
      const [receiverBefore, kernelBefore, escrowBefore] = await Promise.all([
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [receiver] }),
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [kernelAddress] }),
        publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "totalEscrow" })
      ]);
      const hash = await execute(functionName, () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName, args: [id], account }), `${formatTusd8(expectedAmount)} → ${short(receiver, 11)}`);
      if (!hash) return;
      const receipt = await publicClient.getTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`Transaction reverted: ${explorerTx(hash)}`);
      const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
      if (block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new Error(`Receipt ${hash} is not canonical at the current block height.`);
      const transfers = parseEventLogs({ abi: transferEventAbi, logs: receipt.logs, eventName: "Transfer", strict: false });
      const transfer = transfers.find(log => log.address.toLowerCase() === addresses.token.toLowerCase() && String((log.args as { from?: string }).from).toLowerCase() === kernelAddress.toLowerCase() && String((log.args as { to?: string }).to).toLowerCase() === String(receiver).toLowerCase() && BigInt((log.args as { value: bigint }).value) === expectedAmount);
      const eventName = functionName === "acceptMilestone" ? "MilestoneAccepted" : functionName === "acceptFinal" ? "OrderCompleted" : "OrderRefunded";
      const events = parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName, strict: false });
      const eventAmount = BigInt((events[0]?.args as { amount?: bigint } | undefined)?.amount ?? -1n);
      const [receiverAfter, kernelAfter, escrowAfter] = await Promise.all([
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [receiver] }),
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [kernelAddress] }),
        publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "totalEscrow" })
      ]);
      if (!transfer || events.length === 0 || eventAmount !== expectedAmount || receiverAfter - receiverBefore !== expectedAmount || kernelBefore - kernelAfter !== expectedAmount || escrowBefore - escrowAfter !== expectedAmount) throw new Error(`Receipt ${hash} did not reconcile the expected ${eventName}, exact tUSD8 Transfer, recipient balance, kernel balance, and escrow delta.`);
      addTx({ kind: functionName, hash, submittedAt: new Date().toISOString(), state: "confirmed", note: `${formatTusd8(expectedAmount)} → ${short(receiver, 11)}`, trackedReceipt: { canonical: true, receiptStatus: "success", blockNumber: Number(receipt.blockNumber), confirmations: 1, sender: account } });
      setNotice(`${functionName} verified from canonical receipt ${hash}: ${formatTusd8(expectedAmount)} transferred to ${receiver}; recipient, kernel balance, and escrow deltas match.`);
      await recoverOrder(id);
    } catch (error) { setNotice(`Order action failed: ${getError(error)}`); }
  };

  const updatePolicy = async () => {
    if (!activeEnterprise || !account) return;
    try {
      const creditCap = parseUnits(businessesState.creditCap || "0", 6); const reserve = parseUnits(businessesState.reserveFloor || "0", 6);
      await execute("Update treasury policy", () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "setPolicy", args: [BigInt(activeEnterprise.id), creditCap, reserve], account }));
    } catch (error) { setNotice(`Policy values invalid: ${getError(error)}`); }
  };

  const depositToVault = async () => {
    if (!activeEnterprise || !account) return;
    try {
      const amount = parseUnits(businessesState.deposit, 6); if (amount <= 0n) throw new Error("Amount must be positive.");
      setBusy(true); setNotice("");
      const allowance = await publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "allowance", args: [account, activeEnterprise.vault] });
      if (allowance < amount) { const hash = await walletClient().writeContract({ address: addresses.token, abi: tokenAbi, functionName: "approve", args: [activeEnterprise.vault, amount], account }); await confirm("Approve vault deposit", hash); }
      const hash = await walletClient().writeContract({ address: activeEnterprise.vault, abi: vaultAbi, functionName: "deposit", args: [amount], account });
      await confirm("Deposit to enterprise vault", hash, formatTusd8(amount));
      setNotice(`Vault deposit confirmed: ${formatTusd8(amount)}.`);
    } catch (error) { setNotice(getError(error)); }
    finally { setBusy(false); }
  };

  const withdrawFromVault = async () => {
    if (!activeEnterprise || !account) return;
    try {
      const amount = parseUnits(businessesState.withdrawal, 6); const to = (withdrawTo || account) as Address;
      if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("Enter a valid recipient wallet address.");
      await execute("Withdraw free treasury cash", () => walletClient().writeContract({ address: activeEnterprise.vault, abi: vaultAbi, functionName: "withdrawFree", args: [to, amount], account }), formatTusd8(amount));
    } catch (error) { setNotice(getError(error)); }
  };

  const grantOperator = async () => {
    if (!activeEnterprise || !account) return;
    try {
      if (!/^0x[0-9a-fA-F]{40}$/.test(businessesState.operator)) throw new Error("Enter a valid operator address.");
      const expiry = BigInt(Math.floor(new Date(businessesState.operatorExpiry).getTime() / 1000));
      const perPurchase = parseUnits(businessesState.perPurchase, 6); const exposure = parseUnits(businessesState.exposure, 6);
      const cumulative = parseUnits(businessesState.cumulative, 6);
      await execute("Grant operator with cumulative limit", () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "grantOperatorWithCumulativeLimit", args: [BigInt(activeEnterprise.id), businessesState.operator as Address, perPurchase, exposure, cumulative, expiry], account }));
    } catch (error) { setNotice(`Operator authorization failed: ${getError(error)}`); }
  };

  const setSupplierApproval = async (approved: boolean) => {
    if (!kernelV2Ready) { setNotice("Supplier approval requires the corrected CommerceKernel deployment."); return; }
    if (!activeEnterprise || !account) return;
    const creditorId = Number(businessesState.supplierId);
    if (!creditorId || creditorId === activeEnterprise.id) { setNotice("Choose a different registered supplier enterprise."); return; }
    const serviceId = keccak256(stringToHex(businessesState.supplierServiceId));
    const hash = await execute(approved ? "Approve supplier and service" : "Revoke supplier and service", () => walletClient().writeContract({
      address: kernelAddress, abi: workspaceKernelAbi, functionName: "setSupplierApproval",
      args: [BigInt(activeEnterprise.id), BigInt(creditorId), serviceId, approved], account
    }));
    if (hash) setSupplierApproved(approved);
  };

  const createPurchase = async (approved?: PendingControllerApproval) => {
    if (!kernelV2Ready) { setNotice("Supplier purchases are unavailable until the corrected CommerceKernel is deployed and configured."); return; }
    if (!purchasingEnterprise || !account) { setNotice("Connect a debtor enterprise owner or authorized operator wallet first."); return; }
    const service = services.find(item => item.id === selectedServiceId);
    const creditorId = service?.businessId ?? 0;
    if (!service || !purchaseInput.trim()) { setNotice("Enter the real CSV or JSON payload the supplier must process. Its exact keccak256 hash will be committed on-chain."); return; }
    if (!creditorId || creditorId === purchasingEnterprise.id) { setNotice("This service must be provided by a different registered business."); return; }
    let inputType: "csv" | "json";
    try { inputType = inputTypeOf(purchaseInput); }
    catch (error) { setNotice(getError(error)); return; }
    if (service.id === "assurance-check" && inputType !== "json") { setNotice("Independent assurance requires JSON input."); return; }
    let amount: bigint; let revenue: bigint;
    try { amount = parseUnits(purchaseAmount || service.price, 6); revenue = parseUnits(purchaseRevenue || "0", 6); }
    catch { setNotice("Enter valid expected cost and revenue amounts in tUSD8."); return; }
    if (amount <= 0n || revenue < 0n) { setNotice("Purchase cost must be positive and expected revenue cannot be negative."); return; }
    const inputHash = keccak256(stringToHex(purchaseInput));
    const serviceHash = keccak256(stringToHex(service.id));
    const isOwner = purchasingEnterprise.owner.toLowerCase() === account.toLowerCase();
    const proposalBaseKey = [purchasingEnterprise.id, creditorId, service.id, inputHash.toLowerCase(), amount.toString(), revenue.toString(), purchaseImmediate].join(":");
    const savedRequest = [...ownerApprovalRequests].reverse().find(record => {
      const terms = record.terms;
      return record.business_id === purchasingEnterprise.id && record.input_digest.toLowerCase() === inputHash.toLowerCase()
        && String(terms.creditorBusinessId) === String(creditorId) && String(terms.serviceId).toLowerCase() === serviceHash.toLowerCase()
        && String(terms.amountUnits) === amount.toString() && Boolean(terms.immediate) === purchaseImmediate
        && String(terms.expectedRevenueUnits ?? "0") === revenue.toString();
    });
    const savedTerms = savedRequest?.terms;
    const savedPurchaseId = savedTerms?.purchaseId ? String(savedTerms.purchaseId).toLowerCase() as Hash : undefined;
    const fromSavedRequest: PendingControllerApproval | undefined = savedRequest && savedTerms && savedPurchaseId ? {
      key: proposalBaseKey, baseKey: proposalBaseKey, requester: savedRequest.requester_address as Address, purchaseId: savedPurchaseId,
      digest: savedRequest.policy_digest as Hash,
      decision: { status: "approval_required", rules: [savedRequest.reason_code], input: { evaluatedAt: Number(savedTerms.evaluatedAt ?? 0) }, outcome: {} } as unknown as ControllerDecision,
      approvalRequestId: savedRequest.id, approvalDigest: savedRequest.approval_digest as Hash,
      approvalMessage: `MERCERY_POLICY_APPROVAL_V1:${savedRequest.approval_digest}`,
      termsDigest: savedRequest.terms_digest as Hash, approvalSignature: savedRequest.approval_signature as Hex | undefined,
      durableStatus: savedRequest.status, signature: savedRequest.approval_signature as Hex | undefined,
      owner: savedRequest.owner_address as Address, estimatedRevenue: formatUnits(BigInt(String(savedTerms.expectedRevenueUnits ?? "0")), 6),
      amount: formatUnits(BigInt(String(savedTerms.amountUnits)), 6), serviceId: service.id, immediate: purchaseImmediate,
      input: savedRequest.inputPayload ?? savedRequest.input_payload ?? purchaseInput,
      inputType: savedRequest.inputPayload || savedRequest.input_payload ? inputTypeOf((savedRequest.inputPayload ?? savedRequest.input_payload)!) : inputType,
      inputHash, evaluatedAt: BigInt(Number(savedTerms.evaluatedAt ?? 0)), acceptBy: BigInt(Number(savedTerms.acceptBy)),
      deliveryDeadline: BigInt(Number(savedTerms.deliveryDeadline)), acceptanceWindow: BigInt(Number(savedTerms.acceptanceWindow)), dueDate: BigInt(Number(savedTerms.dueDate))
    } : undefined;
    const pendingCandidate = approved?.baseKey === proposalBaseKey ? approved : pendingControllerApproval?.baseKey === proposalBaseKey ? pendingControllerApproval : fromSavedRequest;
    const intentKey = `mercery:purchase-intent:${chain.id}:${kernelAddress.toLowerCase()}:${purchasingEnterprise.id}:${creditorId}:${serviceHash}:${inputHash}:${amount}:${purchaseImmediate}`;
    type PurchaseIntent = { purchaseId: Hash; submittedHash?: Hash; evaluatedAt: bigint; acceptBy: bigint; deliveryDeadline: bigint; acceptanceWindow: bigint; dueDate: bigint };
    setBusy(true); setNotice("");
    try {
      const localIntent = loadJson<PurchaseIntent | null>(intentKey, null);
      const authenticated = requireSession();
      const intentUrl = api(`/v1/purchase-intents?businessId=${purchasingEnterprise.id}&key=${keccak256(stringToHex(intentKey))}`);
      const headers = { authorization: `Bearer ${authenticated.sessionToken}` };
      const { intent: remote } = await responseJson(await fetch(intentUrl, { headers })) as { intent: Record<string, string> | null };
      const savedIntent: PurchaseIntent | null = remote ? {
        purchaseId: remote.purchaseId as Hash,
        evaluatedAt: BigInt(remote.evaluatedAt),
        acceptBy: BigInt(remote.acceptBy),
        deliveryDeadline: BigInt(remote.deliveryDeadline),
        acceptanceWindow: BigInt(remote.acceptanceWindow),
        dueDate: BigInt(remote.dueDate),
        submittedHash: localIntent?.purchaseId === remote.purchaseId ? localIntent?.submittedHash : undefined,
      } : localIntent;
      const purchaseId = savedIntent?.purchaseId ?? pendingCandidate?.purchaseId ?? keccak256(stringToHex(`${proposalBaseKey}:${crypto.randomUUID()}`));
      const evaluatedAt = savedIntent?.evaluatedAt ?? pendingCandidate?.evaluatedAt ?? BigInt(Math.floor(Date.now() / 1000));
      const deadlines = savedIntent ?? pendingCandidate ?? {
        acceptBy: evaluatedAt + 12n * 3600n,
        deliveryDeadline: evaluatedAt + 36n * 3600n,
        acceptanceWindow: 12n * 3600n,
        dueDate: evaluatedAt + 48n * 3600n,
      };
      const proposalKey = [proposalBaseKey, deadlines.acceptBy.toString(), deadlines.deliveryDeadline.toString(), deadlines.acceptanceWindow.toString(), deadlines.dueDate.toString()].join(":");
      if (fromSavedRequest && pendingCandidate === fromSavedRequest) fromSavedRequest.key = proposalKey;
      let existingApproval = pendingCandidate?.key === proposalKey ? pendingCandidate : undefined;
      if (evaluatedAt >= deadlines.acceptBy) {
        setPendingControllerApproval(undefined);
        setControllerDecision(undefined);
        setNotice("The saved owner approval expired before retry. Re-evaluate the purchase for fresh exact terms.");
        return;
      }
      const persistedPurchase = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "purchases", args: [purchaseId] });
      if (Number(persistedPurchase[16]) !== 0) {
        const logs = await kernelLogsSinceDeployment();
        const commit = parseEventLogs({ abi: workspaceKernelAbi, logs, eventName: "PurchaseCommitted" })
          .find(event => event.args.purchaseId.toLowerCase() === purchaseId.toLowerCase() && event.address.toLowerCase() === kernelAddress.toLowerCase());
        if (!commit) throw new Error(`Purchase ${purchaseId} exists, but its commitment receipt could not be located. No new commitment was sent.`);
        const receipt = await confirm("Recover supplier purchase", commit.transactionHash);
        const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
        if (block.hash !== receipt.blockHash) throw new Error("Recovered purchase receipt is no longer canonical.");
        saveJson(purchaseInputStorageKey(account, purchaseId), { input: purchaseInput, inputType, serviceId: service.id, inputHash } satisfies PurchaseInput);
        await loadClearing();
        setNotice(`Recovered supplier purchase ${purchaseId} from transaction ${commit.transactionHash}.`);
        return;
      }
      if (savedIntent?.submittedHash) {
        const receipt = await publicClient.getTransactionReceipt({ hash: savedIntent.submittedHash });
        const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
        if (receipt.status !== "reverted" || block.hash !== receipt.blockHash) {
          throw new Error(`Purchase transaction ${savedIntent.submittedHash} needs reconciliation before retrying.`);
        }
      }
      if (BigInt(Math.floor(Date.now() / 1000)) >= deadlines.acceptBy) throw new Error("The original purchase intent expired. Check the original purchase before starting new terms.");
      const [supplierIsApproved, businessRaw] = await Promise.all([
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "approvedSuppliers", args: [BigInt(purchasingEnterprise.id), BigInt(creditorId), serviceHash] }),
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "businesses", args: [BigInt(purchasingEnterprise.id)] })
      ]);
      const business = businessRaw as readonly unknown[];
      const [vaultCash, reserveFloor] = await Promise.all([
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [purchasingEnterprise.vault] }),
        publicClient.readContract({ address: purchasingEnterprise.vault, abi: vaultAbi, functionName: "reserveFloor" })
      ]);
      const [reservedImmediate, freeCash] = await Promise.all([
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "reservedImmediate", args: [BigInt(purchasingEnterprise.id)] }),
        publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "freeCash", args: [BigInt(purchasingEnterprise.id)] })
      ]);
      const creditCap = BigInt(business[3] as bigint);
      const openExposure = BigInt(business[4] as bigint);
      const pendingExposure = BigInt(business[5] as bigint);
      const operator = String(business[6]).toLowerCase();
      const operatorExpiry = BigInt(business[7] as bigint);
      const perPurchaseCap = BigInt(business[8] as bigint);
      const operatorExposureCap = BigInt(business[9] as bigint);
      const operatorLimit = BigInt(await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "operatorCumulativeCap", args: [BigInt(purchasingEnterprise.id)] }));
      const operatorSpent = BigInt(await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "operatorCumulativeCommitted", args: [BigInt(purchasingEnterprise.id)] }));
      const isOperatorCaller = operator === account.toLowerCase();
      const decisionActor = pendingCandidate?.requester ?? account;
      const isOperatorRequest = operator === decisionActor.toLowerCase();
      let cumulativeSpend = isOperatorRequest ? operatorSpent : openExposure + pendingExposure;
      if (isOwner && !isOperatorRequest) {
        const report = (await loadFinancialWorkspace(false)).report;
        cumulativeSpend = BigInt(report.categories.operating_expense?.debits ?? "0");
      }
      const policyLimit = isOperatorRequest ? operatorLimit : creditCap;
      const perOrderLimit = isOperatorRequest && perPurchaseCap < creditCap ? perPurchaseCap : creditCap;
      const supplierIdentity = String(creditorId);
      const policy: EnterprisePolicy = {
        id: `aevum-business-${purchasingEnterprise.id}`,
        version: Math.max(1, Number(business[10] as bigint)),
        asset: "tUSD8",
        decimals: 6,
        expiresAt: isOperatorRequest ? Number(operatorExpiry) : Number.MAX_SAFE_INTEGER,
        minimumMarginBps: 0,
        maximumPerOrder: money("tUSD8", 6, perOrderLimit),
        maximumCumulativeSpend: money("tUSD8", 6, policyLimit),
        approvedSuppliers: supplierIsApproved ? [supplierIdentity] : [],
        approvedServices: supplierIsApproved ? [service.id] : [],
      };
      const reservedPayables = openExposure + pendingExposure > BigInt(reservedImmediate)
        ? openExposure + pendingExposure - BigInt(reservedImmediate) : 0n;
      const decision = evaluateEnterprisePolicy(policy, {
        enterpriseId: String(purchasingEnterprise.id), evaluatedAt: Number(evaluatedAt), orderId: purchaseId,
        supplierId: supplierIdentity, serviceId: service.id, paymentMode: purchaseImmediate ? "immediate" : "deferred",
        estimatedRevenue: money("tUSD8", 6, revenue), estimatedCost: money("tUSD8", 6, amount), orderSpendToDate: money("tUSD8", 6, 0n),
        requestedImmediateReservation: money("tUSD8", 6, purchaseImmediate ? amount : 0n), cash: money("tUSD8", 6, BigInt(vaultCash)),
        reserves: money("tUSD8", 6, BigInt(reserveFloor)), immediateReservations: money("tUSD8", 6, BigInt(reservedImmediate)),
        payables: money("tUSD8", 6, reservedPayables), cumulativeSpend: money("tUSD8", 6, cumulativeSpend),
      });
      setControllerDecision(decision);
      const decisionMaterial = JSON.stringify({ proposalKey, purchaseId, deadlines: {
        acceptBy: deadlines.acceptBy.toString(), deliveryDeadline: deadlines.deliveryDeadline.toString(),
        acceptanceWindow: deadlines.acceptanceWindow.toString(), dueDate: deadlines.dueDate.toString()
      }, decision }, (_, value) => typeof value === "bigint" ? value.toString() : value);
      const decisionDigest = keccak256(stringToHex(decisionMaterial));
      const hardBlock = !Boolean(business[11]) ? "Enterprise is inactive on-chain."
        : isOperatorCaller && (operatorExpiry <= BigInt(Math.floor(Date.now() / 1000)) || operatorLimit === 0n) ? "The operator authorization is expired or has no cumulative purchase cap."
        : !supplierIsApproved ? "The contract does not approve this supplier/service. The owner must approve it in Enterprise before any purchase can be committed."
        : creditCap === 0n || openExposure + pendingExposure + amount > creditCap ? "Purchase exceeds the on-chain credit/exposure limit; owner approval cannot override a contract limit."
        : isOperatorCaller && (amount > perPurchaseCap || openExposure + pendingExposure + amount > operatorExposureCap || operatorSpent + amount > operatorLimit) ? "Purchase exceeds the operator's on-chain per-purchase, exposure, or cumulative cap; update the contract authorization before retrying."
        : purchaseImmediate && BigInt(freeCash) < amount ? "Immediate purchase lacks free vault cash after reserves and existing reservations; fund the vault before retrying."
        : "";
      setControllerHardBlock(hardBlock);
      if (hardBlock) {
        setPendingControllerApproval(undefined);
        throw new Error(`${hardBlock} Controller result: ${decision.status}; ${decision.rules.join(", ") || "no policy rule"}.`);
      }
      if (decision.status === "deny") {
        setPendingControllerApproval(undefined);
        throw new Error(`Deterministic controller denied this purchase: ${decision.rules.join(", ")}.`);
      }
      if (decision.status === "approval_required") {
        if (existingApproval && existingApproval.digest.toLowerCase() !== decisionDigest.toLowerCase()) existingApproval = undefined;
        if (!existingApproval?.approvalRequestId) {
          const authenticated = requireSession();
          const terms = { purchaseId, debtorBusinessId: purchasingEnterprise.id, creditorBusinessId: creditorId, amountUnits: amount.toString(),
            expectedRevenueUnits: revenue.toString(), serviceId: serviceHash, inputHash, immediate: purchaseImmediate,
            evaluatedAt: Number(evaluatedAt), acceptBy: Number(deadlines.acceptBy), deliveryDeadline: Number(deadlines.deliveryDeadline),
            acceptanceWindow: Number(deadlines.acceptanceWindow), dueDate: Number(deadlines.dueDate) };
          const approvalBody = { businessId: purchasingEnterprise.id, policyVersion: String(policy.version), policyDigest: decisionDigest,
            inputDigest: inputHash, inputPayload: purchaseInput, reasonCode: decision.rules.join(".").replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 96) || "policy_exception", terms };
          const keyHash = await sha256Hex(JSON.stringify(approvalBody));
          const request = await responseJson(await fetch(api("/v1/approvals"), { method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${authenticated.sessionToken}`, "idempotency-key": `approval-${keyHash.slice(0, 40)}` },
            body: JSON.stringify(approvalBody) }));
          existingApproval = { key: proposalKey, baseKey: proposalBaseKey, requester: account, purchaseId, digest: decisionDigest, decision,
            approvalRequestId: String(request.approvalRequestId), approvalDigest: String(request.approvalDigest) as Hash,
            approvalMessage: String(request.approvalMessage), termsDigest: String(request.termsDigest) as Hash, durableStatus: "pending",
            owner: purchasingEnterprise.owner, estimatedRevenue: formatUnits(revenue, 6), amount: formatUnits(amount, 6), serviceId: service.id,
            immediate: purchaseImmediate, input: purchaseInput, inputType, inputHash, evaluatedAt, acceptBy: deadlines.acceptBy,
            deliveryDeadline: deadlines.deliveryDeadline, acceptanceWindow: deadlines.acceptanceWindow, dueDate: deadlines.dueDate };
          setOwnerApprovalRequests(previous => [{ ...request, id: String(request.approvalRequestId), business_id: purchasingEnterprise.id,
            owner_address: purchasingEnterprise.owner, requester_address: account, policy_version: String(policy.version), policy_digest: decisionDigest,
            input_digest: inputHash, input_payload: purchaseInput, reason_code: approvalBody.reasonCode, terms, terms_digest: String(request.termsDigest),
            approval_digest: String(request.approvalDigest), status: "pending" }, ...previous.filter(row => row.id !== String(request.approvalRequestId))] as OwnerApprovalRecord[]);
        }
        if (!existingApproval || existingApproval.digest.toLowerCase() !== decisionDigest.toLowerCase()) throw new Error("Could not persist a durable approval for the current policy result.");
        const durableSignature = existingApproval.approvalSignature ?? existingApproval.signature;
        if (existingApproval.durableStatus !== "approved" || !durableSignature) {
          setPendingControllerApproval({ ...existingApproval, decision, signature: undefined });
          throw new Error(`Durable owner approval request ${existingApproval.approvalRequestId} is pending. Sign in as owner ${short(existingApproval.owner)} to approve; no transaction was submitted.`);
        }
        const approvalMessage = existingApproval.approvalMessage ?? `MERCERY_POLICY_APPROVAL_V1:${existingApproval.approvalDigest}`;
        const recoveredOwner = await recoverMessageAddress({ message: approvalMessage, signature: durableSignature });
        if (recoveredOwner.toLowerCase() !== purchasingEnterprise.owner.toLowerCase()) throw new Error("Stored approval signature does not recover the enterprise owner.");
        if (!isOwner && existingApproval.requester.toLowerCase() !== account.toLowerCase()) throw new Error("Only the requesting operator or enterprise owner may retry these approved terms.");
      }
      const storedIntent = loadJson<PurchaseIntent | null>(intentKey, null);
      if (storedIntent && storedIntent.purchaseId !== purchaseId) throw new Error("Another tab saved this purchase. Retry to recover its original identity.");
      const intent = { purchaseId, evaluatedAt, acceptBy: deadlines.acceptBy, deliveryDeadline: deadlines.deliveryDeadline, acceptanceWindow: deadlines.acceptanceWindow, dueDate: deadlines.dueDate };
      const serializedIntent = JSON.stringify(intent, (_, value) => typeof value === "bigint" ? value.toString() : value);
      const registered = await responseJson(await fetch(intentUrl, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: serializedIntent,
      })) as { intent: Record<string, string> | null };
      if (!registered.intent || Object.entries(JSON.parse(serializedIntent)).some(([key, value]) => registered.intent?.[key] !== value)) {
        throw new Error("The enterprise already saved a different intent for these terms. Retry to recover it before sending.");
      }
      saveJson(intentKey, intent);
      saveJson(purchaseInputStorageKey(account, purchaseId), { input: purchaseInput, inputType, serviceId: service.id, inputHash } satisfies PurchaseInput);
      if (loadJson<PurchaseIntent | null>(intentKey, null)?.purchaseId !== purchaseId || !loadJson<PurchaseInput | null>(purchaseInputStorageKey(account, purchaseId), null)) {
        throw new Error("Enable browser storage to save the purchase intent before submitting it.");
      }
      const hash = await walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "commitPurchaseV2", args: [purchaseId, BigInt(purchasingEnterprise.id), BigInt(creditorId), amount, deadlines.acceptBy, deadlines.deliveryDeadline, deadlines.acceptanceWindow, deadlines.dueDate, serviceHash, inputHash, purchaseImmediate], account });
      saveJson(intentKey, { ...intent, submittedHash: hash });
      const receipt = await confirm("Commit supplier purchase", hash, `${formatTusd8(amount)} · ${purchaseImmediate ? "cash reserved" : "deferred"} · controller ${decisionDigest}`);
      const commit = parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "PurchaseCommitted", strict: false }).find(item => item.address.toLowerCase() === kernelAddress.toLowerCase() && String((item.args as { purchaseId?: string }).purchaseId).toLowerCase() === purchaseId.toLowerCase() && Number((item.args as { debtor?: bigint }).debtor) === purchasingEnterprise.id && Number((item.args as { creditor?: bigint }).creditor) === creditorId && BigInt((item.args as { amount?: bigint }).amount ?? -1n) === amount);
      if (!commit) throw new Error(`Receipt ${hash} did not contain the exact PurchaseCommitted event.`);
      const canonicalBlock = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
      if (receipt.status !== "success" || canonicalBlock.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new Error(`Purchase receipt ${hash} is not canonical and successful.`);
      saveJson(purchaseInputStorageKey(account, purchaseId), { input: purchaseInput, inputType, serviceId: service.id, inputHash } satisfies PurchaseInput);
      setLastControllerDecisionHash(decisionDigest); setPendingControllerApproval(undefined); setControllerHardBlock("");
      setNotice(`Supplier purchase ${purchaseId} committed with the exact ${inputType} input hash ${inputHash}; controller decision ${decisionDigest} is linked to canonical transaction ${hash}.`);
      await loadClearing();
    } catch (error) { setNotice(`Purchase commitment failed: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const approveAndRetryPurchase = async () => {
    const pending = pendingControllerApproval;
    if (!pending || !account) { setNotice("Evaluate a purchase that requires owner approval before signing."); return; }
    if (pending.owner.toLowerCase() !== account.toLowerCase()) { setNotice("Switch to the enterprise owner wallet to approve this exact purchase proposal."); return; }
    if (!pending.approvalRequestId || !pending.approvalDigest) { setNotice("The durable approval request is missing. Re-evaluate the exact purchase while signed in as its requester."); return; }
    if (!window.ethereum) { setNotice("An injected wallet is required to sign the owner approval."); return; }
    try {
      setBusy(true); setNotice("");
      const authenticated = requireSession();
      const message = pending.approvalMessage ?? `MERCERY_POLICY_APPROVAL_V1:${pending.approvalDigest}`;
      const signature = await walletClient().signMessage({ account, message });
      const recovered = await recoverMessageAddress({ message, signature });
      if (recovered.toLowerCase() !== pending.owner.toLowerCase()) throw new Error("Wallet signature did not recover the enterprise owner address.");
      const result = await responseJson(await fetch(api(`/v1/approvals/${encodeURIComponent(pending.approvalRequestId)}/approve`), {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${authenticated.sessionToken}`, "idempotency-key": `approve-${pending.approvalRequestId}` },
        body: JSON.stringify({ approvalDigest: pending.approvalDigest, signature })
      }));
      if (result.status !== "approved" || String(result.approvalSignature).toLowerCase() !== signature.toLowerCase()) throw new Error("Worker did not persist the owner-signed approval.");
      const approved = { ...pending, signature, approvalSignature: signature, durableStatus: "approved" as const };
      setPendingControllerApproval(approved);
      setOwnerApprovalRequests(previous => previous.map(row => row.id === pending.approvalRequestId
        ? { ...row, status: "approved", approver_address: account, approval_signature: signature } : row));
      setBusy(false);
      await createPurchase(approved);
    } catch (error) { setNotice(`Owner approval failed: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const runSupplierService = async (purchaseId: Hash) => {
    if (!session?.sessionToken || !account) { setNotice("Sign in with a debtor or supplier participant wallet before running supplier work."); return; }
    const purchase = obligations.find(row => row.id.toLowerCase() === purchaseId.toLowerCase());
    if (!purchase || purchase.status !== 2) { setNotice("Supplier work can run only after the purchase is accepted by its supplier."); return; }
    if (!canActFor(purchase.debtor) && !canActFor(purchase.creditor)) { setNotice("Only an authenticated debtor or supplier owner/operator can run this purchase workflow."); return; }
    const saved = loadJson<PurchaseInput | null>(purchaseInputStorageKey(account, purchaseId), null);
    const payload = saved ?? (purchaseInput.trim() && selectedService && keccak256(stringToHex(purchaseInput)).toLowerCase() === purchase.inputHash.toLowerCase()
      ? { input: purchaseInput, inputType: inputTypeOf(purchaseInput), serviceId: selectedService.id, inputHash: purchase.inputHash } satisfies PurchaseInput
      : null);
    if (!payload) { setNotice("This participant browser does not have the committed input. Enter the same CSV/JSON payload in the supplier input field; the API will verify its on-chain hash before running work."); return; }
    if (keccak256(stringToHex(payload.input)).toLowerCase() !== purchase.inputHash.toLowerCase()
      || keccak256(stringToHex(payload.serviceId)).toLowerCase() !== purchase.serviceId.toLowerCase()
      || payload.inputHash.toLowerCase() !== purchase.inputHash.toLowerCase()) {
      setNotice("Saved supplier input or service does not match the immutable purchase terms."); return;
    }
    setBusy(true); setNotice("");
    try {
      const authenticated = requireSession();
      if (authenticated.walletAddress.toLowerCase() !== account.toLowerCase()) throw new Error("Session wallet no longer matches the connected participant.");
      const requestBody = { purchaseId, input: payload.input, inputType: payload.inputType };
      const headers = { "content-type": "application/json", authorization: `Bearer ${authenticated.sessionToken}`, "idempotency-key": `purchase-${purchaseId.slice(2).toLowerCase()}` };
      const started = await responseJson(await fetch(api("/v1/jobs/purchase"), { method: "POST", headers, body: JSON.stringify(requestBody) }));
      if (String(started.purchaseId ?? "").toLowerCase() !== purchaseId.toLowerCase()) throw new Error("Worker returned a different purchase ID for this supplier job.");
      setNotice(`Supplier job ${String(started.jobId ?? "")} is ${String(started.state ?? "processing")}; checking its canonical delivery and protected artifacts.`);
      let workflow: Record<string, unknown> = started;
      for (let attempt = 0; attempt < 24; attempt++) {
        workflow = await responseJson(await fetch(api(`/v1/purchases/${purchaseId}/workflow`), { headers: { authorization: `Bearer ${authenticated.sessionToken}` } }));
        if (workflow.state === "completed") break;
        if (attempt < 23) await new Promise(resolve => window.setTimeout(resolve, Math.max(750, Number(workflow.retryAfterSeconds ?? 2) * 500)));
      }
      if (workflow.state !== "completed") throw new Error(`Supplier workflow remains ${String(workflow.state ?? "pending")} (${String(workflow.deliveryStatus ?? started.deliveryStatus ?? "delivery pending")}). The original job is durable; retry this same purchase to resume it without changing its input or idempotency key.`);
      const expectedInputDigest = await sha256Hex(payload.input);
      const inputDigest = String(workflow.inputDigest ?? "").replace(/^0x/i, "").toLowerCase();
      const outputDigest = String(workflow.outputDigest ?? "").replace(/^0x/i, "").toLowerCase();
      const delivery = workflow.delivery as Record<string, unknown> | undefined;
      if (String(workflow.purchaseId).toLowerCase() !== purchaseId.toLowerCase() || String(workflow.serviceId) !== payload.serviceId
        || inputDigest !== expectedInputDigest.toLowerCase() || !/^[0-9a-f]{64}$/.test(outputDigest)) throw new Error("Completed supplier job does not match the exact committed purchase input, service, and output digests.");
      if (!delivery || delivery.canonical !== true || delivery.eventName !== "PurchaseDelivered" || !/^0x[0-9a-fA-F]{64}$/.test(String(delivery.transactionHash ?? ""))) throw new Error("Supplier workflow has no independently verifiable canonical PurchaseDelivered receipt.");
      const txHash = String(delivery.transactionHash) as Hash;
      const [receipt, rpcChainId, onchainRaw] = await Promise.all([
        publicClient.getTransactionReceipt({ hash: txHash }), publicClient.getChainId(),
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "purchases", args: [purchaseId] }) as Promise<readonly unknown[]>
      ]);
      const deliveryLogIndex = Number(delivery.logIndex);
      const deliveryHash = `0x${outputDigest}` as Hash;
      const event = parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "PurchaseDelivered", strict: false }).find(row =>
        Number((row as unknown as { logIndex?: number }).logIndex) === deliveryLogIndex
        && String((row.args as { purchaseId?: string }).purchaseId).toLowerCase() === purchaseId.toLowerCase()
        && String((row.args as { deliveryHash?: string }).deliveryHash).toLowerCase() === deliveryHash.toLowerCase());
      const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
      if (rpcChainId !== chain.id || receipt.status !== "success" || receipt.transactionHash.toLowerCase() !== txHash.toLowerCase()
        || String(receipt.blockHash).toLowerCase() !== String(delivery.blockHash).toLowerCase() || block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()
        || Number(onchainRaw[16]) !== 3 || String(onchainRaw[10]).toLowerCase() !== deliveryHash.toLowerCase() || !event) {
        throw new Error("Worker delivery receipt, exact PurchaseDelivered event, canonical block, and on-chain purchase state do not reconcile.");
      }
      const artifactList = Array.isArray(workflow.artifacts) ? workflow.artifacts as Array<Record<string, unknown>> : [];
      const resultArtifact = artifactList.find(item => String(item.id).endsWith(":result") || String(item.contentType) === "application/json");
      const artifactUrl = String(resultArtifact?.artifactUrl ?? "");
      if (!artifactUrl) throw new Error("Completed supplier workflow has no protected result artifact URL.");
      const stored = await responseJson(await fetch(api(artifactUrl), { headers: { authorization: `Bearer ${authenticated.sessionToken}` } }));
      const content = String(stored.content ?? "");
      if (!content || (await sha256Hex(content)).toLowerCase() !== String(stored.digest ?? "").replace(/^0x/i, "").toLowerCase()) throw new Error("Protected supplier result artifact content does not match its returned SHA-256 digest.");
      let summary: Record<string, unknown>;
      try { summary = JSON.parse(content) as Record<string, unknown>; } catch { throw new Error("Protected supplier result artifact is not valid JSON."); }
      if (String(summary.purchaseId).toLowerCase() !== purchaseId.toLowerCase() || String(summary.serviceId) !== payload.serviceId
        || String(summary.inputDigest).replace(/^0x/i, "").toLowerCase() !== expectedInputDigest.toLowerCase()
        || String(summary.outputDigest).replace(/^0x/i, "").toLowerCase() !== outputDigest) throw new Error("Protected artifact metadata does not match the completed supplier workflow.");
      const item: StoredArtifact = { jobId: String(workflow.jobId ?? started.jobId ?? ""), artifactId: String(stored.artifactId ?? resultArtifact?.id ?? ""),
        createdAt: String(stored.createdAt ?? new Date().toISOString()), outputDigest: deliveryHash, artifact: { ...summary, committedInputHash: purchase.inputHash },
        serviceId: payload.serviceId, purchaseId, purchaseInputHash: purchase.inputHash };
      if (!item.jobId) throw new Error("Worker completed without returning a durable supplier job ID.");
      setArtifacts(previous => { const next = [item, ...previous.filter(row => row.purchaseId?.toLowerCase() !== purchaseId.toLowerCase())].slice(0, 50); saveJson(artifactStorageKey(account), next); return next; });
      addTx({ kind: "Canonical supplier delivery", hash: txHash, submittedAt: String(workflow.updatedAt ?? new Date().toISOString()), state: "confirmed",
        note: `${purchaseId} · input ${expectedInputDigest} · output ${deliveryHash}`, trackedState: "succeeded",
        trackedReceipt: { canonical: true, receiptStatus: "success", blockNumber: Number(delivery.blockNumber), confirmations: Number(delivery.confirmations ?? 1), sender: String(receipt.from) } });
      setNotice(`Supplier job ${item.jobId} completed. Exact input digest, protected artifact, canonical PurchaseDelivered receipt ${txHash}, and on-chain delivery hash ${deliveryHash} match. The debtor may now accept.`);
      await loadClearing();
    } catch (error) { setNotice(`Supplier service failed: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const purchaseAction = async (id: Hash, action: "acceptPurchase" | "acceptDeliveredPurchase" | "cancelPendingPurchase" | "expirePendingPurchase" | "proposeMutualResolution" | "approveMutualResolution") => {
    if (!account) { setNotice("Connect the owner or authorized operator wallet for this purchase action."); return; }
    if (!networkOk || !kernelV2Ready) { setNotice("Connect to the active CommerceKernel on Aevum before changing a purchase."); return; }
    try {
      const before = obligations.find(row => row.id.toLowerCase() === id.toLowerCase());
      if (!before) throw new Error("Refresh purchases before submitting an action.");
      if (action === "acceptDeliveredPurchase") {
        const artifact = artifactForPurchase(before);
        if (!artifact || before.status !== 3 || artifact.outputDigest.toLowerCase() !== before.deliveryHash.toLowerCase()) {
          throw new Error("Debtor acceptance is disabled until the durable supplier job, exact input/output digests, and canonical PurchaseDelivered receipt are verified for this purchase.");
        }
      }
      const [debtorVault, creditorVault] = await Promise.all([
        publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "vaultOf", args: [BigInt(before.debtor)] }),
        publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "vaultOf", args: [BigInt(before.creditor)] })
      ]);
      const [debtorBalanceBefore, creditorBalanceBefore] = await Promise.all([
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [debtorVault] }),
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [creditorVault] })
      ]);
      let hash: Hash | undefined;
      let resolutionAmount = 0n;
      if (action === "proposeMutualResolution" || action === "approveMutualResolution") {
        resolutionAmount = parseUnits(resolutionPayment || "0", 6);
        if (resolutionAmount > before.amount) throw new Error("Resolution payment cannot exceed the accepted obligation.");
        hash = await execute(action === "proposeMutualResolution" ? "Propose mutual resolution" : "Approve mutual resolution", () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: action, args: [id, resolutionAmount], account }));
      } else {
        hash = await execute(action, () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: action, args: [id], account }));
      }
      if (!hash) return;
      const receipt = await publicClient.getTransactionReceipt({ hash });
      const canonicalBlock = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
      if (receipt.status !== "success" || canonicalBlock.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new Error("Purchase transaction receipt is not successful and canonical.");
      const afterRaw = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "purchases", args: [id] }) as readonly unknown[];
      const afterStatus = Number(afterRaw[16]);
      let eventVerified = false;
      let transferAmount = 0n;
      if (action === "acceptPurchase") {
        eventVerified = afterStatus === 2;
      } else if (action === "acceptDeliveredPurchase") {
        if (before.immediate) {
          eventVerified = afterStatus === 5 && parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "DirectSettlement", strict: false }).some(row => String((row.args as { obligationId?: string }).obligationId).toLowerCase() === id.toLowerCase() && BigInt((row.args as { amount?: bigint }).amount ?? -1n) === before.amount);
          transferAmount = before.amount;
        } else {
          eventVerified = afterStatus === 4 && parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "ObligationAccepted", strict: false }).some(row => String((row.args as { obligationId?: string }).obligationId).toLowerCase() === id.toLowerCase() && BigInt((row.args as { amount?: bigint }).amount ?? -1n) === before.amount);
        }
      } else if (action === "cancelPendingPurchase" || action === "expirePendingPurchase") {
        eventVerified = afterStatus === 7 && parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "PurchaseCancelled", strict: false }).some(row => String((row.args as { purchaseId?: string }).purchaseId).toLowerCase() === id.toLowerCase() && BigInt((row.args as { releasedExposure?: bigint }).releasedExposure ?? -1n) === before.amount && BigInt((row.args as { releasedReserve?: bigint }).releasedReserve ?? -1n) === before.reservedAmount);
      } else if (action === "proposeMutualResolution" || action === "approveMutualResolution") {
        const resolution = BigInt(afterRaw[12] as bigint);
        const debtorApproved = Boolean(afterRaw[14]);
        const creditorApproved = Boolean(afterRaw[15]);
        if (action === "proposeMutualResolution") eventVerified = afterStatus === 4 && resolution === resolutionAmount && (debtorApproved || creditorApproved);
        else if (afterStatus === 8) {
          eventVerified = parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "PurchaseResolved", strict: false }).some(row => String((row.args as { purchaseId?: string }).purchaseId).toLowerCase() === id.toLowerCase() && BigInt((row.args as { payment?: bigint }).payment ?? -1n) === resolutionAmount && BigInt((row.args as { discharged?: bigint }).discharged ?? -1n) === before.amount);
          transferAmount = resolutionAmount;
        } else eventVerified = afterStatus === 4 && resolution === resolutionAmount && (debtorApproved || creditorApproved);
      }
      const tokenTransfers = parseEventLogs({ abi: transferEventAbi, logs: receipt.logs, eventName: "Transfer", strict: false }).filter(row => row.address.toLowerCase() === addresses.token.toLowerCase());
      const matchingTransfer = tokenTransfers.some(row => String((row.args as { from?: string }).from).toLowerCase() === String(debtorVault).toLowerCase() && String((row.args as { to?: string }).to).toLowerCase() === String(creditorVault).toLowerCase() && BigInt((row.args as { value?: bigint }).value ?? -1n) === transferAmount);
      const [debtorBalanceAfter, creditorBalanceAfter] = await Promise.all([
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [debtorVault] }),
        publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [creditorVault] })
      ]);
      if (!eventVerified) throw new Error("Receipt did not reconcile the expected purchase state and event.");
      if (transferAmount > 0n && (!matchingTransfer || debtorBalanceBefore - debtorBalanceAfter !== transferAmount || creditorBalanceAfter - creditorBalanceBefore !== transferAmount)) throw new Error("Receipt transfer logs and actual business vault balance changes do not match the expected tUSD8 payment.");
      if (transferAmount === 0n && (debtorBalanceBefore !== debtorBalanceAfter || creditorBalanceBefore !== creditorBalanceAfter)) throw new Error("A non-payment purchase action unexpectedly changed participant token balances.");
      addTx({ kind: action, hash, submittedAt: new Date().toISOString(), state: "confirmed", note: id, trackedReceipt: { canonical: true, receiptStatus: "success", blockNumber: Number(receipt.blockNumber), confirmations: 1, sender: account } });
      setNotice("Purchase action " + action + " verified from canonical receipt " + hash + "; resulting status " + afterStatus + (transferAmount ? "; exact transfer " + formatTusd8(transferAmount) : "; no token transfer expected") + ".");
      await loadClearing();
    } catch (error) { setNotice("Purchase action failed: " + getError(error)); }
  };

  const loadClearing = async () => {
    if (!kernelV2Ready) { setNotice("Purchase and clearing getters are not present at the configured kernel address yet."); return; }
    setBusy(true); setNotice("");
    try {
      const logs = await kernelLogsSinceDeployment();
      const parsed = parseEventLogs({ abi: workspaceKernelAbi, logs, strict: false }) as unknown as Array<{ eventName: string; blockNumber: bigint | null; transactionHash?: Hash; args: Record<string, unknown> }>;
      const rows = parsed.filter(row => ["PurchaseCommitted", "ObligationAccepted", "PurchaseDelivered", "PurchaseCancelled", "PurchaseResolved", "DirectSettlement", "BatchApproved", "BatchRevoked", "BatchExecuted"].includes(row.eventName));
      setChainRecords(rows.map(row => ({ ...row, blockNumber: row.blockNumber ?? 0n })));
      const commits = rows.filter(row => row.eventName === "PurchaseCommitted");
      const active = await Promise.all(commits.map(async row => {
        const id = String(row.args.purchaseId) as Hash;
        const record = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "purchases", args: [id] }) as readonly unknown[];
        const status = Number(record[16]);
        if (status < 1 || status > 4) return undefined;
        return {
          id, debtor: Number(record[0]), creditor: Number(record[1]), amount: BigInt(record[2] as bigint), dueDate: BigInt(record[3] as bigint),
          acceptBy: BigInt(record[4] as bigint), deliveryDeadline: BigInt(record[5] as bigint), acceptanceDeadline: BigInt(record[6] as bigint),
          acceptanceWindow: BigInt(record[7] as bigint), serviceId: String(record[8]) as Hash, inputHash: String(record[9]) as Hash,
          deliveryHash: String(record[10]) as Hash, reservedAmount: BigInt(record[11] as bigint), resolutionAmount: BigInt(record[12] as bigint),
          immediate: Boolean(record[13]), debtorResolutionApproved: Boolean(record[14]), creditorResolutionApproved: Boolean(record[15]), status
        };
      }));
      const unique = new Map<string, Purchase>();
      active.filter((row): row is Purchase => Boolean(row)).forEach(row => unique.set(row.id.toLowerCase(), row));
      const list = [...unique.values()].sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
      setObligations(list);
      setNotice(`Loaded ${list.length} active supplier purchases from committed, delivered, and accepted contract states.`);
    } catch (error) { setNotice(`Could not reconcile clearing obligations: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const readBatchFacts = async (ids: Hash[], hash: Hash) => {
    const participants = [...new Set(obligations.filter(row => ids.some(id => id.toLowerCase() === row.id.toLowerCase())).flatMap(row => [row.debtor, row.creditor]))].sort((a, b) => a - b);
    const facts = await Promise.all(participants.map(async businessId => {
      const [approved, approvalEpoch, business] = await Promise.all([
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "batchApprovals", args: [hash, BigInt(businessId)] }),
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "batchApprovalEpoch", args: [hash, BigInt(businessId)] }),
        publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "businesses", args: [BigInt(businessId)] })
      ]);
      const currentEpoch = BigInt((business as readonly unknown[])[10] as bigint);
      return [businessId, { approved, stale: approved && approvalEpoch !== currentEpoch, recordedEpoch: approvalEpoch }] as const;
    }));
    const mapped = Object.fromEntries(facts) as Record<number, BatchApprovalFact>;
    setBatchApprovalFacts(mapped);
    return { participants, facts: mapped };
  };

  const calculateBatch = async () => {
    if (!selectedObligations.length) { setNotice("Select at least one accepted obligation."); return; }
    try {
      if (!/^0x[0-9a-fA-F]{64}$/.test(batchSalt) || BigInt(batchExpiry) <= BigInt(Math.floor(Date.now() / 1000)) || BigInt(batchExpiry) > (1n << 64n) - 1n) throw new Error("Expiry or shared salt is invalid.");
      const ids = sortedSelectedObligations;
      if (new Set(ids.map(id => id.toLowerCase())).size !== ids.length || ids.some(id => !obligations.some(row => row.id.toLowerCase() === id.toLowerCase() && row.status === 4))) throw new Error("Every batch ID must be unique and currently accepted.");
      const hash = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "hashBatch", args: [ids, BigInt(batchExpiry), batchSalt] });
      await readBatchFacts(ids, hash);
      setBatchHash(hash); setBatchCalculationKey(currentBatchCalculationKey); setNotice(`Batch hash computed by the contract: ${hash}. Every participant's owner approval and revocation epoch was read from Aevum.`);
    } catch (error) { setBatchHash(undefined); setBatchCalculationKey(""); setNotice(`Batch terms are invalid: ${getError(error)}`); }
  };

  const batchAction = async (action: "approveBatch" | "revokeBatch" | "executeBatch") => {
    if (!account || !selectedObligations.length) { setNotice("Connect a registered owner wallet and select accepted obligations."); return; }
    try {
      if (!/^0x[0-9a-fA-F]{64}$/.test(batchSalt) || BigInt(batchExpiry) <= BigInt(Math.floor(Date.now() / 1000))) throw new Error("Batch has an invalid or expired salt/deadline.");
      const ids = sortedSelectedObligations;
      if (new Set(ids.map(id => id.toLowerCase())).size !== ids.length || ids.some(id => !obligations.some(row => row.id.toLowerCase() === id.toLowerCase() && row.status === 4))) throw new Error("Every batch ID must be unique and currently accepted.");
      const hash = await publicClient.readContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "hashBatch", args: [ids, BigInt(batchExpiry), batchSalt] });
      const { participants, facts } = await readBatchFacts(ids, hash);
      if (!ownedBusinessId || !participants.includes(ownedBusinessId) || enterprises.find(item => item.id === ownedBusinessId)?.owner.toLowerCase() !== account.toLowerCase()) throw new Error("Batch approval or revocation must be signed by a participant owner wallet, not an operator.");
      if (action === "revokeBatch" && !facts[ownedBusinessId]?.approved) throw new Error("This owner has no active approval for the current exact batch hash.");
      if (action === "executeBatch") {
        const missing = participants.filter(id => !facts[id]?.approved || facts[id]?.stale);
        if (missing.length) throw new Error(`Execution blocked: missing or revoked consent from ${missing.map(businessName).join(", ")}.`);
      }
      setBatchHash(hash); setBatchCalculationKey(currentBatchCalculationKey);
      if (action !== "executeBatch") {
        const transaction = action === "revokeBatch"
          ? () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "revokeBatch", args: [hash], account })
          : () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "approveBatch", args: [ids, BigInt(batchExpiry), batchSalt], account });
        const txHash = await execute(action === "revokeBatch" ? "Revoke batch consent" : "Approve batch as participant owner", transaction, hash);
        if (txHash) {
          const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
          const event = parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: action === "revokeBatch" ? "BatchRevoked" : "BatchApproved", strict: false }).find(row => String((row.args as { batchHash?: string }).batchHash).toLowerCase() === hash.toLowerCase() && Number((row.args as { businessId?: bigint }).businessId) === ownedBusinessId);
          if (!event) throw new Error(`Receipt ${txHash} did not contain the exact ${action} event for this owner and batch hash.`);
          await calculateBatch();
        }
        return;
      }
      const beforeVaults = await Promise.all(participants.map(async businessId => {
        const vault = await publicClient.readContract({ address: kernelAddress, abi: kernelAbi, functionName: "vaultOf", args: [BigInt(businessId)] });
        const balance = await publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [vault] });
        return { businessId, vault, balance, net: obligations.filter(row => ids.some(id => id.toLowerCase() === row.id.toLowerCase())).reduce((sum, row) => sum + (row.creditor === businessId ? row.amount : 0n) - (row.debtor === businessId ? row.amount : 0n), 0n) };
      }));
      const gross = obligations.filter(row => ids.some(id => id.toLowerCase() === row.id.toLowerCase())).reduce((sum, row) => sum + row.amount, 0n);
      const residual = beforeVaults.reduce((sum, row) => sum + (row.net < 0n ? -row.net : 0n), 0n);
      const txHash = await execute("Execute atomic multilateral settlement", () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "executeBatch", args: [ids, BigInt(batchExpiry), batchSalt], account }), `${formatTusd8(gross)} gross · ${formatTusd8(residual)} residual`);
      if (!txHash) return;
      const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
      const batchEvent = parseEventLogs({ abi: workspaceKernelAbi, logs: receipt.logs, eventName: "BatchExecuted", strict: false }).find(row => String((row.args as { batchHash?: string }).batchHash).toLowerCase() === hash.toLowerCase() && BigInt((row.args as { gross?: bigint }).gross ?? -1n) === gross && BigInt((row.args as { residual?: bigint }).residual ?? -1n) === residual);
      const transferLogs = parseEventLogs({ abi: transferEventAbi, logs: receipt.logs, eventName: "Transfer", strict: false }).filter(log => log.address.toLowerCase() === addresses.token.toLowerCase());
      const transfers = transferLogs.filter(log => beforeVaults.some(row => String((log.args as { from?: string }).from).toLowerCase() === String(row.vault).toLowerCase()) && beforeVaults.some(row => String((log.args as { to?: string }).to).toLowerCase() === String(row.vault).toLowerCase()));
      const transferVolume = transfers.reduce((sum, log) => sum + BigInt((log.args as { value: bigint }).value), 0n);
      const afterVaults = await Promise.all(beforeVaults.map(async row => ({ ...row, after: await publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [row.vault] }) })));
      if (!batchEvent || transferVolume !== residual || afterVaults.some(row => row.after - row.balance !== row.net)) throw new Error(`Batch receipt ${txHash} failed independent gross/residual, actual transfer-volume, or participant balance reconciliation.`);
      const canonicalBlock = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
      if (receipt.status !== "success" || canonicalBlock.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new Error(`Batch receipt ${txHash} is not successful and canonical.`);
      addTx({ kind: "Atomic clearing batch", hash: txHash, submittedAt: new Date().toISOString(), state: "confirmed", note: `${formatTusd8(gross)} gross; ${formatTusd8(residual)} transfers`, trackedReceipt: { canonical: true, receiptStatus: "success", blockNumber: Number(receipt.blockNumber), confirmations: 1, sender: account } });
      setNotice(`Atomic batch ${hash} verified: gross ${formatTusd8(gross)}, residual transfers ${formatTusd8(residual)}, event/log volume ${formatTusd8(transferVolume)}, and each participant vault balance change matched its net obligation.`);
      await loadClearing();
    } catch (error) { setNotice(`Batch action failed: ${getError(error)}`); }
  };

  const directSettle = async (id: Hash) => {
    if (!account) return;
    await execute("Direct obligation settlement", () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "settleDirect", args: [id], account }));
    await loadClearing();
  };

  const loadFinancialWorkspace = async (showNotice = true) => {
    if (!account || !ownedBusinessId || !activeEnterprise || activeEnterprise.owner.toLowerCase() !== account.toLowerCase()) {
      throw new Error("Connect the registered enterprise owner wallet. Financial records are tenant-isolated to that owner.");
    }
    const authenticated = requireSession();
    if (authenticated.walletAddress.toLowerCase() !== activeEnterprise.owner.toLowerCase()) throw new Error("Sign in with the enterprise owner wallet before loading financial records.");
    const headers = { authorization: `Bearer ${authenticated.sessionToken}` };
    const suffix = `?businessId=${activeEnterprise.id}`;
    const [headResponse, recordsResponse, reportResponse] = await Promise.all([
      fetch(api(`/v1/financial/head${suffix}`), { headers }),
      fetch(api(`/v1/financial/records${suffix}`), { headers }),
      fetch(api(`/v1/financial/report${suffix}`), { headers })
    ]);
    const [headBody, recordsBody, reportBody] = await Promise.all([responseJson(headResponse), responseJson(recordsResponse), responseJson(reportResponse)]);
    const head = headBody as unknown as FinancialHead;
    const records = Array.isArray(recordsBody.records) ? recordsBody.records as FinancialRecord[] : [];
    const report = reportBody as unknown as FinancialReport;
    const ordered = [...records].sort((a, b) => Number(a.sequence) - Number(b.sequence));
    const chain = await verifyDecisionChain(ordered.map(row => row.payload).filter(Boolean) as never[]);
    if (ordered.length !== records.length) throw new Error("Financial API returned a record without its signed decision payload.");
    setFinancialHead(head); setFinancialRecords(records); setFinancialReportData(report); setFinancialChainValid(chain.valid);
    if (!chain.valid) throw new Error(`Financial decision chain verification failed at record ${chain.index ?? "unknown"}: ${chain.reason ?? "invalid chain"}.`);
    if (showNotice) setNotice(`Loaded financial head ${head.sequence} for enterprise ${head.businessId}; verified ${records.length} signed decision record(s), ${report.journalLineCount} journal line(s), and ${report.totals.balanced ? "balanced" : "unbalanced"} report totals.`);
    return { head, records, report };
  };

  const refreshFinancialWorkspace = async () => {
    setBusy(true); setNotice("");
    try { await loadFinancialWorkspace(); }
    catch (error) { setNotice(`Financial report unavailable: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const createFinancialRecord = async () => {
    setBusy(true); setNotice("");
    try {
      if (!account || !activeEnterprise || activeEnterprise.owner.toLowerCase() !== account.toLowerCase()) throw new Error("Only the connected enterprise owner may sign its financial decision record.");
      const authenticated = requireSession();
      if (authenticated.walletAddress.toLowerCase() !== activeEnterprise.owner.toLowerCase()) throw new Error("Sign in with the enterprise owner wallet before creating a financial record.");
      const source = chainRecords.find(row => chainRecordKey(row) === financialEventSelection);
      if (!source?.transactionHash || source.logIndex === undefined) throw new Error("Select a decoded financial event with its transaction hash and log index.");
      if (!financialEventNames.has(source.eventName)) throw new Error("This kernel event is not supported by the financial record API.");
      if (financialRecords.some(row => String(row.source_tx).toLowerCase() === source.transactionHash!.toLowerCase() && Number(row.source_log_index) === source.logIndex)) throw new Error("This exact chain event already has a financial record for the enterprise.");
      const amount = financialEventAmount(source);
      if (amount <= 0n) throw new Error("Zero-value events cannot produce a balanced financial journal.");
      const [receipt, rpcChainId] = await Promise.all([
        publicClient.getTransactionReceipt({ hash: source.transactionHash }),
        publicClient.getChainId()
      ]);
      if (rpcChainId !== chain.id || receipt.status !== "success" || receipt.transactionHash.toLowerCase() !== source.transactionHash.toLowerCase()) throw new Error("The selected transaction has no successful Aevum receipt.");
      const exactLog = receipt.logs.find(row => Number(row.logIndex) === source.logIndex && row.address.toLowerCase() === kernelAddress.toLowerCase());
      if (!exactLog) throw new Error("The selected kernel event is absent from its transaction receipt.");
      const exactParsed = parseEventLogs({ abi: workspaceKernelAbi, logs: [exactLog], strict: false }).find(row => row.eventName === source.eventName);
      if (!exactParsed) throw new Error("The selected event log does not decode to the displayed kernel event.");
      const canonicalBlock = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
      if (canonicalBlock.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new Error("The selected transaction receipt is not canonical at its block.");
      const exactSource: ChainRecord = { ...source, args: exactParsed.args as Record<string, unknown> };
      const exactAmount = financialEventAmount(exactSource);
      const entries = [
        { account: financialDebitAccount.trim(), direction: "debit" as const, amountUnits: exactAmount.toString(), category: financialCategory.trim() },
        { account: financialCreditAccount.trim(), direction: "credit" as const, amountUnits: exactAmount.toString(), category: financialCategory.trim() }
      ];
      if (!entries[0].account || !entries[1].account || entries[0].account === entries[1].account || !financialReasonCode.trim() || !financialPolicyVersion.trim()) throw new Error("Use distinct debit and credit accounts, a policy version, and a reason code.");
      const digestMaterial = JSON.stringify({ chainId: chain.id, transactionHash: source.transactionHash.toLowerCase(), logIndex: source.logIndex, eventName: source.eventName, event: exactSource.args }, (_, value) => typeof value === "bigint" ? value.toString() : value);
      const inputDigest = `0x${await sha256Hex(digestMaterial)}` as Hash;
      const headResponse = await fetch(api(`/v1/financial/head?businessId=${activeEnterprise.id}`), { headers: { authorization: `Bearer ${authenticated.sessionToken}` } });
      const head = await responseJson(headResponse) as unknown as FinancialHead;
      if (head.ownerAddress.toLowerCase() !== activeEnterprise.owner.toLowerCase()) throw new Error("Financial head owner does not match this connected enterprise owner.");
      const action = { kind: "balanced_journal_for_canonical_event", eventName: source.eventName, memo: financialMemo.trim(), ...(controllerDecision ? { controllerDecisionStatus: controllerDecision.status, controllerDecisionRules: controllerDecision.rules } : {}) };
      const entriesJson = entries.map(entry => ({ ...entry }));
      const decisionBody = {
        enterpriseId: String(activeEnterprise.id), sequence: head.sequence + 1, previousHash: head.lastHash,
        recordedAt: Math.floor(Date.now() / 1000),
        policy: { version: financialPolicyVersion.trim(), reasonCode: financialReasonCode.trim() },
        input: { digest: inputDigest.toLowerCase(), chainId: chain.id, kernel: kernelAddress.toLowerCase(), transactionHash: source.transactionHash.toLowerCase(),
          blockNumber: Number(BigInt(receipt.blockNumber)), blockHash: receipt.blockHash.toLowerCase(), logIndex: source.logIndex, eventName: source.eventName, event: exactSource.args },
        action,
        outcome: { asset: addresses.token.toLowerCase(), decimals: 6, amountUnits: exactAmount.toString(), entries: entriesJson }
      };
      const unsigned = await createDecisionRecord(decisionBody as never);
      const signature = await walletClient().signMessage({ account, message: decisionSignaturePayload({ payloadHash: unsigned.payloadHash }) });
      const requestBody = {
        businessId: activeEnterprise.id, transactionHash: source.transactionHash.toLowerCase(), logIndex: source.logIndex,
        previousHash: head.lastHash, recordedAt: decisionBody.recordedAt,
        decision: { policyVersion: financialPolicyVersion.trim(), inputDigest, reasonCode: financialReasonCode.trim(), action },
        entries, signature
      };
      const keyMaterial = JSON.stringify(requestBody, (_, value) => typeof value === "bigint" ? value.toString() : value);
      const idempotencyKey = `financial-${(await sha256Hex(keyMaterial)).slice(0, 48)}`;
      const response = await fetch(api("/v1/financial/records"), {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${authenticated.sessionToken}`, "idempotency-key": idempotencyKey },
        body: JSON.stringify(requestBody)
      });
      const result = await responseJson(response);
      if (response.status === 202) throw new Error(`Financial record ${String(result.decisionId ?? "")} is still processing. Retry this same source event to resume idempotently.`);
      const chainBinding = result.chainBinding as { canonical?: unknown; transactionHash?: unknown; logIndex?: unknown } | undefined;
      if (chainBinding && (chainBinding.canonical !== true || String(chainBinding.transactionHash).toLowerCase() !== source.transactionHash.toLowerCase() || Number(chainBinding.logIndex) !== source.logIndex)) throw new Error("Worker response does not bind this decision to the selected canonical receipt event.");
      await loadFinancialWorkspace(false);
      setNotice(`Signed financial record ${String(result.recordHash ?? "")} saved for ${source.eventName}; canonical Aevum event ${source.transactionHash} is linked in the journal.`);
    } catch (error) { setNotice(`Financial record failed: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const loadIndexedRecords = async () => {
    setBusy(true);
    try {
      const data = await responseJson(await fetch(api("/v1/chain/kernel-events"), { cache: "no-store" }));
      const checkpoint = data.checkpoint as { to_block: number; block_hash: Hash } | null;
      if (!checkpoint) throw new Error("The event index is still syncing.");
      const block = await publicClient.getBlock({ blockNumber: BigInt(checkpoint.to_block) });
      if (block.hash !== checkpoint.block_hash) throw new Error("The index checkpoint changed. Retry after reconciliation.");
      const rows = data.logs as { address: Address; data: Hex; topics: [Hex, ...Hex[]]; blockNumber: Hex; blockHash: Hash; transactionIndex: Hex; logIndex: Hex; transactionHash: Hash }[];
      const logs = rows.filter(row => row.address.toLowerCase() === kernelAddress.toLowerCase()).map(row => ({
        ...row, blockNumber: BigInt(row.blockNumber), transactionIndex: Number(BigInt(row.transactionIndex)),
        logIndex: Number(BigInt(row.logIndex)), removed: false,
      }));
      const parsed = parseEventLogs({ abi: workspaceKernelAbi, logs, strict: false });
      setChainRecords(parsed.map(row => ({
        eventName: row.eventName, blockNumber: row.blockNumber, logIndex: row.logIndex,
        transactionHash: row.transactionHash, args: row.args as unknown as Record<string, unknown>,
      })));
      setNotice(`Loaded ${parsed.length} recent indexed events through verified block ${checkpoint.to_block}.`);
    } catch (error) { setNotice(`Could not load indexed records. ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const loadRecords = async () => {
    setBusy(true); setNotice("");
    try {
      const logs = await kernelLogsSinceDeployment();
      const parsed = parseEventLogs({ abi: workspaceKernelAbi, logs, strict: false }) as unknown as Array<{ eventName: string; blockNumber: bigint | null; transactionHash?: Hash; args: Record<string, unknown> }>;
      setChainRecords(parsed.map(row => ({ eventName: row.eventName, blockNumber: row.blockNumber ?? 0n, logIndex: Number((row as unknown as { logIndex?: number }).logIndex ?? -1), transactionHash: row.transactionHash, args: row.args })).reverse());
      setNotice(`Loaded ${parsed.length} decodable kernel event records from deployment block ${deploymentBlock}.`);
    } catch (error) { setNotice(`Could not load on-chain records: ${getError(error)}`); }
    finally { setBusy(false); }
  };

  const downloadArtifact = (item: StoredArtifact) => {
    const blob = new Blob([JSON.stringify(item.artifact, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const anchor = document.createElement("a");
    anchor.href = url; anchor.download = `mercery-${item.jobId}.json`; anchor.click(); URL.revokeObjectURL(url);
  };

  const downloadFinancialReport = () => {
    if (!financialReportData || !financialHead) return;
    const blob = new Blob([JSON.stringify({ head: financialHead, records: financialRecords, report: financialReportData }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const anchor = document.createElement("a");
    anchor.href = url; anchor.download = `mercery-enterprise-${financialReportData.businessId}-financial-report.json`; anchor.click(); URL.revokeObjectURL(url);
  };

  const restoreOwnerApprovalRequest = (request: OwnerApprovalRecord) => {
    const terms = request.terms;
    const payload = request.inputPayload ?? request.input_payload;
    const serviceHash = String(terms.serviceId ?? "").toLowerCase();
    const service = services.find(item => keccak256(stringToHex(item.id)).toLowerCase() === serviceHash);
    if (!service) { setNotice("The approved proposal references a service that is not in the current catalog."); return; }
    if (!payload || keccak256(stringToHex(payload)).toLowerCase() !== String(terms.inputHash ?? "").toLowerCase()) {
      setNotice("The durable request has no matching exact input payload. It cannot safely be retried."); return;
    }
    if (!canActFor(request.business_id)) { setNotice("Connect the requester or the enterprise owner before restoring this approval proposal."); return; }
    setSelectedServiceId(service.id);
    setPurchaseInput(payload);
    setPurchaseAmount(formatUnits(BigInt(String(terms.amountUnits)), 6));
    setPurchaseRevenue(formatUnits(BigInt(String(terms.expectedRevenueUnits ?? "0")), 6));
    setPurchaseImmediate(Boolean(terms.immediate));
    setPendingControllerApproval(undefined);
    setControllerDecision(undefined);
    setNotice(`Restored durable purchase ${String(terms.purchaseId ?? request.id)} with its stored payload and on-chain terms. Re-evaluate to resume or sign it.`);
  };

  const amountShown = orderDetails ? orderDetails.price - orderDetails.released - orderDetails.refunded : 0n;
  const nowSeconds = BigInt(Math.floor(Date.now() / 1000));
  const clearingWorkspace = <section className="section">
    <div className="pageIntro"><div className="eyebrow">Supplier lifecycle and clearing</div><h2>Commission new work, verify delivery, and clear obligations.</h2><p>The debtor commits the exact CSV/JSON input hash. After supplier acceptance, an authenticated participant runs the approved service; the Worker returns protected artifacts and a canonical PurchaseDelivered receipt before debtor acceptance is enabled. The deterministic controller checks margin, current spend, on-chain limits, cash, reserves, and liabilities.</p></div>
    <div className="buttonRow"><button className="action" onClick={loadClearing} disabled={busy || !kernelV2Ready}>{busy ? "Reading chain…" : "Refresh purchase state"}</button><button className="action outline" onClick={() => setSelectedObligations(obligations.filter(row => row.status === 4).map(row => row.id))} disabled={!obligations.some(row => row.status === 4)}>Select accepted obligations</button></div>
    <div className="grid two section">
      <div className="card"><div className="eyebrow">New commercial purchase</div><h3>{purchasingEnterprise ? `Debtor: ${businessName(purchasingEnterprise.id)}` : "Enterprise owner or operator required"}</h3>
        {purchasingEnterprise ? <>
          <label className="formLabel">Supplier service<select className="formControl" value={selectedServiceId} onChange={event => { setSelectedServiceId(event.target.value); const service = services.find(item => item.id === event.target.value); if (service) setPurchaseAmount(formatUnits(BigInt(service.priceUnits), 6)); }}>{services.map(service => <option key={service.id} value={service.id}>{service.name} · {businessName(service.businessId)}</option>)}</select></label>
          <label className="formLabel">Purchase amount (tUSD8)<input className="formControl" value={purchaseAmount} onChange={event => setPurchaseAmount(event.target.value)} placeholder={selectedService?.price ?? "0.000000"} /></label>
          <label className="formLabel">Expected revenue from this work (tUSD8)<input className="formControl" inputMode="decimal" value={purchaseRevenue} onChange={event => setPurchaseRevenue(event.target.value)} placeholder="0.000000" /></label>
          <label className="formLabel">Exact supplier input (CSV or JSON)<textarea className="formControl reportInput" value={purchaseInput} onChange={event => setPurchaseInput(event.target.value)} placeholder="Enter the payload the supplier will process. This exact UTF-8 text is hashed into the contract purchase." rows={6} /></label>
          <div className="footnote">Input type: {purchaseInput.trim() ? (() => { try { return inputTypeOf(purchaseInput); } catch { return "invalid JSON"; } })() : "CSV or JSON"} · keccak256: {purchaseInput.trim() ? keccak256(stringToHex(purchaseInput)) : "Not available"}</div>
          <label className="checkLine"><input type="checkbox" checked={purchaseImmediate} onChange={event => setPurchaseImmediate(event.target.checked)} />Reserve exact cash now and settle after debtor acceptance</label>
          <div className="limitBox">Supplier approval is checked on-chain. The controller requires an owner-signed, exact proposal retry when policy flags margin or spending; contract authorization, credit cap, supplier permission, and immediate cash limits cannot be overridden by an off-chain signature.</div>
          <button className="action" disabled={busy || !networkOk || !kernelV2Ready || !purchaseInput.trim()} onClick={() => pendingControllerApproval?.signature && pendingControllerMatchesForm ? createPurchase(pendingControllerApproval) : createPurchase()}>{pendingControllerApproval?.signature && pendingControllerMatchesForm ? "Retry owner-approved purchase" : "Evaluate policy and commit"}</button>
          {controllerDecision && <div className="resultPanel card"><strong>Deterministic controller: {controllerDecision.status.replaceAll("_", " ")}</strong><div className="metric"><span>Rules</span><strong>{controllerDecision.rules.length ? controllerDecision.rules.join(", ") : "No exception"}</strong></div><div className="metric"><span>Available cash before purchase</span><strong>{formatTusd8(controllerDecision.outcome.availableCashBefore.atomicUnits)}</strong></div><div className="metric"><span>Projected margin</span><strong>{controllerDecision.outcome.projectedMarginBps === null ? "Not calculated" : `${controllerDecision.outcome.projectedMarginBps} bps`}</strong></div>{controllerHardBlock && <div className="limitBox">{controllerHardBlock}</div>}{pendingControllerApproval && pendingControllerMatchesForm && <div className="limitBox">Owner approval is bound to purchase {pendingControllerApproval.purchaseId}, exact input hash {pendingControllerApproval.inputHash}, amount {formatTusd8(BigInt(pendingControllerApproval.amount.replace(/[^0-9.]/g, "") ? parseUnits(pendingControllerApproval.amount, 6) : 0n))}, deadlines, and controller decision {pendingControllerApproval.digest}. Requested by {short(pendingControllerApproval.requester)}.</div>}{pendingControllerApproval && pendingControllerMatchesForm && pendingControllerApproval.owner.toLowerCase() !== account?.toLowerCase() && <p className="footnote">Switch to owner {short(pendingControllerApproval.owner)} and sign in. No contract transaction is broadcast until that wallet approves.</p>}{pendingControllerApproval && pendingControllerMatchesForm && pendingControllerApproval.owner.toLowerCase() === account?.toLowerCase() && <button className="action" disabled={busy || !networkOk || !session} onClick={approveAndRetryPurchase}>{pendingControllerApproval.signature ? "Retry signed purchase" : "Owner signs and retries purchase"}</button>}</div>}
          {ownerApprovalRequests.length > 0 && <div className="approvalFacts section"><strong>Durable owner approval requests</strong>{ownerApprovalRequests.slice(0, 8).map(request => <div className="recordLine" key={request.id}><span>{request.reason_code} · {request.status} · {formatTusd8(BigInt(String(request.terms.amountUnits ?? "0")))}</span><button className="smallAction" onClick={() => restoreOwnerApprovalRequest(request)}>Restore proposal</button></div>)}</div>}
          <p className="footnote">This flow sets supplier acceptance for 12 hours, delivery for 36 hours, debtor review for 12 hours after delivery, and payment due in 48 hours. These deadlines are checked by the contract.</p>
        </> : <div className="limitBox">Connect a registered debtor owner or unexpired authorized operator wallet. A wallet may register its own enterprise in Enterprise when the deployed V2 kernel is detected.</div>}
      </div>
      <div className="card"><div className="eyebrow">Supplier delivery and resolution</div><h3>Run approved supplier work</h3><p>After the supplier accepts, an authenticated debtor or supplier participant can submit the committed input to the durable worker. Delivery and artifact digests are verified against the canonical receipt before the debtor can accept.</p><p className="footnote">Input is retained in this browser for the submitting wallet. Another participant must supply the same payload; the Worker checks its hash against the on-chain purchase.</p><label className="formLabel">Mutual resolution payment (tUSD8)<input className="formControl" value={resolutionPayment} onChange={event => setResolutionPayment(event.target.value)} placeholder="0.000000" /></label><p className="footnote">For mutual resolution, both owners must propose the same payment and both must approve it to discharge the obligation.</p></div>
    </div>
    <div className="tableWrap card section"><table><thead><tr><th>Batch</th><th>Purchase</th><th>State</th><th>Debtor → supplier</th><th>Value / reserve</th><th>Deadlines</th><th>Available actions</th></tr></thead><tbody>{obligations.map(row => {
      const expiryReady = (row.status === 1 && nowSeconds >= row.acceptBy) || (row.status === 2 && nowSeconds >= row.deliveryDeadline) || (row.status === 3 && nowSeconds >= row.acceptanceDeadline);
      const selected = selectedObligations.some(id => id.toLowerCase() === row.id.toLowerCase());
      const workArtifact = artifactForPurchase(row);
      return <tr key={row.id}><td><input type="checkbox" aria-label={`Select ${row.id} for clearing`} disabled={row.status !== 4} checked={selected} onChange={event => setSelectedObligations(previous => event.target.checked ? [...previous, row.id] : previous.filter(value => value !== row.id))} /></td>
        <td className="mono">{short(row.id, 12)}<div className="footnote mono">Input {short(row.inputHash, 9)}</div></td><td><span className="pill">{statusNames[row.status]}</span>{row.immediate && <div className="footnote">Immediate reservation</div>}{workArtifact && <div className="footnote">Paid output {short(workArtifact.outputDigest, 12)}</div>}</td><td>{businessName(row.debtor)} → {businessName(row.creditor)}<div className="footnote mono">Service {short(row.serviceId, 10)}</div></td><td>{formatTusd8(row.amount)}<div className="footnote">Reserved {formatTusd8(row.reservedAmount)}</div></td>
        <td><div>Supplier accept by {new Date(Number(row.acceptBy) * 1000).toLocaleString()}</div><div>Deliver by {new Date(Number(row.deliveryDeadline) * 1000).toLocaleString()}</div><div>Due {new Date(Number(row.dueDate) * 1000).toLocaleString()}</div>{row.acceptanceDeadline > 0n && <div>Review by {new Date(Number(row.acceptanceDeadline) * 1000).toLocaleString()}</div>}</td>
        <td><div className="purchaseActions">
          {row.status === 1 && canActFor(row.creditor) && <button className="smallAction" disabled={busy || !networkOk} onClick={() => purchaseAction(row.id, "acceptPurchase")}>Accept as supplier</button>}
          {row.status === 2 && (canActFor(row.debtor) || canActFor(row.creditor)) && <button className="smallAction" disabled={busy || !session || !networkOk} onClick={() => runSupplierService(row.id)}>Run supplier service</button>}
          {row.status === 3 && canActFor(row.debtor) && <button className="smallAction" disabled={busy || !networkOk || !workArtifact} onClick={() => purchaseAction(row.id, "acceptDeliveredPurchase")}>{workArtifact ? "Accept verified delivery" : "Delivery verification required"}</button>}
          {(row.status === 1 || row.status === 2) && (canActFor(row.debtor) || canActFor(row.creditor)) && <button className="smallAction" disabled={busy || !networkOk} onClick={() => purchaseAction(row.id, "cancelPendingPurchase")}>Cancel pending</button>}
          {expiryReady && <button className="smallAction" disabled={busy || !networkOk} onClick={() => purchaseAction(row.id, "expirePendingPurchase")}>Expire / release</button>}
          {row.status === 4 && row.debtor === ownedBusinessId && <button className="smallAction" disabled={busy || !networkOk} onClick={() => directSettle(row.id)}>Settle full</button>}
          {row.status === 4 && (row.debtor === ownedBusinessId || row.creditor === ownedBusinessId) && <><button className="smallAction" disabled={busy || !networkOk} onClick={() => purchaseAction(row.id, "proposeMutualResolution")}>Propose / consent</button><button className="smallAction" disabled={busy || !networkOk} onClick={() => purchaseAction(row.id, "approveMutualResolution")}>Approve resolution</button><div className="footnote">Consent {row.debtorResolutionApproved ? "debtor ✓" : "debtor not confirmed"} · {row.creditorResolutionApproved ? "supplier ✓" : "supplier not confirmed"} · {formatTusd8(row.resolutionAmount)}</div></>}
          {row.status === 4 && row.debtor === ownedBusinessId && <span className="footnote">Direct settlement is owner only.</span>}
          {!canActFor(row.debtor) && !canActFor(row.creditor) && !expiryReady && <span className="footnote">Participant wallet required</span>}
        </div></td></tr>;
    })}</tbody></table>{!obligations.length && <p className="footnote">No active purchases loaded. Refresh purchase state to read the contract logs and current purchase getters.</p>}</div>
    <div className="grid two section"><div className="card"><div className="eyebrow">Shared batch identity</div><h3>Net accepted deferred obligations</h3><label className="formLabel">Expiry (Unix seconds)<input className="formControl mono" value={batchExpiry} onChange={event => setBatchExpiry(event.target.value)} /></label><label className="formLabel">Shared salt (bytes32)<input className="formControl mono" value={batchSalt} onChange={event => setBatchSalt(event.target.value as Hash)} /></label><div className="buttonRow"><button className="action outline" onClick={() => setBatchSalt(randomBytes32())}>Generate new salt</button><button className="action" onClick={calculateBatch} disabled={!selectedObligations.length}>Compute contract batch hash</button></div>{batchHash && <><div className="artifact">{batchHash}</div><div className="approvalFacts">{Object.entries(batchApprovalFacts).map(([businessId, fact]) => <div className="recordLine" key={businessId}><span>{businessName(Number(businessId))}</span><strong className={fact.stale ? "stale" : ""}>{fact.stale ? "Consent stale after policy epoch change" : fact.approved ? `Approved · epoch ${fact.recordedEpoch.toString()}` : "Approval missing"}</strong></div>)}</div></>}<p className="footnote">Only accepted deferred purchases are batch eligible. Immediate reserved purchases settle when the debtor accepts the delivery.</p></div><div className="card"><div className="eyebrow">Participant consent</div><h3>Approve and execute atomically</h3><p>Every participant owner approves the same sorted IDs, expiry, and salt from their own wallet. The kernel executes residual net transfers atomically.</p><div className="buttonRow"><button className="action outline" disabled={busy || !networkOk || !kernelV2Ready || !selectedObligations.length} onClick={() => batchAction("approveBatch")}>Approve as owner</button><button className="action outline" disabled={busy || !networkOk || !kernelV2Ready || !batchTermsCurrent || !batchApprovalFacts[ownedBusinessId]?.approved} onClick={() => batchAction("revokeBatch")}>Revoke my approval</button><button className="action" disabled={busy || !networkOk || !kernelV2Ready || !selectedObligations.length} onClick={() => batchAction("executeBatch")}>Execute atomic batch</button></div><div className="limitBox">Approvals are bound to the exact batch hash and owner epoch. Revocation or a policy epoch change blocks execution until each participant approves current terms again.</div></div></div>
    {chainRecords.length > 0 && <div className="section card"><div className="eyebrow">Recent supplier and clearing events</div>{chainRecords.slice(-10).reverse().map((item, index) => <div className="recordLine" key={`${item.transactionHash}-${index}`}><span>{item.eventName}</span><a href={item.transactionHash ? explorerTx(item.transactionHash) : "#"} target="_blank" rel="noreferrer">{short(item.transactionHash, 12)}</a></div>)}</div>}
  </section>;
  return <div className="app">
    <header className="bar">
      <div className="barInner">
        <Link className="logo" href="/" aria-label="Mercery home"><span className="logoMark" aria-hidden="true"><i /><i /><i /></span><span className="logoWord">Mercery</span></Link>
        <nav className="tabs" aria-label="Main workspace navigation">{workspaces.map(item => <Link key={item} href={workspacePaths[item]} className={`navItem ${workspace === item ? "active" : ""}`} aria-current={workspace === item ? "page" : undefined}>{item}</Link>)}<Link href="/settings" className="navItem" aria-current={pathname === "/settings" ? "page" : undefined}>Settings</Link></nav>
        <div className="topbarTools"><span className="testnet">Aevum · 44005</span>{kernelV2Checked && <span className={`pill ${kernelV2Ready ? "confirmed" : "submitted"}`}>{kernelV2Ready ? "CommerceKernel ready" : "Kernel deployment needed"}</span>}{account && !networkOk && <button className="wallet secondary" onClick={async () => { setBusy(true); try { await switchToAevum(); } catch (error) { setNotice(getError(error)); } finally { setBusy(false); } }} disabled={busy}>Switch to Aevum</button>}<button className="wallet" onClick={connect} disabled={busy}>{account ? short(account, 8) : "Connect wallet"}</button>{account && <button className="wallet secondary" onClick={session ? signOut : signIn} disabled={busy}>{session ? "Sign out" : "Sign in"}</button>}</div>
      </div>
    </header>
    <main className="page">
      <div className="pageHead"><div className="eyebrow">Mercery workspace</div><h1 className="workspaceTitle">{workspace}</h1></div>
      {notice && <div className="notice" role="status" aria-live="polite">{notice}</div>}

      {workspace === "Exchange" && <>
        <section className="overview exchangeHero">
          <div className="overviewMain"><div className="eyebrow">Service exchange</div><h2>Buy inspectable <em>digital work.</em></h2><p>Request an API-signed, payer-specific EIP-712 quote; review its exact terms; then fund once and recover the same order and artifact.</p>
            <div className="heroStats"><span><strong>{services.length}</strong> listed services</span><span><strong>{formatTusd8(tokenBalance)}</strong> wallet tUSD8</span></div></div>
          <aside className="walletPanel" aria-label="Wallet status"><div className="walletHead"><span className={`signal ${networkOk ? "on" : ""}`} aria-hidden="true" /><div className="eyebrow">Wallet status</div></div><h3>{networkOk ? "Ready on Aevum" : "Connect to Aevum"}</h3><p>{account ? `Connected ${short(account, 9)}` : "Connect any faucet-funded EVM wallet to see balances and sign transactions."}</p>
            <div className="networkBox"><div>tUSD8 <strong>{formatTusd8(tokenBalance)}</strong></div><div>Gas <strong>{formatUnits(gasBalance, 18)} tQDAY</strong></div><div>Coordination session <strong>{session ? "Signed in" : "Not signed in"}</strong></div></div></aside>
        </section>
        <section className="section"><div className="sectionHeading"><div><div className="eyebrow">Catalog</div><h2>Services and terms</h2></div><span className="footnote">Catalog prices are indicative. Checkout uses the exact signed terms returned by the quote API.</span></div><div className="grid three">{services.map(service => <article className="card serviceCard" key={service.id}><div className="serviceTag">{businessName(service.businessId)} · {service.version}</div><h3>{service.name}</h3><p>{service.description}</p><div className="footnote">Input: {service.input}<br />Output: {service.output}</div><div className="serviceMeta"><span className="price">{service.price}</span><button className="action outline" onClick={() => { setSelectedServiceId(service.id); setQuotePrice(formatUnits(BigInt(service.priceUnits), 6)); router.push("/orders"); }}>Prepare order</button></div><div className={`availability ${serviceRouteStatus === "available" ? "available" : "limited"}`}>{serviceRouteStatus === "available" ? "Paid service route responded" : "Paid job route not verified"}</div></article>)}</div>{!services.length && <div className="card empty">The Worker service catalog is loading. Check Developer for API status.</div>}</section>
        <section className="section grid two">
          <div className="card">
            <div className="eyebrow">Unpriced preview</div>
            <h2>Run an operating report preview</h2>
            <p>This route is an authenticated report preview. It is not a purchase, does not authorize escrow, and cannot create an enterprise liability.</p>
            <label className="formLabel" htmlFor="report-input">CSV or JSON input</label>
            <textarea id="report-input" className="formControl reportInput" value={reportInput} onChange={event => setReportInput(event.target.value)} placeholder="Paste your own records, for example: date,category,amount,description" rows={8} />
            <div className="buttonRow">
              <button className="action" disabled={busy || !reportInput.trim() || !session} onClick={() => runReport(false)}>{busy ? "Running…" : session ? "Run unpriced preview" : "Authenticate to run preview"}</button>
              <button className="action outline" disabled={busy || !reportInput.trim() || !session} onClick={() => runReport(true)}>Run as a new preview job</button>
              <button className="action outline" onClick={() => setReportInput("date,category,amount,description\n2026-12-01,Sales,125.00,Invoice A\n2026-12-02,Costs,40.00,Hosting")}>Load editable sample</button>
            </div>
            {reportResult && <div className="resultPanel"><strong>Preview result</strong><div className="metric"><span>Rows / duplicates removed</span><strong>{String(reportResult.rowCount ?? "Not available")} / {String(reportResult.duplicateRowsRemoved ?? "Not available")}</strong></div><div className="metric"><span>Total</span><strong>{(Number(reportResult.totalCents ?? 0) / 100).toFixed(2)}</strong></div><div className="artifact">{JSON.stringify({ inputDigest: reportResult.inputDigest, outputDigest: reportResult.outputDigest, totalsByCategory: reportResult.totalsByCategory }, null, 2)}</div></div>}
          </div>
          <div className="card">
            <div className="eyebrow">Provider quote tool</div>
            <h2>Create a payer-specific on-chain quote</h2>
            <p>Provider owners and active operators can create on-chain quotes. Public customer checkout uses the separate authenticated EIP-712 quote API shown in Orders.</p>
            {quoteEnterprise ? <div className="form">
              <div className="metric"><span>Provider business</span><strong>{businessName(quoteEnterprise.id)} · {quoteEnterprise.id === ownedBusinessId ? "owner" : "authorized operator"}</strong></div>
              <label className="formLabel">Customer wallet<input className="formControl mono" value={payerAddress || account || ""} onChange={event => setPayerAddress(event.target.value)} /></label>
              <label className="formLabel">Service<select className="formControl" value={selectedServiceId} onChange={event => { setSelectedServiceId(event.target.value); const found = services.find(row => row.id === event.target.value); if (found) setQuotePrice(formatUnits(BigInt(found.priceUnits), 6)); }}>{services.map(service => <option key={service.id} value={service.id}>{service.name}</option>)}</select></label>
              <label className="formLabel">Price (tUSD8)<input className="formControl" inputMode="decimal" value={quotePrice} onChange={event => setQuotePrice(event.target.value)} /></label>
              {quoteEnterprise.id !== ownedBusinessId && <div className="limitBox">Owner permission: service {quoteServiceAllowed ? "allowed" : "not allowed"} · exact milestone recipient {quoteRecipientAllowed ? "allowed" : "not allowed"} · operator cap {formatTusd8(quoteEnterprise.operatorPerPurchaseCap)}.</div>}
              <label className="formLabel">Milestone amount (tUSD8)<input className="formControl" inputMode="decimal" value={quoteMilestone} onChange={event => setQuoteMilestone(event.target.value)} /></label>
              <label className="formLabel">Fixed milestone recipient<input className="formControl mono" value={milestoneRecipient} onChange={event => setMilestoneRecipient(event.target.value)} placeholder="Required only for a positive milestone" /></label>
              <label className="formLabel">Delivery deadline from now (hours)<input className="formControl" inputMode="numeric" value={quoteDeliveryHours} onChange={event => setQuoteDeliveryHours(event.target.value)} /></label>
              <label className="formLabel">Acceptance window (seconds)<input className="formControl" inputMode="numeric" value={quoteAcceptanceWindow} onChange={event => setQuoteAcceptanceWindow(event.target.value)} /></label>
              <label className="formLabel">Exact input commitment<textarea className="formControl" value={quoteInput} onChange={event => setQuoteInput(event.target.value)} placeholder="The buyer must submit this exact CSV or JSON input" rows={4} /></label>
              <button className="action" disabled={busy || !networkOk || !kernelV2Ready} onClick={createQuote}>Create provider quote on-chain</button>
              {quoteTerms && <div className="resultPanel"><div className="metric"><span>Quote ID</span><strong className="mono">{quoteId}</strong></div><div className="metric"><span>Fixed recipient</span><strong className="mono">{quoteTerms.milestoneRecipient}</strong></div><div className="metric"><span>Price</span><strong>{formatTusd8(quoteTerms.price)}</strong></div></div>}
            </div> : <div className="limitBox">Connect a provider enterprise owner or an unexpired authorized operator wallet. Any wallet may register a new enterprise in Enterprise after the active kernel is configured.</div>}
          </div>
        </section>
      </>}

      {workspace === "Orders" && <section className="section">
        <div className="pageIntro"><div className="eyebrow">Customer lifecycle</div><h2>Review signed terms, fund once, and recover the same order.</h2><p>Checkout requests an authenticated EIP-712 quote for your wallet and exact input. The buyer-salted order ID is saved before approval or funding. Payment execution stays blocked unless both paid-service routes are deployed and the funding receipt is canonical.</p></div>
        <div className="grid two">
          <div className="card">
            <div className="eyebrow">New customer order</div><h3>Request your exact quote</h3>
            <label className="formLabel">Service<select className="formControl" value={selectedServiceId} onChange={event => setSelectedServiceId(event.target.value)}>{services.map(service => <option key={service.id} value={service.id}>{service.name} · {service.price} indicative</option>)}</select></label>
            <label className="formLabel">Exact job input<textarea className="formControl" value={orderInput} onChange={event => setOrderInput(event.target.value)} placeholder="Enter the exact CSV or JSON input that should be processed" rows={7} /></label>
            <div className="metric"><span>Input type</span><strong>{orderInput.trim() ? (() => { try { return inputTypeOf(orderInput); } catch { return "invalid JSON"; } })() : "CSV or JSON"}</strong></div>
            <div className="buttonRow"><button className="action" disabled={busy || !account || !networkOk || !session || !selectedService || !orderInput.trim()} onClick={requestSignedQuote}>Request signed quote</button><span className="pill">{quoteRouteStatus === "available" ? "Quote route responded" : quoteRouteStatus === "missing" ? "Quote route missing" : "Quote route not checked"}</span></div>
            {signedQuote && quoteSignature && <div className="resultPanel">
              <strong>Verified EIP-712 quote · no funds moved</strong>
              <div className="detailGrid">
                <div>Provider enterprise<strong>{businessName(Number(signedQuote.providerBusinessId))}</strong></div>
                <div>Payer<strong className="mono">{signedQuote.payer}</strong></div>
                <div>Service<strong>{services.find(service => keccak256(stringToHex(service.id)).toLowerCase() === signedQuote.serviceId.toLowerCase())?.name ?? short(signedQuote.serviceId, 12)}</strong></div>
                <div>Exact price<strong>{formatTusd8(signedQuote.price)}</strong></div>
                <div>Input digest<strong className="mono">{signedQuote.inputHash}</strong></div>
                <div>Funding deadline<strong>{new Date(Number(signedQuote.deliveryDeadline) * 1000).toLocaleString()}</strong></div>
                <div>Acceptance window<strong>{signedQuote.acceptanceWindow.toString()} seconds</strong></div>
                <div>Milestone amount<strong>{formatTusd8(signedQuote.milestoneAmount)}</strong></div>
                <div>Immutable milestone recipient<strong className="mono">{signedQuote.milestoneRecipient}</strong></div>
              </div>
              <div className="metric"><span>Kernel quote digest</span><strong className="mono">{quoteId}</strong></div>
              <div className="metric"><span>Unique buyer order ID</span><strong className="mono">{orderId}</strong></div>
              {signedQuote.milestoneAmount === 0n && <p className="footnote">The signed quote sets a zero-value milestone and the zero address as recipient. This exact recipient is fixed before funding.</p>}
              <div className="buttonRow"><button className="action" disabled={busy || !kernelV2Ready || !networkOk || !session} onClick={fundQuote}>Approve exact amount and fund signed quote</button><button className="action outline" disabled={busy || !currentPaidOrder?.txHash} onClick={fundQuote}>Resume same order / recover artifact</button></div>
              <p className="footnote">{paidWorkflowStatus || "The app reconciles OrderFunded, exact canonical-token transfer, order state, and balance changes before submitting the paid job."}</p>
            </div>}
            {!signedQuote && <div className="limitBox">A quote is requested from <code>POST /v1/quotes</code> using your signed wallet session. Public checkout does not use the provider’s direct quote form.</div>}
          </div>
          <div className="card">
            <div className="eyebrow">Interrupted purchase</div><h3>Recover an existing order</h3>
            <label className="formLabel">Order ID<input className="formControl mono" value={orderLookup} onChange={event => setOrderLookup(event.target.value)} placeholder="Paste a bytes32 order ID" /></label>
            <button className="action outline" disabled={busy || !kernelV2Ready} onClick={() => recoverOrder()}>Read and resume order</button>
            <p className="footnote">Recovery reads the original on-chain order and funding event, then uses the original order ID and idempotency key to resume the paid workflow. It never creates a replacement charge.</p>
            {currentPaidOrder?.paidWorkflowState && <div className="limitBox">Saved workflow state: {currentPaidOrder.paidWorkflowState}</div>}
          </div>
        </div>
        {orderDetails && <div className="card orderDetails">
          <div className="sectionHeading"><div><div className="eyebrow">Recovered order</div><h3>{short(orderId, 18)}</h3></div><span className="pill">{orderStatusNames[orderDetails.status] ?? "Unknown"}</span></div>
          <div className="grid three"><div className="metric vertical"><span>Original value</span><strong>{formatTusd8(orderDetails.price)}</strong></div><div className="metric vertical"><span>Released</span><strong>{formatTusd8(orderDetails.released)}</strong></div><div className="metric vertical"><span>Remaining escrow</span><strong>{formatTusd8(amountShown)}</strong></div></div>
          <div className="detailGrid"><div>Provider enterprise<strong>{businessName(orderDetails.providerBusinessId)}</strong></div><div>Payer<strong className="mono">{orderDetails.payer}</strong></div><div>Funding deadline<strong>{new Date(Number(orderDetails.deadline) * 1000).toLocaleString()}</strong></div><div>Acceptance deadline<strong>{orderDetails.acceptanceEnd ? new Date(Number(orderDetails.acceptanceEnd) * 1000).toLocaleString() : "Begins after delivery"}</strong></div><div>Delivery digest<strong className="mono">{orderDetails.deliveryHash}</strong></div><div>Milestone<strong>{formatTusd8(orderDetails.milestoneAmount)} · {orderDetails.milestoneAccepted ? "accepted" : "pending"}</strong></div><div>Immutable milestone recipient<strong className="mono">{orderDetails.milestoneRecipient}</strong></div></div>
          <div className="orderActions">
            <div className="limitBox">{currentOrderArtifactReady ? <>Returned paid artifact digest: <span className="mono">{currentOrderArtifact?.outputDigest}</span></> : "A delivery digest can only come from this order’s protected paid artifact. Arbitrary delivery text is not accepted."}</div>
            <div className="buttonRow">
              <button className="action" disabled={busy || !currentOrderArtifactReady || (orderDetails.status !== 1 && orderDetails.status !== 3) || !enterprises.some(item => item.id === orderDetails.providerBusinessId && (item.owner.toLowerCase() === account?.toLowerCase() || item.operator.toLowerCase() === account?.toLowerCase() && item.operatorExpiry > nowSeconds))} onClick={() => orderAction("submitDelivery")}>Submit returned artifact digest (provider)</button>
              <button className="action" disabled={busy || account?.toLowerCase() !== orderDetails.payer.toLowerCase() || orderDetails.status !== 2 || orderDetails.milestoneAmount === 0n || orderDetails.milestoneAccepted || !orderDetails.acceptanceEnd || nowSeconds >= orderDetails.acceptanceEnd} onClick={() => orderAction("acceptMilestone")}>Accept milestone</button>
              <button className="action" disabled={busy || account?.toLowerCase() !== orderDetails.payer.toLowerCase() || !((orderDetails.status === 2 || orderDetails.status === 3) && (orderDetails.milestoneAmount === 0n || orderDetails.milestoneAccepted) && orderDetails.acceptanceEnd > nowSeconds)} onClick={() => orderAction("acceptFinal")}>Accept final</button>
              <button className="action outline" disabled={busy || account?.toLowerCase() !== orderDetails.payer.toLowerCase() || (orderDetails.status === 1 ? nowSeconds < orderDetails.deadline : ((orderDetails.status === 2 || orderDetails.status === 3) ? !orderDetails.acceptanceEnd || nowSeconds < orderDetails.acceptanceEnd : true))} onClick={() => orderAction("claimExpired")}>Claim expired refund</button>
            </div>
            <p className="footnote">The provider owner or active operator submits the protected artifact digest. The payer then accepts the exact immutable recipient and payment terms or claims the contract refund after the applicable deadline.</p>
          </div>
        </div>}
        <div className="card"><div className="sectionHeading"><div><div className="eyebrow">This browser</div><h3>Saved order identities</h3></div><span className="footnote">Stored per wallet for recovery</span></div>{orders.length ? <div className="tableWrap"><table><thead><tr><th>Order ID</th><th>Quote digest</th><th>Workflow</th><th></th></tr></thead><tbody>{orders.map(item => <tr key={item.orderId}><td className="mono">{short(item.orderId, 13)}</td><td className="mono">{short(item.quoteId, 13)}</td><td>{item.paidWorkflowState ?? item.state ?? "Check on-chain"}</td><td><button className="smallAction" onClick={() => { setOrderLookup(item.orderId); setOrderId(item.orderId); if (item.signedQuote) { setSignedQuote(item.signedQuote); setQuoteSignature(item.quoteSignature); setQuoteId(item.quoteId); setSelectedServiceId(item.serviceId ?? selectedServiceId); const payload = sessionStorage.getItem(workflowStorageKey(item.payer, item.orderId)); if (payload) { try { setOrderInput((JSON.parse(payload) as PaidInput).input); } catch { /* Retain editable current input. */ } } } void recoverOrder(item.orderId); }}>Recover / resume</button></td></tr>)}</tbody></table></div> : <p className="footnote">No order IDs saved for this wallet in this browser.</p>}</div>
      </section>}

      {workspace === "Enterprise" && <section className="section">
        <div className="pageIntro"><div className="eyebrow">Enterprise controls</div><h2>Register your business and manage bounded permissions.</h2><p>The active kernel allows any wallet to register its own business. Owners control policy, operators, quote permissions, and approved suppliers; active operators can act only within the limits and expiry set by the owner.</p></div>
        {!ownedBusinessId && account && <div className="card section"><div className="eyebrow">Permissionless self-registration</div><h3>Create an enterprise owned by this wallet</h3><label className="formLabel">Enterprise name<input className="formControl" value={enterpriseName} onChange={event => setEnterpriseName(event.target.value)} placeholder="Only the name hash is stored on-chain" maxLength={100} /></label><button className="action" disabled={busy || !networkOk || !kernelV2Ready || !enterpriseName.trim()} onClick={registerBusinessForSelf}>Register my enterprise on Aevum</button>{!kernelV2Ready && <p className="footnote">Registration is available when the corrected V2 kernel is configured and detected.</p>}</div>}
        <div className="grid three">{enterprises.map(item => <article key={item.id} className={"card enterpriseCard " + (item.id === ownedBusinessId ? "owned" : "")}><div className="serviceTag">Business {item.id} {item.id === ownedBusinessId ? "· OWNER" : operatorBusinessIds.includes(item.id) ? "· ACTIVE OPERATOR" : ""}</div><h3>{businessName(item.id)}</h3><div className="metric"><span>Vault free cash</span><strong>{formatTusd8(item.freeCash)}</strong></div><div className="metric"><span>Credit cap</span><strong>{formatTusd8(item.creditCap)}</strong></div><div className="metric"><span>Open / pending exposure</span><strong>{formatTusd8(item.openExposure)} / {formatTusd8(item.pendingExposure)}</strong></div><div className="metric"><span>Reserved immediate payments</span><strong>{formatTusd8(item.reservedImmediate)}</strong></div><div className="metric"><span>Owner</span><strong className="mono smallText">{short(item.owner, 9)}</strong></div><a className="textLink" href={explorerAddress(item.vault)} target="_blank" rel="noreferrer">Inspect vault ↗</a></article>)}</div>
        {activeEnterprise ? <div className="grid two section">
          <div className="card">
            <div className="eyebrow">Owner policy</div><h3>{businessName(activeEnterprise.id)}</h3>
            <div className="form"><label>Credit cap (tUSD8)<input className="formControl" value={businessesState.creditCap} onChange={event => setBusinessesState(prev => ({ ...prev, creditCap: event.target.value }))} /></label><label>Vault reserve floor (tUSD8)<input className="formControl" value={businessesState.reserveFloor} onChange={event => setBusinessesState(prev => ({ ...prev, reserveFloor: event.target.value }))} /></label><button className="action" disabled={busy || !networkOk || !kernelV2Ready} onClick={updatePolicy}>Save policy on-chain</button></div>
            <div className="divider"/><div className="eyebrow">Operator authorization</div>
            <label className="formLabel">Operator address<input className="formControl mono" value={businessesState.operator} onChange={event => setBusinessesState(prev => ({ ...prev, operator: event.target.value }))} placeholder="0x…" /></label>
            <div className="grid two compact"><label>Per purchase cap<input className="formControl" inputMode="decimal" value={businessesState.perPurchase} onChange={event => setBusinessesState(prev => ({ ...prev, perPurchase: event.target.value }))} placeholder="tUSD8" /></label><label>Open exposure cap<input className="formControl" inputMode="decimal" value={businessesState.exposure} onChange={event => setBusinessesState(prev => ({ ...prev, exposure: event.target.value }))} placeholder="tUSD8" /></label><label>Cumulative spending cap<input className="formControl" inputMode="decimal" value={businessesState.cumulative} onChange={event => setBusinessesState(prev => ({ ...prev, cumulative: event.target.value }))} placeholder="tUSD8" /></label></div>
            <label className="formLabel">Authorization expiry<input type="datetime-local" className="formControl" value={businessesState.operatorExpiry} onChange={event => setBusinessesState(prev => ({ ...prev, operatorExpiry: event.target.value }))} /></label>
            <div className="buttonRow"><button className="action" disabled={busy || !networkOk || !kernelV2Ready} onClick={grantOperator}>Grant / replace operator</button><button className="action danger" disabled={busy || !networkOk || !kernelV2Ready || activeEnterprise.operator === "0x0000000000000000000000000000000000000000"} onClick={() => execute("Revoke operator", () => walletClient().writeContract({ address: kernelAddress, abi: workspaceKernelAbi, functionName: "revokeOperator", args: [BigInt(activeEnterprise.id)], account: account! }))}>Revoke operator</button></div>
            <div className="limitBox">Cumulative operator spend is checked by the V2 purchase contract. Revocation and expiry are enforced on-chain.</div>
            <div className="divider"/><div className="eyebrow">Quote creation permissions</div>
            <label className="formLabel">Service for operator quotes<select className="formControl" value={selectedServiceId} onChange={event => setSelectedServiceId(event.target.value)}>{services.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <div className="metric"><span>Service permission</span><strong>{quoteServiceAllowed ? "Allowed" : "Not allowed"}</strong></div>
            <div className="buttonRow"><button className="action" disabled={busy || !networkOk || !kernelV2Ready || !selectedService} onClick={() => setQuotePermission("service", true)}>Allow service quote</button><button className="action outline" disabled={busy || !networkOk || !kernelV2Ready || !quoteServiceAllowed || !selectedService} onClick={() => setQuotePermission("service", false)}>Revoke service quote</button></div>
            <label className="formLabel">Exact milestone recipient permission<input className="formControl mono" value={milestoneRecipient} onChange={event => setMilestoneRecipient(event.target.value)} placeholder="Recipient address to allow or revoke" /></label>
            <div className="metric"><span>Recipient permission</span><strong>{quoteRecipientAllowed ? "Allowed" : "Not allowed"}</strong></div>
            <div className="buttonRow"><button className="action" disabled={busy || !networkOk || !kernelV2Ready || !isAddress(milestoneRecipient)} onClick={() => setQuotePermission("recipient", true)}>Allow exact recipient</button><button className="action outline" disabled={busy || !networkOk || !kernelV2Ready || !quoteRecipientAllowed || !isAddress(milestoneRecipient)} onClick={() => setQuotePermission("recipient", false)}>Revoke recipient</button></div>
            <p className="footnote">A provider operator can issue a payer-specific V2 quote only for an allowed service, allowed nonzero milestone recipient, and amount within the per-purchase cap.</p>
          </div>
          <div className="card">
            <div className="eyebrow">Supplier and operator facts</div><h3>On-chain policy state</h3>
            <div className="metric"><span>Authorized operator</span><strong className="smallText mono">{short(activeEnterprise.operator, 11)}</strong></div><div className="metric"><span>Expiry</span><strong>{activeEnterprise.operatorExpiry ? new Date(Number(activeEnterprise.operatorExpiry) * 1000).toLocaleString() : "Not set"}</strong></div><div className="metric"><span>Per purchase</span><strong>{formatTusd8(activeEnterprise.operatorPerPurchaseCap)}</strong></div><div className="metric"><span>Open exposure ceiling</span><strong>{formatTusd8(activeEnterprise.operatorExposureCap)}</strong></div><div className="metric"><span>Cumulative cap / used</span><strong>{formatTusd8(activeEnterprise.operatorCumulativeCap)} / {formatTusd8(activeEnterprise.operatorCumulativeCommitted)}</strong></div>
            <div className="divider"/><div className="eyebrow">Approved suppliers and services</div>
            <label className="formLabel">Supplier enterprise<select className="formControl" value={businessesState.supplierId} onChange={event => setBusinessesState(prev => ({ ...prev, supplierId: event.target.value }))}>{enterprises.filter(item => item.id !== activeEnterprise.id).map(item => <option key={item.id} value={item.id}>{businessName(item.id)}</option>)}</select></label>
            <label className="formLabel">Service permission<select className="formControl" value={businessesState.supplierServiceId} onChange={event => setBusinessesState(prev => ({ ...prev, supplierServiceId: event.target.value }))}>{services.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <div className="metric"><span>Current supplier approval</span><strong>{supplierApproved ? "Approved" : "Not approved"}</strong></div>
            <div className="buttonRow"><button className="action" disabled={busy || !networkOk || !kernelV2Ready} onClick={() => setSupplierApproval(true)}>Approve supplier/service</button><button className="action outline" disabled={busy || !networkOk || !kernelV2Ready || !supplierApproved} onClick={() => setSupplierApproval(false)}>Revoke supplier approval</button></div>
            <p className="footnote">Approval is bound to this debtor, supplier, and service ID tuple. Quote permissions separately control provider operator quote creation.</p>
          </div>
        </div> : <div className="limitBox section">{operatorBusinessIds.length ? "This wallet is an authorized operator; owner policy controls are read-only. The Exchange provider tool exposes only the operator's live contract limits." : "Connect the enterprise owner wallet to administer policy. You may still inspect public vaults, and a wallet without a business can register itself while the corrected kernel is configured."}</div>}
      </section>}

      {workspace === "Treasury" && <section className="section"><div className="pageIntro"><div className="eyebrow">Treasury</div><h2>Actual token balances, vault cash, and policy.</h2><p>Wallet balances read from the canonical token; enterprise funds remain in separate vault contracts. Use an enterprise owner wallet to deposit, withdraw free cash, or set its reserve floor.</p></div><div className="grid three"><div className="card treasuryMetric"><span>Wallet tUSD8</span><strong>{formatTusd8(tokenBalance)}</strong><small>{short(account, 12)}</small></div><div className="card treasuryMetric"><span>Wallet tQDAY</span><strong>{formatUnits(gasBalance, 18)}</strong><small>Gas for Aevum transactions</small></div><div className="card treasuryMetric"><span>Kernel escrow</span><strong>{formatTusd8(totalEscrow)}</strong><small>Read from CommerceKernel.totalEscrow.</small></div></div><div className="section"><div className="sectionHeading"><div><div className="eyebrow">Separate business vaults</div><h2>Enterprise treasury balances</h2></div><button className="action outline" onClick={() => account && refreshWallet(account)}>Refresh chain state</button></div><div className="tableWrap card"><table><thead><tr><th>Enterprise</th><th>Free cash</th><th>Reserve floor</th><th>Open liabilities</th><th>Vault</th></tr></thead><tbody>{enterprises.map(item => <tr key={item.id}><td>{businessName(item.id)}{item.id === ownedBusinessId && <span className="pill mini">Owner</span>}</td><td>{formatTusd8(item.freeCash)}</td><td>{formatTusd8(item.reserveFloor)}</td><td>{formatTusd8(item.openExposure + item.pendingExposure)}</td><td><a className="textLink" href={explorerAddress(item.vault)} target="_blank" rel="noreferrer">{short(item.vault, 8)}</a></td></tr>)}</tbody></table></div></div>{activeEnterprise ? <div className="grid two section"><div className="card"><div className="eyebrow">Deposit</div><h3>Move tUSD8 to your business vault</h3><label className="formLabel">Amount<input className="formControl" inputMode="decimal" value={businessesState.deposit} onChange={event => setBusinessesState(prev => ({ ...prev, deposit: event.target.value }))} placeholder="0.000000" /></label><button className="action" disabled={busy || !networkOk} onClick={depositToVault}>Approve and deposit</button></div><div className="card"><div className="eyebrow">Withdraw free cash</div><h3>Transfer from the owner vault</h3><label className="formLabel">Recipient address<input className="formControl" value={withdrawTo} onChange={event => setWithdrawTo(event.target.value)} /></label><label className="formLabel">Amount (available {formatTusd8(activeEnterprise.freeCash)})<input className="formControl" inputMode="decimal" value={businessesState.withdrawal} onChange={event => setBusinessesState(prev => ({ ...prev, withdrawal: event.target.value }))} placeholder="0.000000" /></label><button className="action outline" disabled={busy || !networkOk} onClick={withdrawFromVault}>Withdraw free cash</button></div></div> : <div className="limitBox section">Treasury controls are read-only until you connect a registered business owner wallet. Ordinary customer wallets can inspect balances and use personal orders, but cannot administer an enterprise vault.</div>}</section>}

      {workspace === "Clearing" && clearingWorkspace}

      {workspace === "Records" && <section className="section"><div className="pageIntro"><div className="eyebrow">Records and evidence</div><h2>Inspect contract events, receipts, and service outputs.</h2><p>On-chain events and transaction links are public. Report artifacts can be recovered from D1 with the signed-in wallet session. Transaction rows are browser-local until you submit them to Worker reconciliation.</p></div><div className="buttonRow"><button className="action" onClick={loadRecords} disabled={busy}>{busy ? "Reading chain…" : "Load kernel event log"}</button><button className="action outline" disabled={busy} onClick={loadIndexedRecords}>Load recent indexed events</button><a className="action outline" href={`${apiUrl}/v1/evidence`} target="_blank" rel="noreferrer">Open evidence API</a></div><div className="card section"><div className="eyebrow">Recover a durable job</div><h3>Resume or retrieve an artifact</h3><div className="buttonRow"><input className="formControl mono" aria-label="Worker job ID" value={recoverJobId} onChange={event => setRecoverJobId(event.target.value)} placeholder="Paste job ID" /><button className="action" disabled={busy || !session} onClick={() => recoverJob()}>Recover job</button></div><p className="footnote">Recovery is restricted to the wallet session that created the job.</p></div><div className="card section"><div className="sectionHeading"><div><div className="eyebrow">Worker deliverables</div><h3>Saved report artifacts</h3></div><span className="footnote">Protected D1 artifacts</span></div>{artifacts.length ? artifacts.map(item => <div className="artifactRow" key={item.jobId}><div><strong>Job {short(item.jobId, 12)}</strong><div className="footnote">{new Date(item.createdAt).toLocaleString()} · SHA-256 {short(item.outputDigest, 16)}</div></div><div className="buttonRow"><button className="smallAction" onClick={() => recoverJob(item.jobId)} disabled={!session || busy}>Retrieve protected copy</button><button className="smallAction" onClick={() => downloadArtifact(item)}>Download JSON</button></div></div>) : <p className="footnote">No local report artifacts for this connected wallet.</p>}</div><div className="card section"><div className="sectionHeading"><div><div className="eyebrow">Aevum receipts</div><h3>Transactions submitted in this browser</h3></div></div>{txs.length ? <div className="tableWrap"><table><thead><tr><th>Action</th><th>State</th><th>Submitted</th><th>Transaction</th></tr></thead><tbody>{txs.map(item => <tr key={item.hash}><td>{item.kind}<div className="footnote">{item.note}</div></td><td><span className={`pill ${item.state}`}>{item.state}{item.trackedState ? ` · ${item.trackedState}` : ""}</span></td><td>{new Date(item.submittedAt).toLocaleString()}</td><td><a className="textLink mono" href={explorerTx(item.hash)} target="_blank" rel="noreferrer">{short(item.hash, 12)}</a><div><button className="smallAction" disabled={!session || trackingTx === item.hash} onClick={() => reconcileTx(item.hash, Boolean(item.trackedState))}>{trackingTx === item.hash ? "Reconciling…" : item.trackedState ? "Refresh Worker receipt" : "Track with Worker"}</button></div></td></tr>)}</tbody></table></div> : <p className="footnote">No wallet transactions saved in this browser.</p>}</div><div className="card section"><div className="sectionHeading"><div><div className="eyebrow">Kernel logs</div><h3>Decoded on-chain events</h3></div><span className="footnote">From block {deploymentBlock.toString()}</span></div>{chainRecords.length ? <div className="eventList">{chainRecords.slice(0, 100).map((item, index) => <details className="eventRow" key={`${item.transactionHash}-${index}`}><summary><span>{item.eventName}</span><span>Block {item.blockNumber.toString()}</span><a href={item.transactionHash ? explorerTx(item.transactionHash) : "#"} target="_blank" rel="noreferrer">{short(item.transactionHash, 11)}</a></summary><pre>{JSON.stringify(item.args, (_, value) => typeof value === "bigint" ? value.toString() : value, 2)}</pre></details>)}</div> : <p className="footnote">Load the kernel event log to inspect emitted records.</p>}</div></section>}

      {workspace === "Records" && <section className="section" aria-labelledby="financial-report-title">
        <div className="card">
          <div className="sectionHeading"><div><div className="eyebrow">Enterprise financials</div><h2 id="financial-report-title">Signed decisions and balanced journals</h2></div>
            <div className="buttonRow"><button className="action outline" onClick={refreshFinancialWorkspace} disabled={busy || !session || !ownedBusinessId || activeEnterprise?.owner.toLowerCase() !== account?.toLowerCase()}>{busy ? "Loading…" : "Load signed financial report"}</button><button className="action outline" onClick={downloadFinancialReport} disabled={!financialReportData || !financialHead}>Download JSON</button></div>
          </div>
          <p className="footnote">This report is scoped to the connected enterprise owner. Mercery verifies the signed decision hash chain and displays the API journal totals in tUSD8 base units converted to six decimal places.</p>
          {!ownedBusinessId || activeEnterprise?.owner.toLowerCase() !== account?.toLowerCase() ? <div className="limitBox">Connect the registered enterprise owner wallet to inspect tenant financial records. Supplier and customer accounts cannot read another enterprise’s journal.</div> : !session ? <div className="limitBox">Sign in with this owner wallet to load the private journal and financial report.</div> : null}
          {financialReportData && financialHead && <>
            <div className="grid three financialSummary">
              <div className="metric vertical"><span>Journal owner</span><strong>{businessName(financialReportData.businessId)} · #{financialReportData.businessId}</strong></div>
              <div className="metric vertical"><span>Signed records / journal lines</span><strong>{financialReportData.recordCount} / {financialReportData.journalLineCount}</strong></div>
              <div className="metric vertical"><span>Decision chain</span><strong>{financialChainValid ? "Verified" : "Not verified"} · head {financialHead.sequence}</strong></div>
            </div>
            <div className="grid two section">
              <div className="resultPanel"><strong>Balanced journal totals · {financialReportData.asset.symbol}</strong><div className="metric"><span>Debits</span><strong>{formatTusd8(BigInt(financialReportData.totals.debits))}</strong></div><div className="metric"><span>Credits</span><strong>{formatTusd8(BigInt(financialReportData.totals.credits))}</strong></div><div className="metric"><span>Balance check</span><strong>{financialReportData.totals.balanced ? "Balanced" : "Out of balance"}</strong></div></div>
              <div className="resultPanel"><strong>Journal by category</strong>{Object.entries(financialReportData.categories).length ? Object.entries(financialReportData.categories).map(([category, totals]) => <div className="metric" key={category}><span>{category.replaceAll("_", " ")}</span><strong>Dr {formatTusd8(BigInt(totals.debits))} · Cr {formatTusd8(BigInt(totals.credits))}</strong></div>) : <p className="footnote">No journal categories have been recorded for this enterprise yet.</p>}</div>
            </div>
            <div className="sectionHeading"><h3>Signed financial records</h3><span className="footnote">Each record binds a canonical Aevum event to owner authorization and balanced entries.</span></div>
            {financialRecords.length ? <div className="tableWrap"><table><thead><tr><th>Sequence</th><th>Source event</th><th>Transaction</th><th>Record hash</th></tr></thead><tbody>{financialRecords.map(record => <tr key={record.id}><td>{record.sequence}</td><td>{record.source_event_name}<div className="footnote">{String(record.created_at ?? "")}</div></td><td><a className="textLink mono" href={explorerTx(record.source_tx as Hash)} target="_blank" rel="noreferrer">{short(record.source_tx, 12)}</a></td><td className="mono">{short(record.record_hash, 15)}</td></tr>)}</tbody></table></div> : <p className="footnote">No signed financial records are recorded for this enterprise.</p>}
          </>}
        </div>
        <div className="card section">
          <div className="eyebrow">Owner-signed journal entry</div><h3>Record a canonical financial event</h3>
          <p className="footnote">Load kernel events above, select an eligible successful event, then sign a balanced debit and credit against its exact receipt. Duplicate event entries are blocked.</p>
          <label className="formLabel">Canonical financial event<select className="formControl" aria-label="Canonical financial event" value={financialEventSelection} onChange={event => setFinancialEventSelection(event.target.value)}><option value="">Select an event from the loaded kernel log</option>{chainRecords.filter(row => financialEventNames.has(row.eventName) && row.transactionHash && row.logIndex !== undefined && row.logIndex >= 0 && !financialRecords.some(record => String(record.source_tx).toLowerCase() === row.transactionHash!.toLowerCase() && Number(record.source_log_index) === row.logIndex)).map(row => <option key={chainRecordKey(row)} value={chainRecordKey(row)}>{row.eventName} · {short(row.transactionHash, 12)} · {formatTusd8(financialEventAmount(row))}</option>)}</select></label>
          <div className="grid two compact"><label className="formLabel">Debit account<input className="formControl" value={financialDebitAccount} onChange={event => setFinancialDebitAccount(event.target.value)} /></label><label className="formLabel">Credit account<input className="formControl" value={financialCreditAccount} onChange={event => setFinancialCreditAccount(event.target.value)} /></label><label className="formLabel">Journal category<input className="formControl" value={financialCategory} onChange={event => setFinancialCategory(event.target.value)} /></label><label className="formLabel">Policy version<input className="formControl" value={financialPolicyVersion} onChange={event => setFinancialPolicyVersion(event.target.value)} /></label><label className="formLabel">Reason code<input className="formControl" value={financialReasonCode} onChange={event => setFinancialReasonCode(event.target.value)} /></label><label className="formLabel">Memo<input className="formControl" value={financialMemo} onChange={event => setFinancialMemo(event.target.value)} placeholder="Optional explanation for this journal entry" /></label></div>
          <button className="action" disabled={busy || !session || !financialEventSelection || financialChainValid !== true || !activeEnterprise || activeEnterprise.owner.toLowerCase() !== account?.toLowerCase()} onClick={createFinancialRecord}>Sign and save balanced record</button>
          {financialChainValid === false && <div className="limitBox" role="alert">The signed decision chain failed verification. New journal records are disabled until the record history is valid.</div>}
        </div>
      </section>}

      {workspace === "Enterprise" && <CommercialRunPanel key={session?.walletAddress} apiUrl={apiUrl} session={session} owner={activeEnterprise?.owner} />}
      {(workspace === "Developer" || workspace === "Records") &&
        <DeveloperIntegration apiUrl={apiUrl} enterprise={activeEnterprise} session={session} />}
      {workspace === "Developer" && <section className="section"><div className="pageIntro"><div className="eyebrow">Developer and network</div><h2>Live configuration and available integration surface.</h2><p>Configuration is read from the deployed API and the connected RPC. The on-chain contract is the authority for quotes, escrow, vaults, policy, and settlement state.</p></div><div className="grid three"><div className="card"><div className="eyebrow">Worker health</div><h3>{apiHealth?.ok ? "Online" : "Unknown"}</h3><div className="metric"><span>Service</span><strong>{String(apiHealth?.service ?? "Not available")}</strong></div><div className="metric"><span>Chain ID</span><strong>{String(apiHealth?.chainId ?? "Not available")}</strong></div><div className="metric"><span>Kernel</span><strong className="mono smallText">{short(String(apiHealth?.kernelAddress ?? ""), 9)}</strong></div></div><div className="card"><div className="eyebrow">Network facts</div><h3>{networkInfo?.canonical ? "Canonical chain verified" : "Network status"}</h3><div className="metric"><span>RPC reported chain</span><strong>{String(networkInfo?.chainId ?? "Not available")}</strong></div><div className="metric"><span>Gas token</span><strong>{String(networkInfo?.gasToken ?? "Not available")}</strong></div><div className="metric"><span>Token decimals</span><strong>{String(networkInfo?.tokenDecimals ?? "Not available")}</strong></div><div className="metric"><span>Worker confirmations</span><strong>{String(evidence?.confirmations ?? "Not available")}</strong></div><div className="metric"><span>Active kernel</span><strong>{!kernelV2Checked ? "Connect wallet to inspect" : kernelV2Ready ? "Detected" : "Not detected at configured address"}</strong></div></div><div className="card"><div className="eyebrow">Session</div><h3>{session ? "Wallet authenticated" : "No active session"}</h3><div className="metric"><span>Address</span><strong className="mono smallText">{short(session?.walletAddress, 9)}</strong></div><div className="metric"><span>Expires</span><strong>{session ? new Date(session.expiresAt).toLocaleString() : "Not available"}</strong></div><p className="footnote">The signed session token is used for report submission, durable job/artifact access, and receipt reconciliation.</p></div></div><div className="grid two section"><div className="card"><div className="eyebrow">Public addresses</div><h3>Aevum testnet</h3><div className="metric"><span>Chain ID</span><strong>44005</strong></div><div className="metric"><span>Canonical tUSD8</span><a className="textLink mono" href={explorerAddress(addresses.token)} target="_blank" rel="noreferrer">{short(addresses.token, 9)}</a></div><div className="metric"><span>CommerceKernel</span><a className="textLink mono" href={explorerAddress(kernelAddress)} target="_blank" rel="noreferrer">{short(kernelAddress, 9)}</a></div><div className="metric"><span>Deployment block</span><strong>{String(apiHealth?.deployBlock ?? deploymentBlock)}</strong></div><div className="evidence"><a href="https://faucet.qday.info" target="_blank" rel="noreferrer">Aevum faucet ↗</a><a href={chain.blockExplorers.default.url} target="_blank" rel="noreferrer">Explorer ↗</a></div></div><div className="card"><div className="eyebrow">API capability checks</div><h3>Live integration routes</h3><ul className="capabilityList"><li><code>GET /v1/services</code> · service catalog</li><li><code>POST /v1/auth/challenge</code> + <code>/verify</code> · wallet sessions</li><li><code>POST /v1/quotes</code> · signed EIP-712 terms · {quoteRouteStatus === "available" ? "advertised" : quoteRouteStatus === "missing" ? "missing from health capabilities" : "not checked"}</li><li><code>POST /v1/jobs/service</code> · canonical funding gated · {serviceRouteStatus === "available" ? "advertised" : serviceRouteStatus === "missing" ? "missing from health capabilities" : "not checked"}</li><li><code>POST /v1/jobs/report</code> · unpriced preview</li><li><code>GET /v1/jobs/:id</code> + <code>/v1/artifacts/:id</code> · protected recovery</li><li><code>POST/GET /v1/chain/transactions</code> · receipt tracking</li><li><code>GET /v1/network</code> + <code>/v1/evidence</code> · public network facts</li></ul><div className="buttonRow"><button className="action outline" disabled={busy || !session} onClick={checkQuoteRoute}>Check signed quote route</button><button className="action outline" disabled={busy || !session} onClick={checkPaidServiceRoute}>Check paid service route</button></div><div className="limitBox">Read-only checks inspect the capabilities array in authenticated Worker health; they do not POST empty or incomplete quote/job requests. This build requires the Worker to advertise <code>signed_quotes</code> and <code>paid_service_jobs</code>. Paid requests are submitted only after a successful canonical funding receipt.</div></div></div><div className="card section"><div className="eyebrow">Receipt and source links</div><div className="evidence"><a href={`${apiUrl}/v1/health`} target="_blank" rel="noreferrer">Worker health ↗</a><a href={`${apiUrl}/v1/network`} target="_blank" rel="noreferrer">Network endpoint ↗</a><a href={`${apiUrl}/v1/evidence`} target="_blank" rel="noreferrer">Evidence endpoint ↗</a><a href={explorerAddress(kernelAddress)} target="_blank" rel="noreferrer">Kernel explorer ↗</a><a href={explorerAddress(addresses.token)} target="_blank" rel="noreferrer">Token explorer ↗</a></div></div></section>}

      <footer className="siteFooter"><span className="footMeta">QDay Aevum testnet · chain 44005 · tUSD8 is a test token with no redeemable value · Only wallet-signed transactions can move funds.</span>Mercery is an Aevum testnet application. Test tokens have no real-money value. Wallet signatures and transactions are initiated only by you; this application never asks for a private key or seed phrase.</footer>
    </main>
  </div>;
}
