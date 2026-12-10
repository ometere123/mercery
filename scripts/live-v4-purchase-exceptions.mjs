// From repository root:
// NODE_USE_ENV_PROXY=1 node scripts/live-v4-purchase-exceptions.mjs preflight
// MERCERY_EXECUTE_V4_EXCEPTIONS=1 NODE_USE_ENV_PROXY=1 node scripts/live-v4-purchase-exceptions.mjs execute /secure/run.json
// NODE_USE_ENV_PROXY=1 node scripts/live-v4-purchase-exceptions.mjs verify /secure/run.json
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const v = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const [mode = "preflight", path] = process.argv.slice(2);
assert(["preflight", "execute", "verify"].includes(mode));
if (mode !== "preflight") assert(path, "Supply a private run journal path");
if (mode === "execute") assert.equal(process.env.MERCERY_EXECUTE_V4_EXCEPTIONS, "1", "Explicit execution switch required");

const json = async (p) => JSON.parse(await fs.readFile(p, "utf8"));
const stringify = (x) => JSON.stringify(x, (_, val) => typeof val === "bigint" ? val.toString() : val, 2);
const digest = (text) => createHash("sha256").update(text).digest("hex");
const hashText = (text) => v.keccak256(v.toHex(text));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const manifest = await json("deployments/aevum-44005.json");
const abi = await json("deployments/abis/CommerceKernel-v4.json");
const kernel = manifest.contracts.CommerceKernel.address;
const token = manifest.token.address;
const rpc = manifest.rpcUrl;
const chain = v.defineChain({ id: 44005, name: "QDay Aevum", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const client = v.createPublicClient({ chain, transport: v.http(rpc, { timeout: 30000 }) });
const tokenAbi = v.parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "event Transfer(address indexed from,address indexed to,uint256 value)"]);
const vaultAbi = v.parseAbi(["function kernelReserved() view returns (uint256)"]);
const read = (name, args = [], blockNumber) => client.readContract({ address: kernel, abi, functionName: name, args, blockNumber });
const balance = (address, blockNumber) => client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [address], blockNumber });
const service = "operating-report";
const serviceHash = hashText(service);
const buyerId = 3n;
const supplierId = 1n;
const amount = 5000n;
const compromise = 2500n;
const requiredFreeCash = amount * 3n + compromise;
const [buyer, supplier] = await Promise.all([read("businesses", [buyerId]), read("businesses", [supplierId])]);
const [buyerOwner, buyerVault] = buyer;
const [supplierOwner, supplierVault] = supplier;
const supplierOperator = supplier[6];
const apiRoot = new URL(process.env.MERCERY_API_URL ?? "https://mercery-api.delealufejoel.workers.dev");
assert.equal(await client.getChainId(), 44005);
assert.equal(v.keccak256(await client.getCode({ address: kernel })), manifest.contracts.CommerceKernel.runtimeKeccak256);
assert.equal(await read("token"), v.getAddress(token));
assert.equal(await client.readContract({ address: token, abi: tokenAbi, functionName: "decimals" }), 6);
const cases = [
  { name: "immediate", immediate: true, payment: amount, final: 5, artifact: true },
  { name: "direct", immediate: false, payment: amount, final: 5, artifact: true },
  { name: "mutual", immediate: false, payment: compromise, final: 8, artifact: true },
  { name: "cancel", immediate: true, payment: 0n, final: 7 },
  { name: "expire", immediate: true, payment: 0n, final: 7 },
];

async function snapshot(blockNumber) {
  const [exposure, reserved, vaultReserved, buyerCash, supplierCash, escrow, escrowCash] = await Promise.all([
    read("businessExposure", [buyerId], blockNumber), read("reservedImmediate", [buyerId], blockNumber),
    client.readContract({ address: buyerVault, abi: vaultAbi, functionName: "kernelReserved", blockNumber }),
    balance(buyerVault, blockNumber), balance(supplierVault, blockNumber), read("totalEscrow", [], blockNumber), balance(kernel, blockNumber),
  ]);
  assert.equal(reserved, vaultReserved);
  return { pending: exposure[0], open: exposure[1], reserved, buyerCash, supplierCash, escrow, escrowCash };
}

