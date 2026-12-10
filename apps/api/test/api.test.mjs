import { encodeAbiParameters, encodeEventTopics, parseAbi } from "viem";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { privateKeyToAccount } from "viem/accounts";

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(apiDir, "node_modules", ".bin", "wrangler");
const primary = privateKeyToAccount("0x" + "01".repeat(32));
const other = privateKeyToAccount("0x" + "02".repeat(32));
const testTxHash = "0x" + "ab".repeat(32);
const blockHash = "0x" + "cd".repeat(32);
const rpcState = { receipt: null };
let worker;
let baseUrl;
let persistDir;
let rpcServer;
let rpcUrl;
let workerPort;
let workerConfig;

const sha256 = value => createHash("sha256").update(value).digest("hex");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

before(async () => {
  persistDir = await mkdtemp(path.join(tmpdir(), "mercery-api-test-"));
  workerConfig = path.join(persistDir, "wrangler.test.toml");
  await writeFile(workerConfig, `name = "mercery-api-test"\nmain = "/workspace/apps/api/src/index.ts"\ncompatibility_date = "2026-12-09"\ncompatibility_flags = ["nodejs_compat"]\n\n[vars]\nCHAIN_ID = "44005"\nRPC_URL = "http://127.0.0.1:1"\nTOKEN_ADDRESS = "0x456569838f1d43009A91ebA4263147Afd7233483"\nEXPLORER_URL = "https://explorer-test.qday.info"\nKERNEL_ADDRESS = "0x9900000000000000000000000000000000000001"\nDEPLOY_BLOCK = "1"\nCONFIRMATIONS = "2"\nALLOWED_ORIGINS = "*"\nINPUT_LIMIT_BYTES = "2000000"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "mercery"\ndatabase_id = "5375e789-0ce8-49b3-8c04-1adbe15bef06"\nmigrations_dir = "/workspace/migrations"\n`);
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--file", "../../migrations/0001_initial.sql"], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--command", "INSERT INTO idempotency_keys (actor,key,request_digest,resource_id,created_at) VALUES ('legacy-tenant','legacy-key-0001','legacy-digest','legacy-resource','2026-01-01T00:00:00.000Z')"], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  execFileSync(wrangler, ["--config", workerConfig, "d1", "migrations", "apply", "mercery", "--local", "--persist-to", persistDir], { cwd: apiDir, encoding: "utf8", stdio: "inherit" });
  const legacyRow = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command", "SELECT resource_id,state FROM idempotency_keys WHERE actor='legacy-tenant' AND key='legacy-key-0001'"], { cwd: apiDir, encoding: "utf8" });
  const legacyData = JSON.parse(legacyRow.slice(legacyRow.indexOf("[")))[0].results[0];
  if (legacyData.resource_id !== "legacy-resource" || legacyData.state !== "completed") throw new Error("Additive migration failed to preserve existing idempotency data");
  rpcServer = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const { id: rpcId, method, params } = JSON.parse(raw);
    let result;
    if (method === "eth_chainId") result = "0x" + Number(44005).toString(16);
    else if (method === "eth_getTransactionByHash") result = { hash: params[0], from: primary.address, to: null, nonce: "0x1", blockNumber: null, blockHash: null };
    else if (method === "eth_getTransactionReceipt") result = rpcState.receipt;
    else if (method === "eth_getBlockByNumber") result = { number: params[0], hash: blockHash, timestamp: "0x10" };
    else if (method === "eth_call" && rpcState.finance) result = encodeAbiParameters(
      [{ type: "uint256" }], [params[0].data.startsWith("0x70a08231") ? (rpcState.financeBalance ?? 20n) : 1n]);
    else if (method === "eth_getLogs" && rpcState.finance) result = [];
    else if (method === "eth_blockNumber") result = "0xa";
    else result = null;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: rpcId, result }));
  });
  await new Promise(resolve => rpcServer.listen(0, "127.0.0.1", resolve));
  rpcUrl = "http://127.0.0.1:" + rpcServer.address().port;
  const portServer = createServer();
  await new Promise(resolve => portServer.listen(0, "127.0.0.1", resolve));
  workerPort = portServer.address().port;
  await new Promise(resolve => portServer.close(resolve));
  baseUrl = "http://127.0.0.1:" + workerPort;
  await startWorker();
});

