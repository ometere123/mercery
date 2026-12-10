import { minimumSequentialLiquidity } from "./sequential-liquidity.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const {
  decodeEventLog,
  decodeFunctionData,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  toBytes,
} = require("viem");

const MANIFEST_URL = new URL("../deployments/aevum-44005.json", import.meta.url);
const EXPECTED_CHAIN_ID = 44005;
const EXPECTED_TOKEN = "0x456569838f1d43009a91eba4263147afd7233483";
const EXPECTED_KERNEL = "0xaba1d5dd4d2753e1f91172d8f0551e9ea987cba2";
const TRANSFER_SIGNATURE = "Transfer(address,address,uint256)";
const BATCH_APPROVED_SIGNATURE = "BatchApproved(bytes32,uint256,uint256)";
const BATCH_EXECUTED_SIGNATURE = "BatchExecuted(bytes32,uint256,uint256)";
const DEPOSITED_SIGNATURE = "Deposited(address,uint256)";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const EXPECTED_CLEARING_GRAPH = [
  { debtorBusinessId: 1, creditorBusinessId: 2, amountUnits: 45000n },
  { debtorBusinessId: 2, creditorBusinessId: 3, amountUnits: 25000n },
  { debtorBusinessId: 3, creditorBusinessId: 1, amountUnits: 15000n },
];
const ORDER_STATE_KEYS = [
  "quoteId", "payer", "providerBusinessId", "priceUnits", "milestoneUnits", "milestoneRecipient",
  "releasedUnits", "refundedUnits", "deadline", "acceptanceEnd", "inputHash", "deliveryHash",
  "deliveredAt", "status", "milestoneAccepted", "outstandingUnits",
];
const KERNEL_ARTIFACT_URL = new URL("../artifacts/forge/CommerceKernel.sol/CommerceKernel.json", import.meta.url);
const VAULT_ARTIFACT_URL = new URL("../artifacts/forge/CommerceKernel.sol/EnterpriseVault.json", import.meta.url);
const V3_SUPERSEDED_MANIFEST_URL = new URL("../deployments/aevum-44005-v3-superseded.json", import.meta.url);

const fail = (message) => { throw new Error(`verification failed: ${message}`); };
const lower = (value) => typeof value === "string" ? value.toLowerCase() : value;
const hex = (value) => `0x${BigInt(value).toString(16)}`;
const eventTopic = (signature) => keccak256(toBytes(signature)).toLowerCase();
const quantity = (value) => BigInt(value);

function compare(actual, expected, label) {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) fail(`${label}: array shape differs`);
    expected.forEach((value, index) => compare(actual[index], value, `${label}[${index}]`));
    return;
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object") fail(`${label}: object shape differs`);
    for (const [key, value] of Object.entries(expected)) {
      if (!Object.hasOwn(actual, key)) fail(`${label}: missing field ${key}`);
      compare(actual[key], value, `${label}.${key}`);
    }
    return;
  }
  if (typeof actual === "string" && typeof expected === "string") {
    const addressOrBytes = /^0x[0-9a-fA-F]+$/.test(actual) && /^0x[0-9a-fA-F]+$/.test(expected);
    if (addressOrBytes) {
      if (actual.toLowerCase() !== expected.toLowerCase()) fail(`${label}: ${actual} != ${expected}`);
      return;
    }
    if (/^-?\d+$/.test(actual) && /^-?\d+$/.test(expected)) {
      if (BigInt(actual) !== BigInt(expected)) fail(`${label}: ${actual} != ${expected}`);
      return;
    }
  }
  if (typeof actual === "bigint" || typeof actual === "number") {
    try {
      if (BigInt(actual) !== BigInt(expected)) fail(`${label}: ${actual} != ${expected}`);
      return;
    } catch (error) {
      if (error?.message?.startsWith("verification failed:")) throw error;
    }
  }
  if (actual !== expected) fail(`${label}: ${String(actual)} != ${String(expected)}`);
}