const at = await client.getBlock();
const feePrice = await client.getGasPrice();
const funds = await Promise.all([buyerOwner, supplierOwner, supplierOperator].map(address => client.getBalance({ address })));
const gasEnvelopes = [3_000_000n, 1_000_000n, 1_000_000n];
const gasReady = funds.every((value, index) => value >= feePrice * gasEnvelopes[index] * 2n);
const current = await snapshot(at.number);
const freeCash = await read("freeCash", [buyerId], at.number);
const approved = await read("approvedSuppliers", [buyerId, supplierId, serviceHash], at.number);
const ready = approved && buyer[11] && supplier[11] && supplier[7] > at.timestamp + 900n && gasReady
  && freeCash >= requiredFreeCash && buyer[3] - current.pending - current.open >= amount;
const migration = await json("evidence/v3-v4-treasury-migration.json");
const deposits = [];
for (const business of migration.businessTreasuries) {
  const hash = business.transactions.find(tx => tx.action === "deposit").hash;
  const receipt = await checked(hash);
  const expected = BigInt(business.amountUnits);
  const logs = v.parseEventLogs({ abi: tokenAbi, eventName: "Transfer", logs: receipt.logs.filter(log => same(log.address, token)) });
  assert(logs.some(({ args }) => same(args.from, business.owner) && same(args.to, business.newVault) && args.value === expected));
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  const date = new Date(Number(block.timestamp) * 1000).toISOString().slice(0, 10);
  deposits.push(`${date},treasury,${v.formatUnits(expected, 6)},V4 vault deposit ${hash}`);
}

if (mode === "preflight") {
  console.log(stringify({ block: at.number, kernel, token, ready, approved, buyerId, supplierId, service, buyerVault, supplierVault,
    current, freeCash, requiredFreeCash, verifiedSourceDeposits: deposits.length, requiredUnusedCredit: amount, estimatedMinutes: "4–12 (includes 90-second expiry; depends on RPC and Worker)",
    gasPriceWei: feePrice, signers: [buyerOwner, supplierOwner, supplierOperator].map((address, i) => ({
      address, tQdayWei: funds[i], suggestedGasBudgetWei: feePrice * gasEnvelopes[i] * 2n,
    })),
  }));
  process.exit(ready ? 0 : 2);
}

let state;
try { state = await json(path); } catch (error) {
  if (error.code !== "ENOENT" || mode !== "execute") throw error;
  assert(ready, "Read-only preflight conditions failed");
  state = { run: randomUUID(), chainId: chain.id, kernel, token, steps: {}, purchases: {} };
  await fs.writeFile(path, stringify(state), { flag: "wx", mode: 0o600 });
}
assert(state.chainId === chain.id && same(state.kernel, kernel) && same(state.token, token));
const save = async () => {
  const tmp = `${path}.${process.pid}.tmp`;
  await fs.writeFile(tmp, stringify(state) + "\n", { mode: 0o600 });
  await fs.rename(tmp, path);
};

async function checked(hash) {
  const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 2, timeout: 90000 });
  assert.equal(receipt.status, "success");
  assert.equal(receipt.transactionHash, hash);
  assert.equal((await client.getBlock({ blockNumber: receipt.blockNumber })).hash, receipt.blockHash);
  return receipt;
}

let walletRecords;
function signer(address) {
  const row = walletRecords.find((item) => same(item.address, address));
  assert(row?.private_key, `Missing existing signer for ${address}`);
  const account = privateKeyToAccount(row.private_key);
  assert(same(account.address, address));
  return account;
}

