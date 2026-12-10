import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import {
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult, hashTypedData, keccak256, parseTransaction, recoverTypedDataAddress, stringToHex
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(apiDir, "node_modules", ".bin", "wrangler");
const payer = privateKeyToAccount("0x" + "01".repeat(32));
const stranger = privateKeyToAccount("0x" + "02".repeat(32));
const signerKeys = ["analytics provider signer fixture", "normalizer provider signer fixture", "assurance provider signer fixture"]
  .map(seed => "0x" + createHash("sha256").update(seed).digest("hex"));
const providers = signerKeys.map(key => privateKeyToAccount(key));
const ownerKeys = ["analytics provider owner fixture", "normalizer provider owner fixture", "assurance provider owner fixture"]
  .map(seed => "0x" + createHash("sha256").update(seed).digest("hex"));
const providerOwners = ownerKeys.map(key => privateKeyToAccount(key));
const supplier = providerOwners[0];
const kernel = "0x9900000000000000000000000000000000000001";
const token = "0x456569838f1d43009A91ebA4263147Afd7233483";
const blockHash = "0x" + "cd".repeat(32);
const serviceAbi = [
  { type: "function", name: "quotes", stateMutability: "view", inputs: [{ name: "quoteId", type: "bytes32" }], outputs: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "deadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "milestoneRecipient", type: "address" }, { name: "salt", type: "bytes32" }, { name: "funded", type: "bool" }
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
  { type: "function", name: "quoteServicePermission", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }, { name: "serviceId", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "quoteRecipientPermission", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }, { name: "recipient", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "token", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "reserveFloor", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "quoteDigest", stateMutability: "view", inputs: [{ name: "terms", type: "tuple", components: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
  ] }], outputs: [{ name: "digest", type: "bytes32" }] },
  { type: "function", name: "fundOrder", stateMutability: "nonpayable", inputs: [{ name: "quoteId", type: "bytes32" }, { name: "orderId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "fundOrderWithQuote", stateMutability: "nonpayable", inputs: [
    { name: "terms", type: "tuple", components: [
      { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" }, { name: "inputHash", type: "bytes32" },
      { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" }, { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" },
      { name: "deliveryDeadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
    ] }, { name: "signature", type: "bytes" }, { name: "orderId", type: "bytes32" }
  ], outputs: [{ name: "quoteId", type: "bytes32" }] },
  { type: "function", name: "submitDelivery", stateMutability: "nonpayable", inputs: [{ name: "orderId", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }], outputs: [] },
  { type: "function", name: "purchases", stateMutability: "view", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [
    { name: "debtorBusinessId", type: "uint256" }, { name: "creditorBusinessId", type: "uint256" }, { name: "amount", type: "uint256" },
    { name: "dueDate", type: "uint64" }, { name: "acceptBy", type: "uint64" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceDeadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }, { name: "reservedAmount", type: "uint256" },
    { name: "resolutionAmount", type: "uint256" }, { name: "immediate", type: "bool" }, { name: "debtorResolutionApproved", type: "bool" },
    { name: "creditorResolutionApproved", type: "bool" }, { name: "status", type: "uint8" }
  ] },
  { type: "function", name: "approvedSuppliers", stateMutability: "view", inputs: [{ name: "debtor", type: "uint256" }, { name: "creditor", type: "uint256" }, { name: "serviceId", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "deliverPurchase", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }], outputs: [] },
  { type: "event", name: "OrderFunded", anonymous: false, inputs: [
    { indexed: true, name: "orderId", type: "bytes32" }, { indexed: true, name: "quoteId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
  ] },
  { type: "event", name: "DeliverySubmitted", anonymous: false, inputs: [
    { indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "deliveryHash", type: "bytes32" }
  ] },
  { type: "event", name: "PurchaseDelivered", anonymous: false, inputs: [
    { indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: false, name: "deliveryHash", type: "bytes32" }
  ] }
] ;
const tokenConfigAbi = [{ type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] }];
const transferAbi = [{ type: "event", name: "Transfer", anonymous: false, inputs: [
  { indexed: true, name: "from", type: "address" }, { indexed: true, name: "to", type: "address" }, { indexed: false, name: "value", type: "uint256" }
] }];
const txAbi = serviceAbi;
const deliveryAbi = serviceAbi;
const rpcState = { fixture: null, purchase: null, deliveryMode: "success", deliverySendCount: 0, deliveryTx: null, deliveryReceipt: null, deliveryLog: null, headBlock: "0xa", logQueries: [] };
const quoteAssuranceRecipient = "0x8800000000000000000000000000000000000088";
const testQuoteTypes = { QuoteTerms: [
  { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
  { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
  { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
  { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
] };
const testDomain = { name: "MERCERY CommerceKernel", version: "2", chainId: 44005, verifyingContract: kernel };
let worker;
let baseUrl;
let persistDir;
let rpcServer;
let rpcUrl;
let workerPort;
let workerConfig;
let payerSession;
let strangerSession;
let supplierSession;
let supplierOwnerSessions;
let orderNonce = 1;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const makeHash = n => "0x" + BigInt(n).toString(16).padStart(64, "0");
const sqlQuote = value => "'" + String(value).replaceAll("'", "''") + "'";
const priceFor = serviceId => ({ "operating-report": 120000n, "normalize-csv": 45000n, "assurance-check": 25000n })[serviceId];
const businessFor = serviceId => ({ "operating-report": 1n, "normalize-csv": 2n, "assurance-check": 3n })[serviceId];
const sampleFor = serviceId => serviceId === "assurance-check"
  ? { input: JSON.stringify({ transactions: [{ id: "tx-1", amountCents: 125, receiptStatus: "success", canonical: true, txHash: makeHash(700) }] }), inputType: "json" }
  : { input: "date,category,amount,description\n2026-12-01,operations,1.25,Invoice A\n", inputType: "csv" };

async function fixture(serviceId, input, options = {}) {
  const n = orderNonce++;
  const orderId = makeHash(1000 + n);
  const txHash = makeHash(2000 + n);
  const amount = priceFor(serviceId);
  const serviceHash = keccak256(stringToHex(options.onchainServiceId ?? serviceId));
  const inputHash = keccak256(stringToHex(options.onchainInput ?? input));
  const providerId = businessFor(serviceId);
  const providerIndex = Number(providerId - 1n);
  const milestoneAmount = serviceId === "operating-report" ? 20000n : 0n;
  const milestoneRecipient = milestoneAmount > 0n ? quoteAssuranceRecipient : "0x0000000000000000000000000000000000000000";
  const signedTerms = options.fundingMode === "eip712" ? {
    providerBusinessId: providerId, payer: payer.address, serviceId: serviceHash, inputHash, price: amount, milestoneAmount,
    milestoneRecipient, tokenAddress: token, deliveryDeadline: 2000000000n, acceptanceWindow: 7200n, salt: makeHash(9000 + n),
    ...(options.signedTermsOverride ?? {})
  } : null;
  const quoteId = signedTerms ? hashTypedData({ domain: testDomain, types: testQuoteTypes, primaryType: "QuoteTerms", message: signedTerms }) : makeHash(3000 + n);
  const signature = signedTerms ? await providers[providerIndex].signTypedData({ domain: testDomain, types: testQuoteTypes, primaryType: "QuoteTerms", message: signedTerms }) : null;
  const payerFrom = options.sender ?? payer.address;
  const eventOrderId = options.eventOrderId ?? orderId;
  const txOrderId = options.txOrderId ?? orderId;
  const eventTopics = encodeEventTopics({ abi: serviceAbi, eventName: "OrderFunded", args: { orderId: eventOrderId, quoteId } });
  const transferTopics = encodeEventTopics({ abi: transferAbi, eventName: "Transfer", args: { from: payerFrom, to: kernel } });
  const logs = [
    { address: options.emitter ?? kernel, topics: eventTopics, data: encodeAbiParameters([{ type: "uint256" }], [amount]), logIndex: "0x0", transactionHash: txHash, blockNumber: "0x8", blockHash },
    { address: token, topics: transferTopics, data: encodeAbiParameters([{ type: "uint256" }], [amount]), logIndex: "0x1", transactionHash: txHash, blockNumber: "0x8", blockHash }
  ];
  const transactionInput = signedTerms
    ? encodeFunctionData({ abi: serviceAbi, functionName: "fundOrderWithQuote", args: [signedTerms, signature, txOrderId] })
    : encodeFunctionData({ abi: serviceAbi, functionName: "fundOrder", args: [quoteId, txOrderId] });
  rpcState.fixture = {
    serviceId, input, orderId, quoteId, txHash, amount, serviceHash, inputHash, logs, signedTerms,
    tx: { hash: txHash, from: payerFrom, to: kernel, nonce: "0x1", blockNumber: null, blockHash: null,
      input: transactionInput },
    receipt: { transactionHash: txHash, status: options.status ?? "0x1", blockNumber: "0x8", blockHash, from: payerFrom, to: kernel, logs },
    canonicalHash: options.canonicalHash ?? blockHash,
    providerId, payer: payer.address, providerOwner: providerOwners[providerIndex].address, operator: providers[providerIndex].address,
    milestoneAmount, milestoneRecipient, deliveryHash: "0x" + "00".repeat(32), orderStatus: options.orderStatus ?? 1
  };
  rpcState.deliveryMode = options.deliveryMode ?? "success";
  rpcState.deliverySendCount = 0;
  rpcState.deliveryTx = null;
  rpcState.deliveryReceipt = null;
  rpcState.deliveryLog = null;
  rpcState.headBlock = "0xa";
  rpcState.logQueries = [];
  return { orderId, quoteId, txHash, body: { orderId, fundingTxHash: txHash, serviceId, input, inputType: sampleFor(serviceId).inputType } };
}

before(async () => {
  persistDir = await mkdtemp(path.join(tmpdir(), "mercery-service-test-"));
  workerConfig = path.join(persistDir, "wrangler.test.toml");
  await writeFile(workerConfig, `name = "mercery-api-test"\nmain = "/workspace/apps/api/src/index.ts"\ncompatibility_date = "2026-12-09"\ncompatibility_flags = ["nodejs_compat"]\n\n[vars]\nCHAIN_ID = "44005"\nRPC_URL = "http://127.0.0.1:1"\nTOKEN_ADDRESS = "${token}"\nEXPLORER_URL = "https://explorer-test.qday.info"\nKERNEL_ADDRESS = "${kernel}"\nDEPLOY_BLOCK = "1"\nCONFIRMATIONS = "2"\nALLOWED_ORIGINS = "*"\nINPUT_LIMIT_BYTES = "2000000"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "mercery"\ndatabase_id = "5375e789-0ce8-49b3-8c04-1adbe15bef06"\nmigrations_dir = "/workspace/migrations"\n`);
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--file", "../../migrations/0001_initial.sql"], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  execFileSync(wrangler, ["--config", workerConfig, "d1", "migrations", "apply", "mercery", "--local", "--persist-to", persistDir], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  rpcServer = createServer(async (request, response) => {
    try {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const { id: rpcId, method, params } = JSON.parse(raw);
    const current = rpcState.fixture;
    let result = null;
    if (method === "eth_chainId") result = "0xabe5";
    else if (method === "eth_blockNumber") result = rpcState.headBlock;
    else if (method === "eth_getBlockByNumber") result = { number: params[0], hash: current?.canonicalHash ?? blockHash };
    else if (method === "eth_getTransactionByHash" && rpcState.commercialTxs?.has(params[0])) result = rpcState.commercialTxs.get(params[0]).tx;
    else if (method === "eth_getTransactionReceipt" && rpcState.commercialTxs?.has(params[0])) result = rpcState.commercialTxs.get(params[0]).receipt;
    else if (method === "eth_getTransactionByHash") result = current?.txHash === params[0] ? current.tx : rpcState.deliveryTx?.hash === params[0] ? rpcState.deliveryTx : null;
    else if (method === "eth_getTransactionReceipt") result = current?.txHash === params[0] ? current.receipt : rpcState.deliveryTx?.hash === params[0] ? rpcState.deliveryReceipt : null;
    else if (method === "eth_getTransactionCount") result = "0x" + (rpcState.deliverySendCount + 1).toString(16);
    else if (method === "eth_gasPrice") result = "0x1";
    else if (method === "eth_estimateGas") result = "0x30d40";
    else if (method === "eth_getLogs") {
      const filter = params[0];
      const fromBlock = BigInt(filter.fromBlock);
      const toBlock = BigInt(filter.toBlock);
      rpcState.logQueries.push({ fromBlock: fromBlock.toString(), toBlock: toBlock.toString() });
      if (toBlock - fromBlock + 1n > 1000n) throw new Error("eth_getLogs range exceeds provider cap");
      const eventBlock = rpcState.deliveryLog?.blockNumber ? BigInt(rpcState.deliveryLog.blockNumber) : -1n;
      result = rpcState.deliveryLog && eventBlock >= fromBlock && eventBlock <= toBlock ? [rpcState.deliveryLog] : [];
    }
    else if (method === "eth_sendRawTransaction") {
      const rawTx = params[0];
      const parsed = parseTransaction(rawTx);
      const txHash = keccak256(rawTx);
      const decoded = decodeFunctionData({ abi: serviceAbi, data: parsed.data });
      rpcState.deliverySendCount++;
      const isPurchase = decoded.functionName === "deliverPurchase";
      const [resourceId, deliveryHash] = decoded.args;
      const transactionSender = isPurchase ? providers[Number(rpcState.purchase.supplierBusinessId - 1n)].address
        : providers[Number(current.providerId - 1n)].address;
      rpcState.deliveryTx = { hash: txHash, from: transactionSender, to: parsed.to, nonce: "0x" + BigInt(parsed.nonce ?? 1).toString(16), input: parsed.data, blockNumber: null, blockHash: null };
      const ambiguousFirst = rpcState.deliveryMode === "ambiguous" && rpcState.deliverySendCount === 1;
      const failed = rpcState.deliveryMode === "failed";
      if (!ambiguousFirst) {
        const eventTopics = isPurchase
          ? encodeEventTopics({ abi: serviceAbi, eventName: "PurchaseDelivered", args: { purchaseId: resourceId, deliveryHash } })
          : encodeEventTopics({ abi: serviceAbi, eventName: "DeliverySubmitted", args: { orderId: resourceId, deliveryHash } });
        const deliveryLog = { address: kernel, topics: eventTopics, data: encodeAbiParameters([{ type: "bytes32" }], [deliveryHash]),
          logIndex: "0x0", transactionHash: txHash, blockNumber: "0x8", blockHash };
        rpcState.deliveryReceipt = { transactionHash: txHash, status: failed ? "0x0" : "0x1", blockNumber: "0x8", blockHash,
          from: transactionSender, to: parsed.to, logs: failed ? [] : [deliveryLog] };
        if (!failed) {
          if (isPurchase) { rpcState.purchase.deliveryHash = deliveryHash; rpcState.purchase.status = 3; }
          else { current.deliveryHash = deliveryHash; current.orderStatus = 2; }
          rpcState.deliveryLog = deliveryLog;
        }
      }
      if (ambiguousFirst) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: rpcId, error: { code: -32000, message: "connection reset after send" } }));
        return;
      }
      result = txHash;
    }
    else if (method === "eth_call") {
      const selector = params[0].data.slice(0, 10);
      if (rpcState.commercialTxs && [keccak256(stringToHex("reservedImmediate(uint256)")).slice(0, 10), "0x70a08231"].includes(selector)) {
        result = encodeAbiParameters([{ type: "uint256" }], [selector === "0x70a08231" ? 100000n : 0n]);
      } else if (params[0].to.toLowerCase() === token.toLowerCase()) {
        result = encodeFunctionResult({ abi: tokenConfigAbi, functionName: "decimals", result: 6 });
      } else {
        const decoded = decodeFunctionData({ abi: serviceAbi, data: params[0].data });
        if (decoded.functionName === "token") result = encodeFunctionResult({ abi: serviceAbi, functionName: "token", result: token });
        else if (decoded.functionName === "reserveFloor") result = encodeFunctionResult({ abi: serviceAbi, functionName: "reserveFloor", result: 0n });
        else if (decoded.functionName === "quoteDigest") {
          const message = decoded.args[0];
          result = encodeFunctionResult({ abi: serviceAbi, functionName: "quoteDigest", result: hashTypedData({
            domain: testDomain,
            types: testQuoteTypes, primaryType: "QuoteTerms", message
          }) });
        } else if (decoded.functionName === "quoteServicePermission" || decoded.functionName === "quoteRecipientPermission") {
          result = encodeFunctionResult({ abi: serviceAbi, functionName: decoded.functionName, result: true });
        } else if (decoded.functionName === "orders") {
        const f = current;
        result = encodeFunctionResult({ abi: serviceAbi, functionName: "orders", result: [
          f.quoteId, f.payer, f.providerId, f.amount, f.milestoneAmount, f.milestoneRecipient, 0n, 0n,
          2000000000n, 0n, f.inputHash, f.deliveryHash, 0n, f.orderStatus, false
        ] });
        } else if (decoded.functionName === "quotes") {
        const f = current;
        result = encodeFunctionResult({ abi: serviceAbi, functionName: "quotes", result: [
          f.providerId, f.payer, f.serviceHash, f.inputHash, f.amount, f.milestoneAmount, 2000000000n, 7200n,
          f.milestoneRecipient, f.signedTerms?.salt ?? "0x" + "00".repeat(32), true
        ] });
        } else if (decoded.functionName === "purchases") {
          const p = rpcState.purchase;
          result = encodeFunctionResult({ abi: serviceAbi, functionName: "purchases", result: [
            p.debtorBusinessId, p.supplierBusinessId, 30000n, 2000000000n, 2000000000n, 2000000000n,
            0n, 86400n, p.serviceHash, p.inputHash, p.deliveryHash, 0n, 0n, false, false, false, p.status
          ] });
        } else if (decoded.functionName === "approvedSuppliers") {
          result = encodeFunctionResult({ abi: serviceAbi, functionName: "approvedSuppliers", result: true });
        } else if (decoded.functionName === "businesses") {
          const id = Number(decoded.args[0]);
          const owner = providerOwners[id - 1]?.address ?? supplier.address;
          const operator = rpcState.revokedBusiness === id ? "0x" + "00".repeat(20) : providers[id - 1]?.address ?? providers[0].address;
        result = encodeFunctionResult({ abi: serviceAbi, functionName: "businesses", result: [
          owner, "0x7700000000000000000000000000000000000001", "0x" + "00".repeat(32), 0n, 0n, 0n,
          operator, BigInt(Math.floor(Date.now() / 1000) + 86400), 500000n, 0n, 1n, true
        ] });
        }
      }
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: rpcId, result }));
    } catch (error) {
      process.stderr.write(`mock RPC handler failed: ${error instanceof Error ? error.stack : String(error)}\n`);
      if (!response.headersSent) response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: error instanceof Error ? error.message : "mock rpc failure" } }));
    }
  });
  await new Promise(resolve => rpcServer.listen(0, "127.0.0.1", resolve));
  rpcUrl = "http://127.0.0.1:" + rpcServer.address().port;
  const portServer = createServer();
  await new Promise(resolve => portServer.listen(0, "127.0.0.1", resolve));
  workerPort = portServer.address().port;
  await new Promise(resolve => portServer.close(resolve));
  baseUrl = "http://127.0.0.1:" + workerPort;
  await startWorker();
  payerSession = await login(payer);
  strangerSession = await login(stranger);
  supplierSession = await login(supplier);
  supplierOwnerSessions = await Promise.all(providerOwners.map(account => login(account)));
});