function requireExactObjectKeys(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${label}: expected a named object`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail(`${label}: expected exactly these fields: ${expected.join(", ")}`);
  }
}

function assertCompleteEventArgs(args, event, label) {
  const names = event.inputs.map((input) => input.name);
  if (names.some((name) => !name)) fail(`${label}: ABI event has unnamed arguments; positional evidence is unsupported`);
  requireExactObjectKeys(args, names, label);
}

function assertPrescribedClearingGraph(obligations) {
  const actual = obligations.map((item) => ({
    debtorBusinessId: Number(item.debtorBusinessId),
    creditorBusinessId: Number(item.creditorBusinessId),
    amountUnits: BigInt(item.amountUnits),
  })).sort((a, b) => a.debtorBusinessId - b.debtorBusinessId);
  if (actual.length !== EXPECTED_CLEARING_GRAPH.length) fail("clearing must contain exactly the prescribed three obligations");
  for (let i = 0; i < EXPECTED_CLEARING_GRAPH.length; i++) {
    const expected = EXPECTED_CLEARING_GRAPH[i];
    const item = actual[i];
    if (item.debtorBusinessId !== expected.debtorBusinessId ||
      item.creditorBusinessId !== expected.creditorBusinessId || item.amountUnits !== expected.amountUnits) {
      fail("clearing obligations must be exactly A→B 45,000, B→C 25,000, and C→A 15,000 tUSD8 base units");
    }
  }
  return true;
}

function assertVaultDeltaMatchesNet(before, after, net) {
  const beforeMap = new Map(before.map((item) => [Number(item.businessId), BigInt(item.units)]));
  const afterMap = new Map(after.map((item) => [Number(item.businessId), BigInt(item.units)]));
  if (beforeMap.size !== afterMap.size || beforeMap.size !== before.length || afterMap.size !== after.length) {
    fail("vault delta comparison requires unique, complete business snapshots");
  }
  for (const [businessId, prior] of beforeMap) {
    if (!afterMap.has(businessId)) fail(`post-clearing snapshot omits business ${businessId}`);
    const delta = afterMap.get(businessId) - prior;
    const expected = net.get(businessId) ?? 0n;
    if (delta !== expected) fail(`business ${businessId} vault delta ${delta} does not equal computed net position ${expected}`);
  }
  return true;
}

function orderStateSnapshot(order) {
  const price = BigInt(order.price);
  const released = BigInt(order.released);
  const refunded = BigInt(order.refunded);
  if (released + refunded > price) fail("restricted order released/refunded amount exceeds price");
  return {
    quoteId: lower(order.quoteId),
    payer: lower(order.payer),
    providerBusinessId: Number(order.providerBusinessId),
    priceUnits: price.toString(),
    milestoneUnits: BigInt(order.milestoneAmount).toString(),
    milestoneRecipient: lower(order.milestoneRecipient),
    releasedUnits: released.toString(),
    refundedUnits: refunded.toString(),
    deadline: Number(order.deadline),
    acceptanceEnd: Number(order.acceptanceEnd),
    inputHash: lower(order.inputHash),
    deliveryHash: lower(order.deliveryHash),
    deliveredAt: Number(order.deliveredAt),
    status: Number(order.status),
    milestoneAccepted: Boolean(order.milestoneAccepted),
    outstandingUnits: (price - released - refunded).toString(),
  };
}

function assertRestrictedOrderStates(record, expectedCustomer, escrowUnits, actualBefore, actualAfter) {
  if (!record || typeof record !== "object") fail("clearing.restrictedOrder is required");
  if (!/^0x[0-9a-fA-F]{64}$/.test(record.id ?? "")) fail("restrictedOrder.id must be bytes32");
  if (!/^0x[0-9a-fA-F]{40}$/.test(record.payer ?? "")) fail("restrictedOrder.payer is required");
  if (lower(record.payer) !== lower(expectedCustomer)) fail("restricted order payer must equal the named customer");
  requireExactObjectKeys(record.before, ORDER_STATE_KEYS, "restrictedOrder.before");
  requireExactObjectKeys(record.after, ORDER_STATE_KEYS, "restrictedOrder.after");
  compare(actualBefore, record.before, "restricted order before state");
  compare(actualAfter, record.after, "restricted order after state");
  compare(actualBefore, actualAfter, "restricted order must remain unchanged during clearing");
  if (actualBefore.payer !== lower(record.payer) || actualAfter.payer !== lower(record.payer)) {
    fail("restricted customer order payer changed or differs from the manifest");
  }
  if (BigInt(actualBefore.outstandingUnits) !== BigInt(escrowUnits) || BigInt(actualAfter.outstandingUnits) !== BigInt(escrowUnits)) {
    fail("restricted customer order outstanding principal differs before/after clearing");
  }
  return true;
}

function assertResidualFundingTerms(funding, debtorBusinessId, debtorOwner, residualUnits) {
  if (!funding || typeof funding !== "object") fail("clearing.residualFunding is required");
  if (!/^0x[0-9a-fA-F]{64}$/.test(funding.txHash ?? "")) fail("residualFunding.txHash must identify the deposit receipt");
  if (Number(funding.businessId) !== debtorBusinessId) fail("residual funding must target the sole net debtor");
  if (lower(funding.from ?? "") !== lower(debtorOwner)) fail("residual funding must be sent by the debtor vault owner");
  if (BigInt(funding.amountUnits) !== residualUnits) fail("residual deposit amount must equal the computed settlement residual");
  if (BigInt(funding.priorVaultBalanceUnits) !== 0n) fail("residual funding must start from a zero vault balance");
  if (BigInt(funding.balanceAfterDepositUnits) !== residualUnits) fail("vault balance after the funding deposit must equal the residual exactly");
  return true;
}

function collectBatchApprovalReceipts(receipts, kernel, kernelAbi, batchHash, approvalContext, executeBlockNumber) {
  const event = abiEvent(kernelAbi, BATCH_APPROVED_SIGNATURE);
  const topic = eventTopic(BATCH_APPROVED_SIGNATURE);
  const approvals = new Map();
  for (const item of receipts.values()) {
    const logs = item.receipt.logs.filter((log) => lower(log.address) === kernel && lower(log.topics[0]) === topic);
    for (const log of logs) {
      const args = decodeEventLog({ abi: [event], data: log.data, topics: log.topics }).args;
      if (lower(args.batchHash) !== batchHash) continue;
      const businessId = Number(args.businessId);
      const expected = approvalContext.get(businessId);
      if (!expected) fail(`BatchApproved references nonparticipant business ${businessId}`);
      if (lower(item.tx.from) !== expected.owner) fail(`business ${businessId} approval receipt sender is not its owner`);
      if (BigInt(args.epoch) !== expected.epoch) fail(`business ${businessId} approval event epoch differs from its current epoch`);
      if (item.blockNumber >= executeBlockNumber) fail(`business ${businessId} approval was not finalized before batch execution`);
      if (approvals.has(businessId)) fail(`business ${businessId} has duplicate approval receipts for the clearing batch`);
      approvals.set(businessId, item);
    }
  }
  for (const businessId of approvalContext.keys()) {
    if (!approvals.has(businessId)) fail(`business ${businessId} has no matched owner approval receipt for this batch`);
  }
  if (approvals.size !== approvalContext.size) fail("clearing approval receipt count differs from unique participant count");
  return approvals;
}

function validateTxEvidence(check) {
  if (!check || typeof check !== "object" || typeof check.label !== "string" || !check.label) {
    fail("each transaction evidence record needs a label");
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(check.hash ?? "")) fail(`${check.label}: invalid transaction hash`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(check.from ?? "")) fail(`${check.label}: expected sender is required`);
  if (!Object.hasOwn(check, "to")) fail(`${check.label}: expected recipient (or null for CREATE) is required`);
  if (check.to !== null && !/^0x[0-9a-fA-F]{40}$/.test(check.to ?? "")) fail(`${check.label}: invalid expected recipient`);
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(check.calldata ?? "")) fail(`${check.label}: exact calldata is required`);
  if (!Array.isArray(check.events)) fail(`${check.label}: expected events must be an array (empty is explicit)`);
  if (!Array.isArray(check.transfers)) fail(`${check.label}: expected tUSD8 transfers must be an array (empty is explicit)`);
  for (const event of check.events) {
    if (!event || typeof event.signature !== "string" || !Object.hasOwn(event, "args")) {
      fail(`${check.label}: each expected event requires signature and args`);
    }
    if (!Number.isSafeInteger(event.count ?? 1) || (event.count ?? 1) < 1) fail(`${check.label}: invalid event count`);
  }
  for (const transfer of check.transfers) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(transfer.from ?? "") || !/^0x[0-9a-fA-F]{40}$/.test(transfer.to ?? "")) {
      fail(`${check.label}: expected transfer needs exact from and to addresses`);
    }
    if (transfer.amountUnits === undefined || BigInt(transfer.amountUnits) < 0n) fail(`${check.label}: transfer amountUnits is required`);
  }
}

function immutableRuntimeMatches(artifact, deployedCode, values) {
  const refs = artifact.deployedBytecode.immutableReferences ?? {};
  const keys = Object.keys(refs);
  const template = artifact.deployedBytecode.object.replace(/^0x/, "").toLowerCase();
  const deployed = deployedCode.replace(/^0x/, "").toLowerCase();
  if (template.length !== deployed.length || keys.length !== values.length) return false;
  const assignments = (remaining, prefix = []) => remaining.length
    ? remaining.flatMap((value, index) => assignments(remaining.filter((_, i) => i !== index), [...prefix, value]))
    : [prefix];
  for (const assignment of assignments(values)) {
    const candidate = template.split("");
    for (let index = 0; index < keys.length; index++) {
      const word = assignment[index].replace(/^0x/, "").toLowerCase().padStart(64, "0");
      for (const ref of refs[keys[index]]) {
        if (ref.length * 2 !== word.length) return false;
        candidate.splice(ref.start * 2, ref.length * 2, ...word);
      }
    }
    if (candidate.join("") === deployed) return true;
  }
  return false;
}

function abiFunction(abi, name) {
  const item = abi.find((entry) => entry.type === "function" && entry.name === name);
  if (!item) fail(`compiled ABI lacks function ${name}`);
  return item;
}

function abiEvent(abi, signature) {
  const item = abi.find((entry) => entry.type === "event" &&
    `${entry.name}(${entry.inputs.map((input) => input.type).join(",")})` === signature);
  if (!item) fail(`compiled ABI lacks event ${signature}`);
  return item;
}

function abiValue(abi, functionName, decoded, outputName) {
  const outputs = abiFunction(abi, functionName).outputs;
  const index = outputs.findIndex((output) => output.name === outputName);
  if (index < 0) fail(`compiled ABI ${functionName} lacks output ${outputName}`);
  return Array.isArray(decoded) ? decoded[index] : decoded[outputName] ?? decoded[index];
}

async function readJson(url) {
  return JSON.parse(await fs.readFile(url, "utf8"));
}

function makeRpc(url) {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  return async (method, params = []) => {
    const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    const delays = [0, 300, 800, 1600, 3000];
    let lastError;
    for (const delayMs of delays) {
      if (delayMs) await pause(delayMs);
      try {
        let body;
        try {
          const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: payload,
            signal: AbortSignal.timeout(30000),
          });
          const text = await response.text();
          try { body = JSON.parse(text); }
          catch { throw new Error(`RPC returned non-JSON HTTP ${response.status}: ${text.slice(0, 180)}`); }
          if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
        } catch (fetchError) {
          const raw = execFileSync("curl", [
            "-sS", "--max-time", "30", "-X", "POST", "-H", "content-type: application/json", "--data-binary", payload, url,
          ], { encoding: "utf8" });
          try { body = JSON.parse(raw); }
          catch { throw new Error(`RPC fallback returned non-JSON: ${raw.slice(0, 180)}; fetch: ${fetchError.message}`); }
        }
        if (body.error) {
          const error = new Error(body.error.message);
          if (body.error.code !== undefined) error.code = body.error.code;
          if (body.error.data !== undefined) error.data = body.error.data;
          throw error;
        }
        if (!Object.hasOwn(body, "result")) throw new Error("RPC response has no result field");
        return body.result;
      } catch (error) {
        lastError = error;
        if (error?.code !== undefined && ![-32005, -32000].includes(error.code)) throw error;
      }
    }
    throw new Error(`RPC ${method} failed after retries: ${lastError?.message ?? "unknown error"}`);
  };
}

async function call(rpc, abi, address, functionName, args = [], block = "latest") {
  const data = encodeFunctionData({ abi, functionName, args });
  const result = await rpc("eth_call", [{ to: address, data }, typeof block === "number" ? hex(block) : block]);
  return decodeFunctionResult({ abi, functionName, data: result });
}

async function tokenBalance(rpc, tokenAbi, token, address, block) {
  const decoded = await call(rpc, tokenAbi, token, "balanceOf", [address], block);
  return BigInt(Array.isArray(decoded) ? decoded[0] : decoded);
}

async function canonicalReceipt(rpc, hash, expectedFrom, expectedTo, latestBlock, minConfirmations, label) {
  const [tx, receipt] = await Promise.all([
    rpc("eth_getTransactionByHash", [hash]),
    rpc("eth_getTransactionReceipt", [hash]),
  ]);
  if (!tx || !receipt) fail(`${label}: transaction or receipt is missing`);
  if (tx.hash.toLowerCase() !== hash.toLowerCase() || receipt.transactionHash.toLowerCase() !== hash.toLowerCase()) {
    fail(`${label}: RPC returned a mismatched transaction hash`);
  }
  if (receipt.status !== "0x1") fail(`${label}: receipt status ${receipt.status}`);
  if (lower(tx.from) !== lower(expectedFrom)) fail(`${label}: sender differs from evidence`);
  const actualTo = tx.to === null ? null : lower(tx.to);
  if (actualTo !== (expectedTo === null ? null : lower(expectedTo))) fail(`${label}: recipient differs from evidence`);
  if (!tx.input || !/^0x(?:[0-9a-fA-F]{2})*$/.test(tx.input)) fail(`${label}: malformed transaction calldata`);
  const blockNumber = Number.parseInt(receipt.blockNumber, 16);
  if (!Number.isSafeInteger(blockNumber) || blockNumber < 1) fail(`${label}: invalid receipt block`);
  if (tx.blockNumber !== receipt.blockNumber || lower(tx.blockHash) !== lower(receipt.blockHash)) {
    fail(`${label}: transaction and receipt block references differ`);
  }
  const block = await rpc("eth_getBlockByNumber", [receipt.blockNumber, false]);
  if (!block || lower(block.hash) !== lower(receipt.blockHash)) fail(`${label}: receipt block is not canonical`);
  if (latestBlock - blockNumber + 1 < minConfirmations) fail(`${label}: confirmation threshold not met`);
  return { tx, receipt, blockNumber, block };
}

function findAbiForEvent(contract, addresses, kernelAbi, vaultAbi, tokenAbi) {
  const key = contract ?? "kernel";
  if (key === "kernel") return { address: addresses.kernel, abi: kernelAbi };
  if (key === "token") return { address: addresses.token, abi: tokenAbi };
  const match = /^vault:(\d+)$/.exec(key);
  if (match) {
    const address = addresses.vaults.get(Number(match[1]));
    if (!address) fail(`expected event references unknown ${key}`);
    return { address, abi: vaultAbi };
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(key)) {
    const address = key.toLowerCase();
    if (address === addresses.token) return { address, abi: tokenAbi };
    if (address === addresses.kernel) return { address, abi: kernelAbi };
    for (const [id, vault] of addresses.vaults) if (vault === address) return { address, abi: vaultAbi, businessId: id };
  }
  fail(`unknown expected event contract ${key}`);
}

function verifyReceiptEvents(check, receipt, addresses, kernelAbi, vaultAbi, tokenAbi) {
  for (const expected of check.events) {
    const context = findAbiForEvent(expected.contract, addresses, kernelAbi, vaultAbi, tokenAbi);
    const event = abiEvent(context.abi, expected.signature);
    assertCompleteEventArgs(expected.args, event, `${check.label} ${expected.signature} args`);
    const topic = eventTopic(expected.signature);
    const logs = receipt.logs.filter((log) => lower(log.address) === context.address && lower(log.topics[0]) === topic);
    const wantedCount = expected.count ?? 1;
    if (logs.length < wantedCount) fail(`${check.label}: ${expected.signature} count ${logs.length} is below expected ${wantedCount}`);
    const matches = logs.filter((log) => {
      try {
        const decoded = decodeEventLog({ abi: [event], data: log.data, topics: log.topics });
        compare(decoded.args, expected.args, `${check.label} ${expected.signature} args`);
        return true;
      } catch (error) {
        if (error?.message?.startsWith("verification failed:")) return false;
        throw error;
      }
    });
    if (matches.length !== wantedCount) fail(`${check.label}: ${expected.signature} argument values do not match`);
  }
  const receiptContracts = [
    { name: "kernel", address: addresses.kernel, abi: kernelAbi },
    ...[...addresses.vaults].map(([id, address]) => ({ name: `vault:${id}`, address, abi: vaultAbi })),
  ];
  for (const contract of receiptContracts) {
    const expectedForContract = check.events.filter((event) => {
      const context = findAbiForEvent(event.contract, addresses, kernelAbi, vaultAbi, tokenAbi);
      return context.address === contract.address;
    });
    const actualLogs = receipt.logs.filter((log) => lower(log.address) === contract.address);
    const bySignature = new Map();
    for (const log of actualLogs) {
      const event = contract.abi.find((item) => item.type === "event" && eventTopic(
        `${item.name}(${item.inputs.map((input) => input.type).join(",")})`,
      ) === lower(log.topics[0]));
      if (!event) fail(`${check.label}: unknown event log from ${contract.name}`);
      const signature = `${event.name}(${event.inputs.map((input) => input.type).join(",")})`;
      bySignature.set(signature, (bySignature.get(signature) ?? 0) + 1);
    }
    for (const [signature, actualCount] of bySignature) {
      const records = expectedForContract.filter((event) => event.signature === signature);
      const exactArgumentCount = records.reduce((sum, event) => sum + (event.count ?? 1), 0);
      const declaredLogCount = Math.max(...records.map((event) => event.totalCount ?? exactArgumentCount));
      if (actualCount !== exactArgumentCount || actualCount !== declaredLogCount) {
        fail(`${check.label}: ${contract.name} ${signature} logs are not fully represented with exact arguments in manifest evidence`);
      }
    }
  }
}

function receiptTransfers(receipt, token, tokenAbi) {
  const event = abiEvent(tokenAbi, TRANSFER_SIGNATURE);
  const topic = eventTopic(TRANSFER_SIGNATURE);
  return receipt.logs.filter((log) => lower(log.address) === token && lower(log.topics[0]) === topic).map((log) => {
    const decoded = decodeEventLog({ abi: [event], data: log.data, topics: log.topics });
    return {
      from: decoded.args.from.toLowerCase(),
      to: decoded.args.to.toLowerCase(),
      amount: BigInt(decoded.args.amount),
      logIndex: Number.parseInt(log.logIndex, 16),
      transactionHash: log.transactionHash.toLowerCase(),
    };
  });
}

function verifyExpectedTransfers(check, actual) {
  if (actual.length !== check.transfers.length) {
    fail(`${check.label}: tUSD8 Transfer log count ${actual.length} != expected ${check.transfers.length}`);
  }
  actual.forEach((transfer, index) => {
    const expected = check.transfers[index];
    if (transfer.from !== expected.from.toLowerCase() || transfer.to !== expected.to.toLowerCase() ||
      transfer.amount !== BigInt(expected.amountUnits)) {
      fail(`${check.label}: tUSD8 transfer ${index} differs from expected sender, recipient, or units`);
    }
  });
}

async function verifyBlockTokenBalances(rpc, receipt, blockNumber, token, tokenAbi) {
  const logs = await rpc("eth_getLogs", [{
    address: token,
    fromBlock: hex(blockNumber),
    toBlock: hex(blockNumber),
    topics: [eventTopic(TRANSFER_SIGNATURE)],
  }]);
  const transferEvent = abiEvent(tokenAbi, TRANSFER_SIGNATURE);
  const included = new Set(logs.map((log) => `${lower(log.transactionHash)}:${log.logIndex}`));
  const net = new Map();
  for (const log of logs) {
    const decoded = decodeEventLog({ abi: [transferEvent], data: log.data, topics: log.topics });
    const from = decoded.args.from.toLowerCase();
    const to = decoded.args.to.toLowerCase();
    const amount = BigInt(decoded.args.amount);
    if (from !== ZERO_ADDRESS) net.set(from, (net.get(from) ?? 0n) - amount);
    if (to !== ZERO_ADDRESS) net.set(to, (net.get(to) ?? 0n) + amount);
  }
  for (const transfer of receiptTransfers(receipt, token, tokenAbi)) {
    if (!included.has(`${transfer.transactionHash}:${`0x${transfer.logIndex.toString(16)}`}`) &&
      !logs.some((log) => lower(log.transactionHash) === transfer.transactionHash && Number.parseInt(log.logIndex, 16) === transfer.logIndex)) {
      fail(`receipt token Transfer log ${transfer.logIndex} is missing from canonical block logs`);
    }
  }
  for (const [address, delta] of net) {
    const before = await tokenBalance(rpc, tokenAbi, token, address, blockNumber - 1);
    const after = await tokenBalance(rpc, tokenAbi, token, address, blockNumber);
    if (after - before !== delta) fail(`tUSD8 balance change for ${address} does not reconcile with the block's Transfer logs`);
  }
}

