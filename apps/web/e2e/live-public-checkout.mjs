import fs from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createPublicClient, createWalletClient, formatUnits, http, keccak256, parseEventLogs, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hexToString } from "viem/utils";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const releaseCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const rpc = process.env.MERCERY_RPC_URL ?? "https://rpc-test.qday.info";
const appUrl = process.env.MERCERY_PUBLIC_URL ?? "https://mercery.vercel.app";
const apiUrl = process.env.MERCERY_API_URL ?? "https://mercery-api.delealufejoel.workers.dev";
const token = "0x456569838f1d43009A91ebA4263147Afd7233483";
const kernel = "0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2";
const assuranceVault = "0x4646Fa7DFC1362cC2c9C9cB6a7AA53cAaE0f2FDA";
const customerAddress = "0x9ee56B65c32BFefC6276E4a4a54dE9D2b08A6Db0";
const serviceId = "assurance-check";
const serviceAmount = 25_000n;
const orderStatusNames = ["None", "Funded", "Delivered", "Partially accepted", "Completed", "Refunded"];
const recoveryOrderId = process.env.MERCERY_EXISTING_ORDER_ID;
const recoveryFundingTx = process.env.MERCERY_EXISTING_FUNDING_TX;
const zeroAddress = "0x0000000000000000000000000000000000000000";
const chain = { id: 44005, name: "QDay Aevum", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const erc20Abi = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalEscrow", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "vaultOf", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "event", name: "Approval", anonymous: false, inputs: [{ indexed: true, name: "owner", type: "address" }, { indexed: true, name: "spender", type: "address" }, { indexed: false, name: "value", type: "uint256" }] },
  { type: "event", name: "Transfer", anonymous: false, inputs: [{ indexed: true, name: "from", type: "address" }, { indexed: true, name: "to", type: "address" }, { indexed: false, name: "value", type: "uint256" }] },
];
const kernelAbi = JSON.parse(fs.readFileSync(path.join(root, "deployments/abis/CommerceKernel-v4.json"), "utf8"));
const publicClient = createPublicClient({ chain, transport: http(rpc, { timeout: 30_000 }) });
const clearingEvidence = JSON.parse(fs.readFileSync(path.join(root, "evidence/v4-commercial-clearing.json"), "utf8"));
const clearTx = clearingEvidence.clearing.executeTx;
const serviceInput = JSON.stringify({
  transactions: [{ id: "v4-atomic-clearing", txHash: clearTx, amountCents: 3, receiptStatus: "success", canonical: true }],
  transferEvents: [
    { transactionId: "v4-atomic-clearing", from: "0x82167c889538194A908605bCC485486B4Ea458C6", to: "0x622d9d5b2de7ec3eE7f4CF487Bb396bF766A7eEE", amountCents: 2, canonical: true },
    { transactionId: "v4-atomic-clearing", from: "0x82167c889538194A908605bCC485486B4Ea458C6", to: assuranceVault, amountCents: 1, canonical: true },
  ],
  journals: [
    { transactionId: "v4-atomic-clearing", debitCents: 3, creditCents: 0 },
    { transactionId: "v4-atomic-clearing", debitCents: 0, creditCents: 3 },
  ],
  balanceEffects: [{ transactionId: "v4-atomic-clearing", beforeCents: 3, afterCents: 0, expectedDeltaCents: -3 }],
});
if (recoveryOrderId && !/^0x[0-9a-fA-F]{64}$/.test(recoveryOrderId)) throw new Error("MERCERY_EXISTING_ORDER_ID must be a bytes32 order ID.");
if (recoveryOrderId && !/^0x[0-9a-fA-F]{64}$/.test(recoveryFundingTx ?? "")) throw new Error("MERCERY_EXISTING_FUNDING_TX must identify the existing canonical funding transaction.");

function assert(condition, message) { if (!condition) throw new Error(message); }
function bigint(value) { return BigInt(value); }
function weiCost(receipt) { return (receipt.gasUsed * (receipt.effectiveGasPrice ?? 0n)).toString(); }
function hexOrUndefined(value) { return value === undefined ? undefined : BigInt(value); }

function loadCustomerKey() {
  if (process.env.MERCERY_CUSTOMER_PRIVATE_KEY) return process.env.MERCERY_CUSTOMER_PRIVATE_KEY;
  const file = process.env.MERCERY_WALLET_FILE ?? "/tmp/mercery-wallets.json";
  const rows = JSON.parse(fs.readFileSync(file, "utf8")).data;
  const row = rows.find(item => String(item.address).toLowerCase() === customerAddress.toLowerCase());
  if (!row?.private_key) throw new Error("Set MERCERY_CUSTOMER_PRIVATE_KEY or provide the existing local wallet file.");
  return row.private_key;
}