async function startWorker() {
  worker = spawn(wrangler, ["--config", workerConfig, "dev", "--local", "--ip", "127.0.0.1", "--port", String(workerPort), "--persist-to", persistDir,
    "--var", "RPC_URL:" + rpcUrl, "--var", "KERNEL_ADDRESS:" + kernel,
    "--var", "SERVICE_A_PRIVATE_KEY:" + signerKeys[0], "--var", "SERVICE_B_PRIVATE_KEY:" + signerKeys[1],
    "--var", "SERVICE_C_PRIVATE_KEY:" + signerKeys[2], "--var", "QUOTE_ASSURANCE_RECIPIENT:" + quoteAssuranceRecipient], {
    cwd: apiDir, env: { ...process.env, WRANGLER_SEND_METRICS: "false", NO_COLOR: "1" }, stdio: "inherit", detached: true
  });
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    if (worker.exitCode !== null) throw new Error("Wrangler exited before readiness (" + worker.exitCode + ")");
    try { if ((await fetch(baseUrl + "/v1/health")).ok) return; } catch {}
    await delay(250);
  }
  throw new Error("Wrangler did not become ready within 30 seconds");
}

async function stopWorker() {
  if (!worker?.pid) return;
  const old = worker;
  const exited = new Promise(resolve => old.once("exit", resolve));
  try { process.kill(-old.pid, "SIGTERM"); } catch {}
  await Promise.race([exited, delay(3000)]);
  worker = undefined;
}

