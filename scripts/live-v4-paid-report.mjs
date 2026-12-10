// node scripts/live-v4-paid-report.mjs plan|quote|fund|interrupt|deliver|milestone|redeliver|clearing|accept|verify STATE [CLEARING_TX]
// Only plan and verify are read-only. Every other phase requires MERCERY_EXECUTE_V4_REPORT=1.
// Use a private state path outside the repo. It contains replayable signed transactions.
// Recommended order: quote, fund, supplemental clearing, clearing TX, interrupt, deliver, milestone, redeliver, accept, verify.
// Supply the printed orderId to MERCERY_RESTRICTED_ORDER_ID in the supplemental clearing runner.
// On interruption rerun the same phase and state path. Remove a stale .lock directory only
// after confirming its recorded PID is no longer running. Never discard the state to retry a payment.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { createPublicClient, defineChain, encodeFunctionData, hashTypedData, http, keccak256,
  parseAbi, parseEventLogs, recoverTypedDataAddress, stringToHex } = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const fromRepo = name => JSON.parse(fs.readFileSync(new URL(`../${name}`, import.meta.url)));
const manifest = fromRepo("deployments/aevum-44005.json");
const abi = fromRepo("deployments/abis/CommerceKernel-v4.json");
const kernel = manifest.contracts.CommerceKernel.address;
const token = manifest.token.address;
const customerAddress = "0x9ee56B65c32BFefC6276E4a4a54dE9D2b08A6Db0";
const worker = (process.env.MERCERY_API_URL ?? "https://mercery-api.delealufejoel.workers.dev").replace(/\/$/, "");
const rpc = process.env.MERCERY_RPC_URL ?? "https://rpc-test.qday.info";
const chain = defineChain({ id: 44005, name: "Aevum", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const client = createPublicClient({ chain, transport: http(rpc, { timeout: 25_000 }) });
const erc20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function approve(address,uint256) returns (bool)",
  "function decimals() view returns (uint8)", "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)", "event Transfer(address indexed from,address indexed to,uint256 value)",
  "event Approval(address indexed owner,address indexed spender,uint256 value)"]);