const key = loadCustomerKey();
const customer = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
assert(customer.address.toLowerCase() === customerAddress.toLowerCase(), "The supplied wallet is not the existing customer wallet.");
const signingClient = createWalletClient({ account: customer, chain, transport: http(rpc, { timeout: 30_000 }) });

async function snapshot(blockNumber) {
  const block = blockNumber === undefined ? {} : { blockNumber };
  const [customerToken, kernelToken, escrow, providerToken, gas] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [customerAddress], ...block }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [kernel], ...block }),
    publicClient.readContract({ address: kernel, abi: erc20Abi, functionName: "totalEscrow", ...block }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [assuranceVault], ...block }),
    publicClient.getBalance({ address: customerAddress, ...block }),
  ]);
  return { customerToken, kernelToken, escrow, providerToken, gas };
}
async function kernelEventLogs(eventName, args, fromBlock, toBlock) {
  if (toBlock === undefined) toBlock = await publicClient.getBlockNumber();
  const event = kernelAbi.find(row => row.type === "event" && row.name === eventName);
  assert(event, `Kernel ABI is missing ${eventName}.`);
  const logs = [];
  for (let start = fromBlock; start <= toBlock;) {
    const end = start + 999n < toBlock ? start + 999n : toBlock;
    logs.push(...await publicClient.getLogs({ address: kernel, event, args, fromBlock: start, toBlock: end }));
    start = end + 1n;
  }
  return logs;
}

const [chainId, decimals, before] = await Promise.all([
  publicClient.getChainId(),
  publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
  snapshot(),
]);
assert(chainId === 44005 && decimals === 6, `Unexpected network/token configuration ${chainId}/${decimals}.`);
const initialOrder = recoveryOrderId ? await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "orders", args: [recoveryOrderId] }) : undefined;
const initialOrderFields = initialOrder === undefined ? undefined : Array.isArray(initialOrder) ? initialOrder : Object.values(initialOrder);
const initialOrderStatus = initialOrderFields ? Number(initialOrderFields[13]) : undefined;
if (recoveryOrderId) {
  if (initialOrderStatus === 2 || initialOrderStatus === 3) assert(before.customerToken === 0n && before.kernelToken >= serviceAmount && before.escrow >= serviceAmount, `Existing paid order is not awaiting recovery: buyer=${before.customerToken}, kernel=${before.kernelToken}, escrow=${before.escrow}.`);
  else if (initialOrderStatus === 4) assert(before.customerToken === 0n, `Completed recovery fixture has unexpected buyer balance ${before.customerToken}.`);
  else throw new Error(`Existing recovery order has unexpected on-chain state ${initialOrderStatus}.`);
} else {
  assert(before.customerToken === serviceAmount, `Customer balance must equal the exact assurance price (25,000 base units); observed ${before.customerToken}.`);
}