after(async () => {
  await stopWorker();
  if (rpcServer?.listening) await new Promise(resolve => rpcServer.close(resolve));
});

async function post(route, body, session, key) {
  const headers = { "content-type": "application/json", authorization: "Bearer " + session.sessionToken };
  if (key) headers["idempotency-key"] = key;
  const init = { method: "POST", headers, body: JSON.stringify(body) };
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await fetch(baseUrl + route, init); }
    catch (error) { lastError = error; if (attempt < 2) await delay(100 * (attempt + 1)); }
  }
  throw lastError;
}

async function get(route, session) {
  const init = { headers: { authorization: "Bearer " + session.sessionToken } };
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await fetch(baseUrl + route, init); }
    catch (error) { lastError = error; if (attempt < 2) await delay(100 * (attempt + 1)); }
  }
  throw lastError;
}

async function login(account) {
  const challengeResponse = await fetch(baseUrl + "/v1/auth/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: account.address }) });
  const challenge = await challengeResponse.json();
  const signature = await account.signMessage({ message: challenge.message });
  const verifyResponse = await fetch(baseUrl + "/v1/auth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challengeId: challenge.challengeId, address: account.address, signature }) });
  assert.equal(verifyResponse.status, 200);
  return verifyResponse.json();
}

async function createService(serviceId, key = `service-job-${orderNonce}`) {
  const sample = sampleFor(serviceId);
  const f = await fixture(serviceId, sample.input);
  const response = await post("/v1/jobs/service", f.body, payerSession, key);
  return { fixture: f, response, body: await response.json(), key };
}

test("signed quotes bind exact payer-specific EIP-712 terms and replay durably without claiming funding", async () => {
  const recipient = quoteAssuranceRecipient.toLowerCase();
  for (const [serviceId, expectedPrice, expectedMilestone, expectedProvider] of [
    ["operating-report", "120000", "20000", 1],
    ["normalize-csv", "45000", "0", 2],
    ["assurance-check", "25000", "0", 3]
  ]) {
    const sample = sampleFor(serviceId);
    const requestBody = { serviceId, input: sample.input, inputType: sample.inputType, payer: payer.address };
    const key = `quote-${serviceId}-idempotency`;
    const response = await post("/v1/quotes", requestBody, payerSession, key);
    const quote = await response.json();
    assert.equal(response.status, 201, JSON.stringify(quote));
    assert.equal(quote.state, "signed");
    assert.equal(quote.funded, false);
    assert.equal(quote.paymentStatus, "not_funded");
    assert.match(quote.fundingNote, /No funding or payment is asserted/);
    assert.equal(quote.terms.providerBusinessId, String(expectedProvider));
    assert.equal(quote.terms.payer.toLowerCase(), payer.address.toLowerCase());
    assert.equal(quote.terms.serviceId, keccak256(stringToHex(serviceId)));
    assert.equal(quote.terms.inputHash, keccak256(stringToHex(sample.input)));
    assert.equal(quote.terms.price, expectedPrice);
    assert.equal(quote.terms.milestoneAmount, expectedMilestone);
    assert.equal(quote.terms.milestoneRecipient.toLowerCase(), expectedMilestone === "0" ? "0x0000000000000000000000000000000000000000" : recipient);
    assert.equal(quote.terms.tokenAddress.toLowerCase(), token.toLowerCase());
    assert.equal(quote.terms.acceptanceWindow, "7200");
    assert.equal(quote.chainId, 44005);
    assert.equal(quote.kernelAddress.toLowerCase(), kernel.toLowerCase());
    assert.notEqual(quote.terms.salt, "0x" + "00".repeat(32));
    const message = Object.fromEntries(Object.entries(quote.terms).map(([field, value]) => [field,
      ["providerBusinessId", "price", "milestoneAmount", "deliveryDeadline", "acceptanceWindow"].includes(field) ? BigInt(value) : value
    ]));
    const domain = { name: "MERCERY CommerceKernel", version: "2", chainId: 44005, verifyingContract: kernel };
    const typedDigest = hashTypedData({ domain, types: testQuoteTypes, primaryType: "QuoteTerms", message });
    assert.equal(quote.digest.toLowerCase(), typedDigest.toLowerCase());
    assert.equal(quote.quoteId.toLowerCase(), typedDigest.toLowerCase());
    const signer = await recoverTypedDataAddress({ domain, types: testQuoteTypes, primaryType: "QuoteTerms", message, signature: quote.signature });
    assert.equal(signer.toLowerCase(), providers[expectedProvider - 1].address.toLowerCase());

    const replay = await post("/v1/quotes", requestBody, payerSession, key);
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), quote);
    const conflict = await post("/v1/quotes", { ...requestBody, input: sample.input + "\n" }, payerSession, key);
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error, "idempotency_key_reused_with_different_request");
  }
});