function requireArray(value, description) {
  if (!Array.isArray(value)) fail(`${description} must be an array`);
  return value;
}

function assertCompilerSettings(manifest, artifact) {
  const settings = artifact.metadata?.settings;
  if (!settings) fail("compiled artifact metadata does not contain compiler settings");
  const declared = manifest.compilerSettings;
  if (!declared || typeof declared !== "object") {
    fail("manifest is missing compilerSettings (solc, optimizer, viaIR, EVM target, and metadata bytecode hash)");
  }
  const artifactVersion = artifact.metadata.compiler?.version;
  if (!artifactVersion || declared.solcVersion !== artifactVersion) fail("compiler version differs from reproducible manifest settings");
  if (declared.evmVersion !== settings.evmVersion) fail("EVM target differs from manifest settings");
  if (declared.optimizerEnabled !== settings.optimizer?.enabled || declared.optimizerRuns !== settings.optimizer?.runs) {
    fail("optimizer settings differ from manifest settings");
  }
  if (declared.viaIR !== settings.viaIR) fail("viaIR differs from manifest settings");
  if (declared.bytecodeHash !== settings.metadata?.bytecodeHash) fail("metadata bytecode hash mode differs from manifest settings");
  if (declared.evmVersion !== "shanghai") fail("Aevum deployment is not compiled for Shanghai");
}

async function assertCompilerInputHash(declared, source) {
  if (!/^([0-9a-f]{64})$/.test(declared.standardJsonInputSha256 ?? "")) {
    fail("manifest must publish SHA-256 of the reproducible Solidity Standard JSON input");
  }
  const inputText = await fs.readFile(new URL("../docs/compiler-input-aevum-44005.json", import.meta.url), "utf8");
  const hash = createHash("sha256").update(inputText).digest("hex");
  if (hash !== declared.standardJsonInputSha256) fail("published Standard JSON input SHA-256 differs from compilerSettings");
  const input = JSON.parse(inputText);
  if (input.language !== "Solidity" || input.sources?.["contracts/CommerceKernel.sol"]?.content !== source.toString("utf8")) {
    fail("published Standard JSON input does not contain the exact local CommerceKernel source");
  }
  if (input.settings?.evmVersion !== declared.evmVersion || input.settings?.optimizer?.enabled !== declared.optimizerEnabled ||
    input.settings?.optimizer?.runs !== declared.optimizerRuns || input.settings?.viaIR !== declared.viaIR ||
    input.settings?.metadata?.bytecodeHash !== declared.bytecodeHash) {
    fail("published Standard JSON input settings differ from compilerSettings");
  }
}

async function verifyHistoricalArchive() {
  const archive = await readJson(new URL("../deployments/aevum-44005-legacy.json", import.meta.url));
  const legacyKernel = archive.contracts?.CommerceKernel;
  if (lower(legacyKernel?.address ?? "") !== "0x93464de433e85db3e0cee486e1a7e72293fcda1f") {
    fail("historical archive does not preserve the superseded CommerceKernel address");
  }
  if (legacyKernel.creationTx?.toLowerCase() !== "0xbcfbe2f5f370d4f75c361df0d8451ccf96e7e7cb9a5dd8d4032df5c428ac0fcf") {
    fail("historical archive does not preserve the superseded kernel creation receipt");
  }
  const requiredReceipts = [
    legacyKernel.creationTx,
    ...archive.contracts.EnterpriseVaults.map((entry) => entry.creationTx),
    archive.evidence.reportFundingTx,
    archive.evidence.reportDeliveryTx,
    archive.evidence.reportMilestoneTx,
    archive.evidence.reportFinalTx,
    archive.evidence.assuranceFundingTx,
    archive.evidence.assuranceDeliveryTx,
    archive.evidence.assuranceMilestoneTx,
    archive.evidence.assuranceFinalTx,
    ...archive.evidence.obligations.flatMap((item) => [item.commitTx, item.acceptTx]),
    archive.evidence.batchExecuteTx,
    archive.evidence.recoveryFundingTx,
  ];
  if (requiredReceipts.some((hash) => !/^0x[0-9a-fA-F]{64}$/.test(hash ?? ""))) {
    fail("historical archive has missing or malformed deployment/economic receipts");
  }
  if (BigInt(archive.balancesAfterEvidence?.recoveryOrderEscrowUnits ?? -1) !== 10000n) {
    fail("historical recovery archive no longer records the original 10,000 base-unit amount");
  }
}

function assertNoLinkPlaceholders(artifact, label) {
  if (!artifact?.bytecode?.object || artifact.bytecode.object.includes("__")) fail(`${label} creation bytecode has unresolved libraries`);
  if (!artifact?.deployedBytecode?.object || artifact.deployedBytecode.object.includes("__")) fail(`${label} runtime bytecode has unresolved libraries`);
}

async function verifyConstructorDeployment(rpc, entry, artifact, expectedFrom, latestBlock, confirmations, label) {
  if (!Array.isArray(entry.constructorArgs)) fail(`${label}: constructorArgs must be published as an array`);
  if (!entry.creationTx) fail(`${label}: creation transaction hash is required`);
  const { tx, receipt, blockNumber } = await canonicalReceipt(
    rpc, entry.creationTx, expectedFrom, null, latestBlock, confirmations, label,
  );
  if (lower(receipt.contractAddress) !== lower(entry.address)) fail(`${label}: receipt contract address differs from manifest`);
  const constructor = artifact.abi.find((item) => item.type === "constructor");
  const encodedArgs = encodeAbiParameters(constructor?.inputs ?? [], entry.constructorArgs);
  const expectedInput = `0x${artifact.bytecode.object.replace(/^0x/, "")}${encodedArgs.slice(2)}`.toLowerCase();
  if (tx.input.toLowerCase() !== expectedInput) fail(`${label}: creation calldata differs from compiled creation bytecode plus published constructor arguments`);
  if (entry.from && lower(tx.from) !== lower(entry.from)) fail(`${label}: creation sender differs from published sender`);
  return { tx, receipt, blockNumber, inputBytes: (tx.input.length - 2) / 2 };
}