async function startWorker() {
  worker = spawn(wrangler, ["--config", workerConfig, "dev", "--local", "--ip", "127.0.0.1", "--port", String(workerPort), "--persist-to", persistDir, "--var", "RPC_URL:" + rpcUrl, "--var", "WORKER_AUTH_SECRET:local-finance-test-secret", "--var", "FINANCE_UNORDERED_IMPORT:true"], {
    cwd: apiDir,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", NO_COLOR: "1" },
    stdio: "inherit",
    detached: true
  });
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    if (worker.exitCode !== null) throw new Error("Wrangler exited before readiness (" + worker.exitCode + ")");
    try {
      if ((await fetch(baseUrl + "/v1/health")).ok) return;
    } catch {}
    await delay(250);
  }
  throw new Error("Wrangler did not become ready within 30 seconds");
}

async function stopWorker() {
  if (!worker?.pid) return;
  const oldWorker = worker;
  const exited = new Promise(resolve => oldWorker.once("exit", resolve));
  try { process.kill(-oldWorker.pid, "SIGTERM"); } catch {}
  await Promise.race([exited, delay(3000)]);
  worker = undefined;
}

after(async () => {
  await stopWorker();
  if (rpcServer?.listening) await new Promise(resolve => rpcServer.close(resolve));
});

async function postJson(route, body, options = {}) {
  const headers = { "content-type": "application/json" };
  if (options.token) headers.authorization = "Bearer " + options.token;
  if (options.key) headers["idempotency-key"] = options.key;
  return fetch(baseUrl + route, { method: "POST", headers, body: JSON.stringify(body) });
}

async function login(account) {
  const challengeResponse = await postJson("/v1/auth/challenge", { address: account.address });
  assert.equal(challengeResponse.status, 200);
  const challenge = await challengeResponse.json();
  const signature = await account.signMessage({ message: challenge.message });
  const verifyResponse = await postJson("/v1/auth/verify", { challengeId: challenge.challengeId, address: account.address, signature });
  assert.equal(verifyResponse.status, 200);
  return verifyResponse.json();
}