test("quote signer cannot issue a quote for a wallet other than the authenticated payer", async () => {
  const sample = sampleFor("operating-report");
  const response = await post("/v1/quotes", {
    serviceId: "operating-report", input: sample.input, inputType: "csv", payer: stranger.address
  }, payerSession, "quote-payer-isolation-01");
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "quote_payer_must_match_authenticated_wallet");
});

test("each paid order runs its own durable normalization, analytics, and assurance adapter", async () => {
  for (const serviceId of ["normalize-csv", "operating-report", "assurance-check"]) {
    const { fixture: f, response, body } = await createService(serviceId);
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.state, "completed");
    assert.equal(body.serviceId, serviceId);
    assert.equal(body.funding.verified, true);
    assert.equal(body.funding.transactionHash, f.txHash);
    assert.equal(body.payoutStatus, "not_observed");
    assert.equal(body.payoutAsserted, false);
    assert.match(body.payoutNote, /does not observe or assert any supplier payout/);
    assert.equal(body.delivery.status, "confirmed");
    assert.equal(body.delivery.receiptStatus, "success");
    assert.equal(body.delivery.canonical, true);
    assert.ok(body.delivery.transactionHash);
    assert.ok(body.artifacts.some(item => item.name === "service-result.json"));
    assert.ok(body.artifacts.some(item => item.name !== "service-result.json"));
    const orderWorkflow = `/v1/orders/${f.orderId}/workflow`;
    const restored = await get(orderWorkflow, payerSession);
    assert.equal(restored.status, 200);
    const restoredJob = await restored.json();
    assert.equal(restoredJob.jobId, body.jobId);
    assert.equal(restoredJob.fundingTxHash, f.txHash);
    assert.equal((await get(orderWorkflow, supplierOwnerSessions[0])).status, 404);
    const recoveredJobResponse = await get(`/v1/jobs/${body.jobId}`, payerSession);
    assert.equal(recoveredJobResponse.status, 200);
    const recoveredJob = await recoveredJobResponse.json();
    const resultArtifact = body.artifacts.find(item => item.name === "service-result.json");
    assert.equal(recoveredJob.artifactUrl, resultArtifact.artifactUrl);
    const recoveredArtifactResponse = await get(recoveredJob.artifactUrl, payerSession);
    assert.equal(recoveredArtifactResponse.status, 200);
    assert.equal((await recoveredArtifactResponse.json()).digest, resultArtifact.digest);
    for (const descriptor of body.artifacts) {
      const artifactResponse = await get(descriptor.artifactUrl, payerSession);
      assert.equal(artifactResponse.status, 200);
      const artifact = await artifactResponse.json();
      assert.equal(artifact.digest, descriptor.digest);
      assert.equal(sha256(artifact.content), descriptor.digest);
    }
  }
});

test("verifies EIP-712 fundOrderWithQuote calldata against on-chain quote terms and returns canonical delivery", async () => {
  const sample = sampleFor("operating-report");
  const f = await fixture("operating-report", sample.input, { fundingMode: "eip712" });
  const response = await post("/v1/jobs/service", f.body, payerSession, "signed-fund-order-service-01");
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.funding.quoteId.toLowerCase(), f.quoteId.toLowerCase());
  assert.equal(body.delivery.status, "confirmed");
  assert.equal(body.delivery.deliveryHash, "0x" + body.outputDigest);
  assert.equal(body.payoutStatus, "not_observed");
  assert.equal(rpcState.deliveryTx.from.toLowerCase(), providers[0].address.toLowerCase());

  const tampered = await fixture("operating-report", sample.input, { fundingMode: "eip712", signedTermsOverride: { tokenAddress: stranger.address } });
  const invalid = await post("/v1/jobs/service", tampered.body, payerSession, "signed-terms-tamper-01");
  assert.equal(invalid.status, 409);
  assert.equal((await invalid.json()).error, "signed_calldata_terms_do_not_match_onchain_quote");
});

test("delivery failure stays recoverable and does not return an unconfirmed transaction hash", async () => {
  const sample = sampleFor("normalize-csv");
  const f = await fixture("normalize-csv", sample.input, { deliveryMode: "failed" });
  const first = await post("/v1/jobs/service", f.body, payerSession, "delivery-failure-recovery-01");
  const pending = await first.json();
  assert.equal(first.status, 202);
  assert.equal(pending.deliveryStatus, "delivery_transaction_failed");
  assert.equal("transactionHash" in pending, false);
  assert.equal(rpcState.deliveryReceipt.status, "0x0");
  const failedHash = rpcState.deliveryTx.hash;

  rpcState.deliveryMode = "success";
  const recovered = await get(`/v1/jobs/${pending.jobId}`, payerSession);
  const completed = await recovered.json();
  assert.equal(recovered.status, 200, JSON.stringify(completed));
  assert.equal(completed.delivery.status, "confirmed");
  assert.notEqual(completed.delivery.transactionHash, failedHash);
  assert.equal(rpcState.deliverySendCount, 2);
});

test("ambiguous broadcast rebroadcasts the same signed transaction and recovers a mined delivery without a second order action", async () => {
  const sample = sampleFor("operating-report");
  const f = await fixture("operating-report", sample.input, { deliveryMode: "ambiguous" });
  const first = await post("/v1/jobs/service", f.body, payerSession, "delivery-ambiguous-retry-01");
  const pending = await first.json();
  assert.equal(first.status, 202);
  assert.equal(pending.deliveryStatus, "delivery_transaction_pending");
  assert.equal("transactionHash" in pending, false);
  const originalHash = rpcState.deliveryTx.hash;
  const originalInput = rpcState.deliveryTx.input;
  rpcState.deliveryMode = "success";
  const replay = await post("/v1/jobs/service", f.body, payerSession, "delivery-ambiguous-retry-01");
  const completed = await replay.json();
  assert.equal(replay.status, 200, JSON.stringify(completed));
  assert.equal(completed.delivery.transactionHash, originalHash);
  assert.equal(rpcState.deliverySendCount, 2);
  assert.equal(rpcState.deliveryTx.input, originalInput);
});