function assertConstructorArgs(entry, expected, label) {
  if (!Array.isArray(entry.constructorArgs) || entry.constructorArgs.length !== expected.length) {
    fail(`${label}: published constructorArgs do not have the expected shape`);
  }
  entry.constructorArgs.forEach((value, index) => compare(value, expected[index], `${label} constructorArgs[${index}]`));
}

async function readBusiness(rpc, kernelAbi, kernel, id, block = "latest") {
  const decoded = await call(rpc, kernelAbi, kernel, "businesses", [BigInt(id)], block);
  const values = Object.fromEntries(abiFunction(kernelAbi, "businesses").outputs.map((output, index) => [
    output.name, Array.isArray(decoded) ? decoded[index] : decoded[output.name] ?? decoded[index],
  ]));
  return values;
}

async function readOrder(rpc, kernelAbi, kernel, orderId, block = "latest") {
  const decoded = await call(rpc, kernelAbi, kernel, "orders", [orderId], block);
  return Object.fromEntries(abiFunction(kernelAbi, "orders").outputs.map((output, index) => [
    output.name, Array.isArray(decoded) ? decoded[index] : decoded[output.name] ?? decoded[index],
  ]));
}

async function readPurchase(rpc, kernelAbi, kernel, purchaseId, block = "latest") {
  const decoded = await call(rpc, kernelAbi, kernel, "purchases", [purchaseId], block);
  return Object.fromEntries(abiFunction(kernelAbi, "purchases").outputs.map((output, index) => [
    output.name, Array.isArray(decoded) ? decoded[index] : decoded[output.name] ?? decoded[index],
  ]));
}

async function verifyReleaseConfiguration(rpc, manifest, kernel, kernelAbi, vaultAbi) {
  const expected = manifest.verification?.releaseConfiguration;
  if (!expected || !Array.isArray(expected.businesses) || expected.businesses.length === 0) {
    fail("verification.releaseConfiguration must publish the live owner policy and supplier permissions");
  }
  const latest = await rpc("eth_getBlockByNumber", ["latest", false]);
  const currentTimestamp = BigInt(latest.timestamp);
  for (const business of expected.businesses) {
    const id = Number(business.businessId);
    const state = await readBusiness(rpc, kernelAbi, kernel, id);
    compare(state.owner, business.owner, `business ${id} owner policy owner`);
    compare(state.operator, business.operator, `business ${id} operator`);
    compare(state.creditCap, business.creditCapUnits, `business ${id} credit cap`);
    compare(state.operatorPerPurchaseCap, business.operatorPerPurchaseCapUnits, `business ${id} operator per-purchase cap`);
    compare(state.operatorExposureCap, business.operatorExposureCapUnits, `business ${id} operator exposure cap`);
    compare(state.operatorExpiry, business.operatorExpiry, `business ${id} operator expiry`);
    compare(state.active, business.active, `business ${id} active state`);
    if (BigInt(state.operatorExpiry) <= currentTimestamp) fail(`business ${id} operator grant is expired`);
    const cumulativeCap = await call(rpc, kernelAbi, kernel, "operatorCumulativeCap", [BigInt(id)]);
    const cumulativeCommitted = await call(rpc, kernelAbi, kernel, "operatorCumulativeCommitted", [BigInt(id)]);
    compare(cumulativeCap, business.operatorCumulativeCapUnits, `business ${id} operator cumulative cap`);
    compare(cumulativeCommitted, business.operatorCumulativeCommittedUnits, `business ${id} cumulative committed amount`);
    const vault = manifest.contracts.EnterpriseVaults.find((entry) => Number(entry.businessId) === id);
    if (!vault) fail(`release configuration references unregistered business ${id}`);
    const reserveFloor = await call(rpc, vaultAbi.abi ?? vaultAbi, vault.address, "reserveFloor");
    compare(reserveFloor, business.reserveFloorUnits, `business ${id} reserve floor`);
  }
  for (const permission of expected.servicePermissions ?? []) {
    const allowed = await call(rpc, kernelAbi, kernel, "quoteServicePermission", [BigInt(permission.businessId), permission.serviceId]);
    compare(allowed, permission.allowed, `business ${permission.businessId} quote service permission`);
  }
  for (const permission of expected.quoteRecipientPermissions ?? []) {
    const allowed = await call(rpc, kernelAbi, kernel, "quoteRecipientPermission", [BigInt(permission.businessId), permission.recipient]);
    compare(allowed, permission.allowed, `business ${permission.businessId} quote recipient permission`);
  }
  for (const approval of expected.approvedSuppliers ?? []) {
    const allowed = await call(rpc, kernelAbi, kernel, "approvedSuppliers", [BigInt(approval.debtorBusinessId), BigInt(approval.creditorBusinessId), approval.serviceId]);
    compare(allowed, approval.approved, `supplier ${approval.debtorBusinessId}->${approval.creditorBusinessId} approval`);
  }
  return { observedAtBlock: Number.parseInt(latest.number, 16), currentTimestamp: currentTimestamp.toString(), businesses: expected.businesses.length, servicePermissions: expected.servicePermissions?.length ?? 0, quoteRecipientPermissions: expected.quoteRecipientPermissions?.length ?? 0, supplierApprovals: expected.approvedSuppliers?.length ?? 0 };
}

async function readLogsInChunks(rpc, address, topic, fromBlock, toBlock) {
  const result = [];
  for (let start = fromBlock; start <= toBlock; start += 1000) {
    const end = Math.min(start + 999, toBlock);
    const filter = { address, fromBlock: hex(start), toBlock: hex(end) };
    if (topic) filter.topics = [topic];
    const logs = await rpc("eth_getLogs", [filter]);
    result.push(...logs);
  }
  return result;
}

async function verifyReceiptCoverage(rpc, kernel, token, vaultEntries, deploymentBlock, latestBlock, txHashes) {
  const kernelLogs = await readLogsInChunks(rpc, kernel, undefined, deploymentBlock, latestBlock);
  for (const log of kernelLogs) {
    if (!txHashes.has(lower(log.transactionHash))) fail(`kernel event transaction ${log.transactionHash} is missing from receipt evidence`);
  }
  const transferLogs = await readLogsInChunks(rpc, token, eventTopic(TRANSFER_SIGNATURE), deploymentBlock, latestBlock);
  const financialAddresses = new Set([kernel, ...vaultEntries.map((entry) => lower(entry.address))]);
  for (const log of transferLogs) {
    const from = `0x${log.topics[1]?.slice(-40)}`.toLowerCase();
    const to = `0x${log.topics[2]?.slice(-40)}`.toLowerCase();
    if ((financialAddresses.has(from) || financialAddresses.has(to)) && !txHashes.has(lower(log.transactionHash))) {
      fail(`tUSD8 transfer involving kernel/vault is missing receipt evidence: ${log.transactionHash}`);
    }
  }
}