test("auth, tenant isolation, idempotency, resumable jobs, artifacts, and chain receipt reconciliation", async () => {
  const health = await (await fetch(baseUrl + "/v1/health")).json();
  assert.ok(health.capabilities.includes("signed_quotes"));
  assert.ok(health.capabilities.includes("paid_service_jobs"));
  const authA = await login(primary);
  const authB = await login(other);

  const noSession = await postJson("/v1/jobs/report", { input: "date,category,amount\n2026-01-01,ops,1.25" }, { key: "no-session-0001" });
  assert.equal(noSession.status, 401);

  const input = "date,category,amount,description\n2026-01-01,operations,1.25,Invoice A\n";
  const requestBody = { input, inputType: "csv", ownerAddress: other.address };
  const key = "concurrent-report-01";
  const concurrent = await Promise.all([
    postJson("/v1/jobs/report", requestBody, { token: authA.sessionToken, key }),
    postJson("/v1/jobs/report", requestBody, { token: authA.sessionToken, key })
  ]);
  const bodies = await Promise.all(concurrent.map(response => response.json()));
  assert.ok(concurrent.every(response => response.status === 200 || response.status === 202));
  assert.equal(new Set(bodies.map(body => body.jobId)).size, 1);
  const jobId = bodies[0].jobId;
  let report = bodies.find(body => body.state === "completed");
  if (!report) {
    const resumed = await fetch(baseUrl + "/v1/jobs/" + jobId, { headers: { authorization: "Bearer " + authA.sessionToken } });
    assert.equal(resumed.status, 200);
    assert.equal((await resumed.json()).state, "completed");
    report = await (await postJson("/v1/jobs/report", requestBody, { token: authA.sessionToken, key })).json();
  }
  assert.equal(report.state, "completed");
  assert.ok(report.artifactId);

  const replay = await postJson("/v1/jobs/report", requestBody, { token: authA.sessionToken, key });
  const replayBody = await replay.json();
  assert.equal(replay.status, 200);
  assert.equal(replayBody.jobId, jobId);
  assert.equal(replayBody.artifact.outputDigest, report.artifact.outputDigest);
  const changed = await postJson("/v1/jobs/report", { ...requestBody, input: input + "2026-01-02,ops,9,Changed\n" }, { token: authA.sessionToken, key });
  assert.equal(changed.status, 409);

  const artifactUrl = baseUrl + "/v1/artifacts/" + encodeURIComponent(report.artifactId);
  assert.equal((await fetch(artifactUrl, { headers: { authorization: "Bearer " + authA.sessionToken } })).status, 200);
  assert.equal((await fetch(artifactUrl, { headers: { authorization: "Bearer " + authB.sessionToken } })).status, 404);

  // Simulate a worker interruption after durable job creation and verify that an expired lease can resume.
  const recoveryId = "resume-job-test-0001";
  const recoveryKey = "resume-report-test-01";
  const recoveryInput = "date,category,amount\n2026-02-01,ops,3.50\n";
  const rawRequest = JSON.stringify({ input: recoveryInput, inputType: "csv" });
  const requestDigest = sha256("POST\n/v1/jobs/report\n" + rawRequest);
  const inputDigest = sha256(recoveryInput);
  await stopWorker();
  const userQuery = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command", "SELECT id FROM users WHERE wallet_address='" + primary.address.toLowerCase() + "'"], { cwd: apiDir, encoding: "utf8" });
  const jsonStart = userQuery.indexOf("[");
  const userId = JSON.parse(userQuery.slice(jsonStart))[0].results[0].id;
  const jobCountOutput = execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--json", "--command", "SELECT count(*) AS n FROM jobs WHERE id='" + jobId + "'"], { cwd: apiDir, encoding: "utf8" });
  assert.equal(JSON.parse(jobCountOutput.slice(jobCountOutput.indexOf("[")))[0].results[0].n, 1);
  const stale = "2000-01-01T00:00:00.000Z";
  const timestamp = new Date().toISOString();
  const recoverySql = [
    "INSERT INTO jobs (id,service_version_id,state,input_digest,lease_owner,lease_until,created_at,updated_at) VALUES ('" + recoveryId + "','report-1.0.0','running','" + inputDigest + "','dead-worker','" + stale + "','" + timestamp + "','" + timestamp + "')",
    "INSERT INTO job_inputs (job_id,user_id,owner_address,input_text,input_type,created_at) VALUES ('" + recoveryId + "','" + userId + "','" + primary.address.toLowerCase() + "','" + recoveryInput + "','csv','" + timestamp + "')",
    "INSERT INTO job_tenants (job_id,user_id,wallet_address,created_at) VALUES ('" + recoveryId + "','" + userId + "','" + primary.address.toLowerCase() + "','" + timestamp + "')",
    "INSERT INTO idempotency_keys (actor,key,request_digest,resource_id,created_at,state,lease_owner,lease_until,updated_at) VALUES ('" + userId + "','" + recoveryKey + "','" + requestDigest + "','" + recoveryId + "','" + timestamp + "','processing','dead-worker','" + stale + "','" + timestamp + "')"
  ].join("; ");
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--command", recoverySql], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  await startWorker();
  const recovered = await fetch(baseUrl + "/v1/jobs/" + recoveryId, { headers: { authorization: "Bearer " + authA.sessionToken } });
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).state, "completed");

  const txPost = await postJson("/v1/chain/transactions", { txHash: testTxHash }, { token: authA.sessionToken, key: "track-transaction-01" });
  assert.equal(txPost.status, 200);
  assert.equal((await txPost.json()).state, "pending");
  const otherTrack = await postJson("/v1/chain/transactions", { txHash: testTxHash }, { token: authB.sessionToken, key: "track-wrong-owner-01" });
  assert.equal(otherTrack.status, 409);
  rpcState.receipt = { transactionHash: testTxHash, status: "0x1", blockNumber: "0x8", blockHash, from: primary.address, to: null, logs: [] };
  const reconciled = await fetch(baseUrl + "/v1/chain/transactions/" + testTxHash, { headers: { authorization: "Bearer " + authA.sessionToken } });
  assert.equal(reconciled.status, 200);
  const evidence = await reconciled.json();
  assert.equal(evidence.state, "succeeded");
  assert.equal(evidence.receiptStatus, "success");
  assert.equal(evidence.confirmations, 3);

  // The same durable request must refresh an ambiguous/pending result after the
  // receipt arrives instead of replaying the original stale response body.
  const recoveredTransaction = await postJson("/v1/chain/transactions", { txHash: testTxHash }, { token: authA.sessionToken, key: "track-transaction-01" });
  assert.equal(recoveredTransaction.status, 200);
  assert.equal((await recoveredTransaction.json()).state, "succeeded");
  const changedWireBody = await fetch(baseUrl + "/v1/chain/transactions", { method: "POST", headers: {
    "content-type": "application/json", authorization: "Bearer " + authA.sessionToken, "idempotency-key": "track-transaction-01"
  }, body: `{ "txHash" : "${testTxHash}" }` });
  assert.equal(changedWireBody.status, 409);
  assert.equal((await changedWireBody.json()).error, "idempotency_key_reused_with_different_request");

  // Report artifacts are content addressed. A changed stored body is rejected on
  // both direct retrieval and completed-request replay.
  const tamper = "UPDATE artifacts SET body='{}' WHERE id='" + report.artifactId + "'";
  await stopWorker();
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--command", tamper], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  await startWorker();
  const corruptedArtifact = await fetch(baseUrl + "/v1/artifacts/" + encodeURIComponent(report.artifactId), {
    headers: { authorization: "Bearer " + authA.sessionToken }
  });
  assert.equal(corruptedArtifact.status, 503);
  assert.equal((await corruptedArtifact.json()).error, "artifact_size_mismatch");
  const corruptedReplay = await postJson("/v1/jobs/report", requestBody, { token: authA.sessionToken, key });
  assert.equal(corruptedReplay.status, 503);
  assert.equal((await corruptedReplay.json()).error, "artifact_size_mismatch");
  const purgePath = "/v1/jobs/" + jobId + "/purge-input";
  assert.equal((await postJson(purgePath, {}, { token: authB.sessionToken })).status, 404);
  const purged = await postJson(purgePath, {}, { token: authA.sessionToken });
  assert.equal(purged.status, 200);
  assert.equal((await purged.json()).retainedInput, false);
  const revoked = await postJson("/v1/auth/revoke", {}, { token: authA.sessionToken });
  assert.equal(revoked.status, 200);
  assert.equal((await fetch(artifactUrl, { headers: { authorization: "Bearer " + authA.sessionToken } })).status, 401);
  assert.equal((await postJson("/v1/auth/revoke", {}, { token: authB.sessionToken })).status, 200);

});