const walletFile = process.env.PLAYWRIGHT_EXECUTABLE_PATH ?? "/usr/bin/chromium";
const proxyUrl = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy;
const proxyParsed = proxyUrl ? new URL(proxyUrl) : undefined;
const browser = await chromium.launch({
  headless: true,
  executablePath: fs.existsSync(walletFile) ? walletFile : undefined,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
  ...(proxyParsed ? { proxy: { server: `${proxyParsed.protocol}//${proxyParsed.host}`, ...(proxyParsed.username ? { username: decodeURIComponent(proxyParsed.username) } : {}), ...(proxyParsed.password ? { password: decodeURIComponent(proxyParsed.password) } : {}) } } : {}),
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const errors = [];
const workerAttempts = [];
const rpcFailures = [];
let expectedApiInterruptionIssued = false;
const page = await context.newPage();
page.on("pageerror", error => errors.push(error.message));
page.on("console", message => {
  if (message.type() === "error" && !(expectedApiInterruptionIssued && /503 \(Service Unavailable\)/.test(message.text()))) errors.push(message.text().slice(0, 300));
});
page.on("requestfailed", request => {
  if (request.url().includes("rpc-test.qday.info")) rpcFailures.push({ method: request.method(), error: request.failure()?.errorText ?? "unknown" });
});

await context.exposeBinding("__merceryWalletRequest", async (_source, request) => {
  const params = request.params ?? [];
  if (["eth_chainId"].includes(request.method)) return "0xabe5";
  if (["net_version"].includes(request.method)) return "44005";
  if (["eth_accounts", "eth_requestAccounts"].includes(request.method)) return [customerAddress];
  if (request.method === "wallet_switchEthereumChain" || request.method === "wallet_addEthereumChain") return null;
  if (request.method === "personal_sign") {
    const messageValue = params.find(value => typeof value === "string" && !/^0x[0-9a-fA-F]{40}$/.test(value));
    const message = typeof messageValue === "string" && /^0x(?:[0-9a-fA-F]{2})+$/.test(messageValue) ? hexToString(messageValue) : String(messageValue ?? "");
    return customer.signMessage({ message });
  }
  if (["eth_signTypedData_v4", "eth_signTypedData_v3", "eth_signTypedData"].includes(request.method)) {
    const raw = params.find(value => typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value));
    const typed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const types = Object.fromEntries(Object.entries(typed.types ?? {}).filter(([name]) => name !== "EIP712Domain"));
    return customer.signTypedData({ domain: typed.domain, types, primaryType: typed.primaryType, message: typed.message });
  }
  if (request.method === "eth_sendTransaction") {
    const tx = params[0];
    assert(String(tx.from ?? customerAddress).toLowerCase() === customerAddress.toLowerCase(), "Injected wallet blocked a transaction from an unexpected account.");
    return signingClient.sendTransaction({
      account: customer, chain,
      ...(tx.to ? { to: tx.to } : {}), ...(tx.data ? { data: tx.data } : {}),
      ...(tx.value ? { value: hexOrUndefined(tx.value) } : {}), ...(tx.gas ? { gas: hexOrUndefined(tx.gas) } : {}),
      ...(tx.gasPrice ? { gasPrice: hexOrUndefined(tx.gasPrice) } : {}),
      ...(tx.maxFeePerGas ? { maxFeePerGas: hexOrUndefined(tx.maxFeePerGas) } : {}),
      ...(tx.maxPriorityFeePerGas ? { maxPriorityFeePerGas: hexOrUndefined(tx.maxPriorityFeePerGas) } : {}),
      ...(tx.nonce ? { nonce: Number(BigInt(tx.nonce)) } : {}),
    });
  }
  if (request.method === "wallet_getPermissions") return [{ parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: [customerAddress] }] }];
  throw new Error(`Unsupported wallet RPC method: ${request.method}`);
});
await context.addInitScript((savedWorkflow) => {
  if (savedWorkflow) sessionStorage.setItem(savedWorkflow.key, savedWorkflow.value);
  const listeners = new Map();
  window.ethereum = {
    isMetaMask: true,
    isConnected: () => true,
    request: args => window.__merceryWalletRequest(args),
    enable: () => window.__merceryWalletRequest({ method: "eth_requestAccounts", params: [] }),
    on: (event, callback) => { const rows = listeners.get(event) ?? []; rows.push(callback); listeners.set(event, rows); },
    removeListener: (event, callback) => listeners.set(event, (listeners.get(event) ?? []).filter(row => row !== callback)),
  };
}, recoveryOrderId ? {
  key: `mercery:paid-workflow:${customerAddress.toLowerCase()}:${recoveryOrderId.toLowerCase()}`,
  value: JSON.stringify({ serviceId, input: serviceInput, inputType: "json" }),
} : null);

await context.route("https://rpc-test.qday.info/**", async route => {
  try {
    const request = route.request();
    const response = await fetch(request.url(), { method: request.method(), headers: { "content-type": "application/json" }, ...(request.postData() ? { body: request.postData() } : {}) });
    await route.fulfill({ status: response.status, contentType: response.headers.get("content-type") ?? "application/json", body: await response.text() });
  } catch (error) {
    rpcFailures.push({ method: route.request().method(), error: error instanceof Error ? error.message : "proxy failure" });
    await route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "rpc_proxy_failure" }) });
  }
});

await context.route(`${apiUrl}/v1/jobs/service`, async route => {
  const request = route.request();
  if (request.method() !== "POST") return route.continue();
  const upstream = await route.fetch({ timeout: 120_000 });
  const bytes = await upstream.body();
  const body = JSON.parse(bytes.toString("utf8"));
  workerAttempts.push({ upstreamStatus: upstream.status(), clientStatus: null, jobId: body.jobId, state: body.state, outputDigest: body.outputDigest, deliveryTxHash: body.delivery?.transactionHash, canonical: body.delivery?.canonical, requestKey: request.headers()["idempotency-key"], requestBody: JSON.parse(request.postData() ?? "{}") });
  if (workerAttempts.length === 1) {
    const headers = upstream.headers();
    const cors = Object.fromEntries(Object.entries(headers).filter(([name]) => name.startsWith("access-control-") || name === "vary"));
    expectedApiInterruptionIssued = true;
    workerAttempts[0].clientStatus = 503;
    await route.fulfill({ status: 503, contentType: "application/json", headers: cors, body: JSON.stringify({ error: "simulated_response_interruption", message: "The durable Worker result was committed; the client response was interrupted for recovery verification." }) });
  } else {
    const headers = upstream.headers();
    const safeHeaders = Object.fromEntries(Object.entries(headers).filter(([name]) => name.startsWith("access-control-") || name === "vary" || name === "cache-control"));
    workerAttempts[workerAttempts.length - 1].clientStatus = upstream.status();
    await route.fulfill({ status: upstream.status(), contentType: "application/json", headers: safeHeaders, body: bytes });
  }
});