const serviceId = "operating-report";
const modes = ["plan", "quote", "fund", "interrupt", "deliver", "milestone", "redeliver", "clearing", "accept", "verify"];
const [mode, path, extra] = process.argv.slice(2);
assert(modes.includes(mode) && path, `Usage: ${modes.join("|")} STATE [CLEARING_TX]`);
const readOnly = ["plan", "verify"].includes(mode);
assert(readOnly || process.env.MERCERY_EXECUTE_V4_REPORT === "1", "Explicit execution signal required (MERCERY_EXECUTE_V4_REPORT=1)");
const equalAddress = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const digest = value => createHash("sha256").update(value).digest("hex");
const read = (functionName, args = [], blockNumber) => client.readContract({ address: kernel, abi, functionName, args, blockNumber });
const tokenRead = (functionName, args = [], blockNumber) => client.readContract({ address: token, abi: erc20, functionName, args, blockNumber });
const balance = (address, blockNumber) => tokenRead("balanceOf", [address], blockNumber);
const stringify = value => JSON.stringify(value, (_, field) => typeof field === "bigint" ? field.toString() : field, 2);
const account = key => privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
const depositorKey = process.env.MERCERY_DEPOSITOR_PRIVATE_KEY ?? process.env.DEPLOYER_PRIVATE_KEY;
const depositor = depositorKey ? account(depositorKey) : undefined;
let state;
const writeEvidence = (destination, data) => {
  const tmp = `${destination}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, stringify(data) + "\n", { mode: 0o600, flag: "wx", flush: true });
  fs.renameSync(tmp, destination);
};
const save = () => writeEvidence(path, state);
const interruptionPath = `${path}.interruption.json`;
const requireState = () => assert(state, "Create the fixture with the quote phase first.");
const checkNetwork = async () => {
  const [chainId, decimals, configured, code] = await Promise.all([
    client.getChainId(), tokenRead("decimals"), read("token"), client.getCode({ address: kernel }),
  ]);
  assert.equal(chainId, 44005);
  assert.equal(decimals, 6);
  assert(equalAddress(configured, token));
  assert.equal(keccak256(code), manifest.contracts.CommerceKernel.runtimeKeccak256);
};
const api = async (endpoint, { body, key, session, observe } = {}) => {
  const response = await fetch(worker + endpoint, { method: body === undefined ? "GET" : "POST",
    redirect: "error", signal: AbortSignal.timeout(35_000), headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(key ? { "idempotency-key": key } : {}),
      ...(session ? { authorization: `Bearer ${session}` } : {}),
    }, body });
  const data = await response.json();
  observe?.(response.status, data);
  assert(response.ok, `${endpoint} HTTP ${response.status}: ${data.error ?? "request failed"}`);
  return data;
};
const login = async customer => {
  const address = customer.address;
  const { challengeId, message } = await api("/v1/auth/challenge", { body: JSON.stringify({ address }) });
  assert.equal(message, `MERCERY login\nAddress: ${address.toLowerCase()}\nChain: 44005\nChallenge: ${challengeId}`);
  const signature = await customer.signMessage({ message });
  const session = await api("/v1/auth/verify", { body: JSON.stringify({ challengeId, address, signature }) });
  assert(equalAddress(session.walletAddress, address));
  return session.sessionToken;
};
const canonicalReceipt = async hash => {
  const receipt = await client.getTransactionReceipt({ hash });
  assert.equal(receipt.status, "success", `Reverted transaction ${hash}`);
  assert.equal((await client.getBlock({ blockNumber: receipt.blockNumber })).hash, receipt.blockHash);
  return receipt;
};
const evidence = receipt => ({ hash: receipt.transactionHash, blockNumber: receipt.blockNumber.toString(), blockHash: receipt.blockHash,
  gasUsed: receipt.gasUsed.toString(), feeWei: (receipt.gasUsed * receipt.effectiveGasPrice).toString() });
const events = (receipt, contract, contractAbi, eventName) => parseEventLogs({ abi: contractAbi, eventName,
  logs: receipt.logs.filter(log => equalAddress(log.address, contract)) });
const orderEvent = (receipt, eventName) => {
  const rows = events(receipt, kernel, abi, eventName).filter(log => log.args.orderId === state.orderId);
  assert.equal(rows.length, 1, `Expected exactly one ${eventName} for this order`);
  return rows[0].args;
};
const transfer = (receipt, from, to, amount) => {
  const matches = events(receipt, token, erc20, "Transfer").filter(({ args }) =>
    equalAddress(args.from, from) && equalAddress(args.to, to) && args.value === amount);
  assert.equal(matches.length, 1, "Missing exact canonical token transfer");
};
const orderAt = block => read("orders", [state.orderId], block);
const snapshot = async (from, to, block) => {
  const [sender, recipient, escrow, kernelBalance, order] = await Promise.all([
    balance(from, block), balance(to, block), read("totalEscrow", [], block), balance(kernel, block), orderAt(block),
  ]);
  return { sender, recipient, escrow, kernelBalance, status: order[13], released: order[6], refunded: order[7],
    restrictedForOrder: order[3] - order[6] - order[7], deliveryHash: order[11], milestoneRecipient: order[5] };
};
const verifyMovement = async (hash, eventName, from, to, amount, delta, status) => {
  const receipt = await canonicalReceipt(hash);
  assert(equalAddress(receipt.to, kernel) && equalAddress(receipt.from, customerAddress));
  assert.equal(orderEvent(receipt, eventName).amount, amount);
  transfer(receipt, from, to, amount);
  const [before, after] = await Promise.all([snapshot(from, to, receipt.blockNumber - 1n), snapshot(from, to, receipt.blockNumber)]);
  assert.equal(before.sender - after.sender, amount);
  assert.equal(after.recipient - before.recipient, amount);
  assert.equal(after.escrow - before.escrow, delta);
  assert.equal(after.kernelBalance - before.kernelBalance, delta);
  assert.equal(after.status, status);
  assert.equal(after.refunded, 0n);
  return { ...evidence(receipt), amountUnits: amount.toString(), recipient: to, before, after };
};

// Persist the exact signed bytes before broadcast. A retry can only rebroadcast the same hash.
async function send(label, signer, address, contractAbi, functionName, args) {
  const data = encodeFunctionData({ abi: contractAbi, functionName, args });
  let intent = state.intents[label];
  if (intent) {
    assert(equalAddress(intent.from, signer.address) && equalAddress(intent.to, address) && intent.data === data);
    const observed = await client.getTransactionReceipt({ hash: intent.hash }).catch(error => {
      if (error.name === "TransactionReceiptNotFoundError") return null;
      throw error;
    });
    if (observed) return canonicalReceipt(intent.hash);
  } else {
    await client.simulateContract({ account: signer.address, address, abi: contractAbi, functionName, args });
    const request = await client.prepareTransactionRequest({ account: signer, chain, to: address, data });
    const raw = await signer.signTransaction(request);
    intent = state.intents[label] = { raw, hash: keccak256(raw), from: signer.address, to: address, data };
    save();
  }
  try {
    assert.equal(await client.sendRawTransaction({ serializedTransaction: intent.raw }), intent.hash);
  } catch (error) {
    const existing = await client.getTransaction({ hash: intent.hash }).catch(() => null);
    if (!existing) throw new Error(`${label} broadcast unresolved for ${intent.hash}. Retry with the same state file.`);
  }
  await client.waitForTransactionReceipt({ hash: intent.hash, confirmations: 2, timeout: 60_000 });
  return canonicalReceipt(intent.hash);
}

async function migrationInput() {
  const { businessTreasuries } = fromRepo("evidence/v3-v4-treasury-migration.json");
  assert.equal(businessTreasuries.length, 3);
  const deposits = await Promise.all(businessTreasuries.map(async business => {
    const hash = business.transactions.find(item => item.action === "deposit").hash;
    const amount = BigInt(business.amountUnits);
    const receipt = await canonicalReceipt(hash);
    assert(equalAddress(receipt.to, business.newVault) && equalAddress(receipt.from, business.owner));
    transfer(receipt, business.owner, business.newVault, amount);
    const [before, after] = await Promise.all([balance(business.newVault, receipt.blockNumber - 1n), balance(business.newVault, receipt.blockNumber)]);
    assert(after - before === amount && before % 10_000n === 0n && after % 10_000n === 0n);
    return { businessId: business.businessId, ...evidence(receipt), amountUnits: amount.toString(),
      csv: `2026-12-10,treasury,${(Number(amount) / 1_000_000).toFixed(2)},V4 treasury deposit ${hash}` };
  }));
  const input = ["date,category,amount,description", ...deposits.map(item => item.csv)].join("\n") + "\n";
  return { input, deposits };
}

async function verifiedTerms() {
  const quote = state.quote;
  assert(quote?.state === "signed", "Run quote first.");
  const terms = { ...quote.terms };
  for (const key of ["providerBusinessId", "price", "milestoneAmount", "deliveryDeadline", "acceptanceWindow"]) terms[key] = BigInt(terms[key]);
  const domain = { name: "MERCERY CommerceKernel", version: "2", chainId: 44005, verifyingContract: kernel };
  const fields = abi.find(item => item.name === "fundOrderWithQuote").inputs[0].components;
  const typed = { domain, types: { QuoteTerms: fields.map(({ name, type }) => ({ name, type })) }, primaryType: "QuoteTerms", message: terms };
  assert.equal(quote.inputDigest, digest(state.input));
  assert.equal(terms.inputHash, keccak256(stringToHex(state.input)));
  assert.equal(terms.serviceId, keccak256(stringToHex(serviceId)));
  assert(equalAddress(terms.payer, customerAddress) && equalAddress(terms.tokenAddress, token));
  assert(terms.milestoneAmount > 0n && terms.price > terms.milestoneAmount && terms.acceptanceWindow > 0n);
  assert(!/^0x0{40}$/i.test(terms.milestoneRecipient));
  assert.equal(hashTypedData(typed), quote.quoteId);
  assert.equal(await read("quoteDigest", [terms]), quote.quoteId);
  assert(equalAddress(await recoverTypedDataAddress({ ...typed, signature: quote.signature }), quote.signer));
  return terms;
}

async function clearingEvidence(hash, price) {
  assert(/^0x[0-9a-f]{64}$/i.test(hash ?? ""), "Supply the supplemental clearing transaction hash.");
  const receipt = await canonicalReceipt(hash);
  assert(equalAddress(receipt.to, kernel));
  const batches = events(receipt, kernel, abi, "BatchExecuted");
  assert.equal(batches.length, 1);
  assert.equal(batches[0].args.gross, 85_000n, "Unexpected supplemental batch gross");
  assert.equal(batches[0].args.residual, 30_000n, "Unexpected supplemental batch residual");
  const beforeBlock = receipt.blockNumber - 1n;
  const [before, after] = await Promise.all([
    snapshot(customerAddress, kernel, beforeBlock), snapshot(customerAddress, kernel, receipt.blockNumber),
  ]);
  assert([1, 2].includes(before.status), "The fixture was not funded and wholly restricted before clearing");
  assert.equal(before.restrictedForOrder, price);
  assert(before.escrow >= price && before.kernelBalance >= before.escrow);
  assert.deepEqual(after, before);
  assert.deepEqual(await orderAt(beforeBlock), await orderAt(receipt.blockNumber));
  return { ...evidence(receipt), ...batches[0].args, orderId: state.orderId, before, after };
}

async function verifyDelivery(job) {
  const receipt = await canonicalReceipt(job.delivery.transactionHash);
  assert(equalAddress(receipt.to, kernel));
  assert.equal(orderEvent(receipt, "DeliverySubmitted").deliveryHash, `0x${job.outputDigest}`);
  assert.equal((await orderAt(receipt.blockNumber))[11], `0x${job.outputDigest}`);
  return evidence(receipt);
}

async function verifyRedelivery(hash, terms) {
  const receipt = await canonicalReceipt(hash);
  const block = receipt.blockNumber;
  assert(block > BigInt(state.records.milestone.blockNumber), "Re-delivery must follow the milestone block.");
  const [before, after, business, escrowBefore, escrowAfter, tokenBefore, tokenAfter] = await Promise.all([
    orderAt(block - 1n), orderAt(block), read("businesses", [terms.providerBusinessId], block),
    read("totalEscrow", [], block - 1n), read("totalEscrow", [], block),
    balance(kernel, block - 1n), balance(kernel, block),
  ]);
  const deliveryHash = `0x${state.job.outputDigest}`;
  assert(equalAddress(receipt.to, kernel) && equalAddress(receipt.from, business[0]));
  assert.equal(orderEvent(receipt, "DeliverySubmitted").deliveryHash, deliveryHash);
  assert.equal(before[13], 3);
  assert.equal(after[13], 2);
  for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 14]) assert.equal(after[index], before[index]);
  assert.equal(after[11], deliveryHash);
  assert.equal(after[6], terms.milestoneAmount);
  assert.equal(after[7], 0n);
  assert.equal(after[14], true);
  const timestamp = (await client.getBlock({ blockNumber: block })).timestamp;
  assert(timestamp < after[8]);
  assert.equal(after[12], timestamp);
  assert.equal(after[9], timestamp + terms.acceptanceWindow);
  assert.equal(escrowBefore, escrowAfter);
  assert.equal(tokenBefore, tokenAfter);
  assert.equal(events(receipt, token, erc20, "Transfer").length, 0);
  return { ...evidence(receipt), providerOwner: receipt.from, deliveryHash, acceptanceEnd: after[9],
    remainingEscrowUnits: after[3] - after[6], escrowBefore, escrowAfter };
}

function loadCustomer() {
  const walletFile = process.env.MERCERY_WALLET_FILE ?? "/tmp/mercery-wallets.json";
  const key = process.env.MERCERY_CUSTOMER_PRIVATE_KEY ?? JSON.parse(fs.readFileSync(walletFile, "utf8")).data
    .find(item => equalAddress(item.address, customerAddress))?.private_key;
  assert(key, "Existing customer wallet credential is unavailable.");
  const customer = account(key);
  assert(equalAddress(customer.address, customerAddress));
  return customer;
}

async function run() {
  await checkNetwork();
  const input = await migrationInput();
  if (state) {
    assert(state.chainId === 44005 && equalAddress(state.kernel, kernel) && state.worker === worker && state.input === input.input);
  }
  if (mode === "plan") {
    const catalog = await api("/v1/services");
    const service = catalog.services.find(item => item.id === serviceId);
    assert(service, "Report service is absent from the Worker catalog");
    const price = state?.quote ? (await verifiedTerms()).price : BigInt(service.priceUnits);
    const cash = await balance(customerAddress);
    console.log(stringify({ mode, chainId: 44005, kernel, customerAddress, inputDigest: digest(input.input), inputHash: keccak256(stringToHex(input.input)), ...input,
      stateOrderId: state?.orderId, priceUnits: price, priceSource: state?.quote ? "signed quote" : "indicative catalog",
      customerUnits: cash, customerGasWei: await client.getBalance({ address: customerAddress }),
      depositor: depositor?.address, depositorUnits: depositor && await balance(depositor.address),
      estimatedShortfallUnits: cash < price ? price - cash : 0n }));
    return;
  }
  if (mode === "quote" && !state) {
    state = { chainId: 44005, kernel, worker, ...input, orderId: keccak256(stringToHex(randomUUID())),
      quoteKey: `report-quote-${randomUUID()}`, intents: {}, records: {} };
    state.quoteBody = JSON.stringify({ serviceId, input: state.input, inputType: "csv", payer: customerAddress });
    save();
  }
  requireState();
  const customer = ["quote", "fund", "interrupt", "deliver", "milestone", "redeliver", "accept"].includes(mode) ? loadCustomer() : undefined;
  if (mode === "quote" && !state.quote) {
    const session = await login(customer);
    const quote = await api("/v1/quotes", { body: state.quoteBody, key: state.quoteKey, session });
    assert.equal(quote.state, "signed", "Quote is still processing. Retry the same phase.");
    state.quote = quote;
    await verifiedTerms();
    save();
  }
  const terms = await verifiedTerms();
  const { price, milestoneAmount, milestoneRecipient } = terms;
  if (mode === "fund") {
    if (!state.intents.funding) {
      assert.equal((await orderAt())[13], 0, "Order already exists without a matching local funding intent.");
      assert((await client.getBlock()).timestamp < terms.deliveryDeadline, "Quote expired.");
      const cash = await balance(customerAddress);
      if (!state.topUp && cash < price) {
        assert(depositor && !equalAddress(depositor.address, customerAddress), "Provisioned depositor credential required for the exact shortfall.");
        assert(await balance(depositor.address) >= price - cash, "Provisioned depositor cannot cover the shortfall.");
        state.topUp = { from: depositor.address, amount: (price - cash).toString() };
        save();
      }
      if (state.topUp && !state.records.topUp) {
        assert(depositor && equalAddress(depositor.address, state.topUp.from), "Use the original provisioned depositor.");
        const amount = BigInt(state.topUp.amount);
        if (!state.intents.topUp) assert.equal(price - await balance(customerAddress), amount, "Customer balance changed before the planned top-up.");
        const receipt = await send("topUp", depositor, token, erc20, "transfer", [customerAddress, amount]);
        transfer(receipt, depositor.address, customerAddress, amount);
        assert.equal(await balance(customerAddress, receipt.blockNumber) - await balance(customerAddress, receipt.blockNumber - 1n), amount);
        state.records.topUp = { ...evidence(receipt), amountUnits: String(amount), from: depositor.address };
        save();
      }
      assert(await balance(customerAddress) >= price);
      if (state.intents.approval || await tokenRead("allowance", [customerAddress, kernel]) !== price) {
        const approval = await send("approval", customer, token, erc20, "approve", [kernel, price]);
        assert(events(approval, token, erc20, "Approval").some(({ args }) => equalAddress(args.owner, customerAddress) &&
          equalAddress(args.spender, kernel) && args.value === price));
        state.records.approval = evidence(approval);
        save();
      }
    }
    const receipt = await send("funding", customer, kernel, abi, "fundOrderWithQuote", [terms, state.quote.signature, state.orderId]);
    state.records.funding = await verifyMovement(receipt.transactionHash, "OrderFunded", customerAddress, kernel, price, price, 1);
    const order = await orderAt(receipt.blockNumber);
    assert.equal(order[0], state.quote.quoteId);
    assert.equal(order[10], terms.inputHash);
    assert(equalAddress(order[5], milestoneRecipient));
    save();
  }
  if (mode === "interrupt" || mode === "deliver") {
    assert(state.records.funding, "Run fund first.");
    if (mode === "interrupt") {
      assert(state.records.clearing, "Record supplemental clearing before interrupting delivery.");
      await clearingEvidence(state.records.clearing.hash, price);
      assert(!fs.existsSync(interruptionPath) && !state.deliverySubmissionStarted && !state.jobId && !state.job && !state.records.delivery,
        "A delivery submission has already started. Use deliver to recover it.");
    }
    const session = await login(customer);
    const expectedBody = JSON.stringify({ orderId: state.orderId, fundingTxHash: state.records.funding.hash, serviceId, input: state.input, inputType: "csv" });
    state.jobBody ??= expectedBody;
    state.jobKey ??= `service-${state.orderId.slice(2)}`;
    assert.equal(state.jobBody, expectedBody);
    assert.equal(state.jobKey, `service-${state.orderId.slice(2)}`);
    const requestDigest = digest(`POST\n/v1/jobs/service\n${state.jobBody}`);
    state.deliverySubmissionStarted = true;
    save();
    const submit = observe => api("/v1/jobs/service", { body: state.jobBody, key: state.jobKey, session, observe });
    if (mode === "interrupt") {
      const captured = { kind: "simulated_consumer_response_loss", requestDigest, idempotencyKey: state.jobKey,
        orderId: state.orderId, funding: state.records.funding, submissionStartedAt: new Date().toISOString(),
        responseForwardedToConsumer: false };
      // Leave an intent marker if the process loses the upstream response before observing it.
      writeEvidence(interruptionPath, captured);
      const upstream = await submit((httpStatus, result) => {
        captured.upstream = { httpStatus, state: result.state, jobId: result.jobId, outputDigest: result.outputDigest,
          funding: result.funding, delivery: result.delivery, error: result.error };
        writeEvidence(interruptionPath, captured);
      });
      if (upstream.state === "completed") {
        assert.equal(upstream.orderId, state.orderId);
        assert.equal(upstream.inputDigest, digest(state.input));
        captured.canonicalDelivery = await verifyDelivery(upstream);
        writeEvidence(interruptionPath, captured);
      }
      // Deliberately do not save state.jobId, state.job or records.delivery.
      console.log(stringify({ mode, orderId: state.orderId, evidencePath: interruptionPath,
        upstreamState: upstream.state, nextPhase: "deliver" }));
      return;
    }
    const interruption = fs.existsSync(interruptionPath) ? JSON.parse(fs.readFileSync(interruptionPath, "utf8")) : undefined;
    if (interruption) {
      assert.equal(interruption.orderId, state.orderId);
      assert.equal(interruption.requestDigest, requestDigest);
      assert.equal(interruption.idempotencyKey, state.jobKey);
      assert.equal(interruption.funding.hash, state.records.funding.hash);
    }
    let job = await submit();
    for (let attempt = 0; job.state !== "completed" && attempt < 8; attempt++) {
      if (job.jobId) {
        if (state.jobId) assert.equal(job.jobId, state.jobId);
        state.jobId = job.jobId;
        save();
      }
      await delay(2000);
      job = await submit();
    }
    assert.equal(job.state, "completed", "Delivery is pending. Retry this same phase and state file.");
    if (state.jobId) assert.equal(job.jobId, state.jobId);
    assert.equal(job.orderId, state.orderId);
    assert.equal(job.inputDigest, digest(state.input));
    assert(/^\/v1\/artifacts\/[a-zA-Z0-9%:_-]+$/.test(job.artifactUrl));
    const stored = await api(job.artifactUrl, { session });
    const artifact = typeof stored.content === "string" ? JSON.parse(stored.content) : stored.artifact;
    if (typeof stored.content === "string") assert.equal(digest(stored.content), stored.digest);
    assert.equal(artifact.outputDigest, job.outputDigest);
    assert.equal(artifact.inputDigest, job.inputDigest);
    if (state.job) assert.equal(job.outputDigest, state.job.outputDigest);
    state.jobId = job.jobId;
    state.job = job;
    state.records.delivery = { ...await verifyDelivery(job), jobId: job.jobId, outputDigest: job.outputDigest,
      artifactId: stored.artifactId, artifactDigest: stored.digest, artifact };
    if (interruption) {
      const upstream = interruption.upstream;
      if (upstream?.jobId) assert.equal(job.jobId, upstream.jobId);
      if (upstream?.outputDigest) assert.equal(job.outputDigest, upstream.outputDigest);
      if (upstream?.delivery?.transactionHash) assert.equal(job.delivery.transactionHash, upstream.delivery.transactionHash);
      if (interruption.canonicalDelivery) assert.equal(state.records.delivery.blockHash, interruption.canonicalDelivery.blockHash);
      assert.equal(job.funding.transactionHash, state.records.funding.hash);
      await verifyMovement(state.records.funding.hash, "OrderFunded", customerAddress, kernel, price, price, 1);
      const end = await client.getBlockNumber();
      const fundingLogs = [];
      for (let start = BigInt(manifest.deploymentBlock); start <= end; start += 1000n) {
        fundingLogs.push(...await client.getLogs({ address: kernel, event: abi.find(item => item.name === "OrderFunded"),
          args: { orderId: state.orderId }, fromBlock: start, toBlock: start + 999n < end ? start + 999n : end }));
      }
      assert.equal(fundingLogs.length, 1, "The original order must have exactly one funding event.");
      assert.equal(fundingLogs[0].transactionHash, state.records.funding.hash);
      state.records.recovery = { requestDigest, idempotencyKey: state.jobKey, fundingEventCount: fundingLogs.length,
        inspectedThroughBlock: String(end), originalFundingHash: state.records.funding.hash, recoveredJobId: job.jobId,
        recoveredOutputDigest: job.outputDigest, recoveredDeliveryHash: job.delivery.transactionHash,
        matchedObservedJob: Boolean(upstream?.jobId), matchedObservedOutput: Boolean(upstream?.outputDigest),
        matchedObservedDelivery: Boolean(upstream?.delivery?.transactionHash) };
    }
    save();
  }
  if (mode === "clearing") {
    if (state.records.clearing) assert.equal(extra, state.records.clearing.hash);
    state.records.clearing = await clearingEvidence(extra, price);
    save();
  }
  if (mode === "redeliver") {
    assert(state.records.milestone && state.records.delivery && state.job, "Record the original delivery and milestone first.");
    const outputDigest = state.job.outputDigest;
    assert(/^[a-f0-9]{64}$/.test(outputDigest));
    await verifyDelivery(state.job);
    const session = await login(customer);
    assert(/^\/v1\/artifacts\/[a-zA-Z0-9%:_-]+$/.test(state.job.artifactUrl));
    const stored = await api(state.job.artifactUrl, { session });
    const artifact = typeof stored.content === "string" ? JSON.parse(stored.content) : stored.artifact;
    if (typeof stored.content === "string") assert.equal(digest(stored.content), stored.digest);
    assert.equal(stored.artifactId, state.records.delivery.artifactId);
    assert.equal(stored.digest, state.records.delivery.artifactDigest);
    assert.equal(artifact.outputDigest, outputDigest);
    assert.equal(artifact.inputDigest, digest(state.input));
    const providerKey = process.env.MERCERY_REPORT_PROVIDER_OWNER_PRIVATE_KEY ?? process.env.SERVICE_A_PRIVATE_KEY;
    assert(providerKey, "Set MERCERY_REPORT_PROVIDER_OWNER_PRIVATE_KEY to the provisioned provider owner credential.");
    const provider = account(providerKey);
    const business = await read("businesses", [terms.providerBusinessId]);
    assert(equalAddress(provider.address, business[0]), "The provisioned credential must match the current provider owner.");
    if (!state.intents.redeliver) {
      const order = await orderAt();
      assert.equal(order[13], 3, "Re-delivery requires a partially accepted order.");
      assert.equal(order[11], `0x${outputDigest}`);
      assert.equal(order[6], milestoneAmount);
      assert.equal(order[14], true);
      assert((await client.getBlock()).timestamp < order[8], "The original delivery deadline has passed.");
    }
    const receipt = await send("redeliver", provider, kernel, abi, "submitDelivery", [state.orderId, `0x${outputDigest}`]);
    state.records.redeliver = await verifyRedelivery(receipt.transactionHash, terms);
    save();
  }
  if (mode === "milestone" || mode === "accept") {
    assert(state.records.clearing && state.records.delivery, "Record supplemental clearing and protected delivery before acceptance.");
    await clearingEvidence(state.records.clearing.hash, price);
    const final = mode === "accept";
    if (final) {
      assert(state.records.redeliver, "Record provider re-delivery after the milestone first.");
      await verifyRedelivery(state.records.redeliver.hash, terms);
    }
    const vault = await read("vaultOf", [terms.providerBusinessId]);
    const amount = final ? price - milestoneAmount : milestoneAmount;
    let receipt;
    if (extra) {
      assert(!state.intents[mode] || state.intents[mode].hash === extra, "Browser receipt conflicts with a saved transaction intent.");
      if (state.records[mode]) assert.equal(state.records[mode].hash, extra);
      receipt = await canonicalReceipt(extra);
      const transaction = await client.getTransaction({ hash: extra });
      assert(equalAddress(transaction.from, customerAddress) && equalAddress(transaction.to, kernel));
      assert.equal(transaction.input, encodeFunctionData({ abi, functionName: final ? "acceptFinal" : "acceptMilestone", args: [state.orderId] }));
    } else {
      receipt = await send(mode, customer, kernel, abi, final ? "acceptFinal" : "acceptMilestone", [state.orderId]);
    }
    assert(receipt.blockNumber > BigInt(state.records.clearing.blockNumber));
    state.records[mode] = await verifyMovement(receipt.transactionHash, final ? "OrderCompleted" : "MilestoneAccepted",
      kernel, final ? vault : milestoneRecipient, amount, -amount, final ? 4 : 3);
    assert.equal(state.records[mode].after.released, final ? price : milestoneAmount);
    save();
  }
  if (mode === "verify") {
    const records = state.records;
    assert(records.funding, "The fixture has no funded order to verify.");
    const updates = { funding: await verifyMovement(records.funding.hash, "OrderFunded", customerAddress, kernel, price, price, 1) };
    if (records.delivery) updates.delivery = await verifyDelivery(state.job);
    if (records.clearing) updates.clearing = await clearingEvidence(records.clearing.hash, price);
    if (records.milestone) updates.milestone = await verifyMovement(records.milestone.hash, "MilestoneAccepted", kernel, milestoneRecipient, milestoneAmount, -milestoneAmount, 3);
    if (records.redeliver) updates.redeliver = await verifyRedelivery(records.redeliver.hash, terms);
    if (records.accept) updates.accept = await verifyMovement(records.accept.hash, "OrderCompleted", kernel,
      await read("vaultOf", [terms.providerBusinessId]), price - milestoneAmount, milestoneAmount - price, 4);
    for (const [key, update] of Object.entries(updates)) assert.equal(update.blockHash, records[key].blockHash);
    if (updates.milestone) assert(updates.clearing && BigInt(updates.milestone.blockNumber) > BigInt(updates.clearing.blockNumber));
    if (updates.accept) {
      assert(updates.redeliver && BigInt(updates.accept.blockNumber) > BigInt(updates.redeliver.blockNumber));
      assert.equal(updates.accept.after.restrictedForOrder, 0n);
    }
    console.log(stringify({ mode, orderId: state.orderId, quoteId: state.quote.quoteId, inputDigest: digest(state.input), verified: updates }));
    return;
  }
  // Do not print replayable signed transactions, signatures, or session tokens.
  console.log(stringify({ mode, orderId: state.orderId, quoteId: state.quote.quoteId, inputDigest: digest(state.input),
    priceUnits: price, milestoneUnits: milestoneAmount, milestoneRecipient, records: state.records }));
}

const lock = `${path}.lock`;
if (!readOnly) {
  fs.mkdirSync(lock, { mode: 0o700 });
  fs.writeFileSync(`${lock}/pid`, String(process.pid), { mode: 0o600 });
}
try {
  state = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : null;
  await run();
} finally {
  if (!readOnly) { fs.unlinkSync(`${lock}/pid`); fs.rmdirSync(lock); }
}
