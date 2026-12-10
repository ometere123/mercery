import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const viem = require("viem");
const rpcUrl = "https://rpc-test.qday.info";
const manifest = JSON.parse(await fs.readFile("deployments/aevum-44005.json", "utf8"));
const source = JSON.parse(await fs.readFile("evidence/v4-commercial-clearing.json", "utf8"));
const evidence = JSON.parse(await fs.readFile("evidence/v4-financial-records.json", "utf8"));
const historical = JSON.parse(await fs.readFile("evidence/live-financial-records.json", "utf8"));
const kernel = manifest.contracts.CommerceKernel.address.toLowerCase();
const token = manifest.token.address.toLowerCase();
const artifact = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/CommerceKernel.json", "utf8"));
const accountsByBusiness = new Map(manifest.businesses.map((business) => [Number(business.id), business.owner.toLowerCase()]));
function rpc(method, params = []) {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  let lastError;
  for (const delay of [0, 250, 800, 1600]) {
    if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    try {
      const raw = require("node:child_process").execFileSync("curl", ["-fsS", "--max-time", "35", "-X", "POST", "-H", "content-type: application/json", "--data-binary", payload, rpcUrl], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      const body = JSON.parse(raw);
      if (body.error) throw new Error(`RPC ${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
      return body.result;
    } catch (error) { lastError = error; }
  }
  throw lastError ?? new Error(`RPC ${method} failed`);
}
const chain = viem.defineChain({ id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const client = viem.createPublicClient({ chain, transport: viem.custom({ request: ({ method, params }) => rpc(method, params ?? []) }) });
const purchaseOutputNames = artifact.abi.find((item) => item.type === "function" && item.name === "purchases").outputs.map((item) => item.name);
async function readPurchase(purchaseId) {
  const values = await client.readContract({ address: kernel, abi: artifact.abi, functionName: "purchases", args: [purchaseId] });
  return Object.fromEntries(purchaseOutputNames.map((name, index) => [name, values[index]]));
}
function normalized(value) {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalized(value[key])]));
  return value;
}
const canonical = (value) => JSON.stringify(normalized(value));
const sha = (value) => `0x${createHash("sha256").update(value).digest("hex")}`;
function bodyFromRecord(record) {
  return { enterpriseId: record.enterpriseId, sequence: record.sequence, previousHash: record.previousHash, recordedAt: record.recordedAt,
    policy: record.policy, input: record.input, action: record.action, outcome: record.outcome };
}
function priorLatestHash(businessId) {
  const rows = historical.recordsByBusiness?.[businessId] ?? historical.recordsByBusiness?.[String(businessId)] ?? [];
  if (!rows.length) return null;
  return rows.reduce((latest, row) => Number(row.sequence) > Number(latest.sequence) ? row : latest).record_hash.toLowerCase();
}
if (evidence.network.chainId !== 44005 || evidence.network.kernel.toLowerCase() !== kernel || evidence.network.token.toLowerCase() !== token) throw new Error("financial evidence deployment mismatch");
if (evidence.records.length !== 6 || source.purchases.length !== 3) throw new Error("expected six owner-signed records for three accepted obligations");
const purchases = new Map(source.purchases.map((item) => [item.purchaseId.toLowerCase(), item]));
const seen = new Set();
for (const row of evidence.records) {
  const key = `${row.purchaseId.toLowerCase()}:${row.businessId}`;
  if (seen.has(key)) throw new Error(`duplicate financial evidence for ${key}`);
  seen.add(key);
  const purchase = purchases.get(row.purchaseId.toLowerCase());
  if (!purchase || row.amountUnits !== purchase.amountUnits || row.transactionHash.toLowerCase() !== purchase.debtorAcceptanceTx.toLowerCase()) throw new Error(`financial record source mismatch for ${key}`);
  const expectedRole = Number(row.businessId) === Number(purchase.debtorBusinessId) ? "debtor"
    : Number(row.businessId) === Number(purchase.creditorBusinessId) ? "creditor" : null;
  if (!expectedRole || row.role !== expectedRole) throw new Error(`financial record role does not match obligation parties for ${key}`);
  if (row.chainBinding.chainId !== 44005 || row.chainBinding.eventName !== "ObligationAccepted" || !row.chainBinding.canonical
    || row.chainBinding.amountUnits !== purchase.amountUnits || row.chainBinding.transactionHash.toLowerCase() !== purchase.debtorAcceptanceTx.toLowerCase()) {
    throw new Error(`record chain binding mismatch for ${key}`);
  }
  const record = (evidence.reports.find((report) => Number(report.businessId) === Number(row.businessId))?.records ?? [])
    .find((candidate) => candidate.record_hash.toLowerCase() === row.recordHash.toLowerCase());
  if (!record) throw new Error(`Worker financial read model omitted record ${row.recordHash}`);
  const payload = JSON.parse(record.payload_json);
  const walletSignature = payload.walletSignature;
  const body = bodyFromRecord(payload);
  const payloadHash = sha(canonical(body));
  if (payloadHash.toLowerCase() !== payload.payloadHash.toLowerCase() || payloadHash.toLowerCase() !== row.payloadHash.toLowerCase()
    || walletSignature.scheme !== "eip191" || walletSignature.signature.toLowerCase() !== record.signature.toLowerCase()
    || walletSignature.signer.toLowerCase() !== accountsByBusiness.get(Number(row.businessId))
    || record.signer.toLowerCase() !== walletSignature.signer.toLowerCase()
    || walletSignature.signedPayloadHash.toLowerCase() !== payloadHash.toLowerCase()) throw new Error(`signed payload integrity failed for ${key}`);
  const recovered = (await viem.recoverMessageAddress({ message: `MERCERY_DECISION_V1:${payloadHash}`, signature: walletSignature.signature })).toLowerCase();
  if (recovered !== accountsByBusiness.get(Number(row.businessId))) throw new Error(`wallet signature does not recover the business owner for ${key}`);
  const recordHash = sha(canonical({ payloadHash, walletSignature }));
  if (recordHash.toLowerCase() !== payload.hash.toLowerCase() || recordHash.toLowerCase() !== row.recordHash.toLowerCase()) throw new Error(`hash-chain record hash mismatch for ${key}`);
  if (payload.sequence !== row.sequence || payload.previousHash?.toLowerCase() !== (row.previousHash?.toLowerCase() ?? null)
    || payload.input.chainId !== 44005 || payload.input.kernel.toLowerCase() !== kernel
    || payload.input.transactionHash.toLowerCase() !== purchase.debtorAcceptanceTx.toLowerCase()
    || payload.input.eventName !== "ObligationAccepted" || payload.input.event.obligationId.toLowerCase() !== purchase.purchaseId.toLowerCase()
    || String(payload.input.event.amount.$bigint) !== purchase.amountUnits) throw new Error(`record source payload mismatch for ${key}`);
  const lines = payload.outcome.entries;
  const debits = lines.filter((line) => line.direction === "debit").reduce((sum, line) => sum + BigInt(line.amountUnits), 0n);
  const credits = lines.filter((line) => line.direction === "credit").reduce((sum, line) => sum + BigInt(line.amountUnits), 0n);
  if (debits !== credits || debits !== BigInt(purchase.amountUnits) || canonical(lines) !== canonical(record.journalEntries.map((line) => ({
    account: line.account, direction: line.direction, amountUnits: line.amountUnits, category: line.category,
  })))) throw new Error(`journal balance or D1 journal binding failed for ${key}`);

  const receipt = await client.getTransactionReceipt({ hash: purchase.debtorAcceptanceTx });
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  if (receipt.status !== "success" || block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()
    || Number(receipt.blockNumber) !== row.chainBinding.blockNumber || receipt.blockHash.toLowerCase() !== row.chainBinding.blockHash.toLowerCase()) {
    throw new Error(`canonical receipt mismatch for ${key}`);
  }
  const eventAbi = artifact.abi.find((item) => item.type === "event" && item.name === "ObligationAccepted");
  const matched = receipt.logs.filter((log) => log.address.toLowerCase() === kernel && Number(log.logIndex) === row.chainBinding.logIndex)
    .map((log) => viem.decodeEventLog({ abi: [eventAbi], data: log.data, topics: log.topics }).args)
    .some((args) => args.obligationId.toLowerCase() === purchase.purchaseId.toLowerCase() && args.amount === BigInt(purchase.amountUnits));
  if (!matched) throw new Error(`source event absent from canonical receipt for ${key}`);
  const current = await readPurchase(purchase.purchaseId);
  if (Number(current.status) !== 6 || Number(current.debtorBusinessId) !== Number(purchase.debtorBusinessId)
    || Number(current.creditorBusinessId) !== Number(purchase.creditorBusinessId) || current.amount !== BigInt(purchase.amountUnits)) {
    throw new Error(`cleared purchase state does not match journal source for ${key}`);
  }
}
for (const report of evidence.reports) {
  if (!report.totals.balanced || report.totals.debits !== report.totals.credits) throw new Error(`unbalanced enterprise report ${report.businessId}`);
  const previous = priorLatestHash(Number(report.businessId));
  const added = evidence.records.filter((row) => Number(row.businessId) === Number(report.businessId)).sort((a, b) => a.sequence - b.sequence);
  if (added.length !== 2 || added[0].previousHash?.toLowerCase() !== previous) throw new Error(`V4 hash-chain does not continue the prior enterprise head for ${report.businessId}`);
  if (added[1].previousHash?.toLowerCase() !== added[0].recordHash.toLowerCase() || report.head.lastHash.toLowerCase() !== added[1].recordHash.toLowerCase()) {
    throw new Error(`V4 enterprise hash-chain head mismatch for ${report.businessId}`);
  }
}
for (const purchase of source.purchases) {
  let resultArtifact;
  for (const descriptor of purchase.artifactDigests) {
    const safeName = descriptor.id.replace(/[^a-zA-Z0-9._-]/g, "_");
    const stored = JSON.parse(await fs.readFile(`evidence/v4-commercial-artifacts/${safeName}.json`, "utf8"));
    const body = createHash("sha256").update(stored.content).digest("hex");
    if (stored.artifactId !== descriptor.id || stored.digest !== descriptor.digest || body !== descriptor.digest
      || stored.contentType !== descriptor.contentType || Buffer.byteLength(stored.content) !== stored.sizeBytes) {
      throw new Error(`Stored service artifact integrity failed for ${descriptor.id}`);
    }
    if (descriptor.id.endsWith(":result")) resultArtifact = JSON.parse(stored.content);
  }
  if (!resultArtifact || resultArtifact.outputDigest !== purchase.outputDigest || resultArtifact.result?.outputDigest !== purchase.outputDigest) {
    throw new Error(`Service result artifact does not match the on-chain delivery digest for ${purchase.purchaseId}`);
  }
}
console.log(JSON.stringify({ verified: true, records: evidence.records.length, signedOwners: [...accountsByBusiness.keys()].length,
  acceptedObligations: purchases.size, chainEventsChecked: evidence.records.length, reportsBalanced: evidence.reports.length,
  artifactsChecked: source.purchases.reduce((sum, purchase) => sum + purchase.artifactDigests.length, 0),
  baseUnitsRecorded: evidence.records.reduce((sum, row) => sum + BigInt(row.amountUnits), 0n).toString() }));