async function transaction(label, from, name, args) {
  let saved = state.steps[label];
  const data = v.encodeFunctionData({ abi, functionName: name, args });
  if (!saved) {
    assert.equal(mode, "execute", `Missing ${label}`);
    const account = signer(from);
    await client.simulateContract({ account, address: kernel, abi, functionName: name, args });
    const wallet = v.createWalletClient({ account, chain, transport: v.http(rpc) });
    const request = await wallet.prepareTransactionRequest({ account, to: kernel, data, chain });
    const raw = await account.signTransaction(request);
    saved = state.steps[label] = { raw, hash: v.keccak256(raw) };
    await save();
  }
  if (saved.raw && mode === "execute") {
    try { await client.getTransaction({ hash: saved.hash }); } catch (error) {
      if (error.name !== "TransactionNotFoundError") throw error;
      assert.equal(await client.sendRawTransaction({ serializedTransaction: saved.raw }), saved.hash);
    }
  }
  const receipt = await checked(saved.hash);
  const tx = await client.getTransaction({ hash: saved.hash });
  assert(same(tx.from, from) && same(tx.to, kernel));
  assert.equal(tx.input, data);
  if (mode === "execute") {
    delete saved.raw;
    Object.assign(saved, { from, to: kernel, calldata: data, block: Number(receipt.blockNumber),
      blockHash: receipt.blockHash, gasUsed: String(receipt.gasUsed), effectiveGasPrice: String(receipt.effectiveGasPrice) });
    await save();
  }
  return receipt;
}

function event(receipt, name, params) {
  const events = v.parseEventLogs({ abi, eventName: name, logs: receipt.logs.filter(log => same(log.address, kernel)) });
  assert(events.some(row => Object.entries(params).every(([key, value]) => same(row.args[key], value))), `Missing ${name}`);
}
async function effect(receipt, purchaseId, status, changes = {}) {
  const block = receipt.blockNumber;
  const [before, after, purchase] = await Promise.all([snapshot(block - 1n), snapshot(block), read("purchases", [purchaseId], block)]);
  assert.equal(Number(purchase[16]), status);
  for (const key of Object.keys(before)) assert.equal(after[key] - before[key], changes[key] ?? 0n, `Unexpected ${key} delta in ${receipt.transactionHash}`);
  const transfers = v.parseEventLogs({ abi: tokenAbi, eventName: "Transfer", logs: receipt.logs.filter(log => same(log.address, token)) });
  if (changes.supplierCash) {
    assert.equal(transfers.length, 1);
    const { from, to, value } = transfers[0].args;
    assert(same(from, buyerVault) && same(to, supplierVault) && value === changes.supplierCash);
  } else assert.equal(transfers.length, 0);
  return { before, after, status };
}

let bearer;
async function api(route, method = "GET", body, key) {
  const url = new URL(route, apiRoot);
  assert.equal(url.origin, apiRoot.origin, "Refusing to send credentials to a different origin");
  const response = await fetch(url, { method, redirect: "error", signal: AbortSignal.timeout(45000),
    headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), ...(body && { "content-type": "application/json" }), ...(key && { "idempotency-key": key }) },
    body: body && JSON.stringify(body),
  });
  assert(response.ok, `${method} ${url.pathname}: HTTP ${response.status}`);
  return response.json();
}

async function deliver(row) {
  if (row.delivery) return;
  assert.equal(mode, "execute", "Missing Worker delivery");
  if (!bearer) {
    const challenge = await api("/v1/auth/challenge", "POST", { address: buyerOwner });
    const signature = await signer(buyerOwner).signMessage({ message: challenge.message });
    bearer = (await api("/v1/auth/verify", "POST", { address: buyerOwner, challengeId: challenge.challengeId, signature })).sessionToken;
    assert(bearer);
  }
  let job = await api("/v1/jobs/purchase", "POST", { purchaseId: row.id, input: row.input, inputType: "csv" }, `v4-exception-${row.id}`);
  for (let count = 0; count < 60 && job.state !== "completed"; count++) {
    await sleep(2000);
    job = await api(`/v1/purchases/${row.id}/workflow`);
  }
  assert(job.state === "completed" && job.delivery?.canonical && job.artifacts?.length > 0);
  const artifacts = [];
  for (const item of job.artifacts) {
    const artifact = await api(item.artifactUrl);
    assert.equal(artifact.artifactId, item.id);
    assert.equal(digest(artifact.content), item.digest);
    assert.equal(artifact.digest, item.digest);
    artifacts.push(artifact);
  }
  row.delivery = { hash: job.delivery.transactionHash, jobId: job.jobId, outputDigest: job.outputDigest, operator: supplierOperator, artifacts };
  await save();
}