async function reconcileEscrowAndPurchaseLiabilities(rpc, tokenAbi, kernelAbi, vaultAbi, kernel, token, deploymentBlock, latestBlock, vaults) {
  const orderLogs = await readLogsInChunks(rpc, kernel, eventTopic("OrderFunded(bytes32,bytes32,uint256)"), deploymentBlock, latestBlock);
  const orderIds = new Set();
  for (const log of orderLogs) {
    if (!log.topics[1]) fail("OrderFunded log lacks order id");
    const id = log.topics[1].toLowerCase();
    if (orderIds.has(id)) fail(`order ${id} emitted OrderFunded more than once`);
    orderIds.add(id);
  }
  let outstandingEscrow = 0n;
  const orderStates = [];
  for (const id of orderIds) {
    const order = await readOrder(rpc, kernelAbi, kernel, id);
    const price = BigInt(order.price);
    const released = BigInt(order.released);
    const refunded = BigInt(order.refunded);
    if (released + refunded > price) fail(`order ${id} releases exceed funded price`);
    const outstanding = price - released - refunded;
    outstandingEscrow += outstanding;
    orderStates.push({ orderId: id, status: Number(order.status), priceUnits: price.toString(), releasedUnits: released.toString(), refundedUnits: refunded.toString(), outstandingUnits: outstanding.toString() });
  }
  const totalEscrow = BigInt(await call(rpc, kernelAbi, kernel, "totalEscrow"));
  const escrowTokenBalance = await tokenBalance(rpc, tokenAbi, token, kernel, "latest");
  if (outstandingEscrow !== totalEscrow) fail(`sum of outstanding order balances ${outstandingEscrow} != totalEscrow ${totalEscrow}`);
  if (totalEscrow !== escrowTokenBalance) fail(`escrow liability ${totalEscrow} != kernel tUSD8 balance ${escrowTokenBalance}`);

  const purchaseLogs = await readLogsInChunks(rpc, kernel, eventTopic("PurchaseCommitted(bytes32,uint256,uint256,uint256)"), deploymentBlock, latestBlock);
  const purchases = new Map();
  for (const log of purchaseLogs) {
    const id = log.topics[1]?.toLowerCase();
    if (!id) fail("PurchaseCommitted log lacks purchase id");
    if (purchases.has(id)) fail(`purchase ${id} emitted PurchaseCommitted more than once`);
    purchases.set(id, {
      debtorBusinessId: BigInt(log.topics[2]),
      creditorBusinessId: BigInt(log.topics[3]),
      amount: BigInt(log.data),
    });
  }
  const pending = new Map();
  const open = new Map();
  const reserved = new Map();
  const purchaseStates = [];
  for (const [id, committed] of purchases) {
    const purchase = await readPurchase(rpc, kernelAbi, kernel, id);
    if (BigInt(purchase.amount) !== committed.amount || BigInt(purchase.debtorBusinessId) !== committed.debtorBusinessId ||
      BigInt(purchase.creditorBusinessId) !== committed.creditorBusinessId) fail(`purchase ${id} current state differs from PurchaseCommitted log`);
    const status = Number(purchase.status);
    const debtor = Number(purchase.debtorBusinessId);
    const amount = BigInt(purchase.amount);
    const isPending = [1, 2, 3].includes(status); // Committed, SupplierAccepted, Delivered.
    const isOpen = status === 4; // Accepted, unpaid deferred obligation.
    if (isPending) pending.set(debtor, (pending.get(debtor) ?? 0n) + amount);
    if (isOpen) open.set(debtor, (open.get(debtor) ?? 0n) + amount);
    if (isPending && purchase.immediate) reserved.set(debtor, (reserved.get(debtor) ?? 0n) + BigInt(purchase.reservedAmount));
    purchaseStates.push({ purchaseId: id, debtorBusinessId: debtor, creditorBusinessId: Number(purchase.creditorBusinessId), amountUnits: amount.toString(), status, immediate: Boolean(purchase.immediate), reservedUnits: BigInt(purchase.reservedAmount).toString() });
  }

  const nextId = BigInt(await call(rpc, kernelAbi, kernel, "nextBusinessId"));
  if (nextId < 1n || nextId > 10001n) fail(`registered business count ${nextId - 1n} exceeds verifier safety bound`);
  const businessIds = [];
  const balances = [];
  for (let id = 1; BigInt(id) < nextId; id++) {
    const business = await readBusiness(rpc, kernelAbi, kernel, id);
    const owner = business.owner.toLowerCase();
    const vault = business.vault.toLowerCase();
    if (owner === ZERO_ADDRESS || vault === ZERO_ADDRESS) fail(`business ${id} is not registered consistently`);
    const code = await rpc("eth_getCode", [vault, "latest"]);
    if (!code || code === "0x" || !immutableRuntimeMatches(vaultAbi, code, [token, kernel, owner])) {
      fail(`business ${id} vault runtime differs from compiled EnterpriseVault with expected immutables`);
    }
    const vaultFunctions = vaultAbi.abi ?? vaultAbi;
    const [vaultToken, vaultKernel, vaultOwner, vaultReserved, reserveFloor, freeCash, balance] = await Promise.all([
      call(rpc, vaultFunctions, vault, "token"), call(rpc, vaultFunctions, vault, "kernel"), call(rpc, vaultFunctions, vault, "owner"),
      call(rpc, vaultFunctions, vault, "kernelReserved"), call(rpc, vaultFunctions, vault, "reserveFloor"),
      call(rpc, vaultFunctions, vault, "freeCash"), tokenBalance(rpc, tokenAbi, token, vault, "latest"),
    ]);
    if (lower(vaultToken) !== token || lower(vaultKernel) !== kernel || lower(vaultOwner) !== owner) fail(`business ${id} vault constructor getters disagree with registered business`);
    if (BigInt(vaultReserved) !== (reserved.get(id) ?? 0n)) fail(`business ${id} immediate reservations differ from pending purchase liabilities`);
    const kernelReserved = await call(rpc, kernelAbi, kernel, "reservedImmediate", [BigInt(id)]);
    if (BigInt(kernelReserved) !== BigInt(vaultReserved)) fail(`business ${id} kernel and vault immediate reservation totals differ`);
    const expectedFree = balance > BigInt(reserveFloor) ? balance - BigInt(reserveFloor) : 0n;
    const correctedFree = expectedFree > BigInt(vaultReserved) ? expectedFree - BigInt(vaultReserved) : 0n;
    if (BigInt(freeCash) !== correctedFree) fail(`business ${id} freeCash does not reconcile to token balance, reserve floor, and reserved commitments`);
    const exposure = await call(rpc, kernelAbi, kernel, "businessExposure", [BigInt(id)]);
    const actualPending = Array.isArray(exposure) ? BigInt(exposure[0]) : BigInt(exposure.pending);
    const actualOpen = Array.isArray(exposure) ? BigInt(exposure[1]) : BigInt(exposure.open);
    if (actualPending !== (pending.get(id) ?? 0n) || actualOpen !== (open.get(id) ?? 0n)) {
      fail(`business ${id} exposure does not reconcile to pending purchase and accepted obligation records`);
    }
    const declared = vaults.find((entry) => Number(entry.businessId) === id);
    if (declared && lower(declared.address) !== vault) fail(`business ${id} vault address differs from manifest`);
    businessIds.push(id);
    balances.push({ businessId: id, owner, address: vault, units: balance.toString(), freeCashUnits: BigInt(freeCash).toString(), reserveFloorUnits: BigInt(reserveFloor).toString(), reservedImmediateUnits: BigInt(vaultReserved).toString(), pendingExposureUnits: actualPending.toString(), openExposureUnits: actualOpen.toString() });
  }
  for (const entry of vaults) if (!businessIds.includes(Number(entry.businessId))) fail(`manifest lists unknown business ${entry.businessId}`);
  return { totalEscrow, escrowTokenBalance, outstandingEscrow, orderStates, purchaseStates, balances };
}

async function verifyVaultRegistration(rpc, entry, business, kernel, kernelAbi, latestBlock, confirmations, token, vaultArtifact) {
  const label = `vault ${entry.businessId} registration`;
  if (!entry.creationTx) fail(`${label}: registration transaction is required`);
  assertConstructorArgs(entry, [token, kernel, business.owner], `${label}`);
  const { tx, receipt } = await canonicalReceipt(rpc, entry.creationTx, txSenderForEntry(entry), kernel, latestBlock, confirmations, label);
  const decoded = decodeFunctionData({ abi: kernelAbi, data: tx.input });
  const expectedNameHash = entry.nameHash;
  if (decoded.functionName === "registerBusiness") {
    if (lower(decoded.args[0]) !== lower(business.owner)) fail(`${label}: registerBusiness owner differs`);
    if (expectedNameHash) compare(decoded.args[1], expectedNameHash, `${label} nameHash`);
  } else if (decoded.functionName === "registerBusinessForSelf") {
    if (lower(tx.from) !== lower(business.owner)) fail(`${label}: self-registration sender differs from owner`);
    if (expectedNameHash) compare(decoded.args[0], expectedNameHash, `${label} nameHash`);
  } else {
    fail(`${label}: registration calldata is ${decoded.functionName}, not a supported registration call`);
  }
  const event = abiEvent(kernelAbi, "BusinessRegistered(uint256,address,address,bytes32)");
  const matching = receipt.logs.map((log) => {
    if (lower(log.address) !== kernel || lower(log.topics[0]) !== eventTopic("BusinessRegistered(uint256,address,address,bytes32)")) return null;
    return decodeEventLog({ abi: [event], data: log.data, topics: log.topics }).args;
  }).filter(Boolean).filter((args) => Number(args.businessId) === Number(entry.businessId));
  if (matching.length !== 1 || lower(matching[0].owner) !== lower(business.owner) || lower(matching[0].vault) !== lower(entry.address)) {
    fail(`${label}: receipt lacks the expected BusinessRegistered event`);
  }
  if (expectedNameHash) compare(matching[0].nameHash, expectedNameHash, `${label} event nameHash`);
}

function txSenderForEntry(entry) {
  if (!entry.from || !/^0x[0-9a-fA-F]{40}$/.test(entry.from)) fail(`vault ${entry.businessId}: registration sender must be published`);
  return entry.from;
}

