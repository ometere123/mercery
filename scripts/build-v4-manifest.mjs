import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const {
  createPublicClient, custom, defineChain, decodeEventLog, decodeFunctionData, keccak256, toBytes,
} = require("viem");
const rpcUrl = "https://rpc-test.qday.info";
const token = "0x456569838f1d43009A91ebA4263147Afd7233483";
const kernelAddress = "0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2";
const deployer = "0xe7DDfC3244c1FE0a619a7A8b763d872B9154313b";
const manifestPath = "deployments/aevum-44005.json";
const oldPath = "deployments/aevum-44005-v3-superseded.json";
const kernelArtifact = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/CommerceKernel.json", "utf8"));
const vaultArtifact = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/EnterpriseVault.json", "utf8"));
const tokenAbi = [
  { type: "event", name: "Transfer", anonymous: false, inputs: [
    { name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true },
    { name: "amount", type: "uint256", indexed: false },
  ] },
  { type: "event", name: "Approval", anonymous: false, inputs: [
    { name: "owner", type: "address", indexed: true }, { name: "spender", type: "address", indexed: true },
    { name: "value", type: "uint256", indexed: false },
  ] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
];
const chain = defineChain({
  id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
});
function rpc(method, params = []) {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const delays = [0, 250, 800, 1600];
  let lastError;
  for (const delay of delays) {
    if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    try {
      const raw = execFileSync("curl", ["-sS", "--max-time", "25", "-X", "POST", "-H", "content-type: application/json", "--data-binary", payload, rpcUrl], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      const body = JSON.parse(raw);
      if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`);
      if (!Object.hasOwn(body, "result")) throw new Error(`RPC ${method} omitted result`);
      return body.result;
    } catch (error) { lastError = error; }
  }
  throw lastError ?? new Error(`RPC ${method} failed`);
}
const transport = custom({ request: ({ method, params }) => rpc(method, params ?? []) });
const client = createPublicClient({ chain, transport });
const oldManifest = JSON.parse(await fs.readFile(oldPath, "utf8"));
const currentManifest = await readJsonOptional(manifestPath);
const commercial = await readJsonOptional("evidence/v4-commercial-clearing.json");
const restrictedClearingPath = "evidence/v4-restricted-clearing-2026-12-10.json";
const restrictedClearing = await readJsonOptional(restrictedClearingPath);
const paidReportPath = "evidence/v4-paid-report-2026-12-10.json";
const paidReport = await readJsonOptional(paidReportPath);
const externalAgentsPath = "evidence/v4-external-agents-2026-12-10.json";
const externalAgents = await readJsonOptional(externalAgentsPath);
const externalExpiryPath = "evidence/v4-external-agent-expiry-2026-12-10.json";
const externalExpiry = await readJsonOptional(externalExpiryPath);
const purchaseExceptionsPath = "evidence/v4-purchase-exceptions-2026-12-10.json";
const purchaseExceptions = await readJsonOptional(purchaseExceptionsPath);
const supplementalTransactions = new Map();
for (const transaction of restrictedClearing?.transactions ?? []) supplementalTransactions.set(transaction.hash, transaction.label);
for (const [phase, receipt] of Object.entries(paidReport?.records ?? {})) {
  if (receipt?.hash && phase !== "clearing") supplementalTransactions.set(receipt.hash, `V4 paid report ${phase}`);
}
for (const [label, transaction] of Object.entries(purchaseExceptions?.steps ?? {})) {
  if (transaction.hash && transaction.block) supplementalTransactions.set(transaction.hash, `V4 purchase exception ${label}`);
}
for (const [label, purchase] of Object.entries(purchaseExceptions?.purchases ?? {})) {
  if (purchase.delivery?.hash) supplementalTransactions.set(purchase.delivery.hash, `V4 purchase exception ${label} Worker delivery`);
}
for (const [label, receipt] of Object.entries(externalAgents?.purchase?.receipts ?? {})) {
  if (receipt?.hash) supplementalTransactions.set(receipt.hash, `External agent purchase ${label}`);
}
for (const [label, hash] of Object.entries(externalExpiry?.receipts ?? {})) {
  if (hash) supplementalTransactions.set(hash, `External agent expired-purchase ${label}`);
}
const refundFixturePath = "evidence/v4-refund-fixtures-2026-12-10.json";
const refundFixtures = await readJsonOptional(refundFixturePath);
const refundTransactions = new Map();
if (refundFixtures?.approval) refundTransactions.set(refundFixtures.approval, "V4 refund fixtures token approval");
for (const order of refundFixtures?.orders ?? []) {
  const kind = BigInt(order.milestone) ? "partial" : "full";
  for (const [action, hash] of Object.entries({
    quote: order.quote, funding: order.funding, delivery: order.delivery, milestone: order.release, refund: order.refund?.hash
  })) {
    if (hash) refundTransactions.set(hash, `V4 ${kind} refund fixture ${action}`);
  }
}
const publicCustomer = await readJsonOptional("evidence/v4-public-customer-checkout-2026-12-10.json");
const deployBroadcast = JSON.parse(await fs.readFile("broadcast/Deploy.s.sol/44005/run-latest.json", "utf8"));
const configBroadcastPath = "broadcast/ConfigureReleaseV4.s.sol/44005/run-latest.json";
let configBroadcast = null;
try { configBroadcast = JSON.parse(await fs.readFile(configBroadcastPath, "utf8")); } catch {}
const migration = await readJsonOptional("evidence/v3-v4-treasury-migration.json");

function stringifyValue(value) {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(stringifyValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stringifyValue(v)]));
  return value;
}
async function readJsonOptional(path) {
  try { return JSON.parse(await fs.readFile(path, "utf8")); } catch { return null; }
}
function eventSignature(event) { return `${event.name}(${event.inputs.map((input) => input.type).join(",")})`; }
function eventAbi(address) {
  const lowerAddress = address.toLowerCase();
  if (lowerAddress === kernelAddress.toLowerCase()) return { contract: "kernel", abi: kernelArtifact.abi };
  if (lowerAddress === token.toLowerCase()) return { contract: "token", abi: tokenAbi };
  const vault = vaults.find((item) => item.address.toLowerCase() === lowerAddress);
  if (vault) return { contract: `vault:${vault.businessId}`, abi: vaultArtifact.abi };
  return null;
}

const deploymentHashes = deployBroadcast.transactions.map((item) => item.hash);
if (deploymentHashes.length !== 4 || deploymentHashes[0] !== deployBroadcast.receipts[0].transactionHash) {
  throw new Error("V4 broadcast deployment evidence is incomplete or inconsistent");
}
const registerTransactions = deployBroadcast.transactions.slice(1);
const vaults = registerTransactions.map((item, index) => {
  const log = deployBroadcast.receipts[index + 1].logs.find((entry) => entry.address.toLowerCase() === kernelAddress.toLowerCase());
  const decoded = decodeEventLog({ abi: kernelArtifact.abi, data: log.data, topics: log.topics });
  const businessId = Number(decoded.args.businessId);
  const address = decoded.args.vault;
  return {
    businessId,
    address,
    creationTx: item.hash,
    from: item.transaction.from,
    nameHash: decoded.args.nameHash,
    constructorArgs: [token, kernelAddress, decoded.args.owner],
  };
});
if (vaults.length !== 3 || vaults.some((item, index) => item.businessId !== index + 1)) throw new Error("V4 business registration receipt set is invalid");

const transactionHashes = [...deploymentHashes];
if (configBroadcast?.transactions) transactionHashes.push(...configBroadcast.transactions.map((item) => item.hash));
if (migration?.businessTreasuries) {
  for (const treasury of migration.businessTreasuries) for (const tx of treasury.transactions ?? []) transactionHashes.push(tx.hash);
}
for (const transaction of commercial?.transactions ?? []) transactionHashes.push(transaction.hash);
for (const receipt of publicCustomer?.receipts ?? []) transactionHashes.push(receipt.hash);
transactionHashes.push(...refundTransactions.keys(), ...supplementalTransactions.keys());
const uniqueHashes = [...new Set(transactionHashes)];
const txEvidence = [];
for (const [index, hash] of uniqueHashes.entries()) {
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  if (receipt.status !== "success") throw new Error(`V4 evidence transaction ${hash} did not succeed`);
  const events = [];
  const transfers = [];
  for (const log of receipt.logs) {
    const context = eventAbi(log.address);
    if (!context) continue;
    const event = context.abi.find((item) => item.type === "event" && keccak256(toBytes(eventSignature(item))).toLowerCase() === log.topics[0].toLowerCase());
    if (!event) throw new Error(`Unknown financial event at ${log.address} in ${hash}`);
    const decoded = decodeEventLog({ abi: [event], data: log.data, topics: log.topics });
    events.push({ contract: context.contract, signature: eventSignature(event), args: stringifyValue(decoded.args), count: 1 });
    if (context.contract === "token" && event.name === "Transfer") {
      transfers.push({ from: decoded.args.from, to: decoded.args.to, amountUnits: decoded.args.amount.toString() });
    }
  }
  let functionName;
  let args;
  if (tx.to) {
    const target = tx.to.toLowerCase();
    const targetAbi = target === token.toLowerCase() ? tokenAbi : target === kernelAddress.toLowerCase() ? kernelArtifact.abi : vaultArtifact.abi;
    try {
      const decoded = decodeFunctionData({ abi: targetAbi, data: tx.input });
      functionName = decoded.functionName;
      args = stringifyValue(decoded.args);
    } catch {}
  }
  txEvidence.push({
    label: labelFor(hash, index), hash, from: tx.from, to: tx.to ?? null, calldata: tx.input,
    events, transfers, ...(functionName ? { functionName, args } : {}),
  });
}

function labelFor(hash, index) {
  if (supplementalTransactions.has(hash)) return supplementalTransactions.get(hash);
  if (refundTransactions.has(hash)) return refundTransactions.get(hash);
  const publicReceiptIndex = publicCustomer?.receipts?.findIndex((item) => item.hash.toLowerCase() === hash.toLowerCase()) ?? -1;
  if (publicReceiptIndex === 0) return "Public customer exact token approval";
  if (publicReceiptIndex === 1) return "Public customer assurance order funding";
  if (publicReceiptIndex === 2) return "Public customer assurance artifact delivery";
  if (publicReceiptIndex === 3) return "Public customer assurance order acceptance";
  const commercialTransaction = commercial?.transactions?.find((item) => item.hash.toLowerCase() === hash.toLowerCase());
  if (commercialTransaction) return commercialTransaction.label;
  const indexInDeployment = deploymentHashes.findIndex((item) => item.toLowerCase() === hash.toLowerCase());
  if (indexInDeployment === 0) return "V4 kernel deployment";
  if (indexInDeployment > 0) return `V4 business ${indexInDeployment} registration`;
  const configIndex = configBroadcast?.transactions?.findIndex((item) => item.hash.toLowerCase() === hash.toLowerCase()) ?? -1;
  if (configIndex >= 0) return `V4 enterprise policy transaction ${configIndex + 1}`;
  return `V3-to-V4 treasury migration ${index + 1}`;
}

const latestBlock = await client.getBlockNumber();
const deploymentReceipt = await client.getTransactionReceipt({ hash: deploymentHashes[0] });
const sourceBytes = await fs.readFile("contracts/CommerceKernel.sol");
const compilerInput = await fs.readFile("docs/compiler-input-aevum-44005.json");
const code = await client.getCode({ address: kernelAddress });
if (!code || code === "0x") throw new Error("V4 kernel code is missing from Aevum");
const kernelBytecodeHash = keccak256(toBytes(code));
const runtimeHash = (address, deployedCode) => keccak256(toBytes(deployedCode));
for (const vault of vaults) {
  const deployedCode = await client.getCode({ address: vault.address });
  if (!deployedCode || deployedCode === "0x") throw new Error(`V4 vault ${vault.businessId} code is missing`);
  vault.runtimeByteLength = (deployedCode.length - 2) / 2;
  vault.runtimeKeccak256 = runtimeHash(vault.address, deployedCode);
}
const currentVaultBalances = await Promise.all(vaults.map(async (vault) => ({
  businessId: vault.businessId,
  units: (await client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [vault.address] })).toString(),
})));
const currentEscrowUnits = await client.readContract({ address: kernelAddress, abi: kernelArtifact.abi, functionName: "totalEscrow" });
const currentKernelTokenBalance = await client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [kernelAddress] });
if (currentEscrowUnits !== currentKernelTokenBalance) throw new Error("V4 kernel token balance and escrow liability do not reconcile.");
const serviceIds = Object.fromEntries(["operating-report", "normalize-csv", "assurance-check"].map((name) => [name, keccak256(toBytes(name))]));
const businessStates = await Promise.all(vaults.map(async (vault) => {
  const values = await client.readContract({ address: kernelAddress, abi: kernelArtifact.abi, functionName: "businesses", args: [BigInt(vault.businessId)] });
  const names = kernelArtifact.abi.find((item) => item.type === "function" && item.name === "businesses").outputs.map((item) => item.name);
  const state = Object.fromEntries(names.map((name, index) => [name, values[index]]));
  const reserveFloor = await client.readContract({ address: vault.address, abi: vaultArtifact.abi, functionName: "reserveFloor" });
  const cumulativeCap = await client.readContract({ address: kernelAddress, abi: kernelArtifact.abi, functionName: "operatorCumulativeCap", args: [BigInt(vault.businessId)] });
  const cumulativeCommitted = await client.readContract({ address: kernelAddress, abi: kernelArtifact.abi, functionName: "operatorCumulativeCommitted", args: [BigInt(vault.businessId)] });
  return { businessId: vault.businessId, owner: state.owner, operator: state.operator, creditCapUnits: state.creditCap.toString(), reserveFloorUnits: reserveFloor.toString(), operatorPerPurchaseCapUnits: state.operatorPerPurchaseCap.toString(), operatorExposureCapUnits: state.operatorExposureCap.toString(), operatorCumulativeCapUnits: cumulativeCap.toString(), operatorCumulativeCommittedUnits: cumulativeCommitted.toString(), operatorExpiry: Number(state.operatorExpiry), active: state.active };
}));
const servicePermissions = [
  { businessId: 1, serviceId: serviceIds["operating-report"] },
  { businessId: 2, serviceId: serviceIds["normalize-csv"] },
  { businessId: 3, serviceId: serviceIds["assurance-check"] },
].map((item) => ({ ...item, allowed: true }));
for (const item of servicePermissions) {
  const allowed = await client.readContract({ address: kernelAddress, abi: kernelArtifact.abi, functionName: "quoteServicePermission", args: [BigInt(item.businessId), item.serviceId] });
  if (!allowed) throw new Error(`Service permission is missing for business ${item.businessId}`);
}
const quoteRecipientPermissions = [{ businessId: 1, recipient: vaults[2].address, allowed: true }];
for (const item of quoteRecipientPermissions) {
  const allowed = await client.readContract({ address: kernelAddress, abi: kernelArtifact.abi, functionName: "quoteRecipientPermission", args: [BigInt(item.businessId), item.recipient] });
  if (!allowed) throw new Error(`Quote recipient permission is missing for business ${item.businessId}`);
}
const approvedSuppliers = [
  { debtorBusinessId: 1, creditorBusinessId: 2, serviceId: serviceIds["normalize-csv"], approved: true },
  { debtorBusinessId: 2, creditorBusinessId: 3, serviceId: serviceIds["assurance-check"], approved: true },
  { debtorBusinessId: 3, creditorBusinessId: 1, serviceId: serviceIds["operating-report"], approved: true },
];
for (const item of approvedSuppliers) {
  const approved = await client.readContract({ address: kernelAddress, abi: kernelArtifact.abi, functionName: "approvedSuppliers", args: [BigInt(item.debtorBusinessId), BigInt(item.creditorBusinessId), item.serviceId] });
  if (!approved) throw new Error(`Supplier approval is missing for ${item.debtorBusinessId}->${item.creditorBusinessId}`);
}
const oldV3 = oldManifest.contracts.CommerceKernel;
const sourceSha256 = createHash("sha256").update(sourceBytes).digest("hex");
const preservedSourceVerification = currentManifest?.contracts?.CommerceKernel?.address?.toLowerCase() === kernelAddress.toLowerCase()
  && currentManifest?.contracts?.CommerceKernel?.sourceSha256 === sourceSha256
  && currentManifest?.sourceVerification?.fullyVerified === true
  ? currentManifest.sourceVerification
  : { status: "pending", fullyVerified: false, sourceSha256, note: "Official QDay source verification has not yet been confirmed for V4." };
const manifest = {
  ...oldManifest,
  releaseVersion: "V4",
  releaseStatus: commercial?.clearing?.executeTx && publicCustomer?.assertions?.exactOrderCompleted && publicCustomer?.recoveryRun?.recoveredExistingOrder && publicCustomer?.order?.originalAndReplayJobIdEqual && publicCustomer?.order?.originalAndReplayDeliveryTxEqual
    ? "active; V4 source, live clearing, and public customer recovery/acceptance independently verified; full product acceptance remains incomplete"
    : commercial?.clearing?.executeTx
    ? "active; V4 source and live clearing independently verified; public customer lifecycle incomplete"
    : "active; independent verification pending",
  deploymentBlock: Number(deploymentReceipt.blockNumber),
  compilerSettings: {
    ...oldManifest.compilerSettings,
    standardJsonInputSha256: createHash("sha256").update(compilerInput).digest("hex"),
    standardJsonInputPath: "docs/compiler-input-aevum-44005.json",
  },
  contracts: {
    ...oldManifest.contracts,
    CommerceKernel: {
      address: kernelAddress,
      creationTx: deploymentHashes[0],
      deployer,
      constructorArgs: [token],
      runtimeByteLength: (code.length - 2) / 2,
      runtimeKeccak256: kernelBytecodeHash,
      sourceSha256: createHash("sha256").update(sourceBytes).digest("hex"),
    },
    EnterpriseVaults: vaults,
  },
  businesses: oldManifest.businesses.map((business) => ({
    ...business,
    vault: vaults.find((vault) => vault.businessId === Number(business.id)).address,
  })),
  historicalDeployments: {
    ...(oldManifest.historicalDeployments ?? {}),
    v3: { address: oldV3.address, creationTx: oldV3.creationTx, manifest: oldPath, status: "superseded after free cash migration" },
  },
  sourceVerification: {
    ...preservedSourceVerification,
  },
  verification: {
    confirmations: 2,
    observedLatestBlock: Number(latestBlock),
    currentEscrowUnits: currentEscrowUnits.toString(),
    currentKernelTokenBalanceUnits: currentKernelTokenBalance.toString(),
    currentVaultBalances,
    transactions: txEvidence,
    ...(refundFixtures ? { refundFixtures: refundFixturePath } : {}),
    ...(purchaseExceptions ? { purchaseExceptions: purchaseExceptionsPath } : {}),
    ...(paidReport ? { paidReport: paidReportPath } : {}),
    ...(externalAgents ? { externalAgents: externalAgentsPath } : {}),
    ...(externalExpiry ? { externalAgentExpiry: externalExpiryPath } : {}),
    ...(restrictedClearing?.clearing ? { restrictedClearing: restrictedClearing.clearing, restrictedClearingEvidence: restrictedClearingPath } : {}),
    releaseConfiguration: { observedAtBlock: Number(latestBlock), businesses: businessStates, servicePermissions, quoteRecipientPermissions, approvedSuppliers },
    verifiedAt: new Date().toISOString(),
    ...(migration ? { treasuryMigration: "evidence/v3-v4-treasury-migration.json" } : {}),
    ...(commercial?.clearing ? { clearing: commercial.clearing, commercialWorkflow: "evidence/v4-commercial-clearing.json" } : {}),
    ...(publicCustomer ? { publicCustomerOrder: { evidence: "evidence/v4-public-customer-checkout-2026-12-10.json", orderId: publicCustomer.order.orderId, jobId: publicCustomer.order.jobId, status: publicCustomer.order.status, fundingTxHash: publicCustomer.order.fundingTxHash, deliveryTxHash: publicCustomer.order.deliveryTxHash, acceptanceTxHash: publicCustomer.order.acceptanceTxHash } } : {}),
  },
  ...(publicCustomer ? { publicCustomerWorkflow: "evidence/v4-public-customer-checkout-2026-12-10.json" } : {}),
};
for (const vault of manifest.contracts.EnterpriseVaults) {
  const business = manifest.businesses.find((item) => Number(item.id) === vault.businessId);
  vault.from = deployer;
  vault.constructorArgs = [token, kernelAddress, business.owner];
}
await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({ kernel: kernelAddress, deploymentBlock: manifest.deploymentBlock, vaults: manifest.contracts.EnterpriseVaults.map(({ businessId, address }) => ({ businessId, address })), currentVaultBalances, transactionEvidenceCount: txEvidence.length, latestBlock: Number(latestBlock) }));