test("a canonical DeliverySubmitted event after a crash is recovered from chain state without a new send", async () => {
  const sample = sampleFor("normalize-csv");
  const f = await fixture("normalize-csv", sample.input, { deliveryMode: "ambiguous" });
  const first = await post("/v1/jobs/service", f.body, payerSession, "delivery-chain-recovery-01");
  const pending = await first.json();
  assert.equal(first.status, 202);
  const jobId = pending.jobId;
  await stopWorker();
  const digestResult = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command",
    `SELECT output_digest FROM jobs WHERE id=${sqlQuote(jobId)}`], { cwd: apiDir, encoding: "utf8" });
  const outputDigest = JSON.parse(digestResult.slice(digestResult.indexOf("[")))[0].results[0].output_digest;
  const deliveryHash = "0x" + outputDigest;
  const eventTopics = encodeEventTopics({ abi: serviceAbi, eventName: "DeliverySubmitted", args: { orderId: f.orderId, deliveryHash } });
  rpcState.fixture.deliveryHash = deliveryHash;
  rpcState.fixture.orderStatus = 2;
  rpcState.deliveryLog = { address: kernel, topics: eventTopics, data: encodeAbiParameters([{ type: "bytes32" }], [deliveryHash]),
    logIndex: "0x0", transactionHash: rpcState.deliveryTx.hash, blockNumber: "0x8", blockHash };
  rpcState.deliveryReceipt = { transactionHash: rpcState.deliveryTx.hash, status: "0x1", blockNumber: "0x8", blockHash,
    from: rpcState.deliveryTx.from, to: kernel, logs: [rpcState.deliveryLog] };
  rpcState.headBlock = "0x500";
  rpcState.logQueries = [];
  await startWorker();
  const recovered = await get(`/v1/jobs/${jobId}`, payerSession);
  const body = await recovered.json();
  assert.equal(recovered.status, 200, JSON.stringify(body));
  assert.equal(body.delivery.transactionHash, rpcState.deliveryTx.hash);
  assert.equal(body.delivery.status, "confirmed");
  assert.equal(rpcState.deliverySendCount, 1);
  assert.equal(rpcState.logQueries.length, 2, "the long recovery scan should use bounded pages");
  for (const query of rpcState.logQueries) assert.ok(BigInt(query.toBlock) - BigInt(query.fromBlock) + 1n <= 1000n);
});

test("one enterprise purchase intent survives concurrent submissions and another session", async () => {
  const url = `/v1/purchase-intents?businessId=1&key=${makeHash(91300)}`;
  const terms = { evaluatedAt: "1", acceptBy: "2", deliveryDeadline: "3", acceptanceWindow: "4", dueDate: "7" };
  const owner = supplierOwnerSessions[0];
  const firstId = makeHash(91301);
  const secondId = makeHash(91302);
  const attempts = await Promise.all([firstId, secondId].map(purchaseId => post(url, { ...terms, purchaseId }, owner)));
  const results = await Promise.all(attempts.map(async response => {
    assert.equal(response.status, 200);
    return (await response.json()).intent;
  }));
  assert.deepEqual(results[0], results[1]);
  assert.ok([firstId, secondId].includes(results[0].purchaseId));
  const otherSession = await login(providerOwners[0]);
  assert.deepEqual((await (await get(url, otherSession)).json()).intent, results[0]);
  assert.equal((await get(url, supplierOwnerSessions[1])).status, 404);
});

test("supplier purchase workflows execute each adapter, persist artifacts, and reconcile PurchaseDelivered before debtor acceptance", async () => {
  const sendCountBefore = rpcState.deliverySendCount;
  for (const serviceId of ["operating-report", "normalize-csv", "assurance-check"]) {
    const sample = sampleFor(serviceId);
    const n = orderNonce++;
    const purchaseId = makeHash(8000 + n);
    const providerId = businessFor(serviceId);
    const debtorBusinessId = providerId === 2n ? 1n : 2n;
    rpcState.fixture = null;
    rpcState.purchase = { purchaseId, debtorBusinessId, supplierBusinessId: providerId,
      serviceHash: keccak256(stringToHex(serviceId)), inputHash: keccak256(stringToHex(sample.input)),
      deliveryHash: "0x" + "00".repeat(32), status: 2 };
    rpcState.deliveryMode = "success";
    rpcState.deliveryTx = null; rpcState.deliveryReceipt = null; rpcState.deliveryLog = null;
    const session = supplierOwnerSessions[Number(debtorBusinessId - 1n)];
    const payload = { purchaseId, input: sample.input, inputType: sample.inputType };
    const key = `purchase-workflow-${serviceId}-01`;
    const response = await post("/v1/jobs/purchase", payload, session, key);
    const delivered = await response.json();
    assert.equal(response.status, 200, JSON.stringify(delivered));
    assert.equal(delivered.state, "completed");
    assert.equal(delivered.serviceId, serviceId);
    assert.equal(delivered.delivery.eventName, "PurchaseDelivered");
    assert.equal(delivered.delivery.canonical, true);
    assert.equal(delivered.debtorMayAccept, true);
    assert.equal(delivered.payoutStatus, "not_observed");
    assert.equal(rpcState.purchase.status, 3);
    assert.ok(delivered.artifactUrl);
    const artifact = await get(delivered.artifactUrl, session);
    assert.equal(artifact.status, 200);
    const artifactBody = await artifact.json();
    assert.equal(artifactBody.digest, sha256(artifactBody.content));
    const replay = await post("/v1/jobs/purchase", payload, session, key);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).delivery.transactionHash, delivered.delivery.transactionHash);
    const status = await get(`/v1/purchases/${purchaseId}/workflow`, session);
    assert.equal(status.status, 200);
    const statusBody = await status.json();
    assert.equal(statusBody.state, "completed");
    assert.equal(statusBody.delivery.canonical, true);

    const operatorSession = await login(providers[Number(providerId - 1n)]);
    assert.equal((await get(delivered.artifactUrl, operatorSession)).status, 200);
    rpcState.revokedBusiness = Number(providerId);
    try {
      assert.equal((await get(delivered.artifactUrl, operatorSession)).status, 404);
      assert.equal((await get(`/v1/purchases/${purchaseId}/workflow`, operatorSession)).status, 404);
      assert.equal((await get(delivered.artifactUrl, session)).status, 200);
    } finally {
      rpcState.revokedBusiness = undefined;
    }

    // Historical delivery evidence and its protected artifact remain available after
    // later on-chain purchase transitions. Only status=Delivered is currently actionable.
    for (const purchaseStatus of [4, 5, 6, 7, 8]) {
      rpcState.purchase.status = purchaseStatus;
      const later = await get(`/v1/purchases/${purchaseId}/workflow`, session);
      const laterBody = await later.json();
      assert.equal(later.status, 200, JSON.stringify(laterBody));
      assert.equal(laterBody.state, "completed");
      assert.equal(laterBody.delivery.canonical, true);
      assert.equal(laterBody.delivery.purchaseStatus, purchaseStatus);
      assert.equal(laterBody.debtorMayAccept, false);
      const recoveredArtifact = await get(laterBody.artifacts[0].artifactUrl, session);
      assert.equal(recoveredArtifact.status, 200);
    }
  }
  assert.equal(rpcState.deliverySendCount - sendCountBefore, 3);
});