test("finance route posts canonical vault receipts once and persists transfer mismatches separately", async () => {
  const vault = "0x" + "22".repeat(20);
  const tokenAddress = "0x456569838f1d43009A91ebA4263147Afd7233483";
  const abi = parseAbi([
    "event Transfer(address indexed from,address indexed to,uint256 value)",
    "event Deposited(address indexed from,uint256 amount)",
  ]);
  const hash = "0x" + "87".repeat(32);
  const badHash = "0x" + "88".repeat(32);
  const units = amount => encodeAbiParameters([{ type: "uint256" }], [amount]);
  const receipt = {
    transactionHash: hash, status: "0x1", blockNumber: "0x8", transactionIndex: "0x0", blockHash,
    logs: [
      { address: tokenAddress, logIndex: "0x0", data: units(20n),
        topics: encodeEventTopics({ abi, eventName: "Transfer", args: { from: primary.address, to: vault } }) },
      { address: vault, logIndex: "0x1", data: units(20n),
        topics: encodeEventTopics({ abi, eventName: "Deposited", args: { from: primary.address } }) },
    ],
  };
  const route = hash => "/v1/internal/finance/receipts/" + hash;
  const post = hash => postJson(route(hash), {}, { token: "local-finance-test-secret" });
  try {
    rpcState.finance = true;
    rpcState.receipt = receipt;
    assert.equal((await postJson(route(hash), {})).status, 401);
    const first = await post(hash);
    assert.deepEqual(await first.json(), { status: "posted", entries: 1 });
    assert.deepEqual(await (await post(hash)).json(), { status: "replayed" });
    rpcState.receipt = { ...receipt, transactionHash: badHash, transactionIndex: "0x1",
      logs: [{ ...receipt.logs[0], data: units(19n) }, receipt.logs[1]] };
    assert.deepEqual(await (await post(badHash)).json(), { status: "exception", count: 1 });
    rpcState.financeBalance = 39n;
    rpcState.receipt = { ...receipt, transactionHash: badHash, transactionIndex: "0x1" };
    assert.deepEqual(await (await post(badHash)).json(), { status: "exception", count: 1 });
    await stopWorker();
    const output = execFileSync(wrangler, ["--config", workerConfig, "d1", "execute", "mercery", "--local",
      "--persist-to", persistDir, "--json", "--command",
      "SELECT side,amount_units FROM finance_journal_lines ORDER BY side; SELECT reason FROM finance_exceptions ORDER BY reason;"],
      { cwd: apiDir, encoding: "utf8" });
    const rows = JSON.parse(output.slice(output.indexOf("[")));
    assert.deepEqual(rows[0].results, [{ side: "credit", amount_units: "20" }, { side: "debit", amount_units: "20" }]);
    assert.deepEqual(rows[1].results, [{ reason: "canonical token transfers mismatch" }, { reason: "recorded token balance 40, observed 39" }]);
  } finally {
    rpcState.finance = false;
    rpcState.financeBalance = undefined;
    rpcState.receipt = null;
  }
});

test("indexed finance import stops at missing coverage and advances across canonical empty blocks", async () => {
  const scope = "44005:0x9900000000000000000000000000000000000001";
  const db = async command => {
    await stopWorker();
    execFileSync(wrangler, ["--config", workerConfig, "d1", "execute", "mercery", "--local",
      "--persist-to", persistDir, "--command", command], { cwd: apiDir, encoding: "utf8" });
    await startWorker();
  };
  const step = async () => {
    const response = await postJson("/v1/internal/finance/import", {}, { token: "local-finance-test-secret" });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  try {
    rpcState.finance = true;
    await db(`INSERT INTO kernel_index_pages VALUES ('${scope}',3,4,'${blockHash}')`);
    assert.deepEqual(await step(), { status: "awaiting_index", nextBlock: 1 });
    await db(`INSERT INTO kernel_index_pages VALUES ('${scope}',1,2,'${blockHash}')`);
    assert.deepEqual(await step(), { status: "advanced", block: 2, processed: 0 });
    assert.deepEqual(await step(), { status: "advanced", block: 4, processed: 0 });
    assert.deepEqual(await step(), { status: "awaiting_index", nextBlock: 5 });
  } finally {
    rpcState.finance = false;
  }
});