let orderId = recoveryOrderId;
let fundingTx = recoveryFundingTx;
let acceptanceTx;
let recoveredArtifact;
try {
  await page.goto(appUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.getByText("3 listed services", { exact: true }).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Connect wallet" }).click();
  const signInButton = page.locator(".topbarTools").getByRole("button", { name: "Sign in" });
  await signInButton.waitFor({ timeout: 20_000 });
  await signInButton.click();
  await page.locator(".topbarTools").getByRole("button", { name: "Sign out" }).waitFor({ timeout: 20_000 });

  let savedOrder;
  if (recoveryOrderId) {
    await page.getByRole("link", { name: "Orders" }).click();
    await page.getByRole("heading", { name: "Orders" }).waitFor();
    await page.getByLabel("Order ID").fill(recoveryOrderId);
    await page.getByRole("button", { name: "Read and resume order" }).click();
    await page.getByText("Order recovery:", { exact: false }).waitFor({ timeout: 120_000 });
    assert(workerAttempts.length === 1 && workerAttempts[0].upstreamStatus === 200 && workerAttempts[0].clientStatus === 503 && workerAttempts[0].state === "completed", "The existing Worker job was not durably completed before its client response was interrupted.");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Orders" }).waitFor({ timeout: 60_000 });
    const connectButton = page.getByRole("button", { name: "Connect wallet" });
    if (await connectButton.count()) await connectButton.click();
    const signInButton = page.locator(".topbarTools").getByRole("button", { name: "Sign in" });
    if (await signInButton.count()) {
      await signInButton.click();
      await page.locator(".topbarTools").getByRole("button", { name: "Sign out" }).waitFor({ timeout: 20_000 });
    }
    await page.getByRole("link", { name: "Orders" }).click();
    await page.getByLabel("Order ID").fill(recoveryOrderId);
    await page.getByRole("button", { name: "Read and resume order" }).click();
    await page.getByText("Paid service verified for order", { exact: false }).waitFor({ timeout: 120_000 });
    assert(workerAttempts.length === 2, "Reload recovery did not replay the original durable API request.");
    fundingTx = recoveryFundingTx;
    savedOrder = await page.evaluate(({ address, id }) => JSON.parse(localStorage.getItem(`mercery:orders:${address.toLowerCase()}`) ?? "[]").find(row => row.orderId.toLowerCase() === id.toLowerCase()), { address: customerAddress, id: recoveryOrderId });
    assert(savedOrder?.txHash?.toLowerCase() === recoveryFundingTx.toLowerCase(), "Reload recovery did not restore the original funding transaction.");
  } else {
    await page.getByRole("link", { name: "Orders" }).click();
    await page.getByRole("heading", { name: "Orders" }).waitFor();
    await page.getByLabel("Service").selectOption(serviceId);
    await page.getByLabel("Exact job input").fill(serviceInput);
    await page.getByRole("button", { name: "Request signed quote" }).click();
    await page.getByText("Verified EIP-712 quote · no funds moved", { exact: true }).waitFor({ timeout: 60_000 });
    const quoteText = await page.locator(".resultPanel").first().innerText();
    assert(quoteText.includes("0.025 tUSD8"), "The returned quote is not exactly 0.025 tUSD8.");
    await page.getByRole("link", { name: "Developer" }).click();
    await page.getByRole("button", { name: "Check paid service route" }).click();
    await page.getByText("Worker health advertises paid service jobs", { exact: false }).waitFor({ timeout: 20_000 });
    await page.getByRole("link", { name: "Orders" }).click();
    const savedBeforeFunding = await page.evaluate(address => ({
      rows: JSON.parse(localStorage.getItem(`mercery:orders:${address.toLowerCase()}`) ?? "[]").map(row => ({ orderId: row.orderId, quoteId: row.quoteId, serviceId: row.serviceId, hasTerms: Boolean(row.signedQuote) })),
      keys: Object.keys(localStorage).filter(key => key.startsWith("mercery:orders:")),
    }), customerAddress);
    console.log(JSON.stringify({ savedBeforeFunding }));
    await page.getByRole("button", { name: "Approve exact amount and fund signed quote" }).click();
    await page.getByText("Order funding/recovery:", { exact: false }).waitFor({ timeout: 120_000 });
    assert(workerAttempts.length === 1 && workerAttempts[0].upstreamStatus === 200 && workerAttempts[0].clientStatus === 503 && workerAttempts[0].state === "completed", "The first Worker execution did not durably complete before its response was interrupted.");
    const savedAfterInterruption = await page.evaluate(address => JSON.parse(localStorage.getItem(`mercery:orders:${address.toLowerCase()}`) ?? "[]"), customerAddress);
    savedOrder = savedAfterInterruption.find(row => row.serviceId === serviceId && row.signedQuote);
    assert(savedOrder?.orderId && savedOrder?.txHash, "The original order and funding transaction were not retained for recovery.");
    orderId = savedOrder.orderId;
    fundingTx = savedOrder.txHash;
    await page.getByRole("button", { name: "Resume same order / recover artifact" }).click();
    await page.getByText("Paid service verified for order", { exact: false }).waitFor({ timeout: 120_000 });
    assert(workerAttempts.length === 2, "Recovery did not replay the original durable API request.");
  }
  assert(workerAttempts[1].upstreamStatus === 200 && workerAttempts[1].clientStatus === 200 && workerAttempts[1].state === "completed", "The recovered Worker response is not complete.");
  assert(workerAttempts[0].jobId === workerAttempts[1].jobId && workerAttempts[0].outputDigest === workerAttempts[1].outputDigest && workerAttempts[0].deliveryTxHash === workerAttempts[1].deliveryTxHash, "Recovery created a different job, artifact, or on-chain delivery.");
  assert(workerAttempts[0].requestKey === workerAttempts[1].requestKey && JSON.stringify(workerAttempts[0].requestBody) === JSON.stringify(workerAttempts[1].requestBody), "Recovery did not reuse the original API idempotency key and byte-equivalent request body.");
  const savedArtifacts = await page.evaluate(address => JSON.parse(localStorage.getItem(`mercery:artifacts:${address.toLowerCase()}`) ?? "[]"), customerAddress);
  recoveredArtifact = savedArtifacts.find(row => row.orderId?.toLowerCase() === orderId.toLowerCase());
  assert(recoveredArtifact?.outputDigest === workerAttempts[1].outputDigest, "The recovered paid artifact digest differs from the durable Worker result.");
  assert(recoveredArtifact?.artifact?.verdict === "pass", "The assurance service did not return a passing result for the real V4 clearing evidence.");

  await page.getByLabel("Order ID").fill(orderId);
  await page.getByRole("button", { name: "Read and resume order" }).click();
  const currentOrderStatus = await page.locator(".orderDetails .pill").innerText({ timeout: 60_000 });
  if (currentOrderStatus === "Delivered") {
    const accept = page.getByRole("button", { name: "Accept final" });
    await accept.waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll(".orderDetails button")].find(element => element.textContent?.trim() === "Accept final");
      return Boolean(button && !button.disabled);
    }, undefined, { timeout: 15_000 });
    await accept.click();
  } else {
    assert(currentOrderStatus === "Completed", `Existing order has unexpected pre-acceptance state ${currentOrderStatus}.`);
  }
  await page.locator(".orderDetails").getByText("Completed", { exact: true }).waitFor({ timeout: 60_000 });

  assert(fundingTx && workerAttempts[1].deliveryTxHash, "Funding or delivery transaction evidence is missing.");
  const [fundingReceipt, deliveryReceipt] = await Promise.all([
    publicClient.getTransactionReceipt({ hash: fundingTx }),
    publicClient.getTransactionReceipt({ hash: workerAttempts[1].deliveryTxHash }),
  ]);
  const approvalLogs = await publicClient.getLogs({ address: token, event: erc20Abi.find(row => row.type === "event" && row.name === "Approval"), args: { owner: customerAddress, spender: kernel }, fromBlock: fundingReceipt.blockNumber - 999n, toBlock: fundingReceipt.blockNumber });
  const exactApproval = approvalLogs.filter(log => log.args.value === serviceAmount);
  assert(exactApproval.length === 1 && exactApproval[0].transactionHash, "The exact customer-to-kernel allowance receipt is missing or duplicated.");
  const approvalTx = exactApproval[0].transactionHash;
  const approvalReceipt = await publicClient.getTransactionReceipt({ hash: approvalTx });
  const completedLogs = await kernelEventLogs("OrderCompleted", { orderId }, fundingReceipt.blockNumber);
  assert(completedLogs.length === 1 && completedLogs[0].transactionHash, "The canonical order has no unique OrderCompleted receipt.");
  acceptanceTx = completedLogs[0].transactionHash;
  const acceptanceReceipt = await publicClient.getTransactionReceipt({ hash: acceptanceTx });
  for (const receipt of [approvalReceipt, fundingReceipt, deliveryReceipt, acceptanceReceipt]) {
    assert(receipt.status === "success", `A purchase receipt failed: ${receipt.transactionHash}`);
    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    assert(block.hash.toLowerCase() === receipt.blockHash.toLowerCase(), `A purchase receipt is not canonical: ${receipt.transactionHash}`);
  }
  const funded = parseEventLogs({ abi: kernelAbi, logs: fundingReceipt.logs, eventName: "OrderFunded", strict: false }).find(row => row.args.orderId.toLowerCase() === orderId.toLowerCase() && row.args.amount === serviceAmount);
  const approved = parseEventLogs({ abi: erc20Abi, logs: approvalReceipt.logs, eventName: "Approval", strict: false }).find(row => row.address.toLowerCase() === token.toLowerCase() && row.args.owner.toLowerCase() === customerAddress.toLowerCase() && row.args.spender.toLowerCase() === kernel.toLowerCase() && row.args.value === serviceAmount);
  const paidTransfer = parseEventLogs({ abi: erc20Abi, logs: fundingReceipt.logs, eventName: "Transfer", strict: false }).find(row => row.address.toLowerCase() === token.toLowerCase() && row.args.from.toLowerCase() === customerAddress.toLowerCase() && row.args.to.toLowerCase() === kernel.toLowerCase() && row.args.value === serviceAmount);
  const delivered = parseEventLogs({ abi: kernelAbi, logs: deliveryReceipt.logs, eventName: "DeliverySubmitted", strict: false }).find(row => row.args.orderId.toLowerCase() === orderId.toLowerCase() && row.args.deliveryHash.toLowerCase() === `0x${recoveredArtifact.outputDigest}`.toLowerCase());
  const completed = parseEventLogs({ abi: kernelAbi, logs: acceptanceReceipt.logs, eventName: "OrderCompleted", strict: false }).find(row => row.args.orderId.toLowerCase() === orderId.toLowerCase() && row.args.amount === serviceAmount);
  const receivedTransfer = parseEventLogs({ abi: erc20Abi, logs: acceptanceReceipt.logs, eventName: "Transfer", strict: false }).find(row => row.address.toLowerCase() === token.toLowerCase() && row.args.from.toLowerCase() === kernel.toLowerCase() && row.args.to.toLowerCase() === assuranceVault.toLowerCase() && row.args.value === serviceAmount);
  assert(approved && funded && paidTransfer && delivered && completed && receivedTransfer && approvalReceipt.blockNumber <= fundingReceipt.blockNumber, "Canonical receipts do not contain exact allowance, funding, delivery, completion and token-transfer events.");

  const [rawOrder, rawQuote] = await Promise.all([
    publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "orders", args: [orderId] }),
    publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "quotes", args: [savedOrder.quoteId] }),
  ]);
  const fields = Array.isArray(rawOrder) ? rawOrder : Object.values(rawOrder);
  const quoteFields = Array.isArray(rawQuote) ? rawQuote : Object.values(rawQuote);
  const inputHash = keccak256(stringToHex(serviceInput));
  assert(String(quoteFields[3]).toLowerCase() === inputHash.toLowerCase() && bigint(quoteFields[4]) === serviceAmount && Boolean(quoteFields[10]), "The canonical quote does not match the recovered request input, exact service price, and funded state.");
  const [after, providerVault] = await Promise.all([snapshot(), publicClient.readContract({ address: kernel, abi: erc20Abi, functionName: "vaultOf", args: [3n] })]);
  assert(bigint(fields[3]) === serviceAmount && bigint(fields[4]) === 0n && String(fields[5]).toLowerCase() === zeroAddress.toLowerCase() && Number(fields[13]) === 4, "On-chain order terms or final state are not correct.");
  const balancesReconcile = recoveryOrderId
    ? initialOrderStatus === 4
      ? after.customerToken === before.customerToken && after.escrow === before.escrow && after.kernelToken === before.kernelToken && after.providerToken === before.providerToken
      : after.customerToken === before.customerToken && after.escrow === before.escrow - serviceAmount && after.kernelToken === before.kernelToken - serviceAmount && after.providerToken - before.providerToken === serviceAmount
    : after.customerToken === 0n && after.escrow === before.escrow && after.kernelToken === before.kernelToken && after.providerToken - before.providerToken === serviceAmount;
  assert(balancesReconcile, "Post-purchase tUSD8 balances or escrow do not reconcile.");
  const allFundingEvents = await kernelEventLogs("OrderFunded", { orderId }, fundingReceipt.blockNumber);
  assert(allFundingEvents.length === 1 && allFundingEvents[0].transactionHash.toLowerCase() === fundingTx.toLowerCase(), "The recovered order does not have exactly one canonical funding event.");
  const allDeliveryEvents = await kernelEventLogs("DeliverySubmitted", { orderId }, fundingReceipt.blockNumber);
  assert(allDeliveryEvents.length === 1 && allDeliveryEvents[0].transactionHash.toLowerCase() === workerAttempts[1].deliveryTxHash.toLowerCase(), "The recovered order does not have exactly one canonical delivery event.");
  const [approvalBefore, approvalAfter, fundingBefore, fundingAfter, acceptanceBefore, acceptanceAfter] = await Promise.all([
    snapshot(approvalReceipt.blockNumber - 1n), snapshot(approvalReceipt.blockNumber), snapshot(fundingReceipt.blockNumber - 1n), snapshot(fundingReceipt.blockNumber), snapshot(acceptanceReceipt.blockNumber - 1n), snapshot(acceptanceReceipt.blockNumber),
  ]);
  assert(approvalBefore.customerToken === approvalAfter.customerToken && approvalBefore.kernelToken === approvalAfter.kernelToken && approvalBefore.escrow === approvalAfter.escrow && approvalAfter.gas < approvalBefore.gas, "The exact allowance receipt unexpectedly moved tUSD8 or omitted its native gas effect.");
  assert(fundingBefore.customerToken - fundingAfter.customerToken === serviceAmount && fundingAfter.kernelToken - fundingBefore.kernelToken === serviceAmount && fundingAfter.escrow - fundingBefore.escrow === serviceAmount, "Funding block-specific customer/kernel/escrow effects do not equal the exact authorized amount.");
  assert(acceptanceBefore.kernelToken - acceptanceAfter.kernelToken === serviceAmount && acceptanceAfter.providerToken - acceptanceBefore.providerToken === serviceAmount && acceptanceBefore.escrow - acceptanceAfter.escrow === serviceAmount, "Acceptance block-specific kernel/vault/escrow effects do not equal the exact authorized amount.");
  assert(String(providerVault).toLowerCase() === assuranceVault.toLowerCase(), "The provider vault does not match Enterprise C.");
  assert(errors.length === 0, `Public browser errors: ${errors.join(" | ")}`);
  assert(rpcFailures.length === 0, `Browser RPC proxy failures: ${JSON.stringify(rpcFailures)}`);

  const transactions = [approvalReceipt, fundingReceipt, deliveryReceipt, acceptanceReceipt].map(receipt => ({
    hash: receipt.transactionHash, from: receipt.from, to: receipt.to, blockNumber: receipt.blockNumber.toString(), blockHash: receipt.blockHash,
    status: receipt.status, gasUsed: receipt.gasUsed.toString(), effectiveGasPrice: receipt.effectiveGasPrice?.toString() ?? null,
    gasCostWei: weiCost(receipt), canonical: true,
  }));
  const evidence = {
    checkedAt: new Date().toISOString(), releaseCommit, publicUrl: appUrl,
    chain: { chainId, rpc, token, decimals, kernel },
    buyer: customerAddress,
    recoveryRun: recoveryOrderId ? { interruptedAfterOriginalPaidDelivery: true, recoveredExistingOrder: true, noReplacementQuoteOrFunding: true, initialOrderStatus: initialOrderStatus === undefined ? null : orderStatusNames[initialOrderStatus], recoveryOrderId, originalFundingTx: recoveryFundingTx } : null,
    service: { id: serviceId, providerBusinessId: 3, priceUnits: serviceAmount.toString(), price: `${formatUnits(serviceAmount, decimals)} tUSD8`, milestoneUnits: "0", milestoneRecipient: zeroAddress },
    order: { orderId, quoteId: savedOrder.quoteId, inputHash, fundingTxHash: fundingTx, deliveryTxHash: workerAttempts[1].deliveryTxHash, acceptanceTxHash: acceptanceTx,
      status: Number(fields[13]), releasedUnits: String(fields[6]), refundedUnits: String(fields[7]), deliveryHash: String(fields[11]), outputDigest: recoveredArtifact.outputDigest, approvalTxHash: approvalTx,
      jobId: recoveredArtifact.jobId, verdict: recoveredArtifact.artifact.verdict, findings: recoveredArtifact.artifact.findings, artifact: recoveredArtifact.artifact, recoveryAttemptCount: workerAttempts.length,
      originalRequestKey: workerAttempts[0].requestKey, replayRequestKey: workerAttempts[1].requestKey, exactRequestBodyReused: JSON.stringify(workerAttempts[0].requestBody) === JSON.stringify(workerAttempts[1].requestBody),
      originalAndReplayJobIdEqual: workerAttempts[0].jobId === workerAttempts[1].jobId,
      originalAndReplayDeliveryTxEqual: workerAttempts[0].deliveryTxHash === workerAttempts[1].deliveryTxHash },
    recovery: { firstDurableWorkerResponse: workerAttempts[0], replayedWorkerResponse: workerAttempts[1], sameResult: workerAttempts[0].jobId === workerAttempts[1].jobId && workerAttempts[0].outputDigest === workerAttempts[1].outputDigest && workerAttempts[0].deliveryTxHash === workerAttempts[1].deliveryTxHash },
    receipts: transactions,
    balances: { beforeBaseUnits: { buyer: before.customerToken.toString(), kernel: before.kernelToken.toString(), escrow: before.escrow.toString(), providerVault: before.providerToken.toString(), buyerGasWei: before.gas.toString() },
      afterBaseUnits: { buyer: after.customerToken.toString(), kernel: after.kernelToken.toString(), escrow: after.escrow.toString(), providerVault: after.providerToken.toString(), buyerGasWei: after.gas.toString() },
      escrowDecreasedByAcceptedPrice: acceptanceBefore.escrow - acceptanceAfter.escrow === serviceAmount,
      providerVaultDeltaUnits: (acceptanceAfter.providerToken - acceptanceBefore.providerToken).toString(), buyerTokenDeltaUnits: (fundingAfter.customerToken - fundingBefore.customerToken).toString(),
      historicalLifecycleBlockSnapshots: { approvalBefore: Object.fromEntries(Object.entries(approvalBefore).map(([key, value]) => [key, value.toString()])), approvalAfter: Object.fromEntries(Object.entries(approvalAfter).map(([key, value]) => [key, value.toString()])), fundingBefore: Object.fromEntries(Object.entries(fundingBefore).map(([key, value]) => [key, value.toString()])), fundingAfter: Object.fromEntries(Object.entries(fundingAfter).map(([key, value]) => [key, value.toString()])), acceptanceBefore: Object.fromEntries(Object.entries(acceptanceBefore).map(([key, value]) => [key, value.toString()])), acceptanceAfter: Object.fromEntries(Object.entries(acceptanceAfter).map(([key, value]) => [key, value.toString()])) } },
    assertions: { exactAllowance: Boolean(approved), exactOrderFunded: Boolean(funded), exactlyOneFundingEvent: allFundingEvents.length === 1, exactCustomerTokenTransfer: Boolean(paidTransfer), exactArtifactDelivery: Boolean(delivered), exactlyOneDeliveryEvent: allDeliveryEvents.length === 1, exactOrderCompleted: Boolean(completed), exactProviderVaultTransfer: Boolean(receivedTransfer), canonicalSuccessReceipts: true, noSecondJobOrDelivery: workerAttempts[0].jobId === workerAttempts[1].jobId && workerAttempts[0].deliveryTxHash === workerAttempts[1].deliveryTxHash },
  };
  fs.writeFileSync(path.join(root, "evidence/v4-public-customer-checkout-2026-12-10.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify({ success: true, orderId, fundingTx, deliveryTx: workerAttempts[1].deliveryTxHash, acceptanceTx, jobId: recoveredArtifact.jobId, artifactDigest: recoveredArtifact.outputDigest, assuranceVerdict: recoveredArtifact.artifact.verdict, customerAfter: formatUnits(after.customerToken, decimals), providerVaultAfter: formatUnits(after.providerToken, decimals), evidence: "evidence/v4-public-customer-checkout-2026-12-10.json" }));
} catch (error) {
  await page.screenshot({ path: "/tmp/mercery-live-checkout-failure.png", fullPage: true }).catch(() => {});
  const notice = await page.locator(".notice").allInnerTexts().catch(() => []);
  console.error(JSON.stringify({ liveCheckoutFailed: error instanceof Error ? error.message : String(error), notice, pageErrors: errors, rpcFailures }));
  throw error;
} finally {
  await context.close();
  await browser.close();
}