test("supplier workflow resumes an ambiguous delivery after worker restart without rerunning work or changing the signed transaction", async () => {
  const sample = sampleFor("normalize-csv"); const n = orderNonce++;
  const purchaseId = makeHash(8500 + n); const providerId = 2n; const debtorBusinessId = 1n;
  rpcState.fixture = null;
  rpcState.purchase = { purchaseId, debtorBusinessId, supplierBusinessId: providerId, serviceHash: keccak256(stringToHex("normalize-csv")),
    inputHash: keccak256(stringToHex(sample.input)), deliveryHash: "0x" + "00".repeat(32), status: 2 };
  rpcState.deliverySendCount = 0;
  rpcState.deliveryMode = "ambiguous"; rpcState.deliveryTx = null; rpcState.deliveryReceipt = null; rpcState.deliveryLog = null;
  const payload = { purchaseId, input: sample.input, inputType: sample.inputType }; const key = `purchase-ambiguous-${n}`;
  const first = await post("/v1/jobs/purchase", payload, supplierOwnerSessions[0], key);
  const pending = await first.json();
  assert.equal(first.status, 202); assert.equal(pending.state, "delivery_pending");
  const originalHash = rpcState.deliveryTx.hash; const originalInput = rpcState.deliveryTx.input;
  await stopWorker(); rpcState.deliveryMode = "success"; await startWorker();
  const recoveredResponse = await get(`/v1/jobs/${pending.jobId}`, supplierOwnerSessions[0]);
  const recovered = await recoveredResponse.json();
  assert.equal(recoveredResponse.status, 200, JSON.stringify(recovered));
  assert.equal(recovered.state, "completed");
  assert.equal(recovered.delivery.transactionHash, originalHash);
  assert.equal(rpcState.deliveryTx.input, originalInput);
  assert.equal(rpcState.deliverySendCount, 2);
  assert.equal(rpcState.purchase.status, 3);
});

test("rejects a wrong emitter, failed receipt, noncanonical receipt, and wrong payer before execution", async () => {
  const sample = sampleFor("operating-report");
  const rejectedOrders = [];
  for (const [name, options, expected] of [
    ["wrong-emitter", { emitter: stranger.address }, "order_funded_event_missing_or_ambiguous"],
    ["failed", { status: "0x0" }, "funding_receipt_failed"],
    ["noncanonical", { canonicalHash: "0x" + "ef".repeat(32) }, "funding_receipt_noncanonical"],
    ["wrong-payer", { sender: stranger.address }, "funding_payer_mismatch"]
  ]) {
    const f = await fixture("operating-report", sample.input, options);
    rejectedOrders.push(f.orderId);
    const response = await post("/v1/jobs/service", f.body, payerSession, `reject-${name}-key`);
    const body = await response.json();
    assert.equal(response.status, name === "wrong-payer" ? 403 : 409, JSON.stringify(body));
    assert.equal(body.error, expected);
  }
  await stopWorker();
  const orderList = rejectedOrders.map(sqlQuote).join(",");
  const row = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command",
    `SELECT count(*) AS n FROM service_job_orders WHERE order_id IN (${orderList})`], { cwd: apiDir, encoding: "utf8" });
  assert.equal(JSON.parse(row.slice(row.indexOf("[")))[0].results[0].n, 0, "rejected funding evidence wrote service jobs");
  await startWorker();
});

test("rejects wrong funded order, service, input digest, and missing idempotency key", async () => {
  const sample = sampleFor("operating-report");
  const wrongOrder = await fixture("operating-report", sample.input, { txOrderId: makeHash(999999) });
  const wrongOrderResponse = await post("/v1/jobs/service", wrongOrder.body, payerSession, "wrong-order-key-0001");
  assert.equal((await wrongOrderResponse.json()).error, "funding_order_id_mismatch");

  const wrongService = await fixture("operating-report", sample.input);
  const serviceResponse = await post("/v1/jobs/service", { ...wrongService.body, serviceId: "normalize-csv" }, payerSession, "wrong-service-key-001");
  assert.equal((await serviceResponse.json()).error, "quote_terms_do_not_bind_service_input_and_payer");

  const wrongInput = await fixture("operating-report", sample.input);
  const inputResponse = await post("/v1/jobs/service", { ...wrongInput.body, input: sample.input + "2026-12-02,other,2.00,changed\n" }, payerSession, "wrong-input-key-0001");
  assert.equal((await inputResponse.json()).error, "order_input_digest_mismatch");

  const missingKey = await post("/v1/jobs/service", wrongOrder.body, payerSession, undefined);
  assert.equal(missingKey.status, 400);
});

test("idempotent replay returns the original job and artifacts; changed request digest conflicts", async () => {
  const sample = sampleFor("operating-report");
  const f = await fixture("operating-report", sample.input);
  const key = "service-replay-key-001";
  const first = await post("/v1/jobs/service", f.body, payerSession, key);
  const firstBody = await first.json();
  assert.equal(first.status, 200);
  const replay = await post("/v1/jobs/service", f.body, payerSession, key);
  const replayBody = await replay.json();
  assert.equal(replay.status, 200);
  assert.equal(replayBody.jobId, firstBody.jobId);
  assert.deepEqual(replayBody.artifacts.map(item => item.id), firstBody.artifacts.map(item => item.id));
  const changed = await post("/v1/jobs/service", { ...f.body, input: sample.input + "2026-12-02,other,2.00,changed\n" }, payerSession, key);
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).error, "idempotency_key_reused_with_different_request");
  const count = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command",
    `SELECT count(*) AS n FROM artifacts WHERE job_id=${sqlQuote(firstBody.jobId)}`], { cwd: apiDir, encoding: "utf8" });
  assert.equal(JSON.parse(count.slice(count.indexOf("[")))[0].results[0].n, firstBody.artifacts.length);
});

test("an expired service lease resumes from durable input, while participants can read artifacts and other tenants cannot", async () => {
  const sample = sampleFor("normalize-csv");
  const f = await fixture("normalize-csv", sample.input);
  const key = "service-resume-key-01";
  const requestRaw = JSON.stringify(f.body);
  const requestDigest = sha256(`POST\n/v1/jobs/service\n${requestRaw}`);
  const inputDigest = sha256(sample.input);
  const jobId = "service-resume-job-0001";
  await stopWorker();
  const userQuery = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command",
    `SELECT id FROM users WHERE wallet_address=${sqlQuote(payer.address.toLowerCase())}`], { cwd: apiDir, encoding: "utf8" });
  const userId = JSON.parse(userQuery.slice(userQuery.indexOf("[")))[0].results[0].id;
  const timestamp = new Date().toISOString();
  const stale = "2000-01-01T00:00:00.000Z";
  const funding = rpcState.fixture;
  const statements = [
    `INSERT INTO jobs(id,order_id,service_version_id,state,input_digest,lease_owner,lease_until,created_at,updated_at,workflow_kind,service_id,funding_tx_hash) VALUES(${sqlQuote(jobId)},${sqlQuote(f.orderId)},'normalization-1.0.0','running',${sqlQuote(inputDigest)},'dead-worker',${sqlQuote(stale)},${sqlQuote(timestamp)},${sqlQuote(timestamp)},'service','normalize-csv',${sqlQuote(f.txHash)})`,
    `INSERT INTO job_inputs(job_id,user_id,owner_address,input_text,input_type,created_at) VALUES(${sqlQuote(jobId)},${sqlQuote(userId)},${sqlQuote(payer.address.toLowerCase())},${sqlQuote(sample.input)},'csv',${sqlQuote(timestamp)})`,
    `INSERT INTO job_tenants(job_id,user_id,wallet_address,created_at) VALUES(${sqlQuote(jobId)},${sqlQuote(userId)},${sqlQuote(payer.address.toLowerCase())},${sqlQuote(timestamp)})`,
    `INSERT INTO job_participants(job_id,wallet_address,role,created_at) VALUES(${sqlQuote(jobId)},${sqlQuote(payer.address.toLowerCase())},'payer',${sqlQuote(timestamp)})`,
    `INSERT INTO job_participants(job_id,wallet_address,role,created_at) VALUES(${sqlQuote(jobId)},${sqlQuote(supplier.address.toLowerCase())},'supplier',${sqlQuote(timestamp)})`,
    `INSERT INTO service_job_orders(order_id,job_id,payer_address,service_id,input_digest,funding_tx_hash,created_at) VALUES(${sqlQuote(f.orderId)},${sqlQuote(jobId)},${sqlQuote(payer.address.toLowerCase())},'normalize-csv',${sqlQuote(inputDigest)},${sqlQuote(f.txHash)},${sqlQuote(timestamp)})`,
    `INSERT INTO service_job_funding(job_id,chain_id,kernel_address,token_address,order_id,quote_id,payer_address,amount_units,tx_hash,block_number,block_hash,confirmations,receipt_json,created_at) VALUES(${sqlQuote(jobId)},44005,${sqlQuote(kernel.toLowerCase())},${sqlQuote(token.toLowerCase())},${sqlQuote(f.orderId)},${sqlQuote(f.quoteId)},${sqlQuote(payer.address.toLowerCase())},'45000',${sqlQuote(f.txHash)},8,${sqlQuote(blockHash)},3,${sqlQuote(JSON.stringify(funding.receipt))},${sqlQuote(timestamp)})`,
    `INSERT INTO idempotency_keys(actor,key,request_digest,resource_id,created_at,state,lease_owner,lease_until,updated_at) VALUES(${sqlQuote(userId)},${sqlQuote(key)},${sqlQuote(requestDigest)},${sqlQuote(jobId)},${sqlQuote(timestamp)},'processing','dead-worker',${sqlQuote(stale)},${sqlQuote(timestamp)})`
  ].join("; ");
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--command", statements], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  await startWorker();
  const resumed = await get(`/v1/jobs/${jobId}`, payerSession);
  const recovered = await resumed.json();
  assert.equal(resumed.status, 200, JSON.stringify(recovered));
  assert.equal(recovered.state, "completed");
  assert.equal(recovered.jobId, jobId);
  assert.equal(recovered.payoutStatus, "not_observed");

  const jobReadableBySupplier = await get(`/v1/jobs/${jobId}`, supplierSession);
  assert.equal(jobReadableBySupplier.status, 200);
  const supplierArtifact = await get(recovered.artifacts[0].artifactUrl, supplierSession);
  assert.equal(supplierArtifact.status, 200);
  const deniedJob = await get(`/v1/jobs/${jobId}`, strangerSession);
  assert.equal(deniedJob.status, 404);
  const deniedArtifact = await get(recovered.artifacts[0].artifactUrl, strangerSession);
  assert.equal(deniedArtifact.status, 404);
});