const lock = mode === "execute" ? await fs.open(`${path}.lock`, "wx", 0o600) : null;
try {
  if (mode === "execute") {
    state = await json(path);
    assert(state.chainId === chain.id && same(state.kernel, kernel) && same(state.token, token));
    walletRecords = (await json(process.env.MERCERY_WALLETS_FILE ?? "/tmp/mercery-wallets.json")).data;
    signer(buyerOwner);
    signer(supplierOwner);
  }
  for (const plan of cases) {
    let row = state.purchases[plan.name];
    const sourceRows = plan.artifact ? [deposits[cases.indexOf(plan)]] : deposits;
    assert(sourceRows.every(Boolean), "Missing source treasury deposit");
    const expectedInput = ["date,category,amount,description", ...sourceRows].join("\n") + "\n";
    if (!row) {
      assert.equal(mode, "execute");
      const now = (await client.getBlock()).timestamp;
      row = state.purchases[plan.name] = { id: hashText(`${state.run}:${plan.name}`), input: expectedInput,
        acceptBy: String(now + (plan.name === "expire" ? 90n : 1800n)), deliveryDeadline: String(now + 3600n), due: String(now + 86400n) };
      await save();
    }
    assert.equal(row.id, hashText(`${state.run}:${plan.name}`));
    assert.equal(row.input, expectedInput);
    const id = row.id;
    const evidence = {};
    const tx = (suffix, from, name, ...args) => transaction(`${plan.name}:${suffix}`, from, name, [id, ...args]);
    const committed = await tx("commit", buyerOwner, "commitPurchaseV2", buyerId, supplierId, amount,
      BigInt(row.acceptBy), BigInt(row.deliveryDeadline), 1800n, BigInt(row.due), serviceHash, hashText(row.input), plan.immediate);
    event(committed, "PurchaseCommitted", { purchaseId: id, debtor: buyerId, creditor: supplierId, amount });
    evidence.commit = await effect(committed, id, 1, { pending: amount, reserved: plan.immediate ? amount : 0n });

    if (plan.artifact) {
      const supplierAcceptance = await tx("supplier-accept", supplierOwner, "acceptPurchase");
      evidence.supplierAcceptance = await effect(supplierAcceptance, id, 2);
      await deliver(row);
      const delivery = await checked(row.delivery.hash);
      const deliveryTx = await client.getTransaction({ hash: row.delivery.hash });
      const deliveryHash = `0x${row.delivery.outputDigest}`;
      assert(same(deliveryTx.from, row.delivery.operator) && same(deliveryTx.to, kernel));
      assert(same((await read("businesses", [supplierId], delivery.blockNumber))[6], row.delivery.operator));
      assert.equal(deliveryTx.input, v.encodeFunctionData({ abi, functionName: "deliverPurchase", args: [id, deliveryHash] }));
      event(delivery, "PurchaseDelivered", { purchaseId: id, deliveryHash });
      assert(row.delivery.artifacts.length > 0);
      for (const artifact of row.delivery.artifacts) {
        assert.equal(digest(artifact.content), artifact.digest);
        assert.equal(Buffer.byteLength(artifact.content), artifact.sizeBytes);
      }
      const summaryArtifact = row.delivery.artifacts.find(artifact => artifact.artifactId === `${row.delivery.jobId}:result`);
      assert(summaryArtifact, "Missing Worker result envelope");
      const summary = JSON.parse(summaryArtifact.content);
      assert.equal(summary.purchaseId, id.toLowerCase());
      assert.equal(summary.serviceId, service);
      assert.equal(summary.inputDigest, digest(row.input));
      assert.equal(summary.outputDigest, row.delivery.outputDigest);
      const { inputDigest, outputDigest, artifacts, service: metadata, version, ...result } = summary.result;
      assert.equal(inputDigest, summary.inputDigest);
      assert.equal(outputDigest, summary.outputDigest);
      assert.equal(metadata.id, "analytics");
      assert.equal(metadata.version, summary.serviceVersion);
      assert.equal(version, metadata.version);
      for (const [index, artifact] of artifacts.entries()) {
        const stored = row.delivery.artifacts.find(item => item.artifactId === `${row.delivery.jobId}:${index}`);
        assert(stored && stored.content === artifact.content && stored.digest === artifact.sha256);
      }
      assert.equal(digest(JSON.stringify({ service: metadata.id, version: metadata.version, result,
        artifacts: artifacts.map(({ name, mediaType, sha256 }) => ({ name, mediaType, sha256 })),
      })), row.delivery.outputDigest);
      evidence.delivery = await effect(delivery, id, 3);
      const accepted = await tx("buyer-accept", buyerOwner, "acceptDeliveredPurchase");
      if (!plan.immediate) event(accepted, "ObligationAccepted", { obligationId: id, amount });
      else event(accepted, "DirectSettlement", { obligationId: id, amount });
      evidence.buyerAcceptance = await effect(accepted, id, plan.immediate ? 5 : 4, {
        pending: -amount, open: plan.immediate ? 0n : amount, reserved: plan.immediate ? -amount : 0n,
        buyerCash: plan.immediate ? -amount : 0n, supplierCash: plan.immediate ? amount : 0n,
      });
    }

    let final;
    if (plan.name === "direct") {
      final = await tx("settle", buyerOwner, "settleDirect");
      event(final, "DirectSettlement", { obligationId: id, amount });
    } else if (plan.name === "mutual") {
      const proposed = await tx("propose", buyerOwner, "proposeMutualResolution", compromise);
      evidence.proposal = await effect(proposed, id, 4);
      const approval = await read("purchases", [id], proposed.blockNumber);
      assert.equal(approval[12], compromise);
      assert.equal(approval[14], true);
      assert.equal(approval[15], false);
      final = await tx("resolve", supplierOwner, "approveMutualResolution", compromise);
      event(final, "PurchaseResolved", { purchaseId: id, payment: compromise, discharged: amount });
    } else if (!plan.artifact) {
      if (plan.name === "expire" && mode === "execute" && !state.steps["expire:close"]) {
        for (let attempts = 0; (await client.getBlock()).timestamp < BigInt(row.acceptBy); attempts++) {
          assert(attempts < 50, "Chain timestamp did not reach expiry; resume using the same journal");
          await sleep(3000);
        }
      }
      final = await tx("close", buyerOwner, plan.name === "expire" ? "expirePendingPurchase" : "cancelPendingPurchase");
      const block = await client.getBlock({ blockNumber: final.blockNumber });
      if (plan.name === "expire") assert(block.timestamp >= BigInt(row.acceptBy));
      else assert(block.timestamp < BigInt(row.acceptBy));
      event(final, "PurchaseCancelled", { purchaseId: id, releasedExposure: amount, releasedReserve: amount });
    }
    if (final) evidence.final = await effect(final, id, plan.final, plan.artifact
      ? { open: -amount, buyerCash: -plan.payment, supplierCash: plan.payment }
      : { pending: -amount, reserved: -amount });
    if (mode === "execute") {
      row.effects = evidence;
      await save();
    } else assert.equal(stringify(evidence), stringify(row.effects));
    console.log(stringify({ scenario: plan.name, purchaseId: id, status: plan.final, effects: evidence }));
  }
} finally {
  if (lock) {
    await lock.close();
    await fs.unlink(`${path}.lock`);
  }
}