async function verifyClearing(rpc, manifest, clearing, txChecks, receipts, kernelAbi, vaultAbi, tokenAbi, kernel, token, latestBlock, vaultBalances) {
  if (!clearing || typeof clearing !== "object") fail("manifest lacks clearing evidence");
  const execute = txChecks.find((check) => check.hash.toLowerCase() === clearing.executeTx?.toLowerCase());
  if (!execute) fail("clearing execute receipt is not in transaction evidence");
  const evidence = receipts.get(execute.hash.toLowerCase());
  const batchEvent = abiEvent(kernelAbi, "BatchExecuted(bytes32,uint256,uint256)");
  const batchLogs = evidence.receipt.logs.filter((log) => lower(log.address) === kernel &&
    lower(log.topics[0]) === eventTopic("BatchExecuted(bytes32,uint256,uint256)"));
  if (batchLogs.length !== 1) fail("clearing receipt must contain exactly one BatchExecuted event");
  const batchArgs = decodeEventLog({ abi: [batchEvent], data: batchLogs[0].data, topics: batchLogs[0].topics }).args;
  compare(batchArgs.batchHash, clearing.batchHash, "BatchExecuted.batchHash");
  compare(batchArgs.gross, clearing.grossUnits, "BatchExecuted.gross");
  compare(batchArgs.residual, clearing.residualUnits, "BatchExecuted.residual");
  const beforeBlock = evidence.blockNumber - 1;
  if (clearing.beforeBlock !== undefined && Number(clearing.beforeBlock) !== beforeBlock) fail("clearing beforeBlock must be the block immediately before execution");

  const obligations = requireArray(clearing.obligations, "clearing.obligations");
  const obligationIds = obligations.map((item) => item.id.toLowerCase());
  if (obligationIds.length === 0 || new Set(obligationIds).size !== obligationIds.length) fail("clearing obligation ids are empty or duplicated");
  const sorted = [...obligationIds].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
  if (obligationIds.some((id, index) => id !== sorted[index])) fail("clearing obligation ids are not in the contract's required ascending order");
  const expiry = BigInt(clearing.expiry);
  const salt = clearing.salt;
  if (!/^0x[0-9a-fA-F]{64}$/.test(salt ?? "")) fail("clearing salt must be a bytes32 value");
  const onchainHash = await call(rpc, kernelAbi, kernel, "hashBatch", [obligationIds, expiry, salt]);
  const batchHash = lower(Array.isArray(onchainHash) ? onchainHash[0] : onchainHash);
  if (batchHash !== clearing.batchHash.toLowerCase()) fail("clearing batch hash does not match on-chain hashBatch inputs");

  const participants = new Set();
  const net = new Map();
  let gross = 0n;
  const debtorNeed = new Map();
  for (const obligation of obligations) {
    const purchase = await readPurchase(rpc, kernelAbi, kernel, obligation.id, hex(beforeBlock));
    if (Number(purchase.status) !== 4) fail(`clearing purchase ${obligation.id} was not Accepted immediately before execution`);
    const debtorId = Number(purchase.debtorBusinessId);
    const creditorId = Number(purchase.creditorBusinessId);
    const amount = BigInt(purchase.amount);
    compare(amount, obligation.amountUnits, `clearing ${obligation.id} amount`);
    compare(debtorId, obligation.debtorBusinessId, `clearing ${obligation.id} debtor`);
    compare(creditorId, obligation.creditorBusinessId, `clearing ${obligation.id} creditor`);
    if (obligation.statusBefore && obligation.statusBefore !== "Accepted") fail(`clearing ${obligation.id} declared status is not Accepted`);
    participants.add(debtorId);
    participants.add(creditorId);
    net.set(debtorId, (net.get(debtorId) ?? 0n) - amount);
    net.set(creditorId, (net.get(creditorId) ?? 0n) + amount);
    debtorNeed.set(debtorId, (debtorNeed.get(debtorId) ?? 0n) + amount);
    gross += amount;
  }
  const totalDebits = [...net.values()].filter((value) => value < 0n).reduce((sum, value) => sum - value, 0n);
  if (gross !== BigInt(clearing.grossUnits)) fail("gross obligation sum differs from clearing evidence");
  if (totalDebits !== BigInt(clearing.residualUnits)) fail("computed net debtor residual differs from clearing evidence");
  if (obligations.length !== 3) fail("the specified live liquidity-constrained scenario requires exactly three accepted obligations");
  const netDebtors = [...net.entries()].filter(([, value]) => value < 0n);
  if (netDebtors.length !== 1) fail("the specified clearing scenario requires exactly one net debtor");

  const netDebtorId = netDebtors[0][0];
  const netDebtor = vaultBalances.find((entry) => entry.businessId === netDebtorId);
  if (!netDebtor) fail(`clearing net debtor business ${netDebtorId} is not registered`);
  assertResidualFundingTerms(clearing.residualFunding, netDebtorId, netDebtor.owner, totalDebits);
  const fundingCheck = txChecks.find((check) => lower(check.hash) === lower(clearing.residualFunding.txHash));
  const fundingEvidence = receipts.get(lower(clearing.residualFunding.txHash));
  if (!fundingCheck || !fundingEvidence) fail("clearing residual deposit receipt is missing from transaction evidence");
  if (fundingCheck.functionName !== "deposit" || lower(fundingEvidence.tx.from) !== lower(netDebtor.owner) ||
      lower(fundingEvidence.tx.to) !== lower(netDebtor.address)) {
    fail("clearing residual funding must be the net debtor owner's exact vault deposit");
  }
  const depositData = decodeFunctionData({ abi: vaultAbi, data: fundingEvidence.tx.input });
  if (depositData.functionName !== "deposit" || BigInt(depositData.args[0]) !== totalDebits) {
    fail("clearing residual deposit calldata does not equal the computed residual");
  }
  if (fundingEvidence.blockNumber >= beforeBlock) fail("clearing residual deposit must be finalized before the batch execution block");
  const priorDepositBalance = await tokenBalance(rpc, tokenAbi, token, netDebtor.address, fundingEvidence.blockNumber - 1);
  const afterDepositBalance = await tokenBalance(rpc, tokenAbi, token, netDebtor.address, fundingEvidence.blockNumber);
  if (priorDepositBalance !== 0n || afterDepositBalance !== totalDebits ||
      priorDepositBalance !== BigInt(clearing.residualFunding.priorVaultBalanceUnits) ||
      afterDepositBalance !== BigInt(clearing.residualFunding.balanceAfterDepositUnits)) {
    fail("clearing residual deposit did not move the net debtor vault from zero to the exact residual");
  }
  const depositTransfers = receiptTransfers(fundingEvidence.receipt, token, tokenAbi);
  if (depositTransfers.length !== 1 || depositTransfers[0].from !== lower(netDebtor.owner) ||
      depositTransfers[0].to !== lower(netDebtor.address) || depositTransfers[0].amount !== totalDebits) {
    fail("clearing residual deposit receipt does not contain the exact owner-to-vault tUSD8 transfer");
  }
  const approvalHash = clearing.residualFunding.tokenApprovalTxHash;
  if (approvalHash) {
    const approval = receipts.get(lower(approvalHash));
    if (!approval || approval.blockNumber >= fundingEvidence.blockNumber || lower(approval.tx.from) !== lower(netDebtor.owner) ||
        lower(approval.tx.to) !== token) fail("clearing residual token approval must precede its exact vault deposit");
    const approvalData = decodeFunctionData({ abi: tokenAbi, data: approval.tx.input });
    if (approvalData.functionName !== "approve" || lower(approvalData.args[0]) !== lower(netDebtor.address) ||
        BigInt(approvalData.args[1]) !== totalDebits) fail("clearing residual allowance must equal the exact deposit amount");
  }

  const before = [];
  const after = [];
  let sumBefore = 0n;
  let sumAfter = 0n;
  for (const entry of vaultBalances) {
    const pre = await tokenBalance(rpc, tokenAbi, token, entry.address, beforeBlock);
    const post = await tokenBalance(rpc, tokenAbi, token, entry.address, evidence.blockNumber);
    const declaredPre = clearing.beforeVaultBalances?.find((item) => Number(item.businessId) === entry.businessId);
    const declaredPost = clearing.afterVaultBalances?.find((item) => Number(item.businessId) === entry.businessId);
    if (!declaredPre || !declaredPost) fail(`clearing must publish pre/post balance for business ${entry.businessId}`);
    compare(pre, declaredPre.units, `pre-clearing vault ${entry.businessId}`);
    compare(post, declaredPost.units, `post-clearing vault ${entry.businessId}`);
    before.push({ businessId: entry.businessId, units: pre.toString() });
    after.push({ businessId: entry.businessId, units: post.toString() });
    sumBefore += pre;
    sumAfter += post;
  }
  if (before.length !== clearing.beforeVaultBalances.length || after.length !== clearing.afterVaultBalances.length) {
    fail("clearing pre/post vault snapshots do not enumerate every registered business");
  }
  if (sumBefore !== sumAfter) fail("enterprise tUSD8 cash is not conserved across clearing");

  const openingFreeCash = new Map();
  let fullSettlementLiquidity = 0n;
  for (const [businessId, amount] of debtorNeed) {
    const entry = vaultBalances.find((item) => item.businessId === businessId);
    if (!entry) fail(`clearing references unknown debtor business ${businessId}`);
    const available = await call(rpc, kernelAbi, kernel, "freeCash", [BigInt(businessId)], hex(beforeBlock));
    const free = BigInt(Array.isArray(available) ? available[0] : available);
    openingFreeCash.set(businessId, free);
    if (businessId === netDebtors[0][0] && free !== totalDebits) fail("net debtor must hold exactly the residual settlement liquidity before clearing");
    if (free >= amount) fail(`business ${businessId} could begin a direct full settlement at the stated prestate`);
    fullSettlementLiquidity += amount;
    const owner = entry.owner;
    for (const obligation of obligations.filter((item) => Number(item.debtorBusinessId) === businessId)) {
      const directData = encodeFunctionData({ abi: kernelAbi, functionName: "settleDirect", args: [obligation.id] });
      try {
        await rpc("eth_call", [{ from: owner, to: kernel, data: directData }, hex(beforeBlock)]);
        fail(`individual full settlement ${obligation.id} unexpectedly succeeds at prestate`);
      } catch (error) {
        if (error?.message?.startsWith("verification failed:")) throw error;
        if (!Number.isInteger(error?.code) || !/revert|insufficient|limitexceeded|execution/i.test(error.message)) {
          throw new Error(`could not establish expected direct-settlement revert for ${obligation.id}: ${error.message}`);
        }
      }
    }
  }
  for (const businessId of participants) {
    if (businessId === netDebtors[0][0]) continue;
    const available = await call(rpc, kernelAbi, kernel, "freeCash", [BigInt(businessId)], hex(beforeBlock));
    const free = BigInt(Array.isArray(available) ? available[0] : available);
    if (free !== 0n) fail(`non-debtor participant business ${businessId} must start with zero available tUSD8`);
  }
  if (clearing.fullSettlementLiquidityUnits !== undefined && BigInt(clearing.fullSettlementLiquidityUnits) !== fullSettlementLiquidity) {
    fail("published full settlement initial liquidity requirement is incorrect");
  }
  const requiredApprovals = new Set(participants);
  for (const businessId of requiredApprovals) {
    const approval = await call(rpc, kernelAbi, kernel, "batchApprovals", [batchHash, BigInt(businessId)], hex(beforeBlock));
    const epoch = await call(rpc, kernelAbi, kernel, "batchApprovalEpoch", [batchHash, BigInt(businessId)], hex(beforeBlock));
    const business = await readBusiness(rpc, kernelAbi, kernel, businessId, hex(beforeBlock));
    const approved = Array.isArray(approval) ? approval[0] : approval;
    const approvedEpoch = BigInt(Array.isArray(epoch) ? epoch[0] : epoch);
    if (!approved || approvedEpoch !== BigInt(business.operatorEpoch)) fail(`participant business ${businessId} lacks current, unrevoked batch approval`);
    const approvalReceipt = [...receipts.values()].find((item) => item.check.label.toLowerCase().includes("clearing approval") &&
      item.check.events.some((event) => event.signature === "BatchApproved(bytes32,uint256,uint256)" &&
        lower(event.args.batchHash) === batchHash && Number(event.args.businessId) === businessId));
    if (!approvalReceipt) fail(`no successful receipt evidence for participant ${businessId} approval`);
    if (lower(approvalReceipt.tx.from) !== lower(business.owner) || approvalReceipt.blockNumber >= evidence.blockNumber) {
      fail(`participant ${businessId} approval receipt is not an owner approval finalized before execution`);
    }
  }

  const escrowBefore = BigInt(await call(rpc, kernelAbi, kernel, "totalEscrow", [], hex(beforeBlock)));
  const escrowAfter = BigInt(await call(rpc, kernelAbi, kernel, "totalEscrow", [], hex(evidence.blockNumber)));
  const kernelBalanceBefore = await tokenBalance(rpc, tokenAbi, token, kernel, beforeBlock);
  const kernelBalanceAfter = await tokenBalance(rpc, tokenAbi, token, kernel, evidence.blockNumber);
  if (escrowBefore !== BigInt(clearing.restrictedEscrowUnits) || escrowAfter !== escrowBefore ||
    kernelBalanceBefore !== escrowBefore || kernelBalanceAfter !== kernelBalanceBefore) {
    fail("restricted customer escrow or kernel token balance changed during clearing");
  }
  if (clearing.restrictedOrderId) {
    const order = await readOrder(rpc, kernelAbi, kernel, clearing.restrictedOrderId, hex(beforeBlock));
    const outstanding = BigInt(order.price) - BigInt(order.released) - BigInt(order.refunded);
    if (outstanding !== BigInt(clearing.restrictedEscrowUnits)) fail("named restricted customer order does not equal restricted escrow units");
    const afterOrder = await readOrder(rpc, kernelAbi, kernel, clearing.restrictedOrderId, hex(evidence.blockNumber));
    if (JSON.stringify(order, (_, value) => typeof value === "bigint" ? value.toString() : value) !==
        JSON.stringify(afterOrder, (_, value) => typeof value === "bigint" ? value.toString() : value)) {
      fail("the named restricted customer order changed during clearing");
    }

  }
  for (const obligation of obligations) {
    const settled = await readPurchase(rpc, kernelAbi, kernel, obligation.id, hex(evidence.blockNumber));
    if (Number(settled.status) !== 6) fail(`clearing purchase ${obligation.id} did not transition to Cleared`);
  }
  const directTransfers = receiptTransfers(evidence.receipt, token, tokenAbi);
  const volume = directTransfers.reduce((sum, transfer) => sum + transfer.amount, 0n);
  if (gross - volume < 0n) fail("clearing transfer volume exceeds gross obligation value");
  for (const transfer of directTransfers) {
    const from = vaultBalances.find((entry) => entry.address === transfer.from);
    const to = vaultBalances.find((entry) => entry.address === transfer.to);
    if (!from || !to) fail("clearing receipt includes a tUSD8 transfer outside the registered enterprise vault set");
  }
  const tokenDelta = new Map();
  for (const transfer of directTransfers) {
    tokenDelta.set(transfer.from, (tokenDelta.get(transfer.from) ?? 0n) - transfer.amount);
    tokenDelta.set(transfer.to, (tokenDelta.get(transfer.to) ?? 0n) + transfer.amount);
  }
  for (const entry of vaultBalances) {
    const delta = BigInt(after.find((row) => row.businessId === entry.businessId).units) - BigInt(before.find((row) => row.businessId === entry.businessId).units);
    if (delta !== (tokenDelta.get(entry.address) ?? 0n)) fail(`business ${entry.businessId} before/after balance delta does not equal clearing receipt transfers`);
  }
  const approvalReceipts = [...receipts.values()].filter((item) => item.check.events.some(event =>
    event.signature === "BatchApproved(bytes32,uint256,uint256)" && lower(event.args.batchHash) === batchHash));
  const approvalGas = approvalReceipts.reduce((sum, item) => sum + BigInt(item.receipt.gasUsed), 0n);
  const executionGas = BigInt(evidence.receipt.gasUsed);
  const payments = obligations.map(item => ({
    debtor: Number(item.debtorBusinessId),
    creditor: Number(item.creditorBusinessId),
    amount: BigInt(item.amountUnits),
  }));
  return {
    batchHash,
    grossUnits: gross.toString(),
    residualUnits: totalDebits.toString(),
    transferVolumeUnits: volume.toString(),
    transferVolumeReductionUnits: (gross - volume).toString(),
    simultaneousDirectPrefundingUnits: fullSettlementLiquidity.toString(),
    minimumSequentialDirectLiquidityUnits: minimumSequentialLiquidity(payments).toString(),
    minimumAdditionalSequentialLiquidityAtObservedBalancesUnits: minimumSequentialLiquidity(payments, openingFreeCash).toString(),
    residualLiquidityUnits: totalDebits.toString(),
    simultaneousDirectPrefundingShortfallUnits: (fullSettlementLiquidity - totalDebits).toString(),
    participantApprovalCount: requiredApprovals.size,
    approvalGas: approvalGas.toString(),
    executionGas: executionGas.toString(),
    approvalAndExecutionGas: (approvalGas + executionGas).toString(),
    restrictedEscrowUnits: escrowAfter.toString(),
    before,
    after,
  };
}