test("an active service lease cannot be stolen by a second recovery request", async () => {
  const sample = sampleFor("normalize-csv");
  const f = await fixture("normalize-csv", sample.input);
  const key = "service-active-lease-01";
  const requestRaw = JSON.stringify(f.body);
  const requestDigest = sha256(`POST\n/v1/jobs/service\n${requestRaw}`);
  const inputDigest = sha256(sample.input);
  const jobId = "service-active-lease-job-01";
  await stopWorker();
  const userQuery = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command",
    `SELECT id FROM users WHERE wallet_address=${sqlQuote(payer.address.toLowerCase())}`], { cwd: apiDir, encoding: "utf8" });
  const userId = JSON.parse(userQuery.slice(userQuery.indexOf("[")))[0].results[0].id;
  const timestamp = new Date().toISOString();
  const expired = "2000-01-01T00:00:00.000Z";
  const active = new Date(Date.now() + 60_000).toISOString();
  const funding = rpcState.fixture;
  const statements = [
    `INSERT INTO jobs(id,order_id,service_version_id,state,input_digest,lease_owner,lease_until,created_at,updated_at,workflow_kind,service_id,funding_tx_hash) VALUES(${sqlQuote(jobId)},${sqlQuote(f.orderId)},'normalization-1.0.0','running',${sqlQuote(inputDigest)},'current-worker',${sqlQuote(active)},${sqlQuote(timestamp)},${sqlQuote(timestamp)},'service','normalize-csv',${sqlQuote(f.txHash)})`,
    `INSERT INTO job_inputs(job_id,user_id,owner_address,input_text,input_type,created_at) VALUES(${sqlQuote(jobId)},${sqlQuote(userId)},${sqlQuote(payer.address.toLowerCase())},${sqlQuote(sample.input)},'csv',${sqlQuote(timestamp)})`,
    `INSERT INTO job_tenants(job_id,user_id,wallet_address,created_at) VALUES(${sqlQuote(jobId)},${sqlQuote(userId)},${sqlQuote(payer.address.toLowerCase())},${sqlQuote(timestamp)})`,
    `INSERT INTO job_participants(job_id,wallet_address,role,created_at) VALUES(${sqlQuote(jobId)},${sqlQuote(payer.address.toLowerCase())},'payer',${sqlQuote(timestamp)})`,
    `INSERT INTO job_participants(job_id,wallet_address,role,created_at) VALUES(${sqlQuote(jobId)},${sqlQuote(supplier.address.toLowerCase())},'supplier',${sqlQuote(timestamp)})`,
    `INSERT INTO service_job_orders(order_id,job_id,payer_address,service_id,input_digest,funding_tx_hash,created_at) VALUES(${sqlQuote(f.orderId)},${sqlQuote(jobId)},${sqlQuote(payer.address.toLowerCase())},'normalize-csv',${sqlQuote(inputDigest)},${sqlQuote(f.txHash)},${sqlQuote(timestamp)})`,
    `INSERT INTO service_job_funding(job_id,chain_id,kernel_address,token_address,order_id,quote_id,payer_address,amount_units,tx_hash,block_number,block_hash,confirmations,receipt_json,created_at) VALUES(${sqlQuote(jobId)},44005,${sqlQuote(kernel.toLowerCase())},${sqlQuote(token.toLowerCase())},${sqlQuote(f.orderId)},${sqlQuote(f.quoteId)},${sqlQuote(payer.address.toLowerCase())},'45000',${sqlQuote(f.txHash)},8,${sqlQuote(blockHash)},3,${sqlQuote(JSON.stringify(funding.receipt))},${sqlQuote(timestamp)})`,
    `INSERT INTO idempotency_keys(actor,key,request_digest,resource_id,created_at,state,lease_owner,lease_until,updated_at) VALUES(${sqlQuote(userId)},${sqlQuote(key)},${sqlQuote(requestDigest)},${sqlQuote(jobId)},${sqlQuote(timestamp)},'processing','interrupted-worker',${sqlQuote(expired)},${sqlQuote(timestamp)})`
  ].join("; ");
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--command", statements], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  await startWorker();
  const sendsBefore = rpcState.deliverySendCount;
  const response = await get(`/v1/jobs/${jobId}`, payerSession);
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.state, "in_progress");
  assert.equal(rpcState.deliverySendCount, sendsBefore);
  const state = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command",
    `SELECT j.state,j.lease_owner,i.lease_owner AS idem_owner FROM jobs j JOIN idempotency_keys i ON i.resource_id=j.id WHERE j.id=${sqlQuote(jobId)}`], { cwd: apiDir, encoding: "utf8" });
  const row = JSON.parse(state.slice(state.indexOf("[")))[0].results[0];
  assert.equal(row.state, "running");
  assert.equal(row.lease_owner, "current-worker");
  assert.ok(row.idem_owner == null || row.idem_owner === "null");
});

test("Worker enrolls a canonically funded order only for its provider owner", async () => {
  const sample = sampleFor("normalize-csv");
  const f = await fixture("normalize-csv", sample.input, { deliveryMode: "failed" });
  const job = await post("/v1/jobs/service", f.body, payerSession, "commercial-enroll-funding-01");
  assert.equal(job.status, 202);
  const route = `/v1/commercial/${f.orderId}`;
  const terms = { expiresAt: Math.floor(Date.now() / 1000) + 3600, maximumUnits: "10000", minimumMarginBps: 100, suppliers: ["1", "3"] };
  const ownerSession = await login(providerOwners[1]);
  const sends = rpcState.deliverySendCount;
  assert.equal((await post(route, terms, payerSession, "commercial-denied-01")).status, 403);
  const enrolled = await post(route, terms, ownerSession, "commercial-enroll-01");
  const body = await enrolled.json();
  assert.equal(enrolled.status, 202, JSON.stringify(body));
  assert.equal(body.businessId, "2");
  assert.equal((await post(route, terms, ownerSession, "commercial-replay-01")).status, 202);
  assert.equal((await post(route, { ...terms, maximumUnits: "10001" }, ownerSession, "commercial-conflict-01")).status, 409);
  assert.equal((await get(route, payerSession)).status, 404);
  const status = await (await get(route, ownerSession)).json();
  assert.equal(status.revision, 0);
  assert.equal(Object.hasOwn(status, "input"), false);
  assert.equal(rpcState.deliverySendCount, sends);
});

