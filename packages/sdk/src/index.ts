import { addresses, chain, kernelAbi, tokenAbi } from "@mercery/protocol";
import {
  encodeFunctionData, getAddress, hashTypedData, keccak256, parseAbi,
  recoverTypedDataAddress, stringToHex, type Abi, type Address,
  type ContractFunctionArgs, type ContractFunctionName, type Hash, type Hex, type PublicClient
} from "viem";

export { chain, addresses, kernelAbi, tokenAbi };

type Json = Record<string, unknown>;
const quoteTypes = { QuoteTerms: [
  { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" },
  { name: "serviceId", type: "bytes32" }, { name: "inputHash", type: "bytes32" },
  { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
  { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" },
  { name: "deliveryDeadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" },
  { name: "salt", type: "bytes32" }
] } as const;
const vaultAbi = parseAbi(["function deposit(uint256)", "function withdrawFree(address,uint256)", "function reserveFloor() view returns (uint256)"]);
export type ServiceInput = { serviceId: string; input: string; inputType: "csv" | "json" };
export type QuoteVerificationInput = { serviceId: string; inputHash: Hash } | ServiceInput;
export type QuoteTerms = {
  providerBusinessId: bigint; payer: Address; serviceId: Hash; inputHash: Hash;
  price: bigint; milestoneAmount: bigint; milestoneRecipient: Address; tokenAddress: Address;
  deliveryDeadline: bigint; acceptanceWindow: bigint; salt: Hash;
};
export type PublishedServiceManifest = {
  businessId: string;
  slug: string;
  version: string;
  name: string;
  description: string;
  priceUnits: string;
  inputSchema: Json;
  outputSchema: Json;
};
export type PublishedServiceVersion = PublishedServiceManifest & {
  serviceId: Hash;
  manifest: Omit<PublishedServiceManifest, "businessId" | "slug" | "version">;
  publishedAt: string;
};
export function quoteTypedData(kernel: Address, terms: QuoteTerms) {
  return { domain: { name: "MERCERY CommerceKernel", version: "2", chainId: chain.id, verifyingContract: kernel },
    types: quoteTypes, primaryType: "QuoteTerms", message: terms } as const;
}

export type SignedQuote = { quoteId: Hash; signature: Hex; terms: QuoteTerms };
type QuoteResponse = { quoteId: Hash; signature: Hex; terms: Record<keyof QuoteTerms, string> };
export type Service = { id: string; businessId: number; version: string; priceUnits: string; name: string };
export type Session = { sessionToken: string; walletAddress: Address; expiresAt: string };
export type Signer = {
  address: Address;
  signMessage(message: string): Promise<Hex>;
  signTypedData?: (typedData: ReturnType<typeof quoteTypedData>) => Promise<Hex>;
  sendTransaction(transaction: { to: Address; data: Hex; chainId: 44005 }): Promise<Hash>;
};
export type FundingIntent = { chainId: 44005; kernel: Address; payer: Address; orderId: Hash; quoteId: Hash; inputHash: Hash };
type Config = {
  apiUrl: string; publicClient: PublicClient; signer: Signer; kernel?: Address; token?: Address;
  fetch?: typeof fetch;
};
export class MerceryError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 0, message = code) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const hashText = (value: string) => keccak256(stringToHex(value));
export const hashServiceId = (value: string): Hash => /^0x[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() as Hash : hashText(value);
function must(condition: unknown, code: string): asserts condition {
  if (!condition) throw new MerceryError(code);
}

export class Mercery {
  readonly kernel: Address;
  readonly token: Address;
  readonly signer: Signer;
  readonly rpc: PublicClient;
  private readonly base: string;
  private readonly fetcher: typeof fetch;
  private session?: Session;

  constructor(config: Config) {
    const url = new URL(config.apiUrl);
    must(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)), "insecure_worker_url");
    this.base = url.origin;
    this.kernel = getAddress(config.kernel ?? addresses.kernel);
    this.token = getAddress(config.token ?? addresses.token);
    this.signer = config.signer;
    this.rpc = config.publicClient;
    this.fetcher = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async request<T>(path: string, options: { body?: unknown; key?: string; authenticated?: boolean } = {}): Promise<T> {
    const url = new URL(path, this.base);
    must(url.origin === this.base && url.pathname.startsWith("/v1/"), "invalid_worker_path");
    const headers = new Headers();
    if (options.authenticated) {
      must(this.session && Date.parse(this.session.expiresAt) > Date.now(), "authentication_required");
      headers.set("authorization", `Bearer ${this.session.sessionToken}`);
    }
    if (options.key) {
      must(/^[A-Za-z0-9._:-]{8,128}$/.test(options.key), "valid_idempotency_key_required");
      headers.set("idempotency-key", options.key);
    }
    if (options.body !== undefined) headers.set("content-type", "application/json");
    const response = await this.fetcher(url, {
      method: options.body === undefined ? "GET" : "POST", cache: "no-store", redirect: "error", headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new MerceryError(result.error ?? "worker_request_failed", response.status, result.message ?? result.error);
    return result as T;
  }

  async verifyNetwork() {
    const [chainId, decimals, configuredToken, health] = await Promise.all([
      this.rpc.getChainId(),
      this.rpc.readContract({ address: this.token, abi: tokenAbi, functionName: "decimals" }),
      this.rpc.readContract({ address: this.kernel, abi: kernelAbi, functionName: "token" }),
      this.request<{ chainId: number; kernelAddress: Address }>("/v1/health")
    ]);
    must(chainId === chain.id && decimals === 6 && health.chainId === chain.id &&
      same(configuredToken, this.token) && same(health.kernelAddress, this.kernel), "network_mismatch");
  }

  async authenticate() {
    const address = this.signer.address;
    const { challengeId, message } = await this.request<{ challengeId: string; message: string }>("/v1/auth/challenge", { body: { address } });
    must(message === `MERCERY login\nAddress: ${address.toLowerCase()}\nChain: 44005\nChallenge: ${challengeId}`, "invalid_authentication_challenge");
    const signature = await this.signer.signMessage(message);
    const result = await this.request<Session>("/v1/auth/verify", { body: { address, challengeId, signature } });
    must(same(result.walletAddress, address) && result.sessionToken && Date.parse(result.expiresAt) > Date.now(), "invalid_session");
    this.session = result;
    return { walletAddress: result.walletAddress, expiresAt: result.expiresAt };
  }

  async revokeSession() {
    await this.request("/v1/auth/revoke", { body: {}, authenticated: true });
    this.session = undefined;
  }

  services() { return this.request<{ services: Service[] }>("/v1/services"); }
  listPublishedServices(filter: { businessId?: string; after?: string } = {}) {
    const params = new URLSearchParams();
    if (filter.businessId) params.set("businessId", filter.businessId);
    if (filter.after) params.set("after", filter.after);
    return this.request<{ services: PublishedServiceVersion[]; nextCursor?: string | null }>(`/v1/registry/services?${params}`);
  }

  publishService(manifest: PublishedServiceManifest) {
    return this.request<Json>("/v1/registry/services", { body: manifest, authenticated: true });
  }

  async deliverPublishedService(purchaseId: Hash, artifact: { contentType: string; content: string },
    saveBeforeBroadcast: (value: { purchaseId: Hash; data: Hex; contentType: string }) => Promise<void>) {
    const prefix = `/v1/registry/purchases/${purchaseId}`;
    const prepared = await this.request<{ to: Address; value: string; data: Hex; outputHash: Hash }>(`${prefix}/prepare`, { body: artifact, authenticated: true });
    const content = new TextEncoder().encode(artifact.content);
    const digest = keccak256(content) as Hash;
    must(same(prepared.outputHash, digest), "provider_artifact_digest_mismatch");
    const expected = encodeFunctionData({ abi: kernelAbi, functionName: "deliverPurchase", args: [purchaseId, digest] });
    must(same(prepared.to, this.kernel) && BigInt(prepared.value) === 0n && prepared.data === expected, "provider_calldata_mismatch");
    await saveBeforeBroadcast({ purchaseId, data: prepared.data, contentType: artifact.contentType });
    const receipt = await this.send(this.kernel, prepared.data);
    await this.confirmPublishedDelivery(purchaseId, receipt.transactionHash);
    return receipt;
  }

  confirmPublishedDelivery(purchaseId: Hash, transactionHash: Hash) {
    return this.request<Json>(`/v1/registry/purchases/${purchaseId}/confirm`, { body: { transactionHash }, authenticated: true });
  }

  async publishedArtifact(purchaseId: Hash) {
    const result = await this.request<{ purchaseId: Hash; outputHash: Hash; contentType: string; content: string; transactionHash: Hash }>(`/v1/registry/purchases/${purchaseId}/artifact`, { authenticated: true });
    const digest = keccak256(stringToHex(result.content));
    const purchase = await this.purchase(purchaseId);
    must(same(result.outputHash, digest) && same(purchase[10], digest), "published_artifact_integrity_failure");
    return result;
  }

  async requestQuote(input: ServiceInput, key: string, maximum: bigint) {
    const response = await this.request<QuoteResponse>("/v1/quotes", { body: { ...input, payer: this.signer.address }, key, authenticated: true });
    must(response.terms && response.quoteId && response.signature, "quote_pending");
    const terms: QuoteTerms = {
      ...response.terms as unknown as QuoteTerms,
      providerBusinessId: BigInt(response.terms.providerBusinessId), price: BigInt(response.terms.price),
      milestoneAmount: BigInt(response.terms.milestoneAmount), deliveryDeadline: BigInt(response.terms.deliveryDeadline),
      acceptanceWindow: BigInt(response.terms.acceptanceWindow)
    };
    const quote = { quoteId: response.quoteId, signature: response.signature, terms };
    await this.verifyQuote(quote, input, maximum);
    return quote;
  }

  async verifyQuote(quote: SignedQuote, input: QuoteVerificationInput, maximum: bigint,
    expectedPayer: Address = this.signer.address) {
    const terms = quote.terms;
    const inputHash = "inputHash" in input ? input.inputHash : hashText(input.input);
    must(same(terms.payer, expectedPayer) && same(terms.tokenAddress, this.token) &&
      terms.serviceId === hashServiceId(input.serviceId) && terms.inputHash === inputHash, "quote_terms_mismatch");
    must(terms.price > 0n && terms.price <= maximum && terms.milestoneAmount <= terms.price &&
      terms.acceptanceWindow > 0n, "quote_outside_limits");
    const typed = quoteTypedData(this.kernel, terms);
    const signer = await recoverTypedDataAddress({ ...typed, signature: quote.signature });
    const [digest, block, enterprise] = await Promise.all([
      this.rpc.readContract({ address: this.kernel, abi: kernelAbi, functionName: "quoteDigest", args: [terms] }),
      this.rpc.getBlock(),
      this.rpc.readContract({ address: this.kernel, abi: kernelAbi, functionName: "businesses", args: [terms.providerBusinessId] })
    ]);
    must(same(digest, quote.quoteId) && same(hashTypedData(typed), digest) && enterprise[11], "quote_signature_mismatch");
    must(block.timestamp < terms.deliveryDeadline, "quote_expired");
    if (same(signer, enterprise[0])) return;
    const [allowedService, allowedRecipient] = await Promise.all([
      this.rpc.readContract({ address: this.kernel, abi: kernelAbi, functionName: "quoteServicePermission", args: [terms.providerBusinessId, terms.serviceId] }),
      terms.milestoneAmount === 0n ? true : this.rpc.readContract({ address: this.kernel, abi: kernelAbi, functionName: "quoteRecipientPermission", args: [terms.providerBusinessId, terms.milestoneRecipient] })
    ]);
    must(same(signer, enterprise[6]) && block.timestamp < enterprise[7] && terms.price <= enterprise[8] &&
      allowedService && allowedRecipient, "quote_signer_unauthorized");
  }

  async signQuote(terms: QuoteTerms): Promise<SignedQuote> {
    must(this.signer.signTypedData, "typed_data_signing_unavailable");
    must(terms.payer !== "0x0000000000000000000000000000000000000000" && same(terms.tokenAddress, this.token), "quote_payer_mismatch");
    const typed = quoteTypedData(this.kernel, terms);
    const signature = await this.signer.signTypedData(typed);
    return { quoteId: hashTypedData(typed), signature, terms };
  }

  /** Sign terms as the authorized provider for a separate customer payer. */
  async signProviderQuote(terms: QuoteTerms): Promise<SignedQuote> {
    const quote = await this.signQuote(terms);
    await this.verifyQuote(quote, { serviceId: terms.serviceId, inputHash: terms.inputHash }, terms.price, terms.payer);
    return quote;
  }

  async confirm(hash: Hash) {
    const receipt = await this.rpc.waitForTransactionReceipt({ hash, confirmations: 2 });
    const block = await this.rpc.getBlock({ blockNumber: receipt.blockNumber });
    must(receipt.status === "success" && same(block.hash, receipt.blockHash), "transaction_unconfirmed");
    return receipt;
  }

  private async send(to: Address, data: Hex) {
    must(await this.rpc.getChainId() === chain.id, "network_mismatch");
    await this.rpc.call({ account: this.signer.address, to, data });
    const hash = await this.signer.sendTransaction({ to, data, chainId: chain.id });
    return this.confirm(hash);
  }

  execute<Name extends ContractFunctionName<typeof kernelAbi, "nonpayable">>(
    functionName: Name, args: ContractFunctionArgs<typeof kernelAbi, "nonpayable", Name>
  ) {
    return this.send(this.kernel, encodeFunctionData({ abi: kernelAbi as Abi, functionName: String(functionName), args: args as readonly unknown[] }));
  }

  registerEnterprise(name: string) {
    must(name.trim().length > 0, "invalid_business_name");
    return this.execute("registerBusinessForSelf", [hashText(name.trim())]);
  }

  async proposeClearing(obligations: readonly Hash[], expiry: bigint, salt: Hash) {
    const ids = [...obligations].map(id => id.toLowerCase() as Hash).sort();
    must(ids.length > 0 && ids.length <= 16 && new Set(ids).size === ids.length, "invalid_batch");
    must(expiry > (await this.rpc.getBlock()).timestamp, "batch_expired");
    const batchHash = await this.rpc.readContract({
      address: this.kernel, abi: kernelAbi, functionName: "hashBatch", args: [ids, expiry, salt]
    });
    return { ids, expiry, salt, batchHash };
  }

  approveClearing(batch: { ids: readonly Hash[]; expiry: bigint; salt: Hash }) {
    return this.execute("approveBatch", [batch.ids, batch.expiry, batch.salt]);
  }

  executeClearing(batch: { ids: readonly Hash[]; expiry: bigint; salt: Hash }) {
    return this.execute("executeBatch", [batch.ids, batch.expiry, batch.salt]);
  }

  async fund(quote: SignedQuote, input: ServiceInput, maximum: bigint, orderId: Hash,
    saveBeforeBroadcast: (intent: FundingIntent) => Promise<void>) {
    await this.verifyNetwork();
    const existing = await this.order(orderId);
    if (existing[3] > 0n) {
      must(same(existing[1], this.signer.address) && same(existing[0], quote.quoteId) &&
        existing[10] === hashText(input.input) && existing[3] === quote.terms.price, "order_identity_conflict");
      return { orderId, recovered: true as const };
    }
    await this.verifyQuote(quote, input, maximum);
    await saveBeforeBroadcast({ chainId: chain.id, kernel: this.kernel, payer: this.signer.address, orderId,
      quoteId: quote.quoteId, inputHash: quote.terms.inputHash });
    await this.approve(this.kernel, quote.terms.price);
    const receipt = await this.execute("fundOrderWithQuote", [quote.terms, quote.signature, orderId]);
    return { orderId, recovered: false as const, fundingTxHash: receipt.transactionHash };
  }

  private async approve(spender: Address, amount: bigint) {
    must(amount > 0n, "invalid_amount");
    const allowance = await this.rpc.readContract({ address: this.token, abi: tokenAbi,
      functionName: "allowance", args: [this.signer.address, spender] });
    if (allowance !== amount) await this.send(this.token, encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [spender, amount] }));
  }

  enterprise(id: bigint) { return this.rpc.readContract({ address: this.kernel, abi: kernelAbi, functionName: "businesses", args: [id] }); }
  order(id: Hash) { return this.rpc.readContract({ address: this.kernel, abi: kernelAbi, functionName: "orders", args: [id] }); }
  purchase(id: Hash) { return this.rpc.readContract({ address: this.kernel, abi: kernelAbi, functionName: "purchases", args: [id] }); }
  async deposit(businessId: bigint, amount: bigint) {
    const [, vault] = await this.enterprise(businessId);
    await this.verifyNetwork();
    await this.approve(vault, amount);
    return this.send(vault, encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount] }));
  }
  async withdraw(businessId: bigint, amount: bigint, recipient: Address = this.signer.address) {
    const [owner, vault] = await this.enterprise(businessId);
    must(same(owner, this.signer.address), "enterprise_owner_required");
    return this.send(vault, encodeFunctionData({ abi: vaultAbi, functionName: "withdrawFree", args: [recipient, amount] }));
  }
  executeService(orderId: Hash, fundingTxHash: Hash, input: ServiceInput, key: string) {
    return this.request<Json>("/v1/jobs/service", { body: { ...input, orderId, fundingTxHash }, key, authenticated: true });
  }
  executeSupplierWork(purchaseId: Hash, input: Omit<ServiceInput, "serviceId">, key: string) {
    return this.request<Json>("/v1/jobs/purchase", { body: { ...input, purchaseId }, key, authenticated: true });
  }
  recoverOrder(orderId: Hash) { return this.request<Json>(`/v1/orders/${orderId}/workflow`, { authenticated: true }); }
  recoverPurchase(purchaseId: Hash) { return this.request<Json>(`/v1/purchases/${purchaseId}/workflow`, { authenticated: true }); }
  policyApprovals(businessId: number) { return this.request<Json>(`/v1/approvals?businessId=${businessId}`, { authenticated: true }); }
  requestOwnerApproval(body: Json, key: string) { return this.request<Json>("/v1/approvals", { body, key, authenticated: true }); }
  approvePolicyException(id: string, body: Json, key: string) {
    return this.request<Json>(`/v1/approvals/${encodeURIComponent(id)}/approve`, { body, key, authenticated: true });
  }
  financialReport(businessId: number) { return this.request<Json>(`/v1/financial/report?businessId=${businessId}`, { authenticated: true }); }
  async verifyArtifact(id: string, expectedSha256: string) {
    const result = await this.request<{ content: string; digest: string; sizeBytes: number }>(`/v1/artifacts/${encodeURIComponent(id)}`, { authenticated: true });
    must(typeof result.content === "string", "artifact_representation_unsupported");
    const bytes = new TextEncoder().encode(result.content);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
    must(digest === expectedSha256.toLowerCase().replace(/^0x/, "") && digest === result.digest &&
      bytes.length === result.sizeBytes, "artifact_integrity_failure");
    return result.content;
  }
}