async function unitTests() {
  compare(10000n, "10000", "unit amount");
  assert.equal((10000 / 10 ** 6).toFixed(2), "0.01");
  assert.throws(() => validateTxEvidence({ label: "incomplete", hash: `0x${"1".repeat(64)}`, from: ZERO_ADDRESS, to: ZERO_ADDRESS, events: [], transfers: [] }), /exact calldata/);
  validateTxEvidence({ label: "valid", hash: `0x${"1".repeat(64)}`, from: ZERO_ADDRESS, to: null, calldata: "0x6000", events: [], transfers: [] });
  assert.throws(() => verifyExpectedTransfers({ label: "missing transfer", transfers: [] }, [{ from: ZERO_ADDRESS, to: ZERO_ADDRESS, amount: 1n }]), /Transfer log count/);
  const runtimeTemplate = `0x${"11".repeat(32)}${"22".repeat(32)}`;
  const immutableArtifact = { deployedBytecode: { object: runtimeTemplate, immutableReferences: {
    token: [{ start: 0, length: 32 }], admin: [{ start: 32, length: 32 }],
  } } };
  const tokenWord = `0x${"00".repeat(12)}${"aa".repeat(20)}`;
  const adminWord = `0x${"00".repeat(12)}${"bb".repeat(20)}`;
  const exactRuntime = `0x${tokenWord.slice(2)}${adminWord.slice(2)}`;
  assert.equal(immutableRuntimeMatches(immutableArtifact, exactRuntime, [tokenWord, adminWord]), true);
  assert.equal(immutableRuntimeMatches(immutableArtifact, `0x${"ff".repeat(64)}`, [tokenWord, adminWord]), false);
  assert.throws(() => assertCompilerSettings({ compilerSettings: { solcVersion: "0.8.24" } }, {
    metadata: { compiler: { version: "0.8.24+commit.e11b9ed9" }, settings: {} },
  }), /compiler version differs/);
  const compilerSettings = {
    solcVersion: "0.8.24+commit.e11b9ed9",
    standardJsonInputSha256: "14b9a3a64bd3f09c6f63110c5815f115bd7fd908ca62ac6228e41cc892a6b94b",
    evmVersion: "shanghai", optimizerEnabled: true, optimizerRuns: 200, viaIR: true, bytecodeHash: "ipfs",
  };
  const currentSource = await fs.readFile(new URL("../contracts/CommerceKernel.sol", import.meta.url));
  await assertCompilerInputHash(compilerSettings, currentSource);
  await assert.rejects(assertCompilerInputHash({ ...compilerSettings, standardJsonInputSha256: "0".repeat(64) }, currentSource), /SHA-256/);
  const tokenAddress = "0x1111111111111111111111111111111111111111";
  const sender = "0x2222222222222222222222222222222222222222";
  const recipient = "0x3333333333333333333333333333333333333333";
  const testTokenAbi = [{ type: "event", name: "Transfer", anonymous: false, inputs: [
    { name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false },
  ] }];
  const transferLog = {
    address: tokenAddress,
    topics: [eventTopic(TRANSFER_SIGNATURE), `0x${sender.slice(2).padStart(64, "0")}`, `0x${recipient.slice(2).padStart(64, "0")}`],
    data: encodeAbiParameters([{ type: "uint256" }], [7n]),
  };
  const eventEvidence = { label: "transfer", events: [{ contract: "token", signature: TRANSFER_SIGNATURE,
    args: { from: sender, to: recipient, amount: "7" }, count: 1 }] };
  const eventAddresses = { kernel: ZERO_ADDRESS, token: tokenAddress, vaults: new Map() };
  verifyReceiptEvents(eventEvidence, { logs: [transferLog] }, eventAddresses, [], [], testTokenAbi);
  assert.throws(() => verifyReceiptEvents({ ...eventEvidence, events: [{ ...eventEvidence.events[0], args: { from: sender, to: recipient, amount: "8" } }] },
    { logs: [transferLog] }, eventAddresses, [], [], testTokenAbi), /argument values do not match/);
  verifyExpectedTransfers({ label: "exact transfer", transfers: [{ from: sender, to: recipient, amountUnits: "7" }] },
    [{ from: sender, to: recipient, amount: 7n }]);
  const obligations = [{ debtor: 1, creditor: 2, amount: 45000n }, { debtor: 2, creditor: 3, amount: 25000n }, { debtor: 3, creditor: 1, amount: 15000n }];
  const net = new Map();
  let gross = 0n;
  for (const item of obligations) {
    gross += item.amount;
    net.set(item.debtor, (net.get(item.debtor) ?? 0n) - item.amount);
    net.set(item.creditor, (net.get(item.creditor) ?? 0n) + item.amount);
  }
  assert.equal(gross, 85000n);
  assert.equal([...net.values()].filter((value) => value < 0n).reduce((sum, value) => sum - value, 0n), 30000n);
  console.log("Verifier self-tests passed: evidence shape, decoded event arguments, exact transfers, immutable runtime comparison, compiler/source-input matching, 10,000 units = 0.01 tUSD8, and 85,000/30,000 clearing arithmetic.");
}