test("owner ticks a confirmed normalization purchase through recovered delivery and explicit acceptance", async () => {
  const sample = sampleFor("operating-report");
  const f = await fixture("operating-report", sample.input, { deliveryMode: "failed" });
  assert.equal((await post("/v1/jobs/service", f.body, payerSession, "commercial-funded-report-01")).status, 202);
  const owner = supplierOwnerSessions[0];
  const route = `/v1/commercial/${f.orderId}`;
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const enrolled = await post(route, { expiresAt, maximumUnits: "35000", minimumMarginBps: 100, suppliers: ["2"] }, owner, "commercial-report-enroll-01");
  assert.equal(enrolled.status, 202, await enrolled.text());
  const purchaseId = makeHash(987123);
  rpcState.purchase = { purchaseId, debtorBusinessId: 1n, supplierBusinessId: 2n,
    serviceHash: keccak256(stringToHex("normalize-csv")), inputHash: keccak256(stringToHex(sample.input)),
    deliveryHash: makeHash(0), status: 2 };
  rpcState.commercialTxs = new Map();
  rpcState.deliveryTx = null;
  rpcState.deliveryReceipt = null;
  rpcState.deliveryLog = null;
  rpcState.deliverySendCount = 0;
  const record = (n, signature, indexes) => {
    const txHash = makeHash(n);
    const tx = { hash: txHash, from: providerOwners[0].address, to: kernel, nonce: "0x1" };
    rpcState.commercialTxs.set(txHash, { tx, receipt: { transactionHash: txHash,
      from: tx.from, to: kernel, status: "0x1", blockNumber: "0x8", blockHash,
      logs: [{ address: kernel, transactionHash: txHash, blockNumber: "0x8", blockHash, logIndex: "0x0",
        topics: [keccak256(stringToHex(signature)), ...indexes],
        data: encodeAbiParameters([{ type: "uint256" }], [30000n]) }] } });
    return { txHash, logIndex: 0 };
  };
  const proof = { purchaseId, commitment: record(987124, "PurchaseCommitted(bytes32,uint256,uint256,uint256)", [purchaseId, makeHash(1), makeHash(2)]) };
  const tick = async body => {
    const r = await post(`${route}/tick`, body, owner, "commercial-stage-tick-01");
    const data = await r.json();
    assert.equal(r.status, 200, JSON.stringify(data));
    return data;
  };
  const nextTick = async () => {
    await stopWorker();
    execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--command",
    `UPDATE commercial_runs SET next_run=0 WHERE order_id=${sqlQuote(f.orderId)}`], { cwd: apiDir, stdio: "ignore" });
    await startWorker();
  };
  try {
    const sends = rpcState.deliverySendCount;
    assert.equal((await tick(proof)).run.purchaseId, purchaseId);
    assert.equal(rpcState.deliverySendCount, sends);
    assert.equal((await tick(proof)).saved, false);
    await nextTick();
    rpcState.deliveryMode = "ambiguous";
    assert.equal((await tick(proof)).run.completedStages, 0);
    assert.equal(rpcState.deliverySendCount, sends + 1);
    const deliveryHash = rpcState.deliveryTx.hash;
    await nextTick();
    rpcState.deliveryMode = "success";
    assert.equal((await tick(proof)).run.completedStages, 0);
    assert.equal(rpcState.purchase.status, 3);
    assert.equal(rpcState.deliveryTx.hash, deliveryHash);
    assert.equal(rpcState.deliverySendCount, sends + 2);
    await nextTick();
    rpcState.purchase.status = 4;
    proof.acceptance = record(987125, "ObligationAccepted(bytes32,uint256)", [purchaseId]);
    assert.equal((await tick(proof)).run.completedStages, 1);
    assert.equal(rpcState.deliverySendCount, sends + 2);
  } finally {
    rpcState.commercialTxs = null;
  }
});

test("external owner publishes immutable versions and a provider delivers through a wallet-signed purchase", async () => {
  const supplierId = "2";
  const ownerSession = supplierOwnerSessions[1];
  const debtorSession = supplierOwnerSessions[0];
  const operatorSession = await login(providers[1]);
  const manifest = { businessId: supplierId, slug: "external-audit", version: "1.0.0", name: "External audit",
    description: "Provider-operated audit", priceUnits: "30000", inputSchema: { type: "object" }, outputSchema: { type: "object" } };
  const registry = "/v1/registry/services";
  assert.equal((await post(registry, manifest, operatorSession, "registry-operator-denied")).status, 404);
  const published = await post(registry, manifest, ownerSession, "registry-publish-01");
  const first = await published.json();
  assert.equal(published.status, 201, JSON.stringify(first));
  assert.equal((await post(registry, { ...manifest, priceUnits: "30001" }, ownerSession, "registry-conflict-01")).status, 409);
  const next = await post(registry, { ...manifest, version: "1.1.0" }, ownerSession, "registry-publish-02");
  assert.equal(next.status, 201);
  assert.notEqual((await next.json()).serviceId, first.serviceId);
  const discovery = await (await get(`${registry}?businessId=2`, debtorSession)).json();
  assert.equal(discovery.services.filter(item => item.slug === manifest.slug).length, 2);
  assert.equal((await (await get(`${registry}/${first.serviceId}`, debtorSession)).json()).manifest.priceUnits, "30000");

  const purchaseId = makeHash(988001);
  const route = `/v1/registry/purchases/${purchaseId}`;
  rpcState.fixture = null;
  rpcState.purchase = { purchaseId, debtorBusinessId: 1n, supplierBusinessId: 2n,
    serviceHash: first.serviceId, inputHash: makeHash(988002), deliveryHash: makeHash(0), status: 2 };
  rpcState.deliveryMode = "success";
  rpcState.deliveryTx = null; rpcState.deliveryReceipt = null; rpcState.deliveryLog = null;
  const payload = { contentType: "application/json", content: '{"findings":[]}' };
  const before = rpcState.deliverySendCount;
  assert.equal((await post(`${route}/prepare`, payload, debtorSession, "registry-delivery-denied")).status, 404);
  const prepared = await post(`${route}/prepare`, payload, operatorSession, "registry-delivery-01");
  const result = await prepared.json();
  assert.equal(prepared.status, 200, JSON.stringify(result));
  assert.equal(result.outputHash, keccak256(stringToHex(payload.content)));
  assert.equal(rpcState.deliverySendCount, before);
  assert.equal((await post(`${route}/prepare`, { ...payload, content: "{}" }, ownerSession, "registry-conflict-02")).status, 409);
  assert.equal((await get(`${route}/artifact`, debtorSession)).status, 404);
  const rawTx = await providers[1].signTransaction({ chainId: 44005, to: result.to, data: result.data,
    value: 0n, gasPrice: 1n, gas: 150000n, nonce: 1, type: "legacy" });
  const sent = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [rawTx] }) });
  assert.equal((await sent.json()).result, keccak256(rawTx));
  const confirmation = await post(`${route}/confirm`, { transactionHash: keccak256(rawTx) }, ownerSession, "registry-confirm-01");
  assert.equal(confirmation.status, 200, await confirmation.text());
  assert.equal((await get(`${route}/artifact`, strangerSession)).status, 404);
  const artifact = await get(`${route}/artifact`, debtorSession);
  const output = await artifact.json();
  assert.equal(artifact.status, 200, JSON.stringify(output));
  assert.equal(output.content, payload.content);
  const originalInput = rpcState.purchase.inputHash;
  rpcState.purchase.inputHash = makeHash(988003);
  assert.equal((await get(`${route}/artifact`, debtorSession)).status, 404);
  rpcState.purchase.inputHash = originalInput;
  rpcState.revokedBusiness = 2;
  try { assert.equal((await get(`${route}/artifact`, operatorSession)).status, 404); }
  finally { rpcState.revokedBusiness = undefined; }
});