if (process.argv.includes("--self-test")) {
  await unitTests();
} else {
  const manifest = await readJson(MANIFEST_URL);
  const supersededV3 = await readJson(V3_SUPERSEDED_MANIFEST_URL);
  const historicalVaultAddresses = new Set((supersededV3.contracts?.EnterpriseVaults ?? []).map((entry) => lower(entry.address)));
  const kernelArtifact = await readJson(KERNEL_ARTIFACT_URL);
  const vaultArtifact = await readJson(VAULT_ARTIFACT_URL);
  assertNoLinkPlaceholders(kernelArtifact, "CommerceKernel");
  assertNoLinkPlaceholders(vaultArtifact, "EnterpriseVault");
  await verifyHistoricalArchive();
  const kernelEntry = manifest.contracts?.CommerceKernel;
  if (!kernelEntry?.address) fail("manifest lacks active CommerceKernel address");
  if (lower(kernelEntry.address) !== EXPECTED_KERNEL) fail(`active manifest still points at a superseded kernel; expected ${EXPECTED_KERNEL}`);
  assertCompilerSettings(manifest, kernelArtifact);
  const source = await fs.readFile(new URL("../contracts/CommerceKernel.sol", import.meta.url));
  await assertCompilerInputHash(manifest.compilerSettings, source);
  if (process.env.MERCERY_KERNEL_ADDRESS && lower(process.env.MERCERY_KERNEL_ADDRESS) !== lower(kernelEntry.address)) {
    fail("MERCERY_KERNEL_ADDRESS differs from the active address in the deployment manifest");
  }
  const kernel = kernelEntry.address.toLowerCase();
  const token = manifest.token?.address?.toLowerCase();
  if (Number(manifest.chainId) !== EXPECTED_CHAIN_ID || token !== EXPECTED_TOKEN) fail("manifest chain or canonical tUSD8 address is incorrect");
  if (manifest.token.decimals !== 6) fail("manifest tUSD8 decimals must be 6");
  const rpcUrl = manifest.rpcUrl;
  if (rpcUrl !== "https://rpc-test.qday.info") fail("manifest RPC is not the configured Aevum RPC");
  const deployer = (kernelEntry.deployer ?? manifest.deployer)?.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(deployer ?? "")) fail("manifest must publish the deployment sender");
  const confirmations = Number(manifest.verification?.confirmations ?? 2);
  if (!Number.isSafeInteger(confirmations) || confirmations < 1) fail("invalid confirmation threshold");
  const deploymentBlock = Number(manifest.deploymentBlock);
  if (!Number.isSafeInteger(deploymentBlock) || deploymentBlock < 1) fail("active deployment block is missing or invalid");

  const rpc = makeRpc(rpcUrl);
  const chainId = Number.parseInt(await rpc("eth_chainId"), 16);
  if (chainId !== EXPECTED_CHAIN_ID || chainId !== Number(manifest.chainId)) fail(`unexpected live chain id ${chainId}`);
  const latestBlock = Number.parseInt(await rpc("eth_blockNumber"), 16);
  if (deploymentBlock > latestBlock) fail("active deployment block is ahead of the canonical chain head");
  const kernelCode = await rpc("eth_getCode", [kernel, "latest"]);
  if (!kernelCode || kernelCode === "0x") fail("active CommerceKernel has no runtime code");
  const actualKernelBytes = (kernelCode.length - 2) / 2;
  if (actualKernelBytes !== Number(kernelEntry.runtimeByteLength)) fail("active kernel runtime byte length differs from manifest");
  const kernelCodeHash = keccak256(toBytes(kernelCode)).toLowerCase();
  if (!kernelEntry.runtimeKeccak256 || kernelCodeHash !== kernelEntry.runtimeKeccak256.toLowerCase()) {
    fail("active kernel runtime keccak256 differs from published evidence or is missing");
  }
  const sourceSha256 = createHash("sha256").update(source).digest("hex");
  if (sourceSha256 !== kernelEntry.sourceSha256) fail("current CommerceKernel source SHA-256 differs from active deployment manifest");

  const kernelConstructorArgs = [token, deployer];
  if (!immutableRuntimeMatches(kernelArtifact, kernelCode, kernelConstructorArgs)) fail("live kernel runtime differs from compiled source after immutable values");
  const tokenAbi = [
    { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ name: "", type: "bool" }] },
    { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ name: "", type: "uint256" }] },
    { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint8" }] },
    { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "string" }] },
    { type: "event", name: "Transfer", anonymous: false, inputs: [
      { name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false },
    ] },
    { type: "event", name: "Approval", anonymous: false, inputs: [
      { name: "owner", type: "address", indexed: true }, { name: "spender", type: "address", indexed: true }, { name: "value", type: "uint256", indexed: false },
    ] },
  ];
  const onchainToken = await call(rpc, kernelArtifact.abi, kernel, "token");
  const onchainAdmin = await call(rpc, kernelArtifact.abi, kernel, "admin");
  if (lower(onchainToken) !== token || lower(onchainAdmin) !== deployer) fail("kernel token/admin getters differ from deployment evidence");
  if (Number(await call(rpc, tokenAbi, token, "decimals")) !== 6) fail("live tUSD8 decimals are not 6");
  if ((await call(rpc, tokenAbi, token, "symbol")) !== manifest.token.symbol) fail("live tUSD8 symbol differs from manifest");

  const constructor = await verifyConstructorDeployment(rpc, kernelEntry, kernelArtifact, deployer, latestBlock, confirmations, "CommerceKernel deployment");
  assertConstructorArgs(kernelEntry, [token], "CommerceKernel deployment");
  const vaultEntries = requireArray(manifest.contracts?.EnterpriseVaults, "contracts.EnterpriseVaults");
  if (vaultEntries.length === 0) fail("manifest has no registered EnterpriseVault evidence");
  const vaultAddresses = new Map();
  for (const entry of vaultEntries) {
    const business = await readBusiness(rpc, kernelArtifact.abi, kernel, entry.businessId);
    if (lower(business.vault) !== lower(entry.address)) fail(`business ${entry.businessId} vault getter differs from manifest`);
    if (lower(business.owner) !== lower(manifest.businesses?.find((item) => Number(item.id) === Number(entry.businessId))?.owner ?? "")) {
      fail(`business ${entry.businessId} owner differs from manifest`);
    }
    const args = [token, kernel, business.owner.toLowerCase()];
    assertConstructorArgs(entry, args, `vault ${entry.businessId}`);
    const code = await rpc("eth_getCode", [entry.address, "latest"]);
    if (!code || code === "0x" || (code.length - 2) / 2 !== Number(entry.runtimeByteLength)) fail(`vault ${entry.businessId} runtime is absent or wrong size`);
    if (!entry.runtimeKeccak256 || keccak256(toBytes(code)).toLowerCase() !== entry.runtimeKeccak256.toLowerCase()) fail(`vault ${entry.businessId} runtime hash differs from manifest or is missing`);
    if (!immutableRuntimeMatches(vaultArtifact, code, args)) fail(`vault ${entry.businessId} runtime differs from compiled source with declared constructor arguments`);
    vaultAddresses.set(Number(entry.businessId), entry.address.toLowerCase());
  }
  const addresses = { kernel, token, vaults: vaultAddresses };
  const allBusinessCount = BigInt(await call(rpc, kernelArtifact.abi, kernel, "nextBusinessId")) - 1n;
  if (BigInt(vaultEntries.length) !== allBusinessCount) fail("deployment manifest must list every currently registered business vault");
  for (const entry of vaultEntries) {
    const business = await readBusiness(rpc, kernelArtifact.abi, kernel, entry.businessId);
    await verifyVaultRegistration(rpc, entry, { owner: business.owner.toLowerCase() }, kernel, kernelArtifact.abi, latestBlock, confirmations, token, vaultArtifact);
  }

  const txChecks = requireArray(manifest.verification?.transactions, "verification.transactions");
  if (txChecks.length === 0) fail("manifest has no transaction receipt evidence");
  const txHashes = new Set();
  const receipts = new Map();
  for (const check of txChecks) {
    validateTxEvidence(check);
    const normalizedHash = check.hash.toLowerCase();
    if (txHashes.has(normalizedHash)) fail(`${check.label}: duplicate transaction hash in evidence`);
    txHashes.add(normalizedHash);
    const { tx, receipt, blockNumber } = await canonicalReceipt(rpc, check.hash, check.from, check.to, latestBlock, confirmations, check.label);
    if (tx.input.toLowerCase() !== check.calldata.toLowerCase()) fail(`${check.label}: actual calldata differs byte-for-byte from manifest`);
    if (check.functionName) {
      const target = lower(check.to ?? "");
      const targetAbi = target === token ? tokenAbi
        : [...vaultAddresses.values()].includes(target) || historicalVaultAddresses.has(target) ? vaultArtifact.abi
          : kernelArtifact.abi;
      const decoded = decodeFunctionData({ abi: targetAbi, data: tx.input });
      if (decoded.functionName !== check.functionName) fail(`${check.label}: calldata decodes to ${decoded.functionName}, expected ${check.functionName}`);
      if (check.args !== undefined) compare(decoded.args, check.args, `${check.label} decoded arguments`);
    }
    verifyReceiptEvents(check, receipt, addresses, kernelArtifact.abi, vaultArtifact.abi, tokenAbi);
    const actualTransfers = receiptTransfers(receipt, token, tokenAbi);
    verifyExpectedTransfers(check, actualTransfers);
    await verifyBlockTokenBalances(rpc, receipt, blockNumber, token, tokenAbi);
    const item = { check, tx, receipt, blockNumber, transfers: actualTransfers };
    receipts.set(normalizedHash, item);
  }
  await verifyReceiptCoverage(rpc, kernel, token, vaultEntries, deploymentBlock, latestBlock, txHashes);

  const liabilities = await reconcileEscrowAndPurchaseLiabilities(
    rpc, tokenAbi, kernelArtifact.abi, vaultArtifact, kernel, token, deploymentBlock, latestBlock, vaultEntries,
  );
  const releaseConfiguration = await verifyReleaseConfiguration(rpc, manifest, kernel, kernelArtifact.abi, vaultArtifact);
  if (manifest.verification.currentEscrowUnits === undefined || BigInt(manifest.verification.currentEscrowUnits) !== liabilities.totalEscrow) {
    fail("current escrow snapshot is missing or differs from independently enumerated order liabilities");
  }
  for (const expected of requireArray(manifest.verification.currentVaultBalances, "verification.currentVaultBalances")) {
    const observed = liabilities.balances.find((entry) => entry.businessId === Number(expected.businessId));
    if (!observed || observed.units !== String(expected.units)) fail(`business ${expected.businessId} latest balance differs from manifest snapshot`);
  }
  if (manifest.verification.currentVaultBalances.length !== liabilities.balances.length) fail("current vault snapshot must list every registered business");

  const clearing = manifest.verification.clearing ? await verifyClearing(
    rpc, manifest, manifest.verification.clearing, txChecks, receipts, kernelArtifact.abi, vaultArtifact.abi, tokenAbi,
    kernel, token, latestBlock, liabilities.balances,
  ) : null;
  const restrictedClearing = manifest.verification.restrictedClearing ? await verifyClearing(
    rpc, manifest, manifest.verification.restrictedClearing, txChecks, receipts, kernelArtifact.abi, vaultArtifact.abi, tokenAbi,
    kernel, token, latestBlock, liabilities.balances,
  ) : null;
  console.log(JSON.stringify({
    verified: true,
    scope: "active deployment, transaction receipts/calldata/events/transfers, escrow and obligation liabilities, and clearing state",
    chainId,
    latestBlock,
    kernel,
    kernelRuntimeBytes: actualKernelBytes,
    kernelRuntimeKeccak256: kernelCodeHash,
    sourceSha256,
    compilerSettings: manifest.compilerSettings,
    kernelDeployment: { transaction: kernelEntry.creationTx, block: constructor.blockNumber, sender: deployer, constructorArgs: kernelEntry.constructorArgs },
    escrow: { totalUnits: liabilities.totalEscrow.toString(), tokenBalanceUnits: liabilities.escrowTokenBalance.toString(), enumeratedOrders: liabilities.orderStates.length },
    orderStates: liabilities.orderStates,
    purchaseStates: liabilities.purchaseStates,
    releaseConfiguration,
    vaults: liabilities.balances,
    transactions: [...receipts.values()].map(({ check, tx, receipt, blockNumber, transfers }) => ({
      label: check.label,
      hash: check.hash,
      from: tx.from,
      to: tx.to,
      calldata: tx.input,
      blockNumber,
      gasUsed: BigInt(receipt.gasUsed).toString(),
      eventsVerified: check.events.map(({ signature, count = 1 }) => ({ signature, count })),
      tokenTransfers: transfers.map(({ from, to, amount }) => ({ from, to, amountUnits: amount.toString() })),
    })),
    clearing,
    ...(restrictedClearing ? { restrictedClearing } : {}),
  }, null, 2));
}
