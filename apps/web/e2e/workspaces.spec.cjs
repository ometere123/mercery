const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const crypto = require("node:crypto");
const { chromium } = require("playwright");
const {
  decodeFunctionData,
  encodeFunctionResult,
  hashTypedData,
  keccak256,
  stringToHex,
} = require("viem");
const { privateKeyToAccount } = require("viem/accounts");

const PORT = 3187;
const APP_URL = `http://127.0.0.1:${PORT}`;
const API_URL = "http://mercery-api.test";
const RPC_URL = "http://mercery-rpc.test";
const KERNEL = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x456569838f1d43009A91ebA4263147Afd7233483";
const BUYER = "0x00000000000000000000000000000000000000b0";
const SECOND_BUYER = "0x00000000000000000000000000000000000000b1";
const RECIPIENT = "0x3333333333333333333333333333333333333333";
const SIGNER = privateKeyToAccount(`0x${"0".repeat(63)}1`);
const SERVICE_LIST = [
  { id: "operating-report", businessId: 1, business: "Analytics enterprise", name: "Operating report", version: "1.0.0", priceUnits: "120000", price: "0.120000 tUSD8", description: "Deterministic report", input: "CSV/JSON", output: "JSON and HTML" },
  { id: "normalize-csv", businessId: 2, business: "Data preparation enterprise", name: "Normalize transaction data", version: "1.0.0", priceUnits: "45000", price: "0.045000 tUSD8", description: "Normalize data", input: "CSV/JSON", output: "Normalized JSON" },
  { id: "assurance-check", businessId: 3, business: "Assurance enterprise", name: "Independent assurance", version: "1.0.0", priceUnits: "25000", price: "0.025000 tUSD8", description: "Check evidence", input: "JSON", output: "Findings" },
];
const quoteFields = [
  { name: "providerBusinessId", type: "uint256" },
  { name: "payer", type: "address" },
  { name: "serviceId", type: "bytes32" },
  { name: "inputHash", type: "bytes32" },
  { name: "price", type: "uint256" },
  { name: "milestoneAmount", type: "uint256" },
  { name: "milestoneRecipient", type: "address" },
  { name: "tokenAddress", type: "address" },
  { name: "deliveryDeadline", type: "uint64" },
  { name: "acceptanceWindow", type: "uint64" },
  { name: "salt", type: "bytes32" },
];
const quoteTypes = { QuoteTerms: quoteFields };
const domain = { name: "MERCERY CommerceKernel", version: "2", chainId: 44005, verifyingContract: KERNEL };
const kernelAbi = [
  { type: "function", name: "totalEscrow", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "reservedImmediate", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "businessOfOwner", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "nextBusinessId", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "businesses", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [
    { name: "owner", type: "address" }, { name: "vault", type: "address" }, { name: "nameHash", type: "bytes32" },
    { name: "creditCap", type: "uint256" }, { name: "openExposure", type: "uint256" }, { name: "pendingExposure", type: "uint256" },
    { name: "operator", type: "address" }, { name: "operatorExpiry", type: "uint64" }, { name: "operatorPerPurchaseCap", type: "uint256" },
    { name: "operatorExposureCap", type: "uint256" }, { name: "operatorCumulativeCap", type: "uint256" }, { name: "active", type: "bool" },
  ] },
  { type: "function", name: "quoteDigest", stateMutability: "view", inputs: [{ name: "terms", type: "tuple", components: quoteFields }], outputs: [{ name: "digest", type: "bytes32" }] },
];
const tokenAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
];

let server;
let browser;
const requests = [];
const challenges = new Map();
const sessions = new Map();
const reportJobsByKey = new Map();
const reportJobsById = new Map();
const mockState = { authMode: "valid", quoteFacts: [], nextReportJob: 1 };

function resetApiState({ authMode = "valid" } = {}) {
  requests.length = 0;
  challenges.clear();
  sessions.clear();
  reportJobsByKey.clear();
  reportJobsById.clear();
  mockState.authMode = authMode;
  mockState.quoteFacts = [];
  mockState.nextReportJob = 1;
  mockState.getLogsCalls = 0;
}

function sessionWallet(request) {
  const token = request.headers()["authorization"]?.replace(/^Bearer\s+/i, "");
  return sessions.get(token);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = await fetch(APP_URL);
      if (response.ok) return;
    } catch {}
    await delay(500);
  }
  throw new Error("Next.js development server did not become ready.");
}

function startServer() {
  server = spawn("pnpm", ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", String(PORT)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NEXT_PUBLIC_API_URL: API_URL,
      NEXT_PUBLIC_RPC_URL: RPC_URL,
      NEXT_PUBLIC_KERNEL_ADDRESS: KERNEL,
      NEXT_PUBLIC_DEPLOY_BLOCK: "0",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "ignore",
  });
}

async function apiResponse(route) {
  const request = route.request();
  const url = new URL(request.url());
  const method = request.method();
  const body = method === "POST" ? request.postDataJSON() : undefined;
  requests.push({ path: url.pathname, method, headers: request.headers(), body });
  const respond = (status, value) => route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS" }, body: JSON.stringify(value) });

  if (url.pathname === "/v1/services") return respond(200, { services: SERVICE_LIST });
  if (url.pathname === "/v1/health") return respond(200, { ok: true, service: "mercery-api-test", chainId: 44005, kernelAddress: KERNEL, deployBlock: 1, capabilities: ["signed_quotes"] });
  if (url.pathname === "/v1/network") return respond(200, { canonical: true, chainId: 44005, gasToken: "tQDAY", tokenDecimals: 6 });
  if (url.pathname === "/v1/evidence") return respond(200, { chainId: 44005, token: TOKEN, kernel: KERNEL, confirmations: 1, services: SERVICE_LIST });
  if (url.pathname === "/v1/auth/challenge") {
    const challengeId = `challenge-${crypto.randomUUID()}`;
    const address = String(body?.address ?? "").toLowerCase();
    challenges.set(challengeId, address);
    return respond(200, { challengeId, message: `Sign in ${challengeId} as ${address}` });
  }
  if (url.pathname === "/v1/auth/verify") {
    const address = String(body?.address ?? "").toLowerCase();
    if (!challenges.has(String(body?.challengeId)) || challenges.get(String(body?.challengeId)) !== address || !/^0x[0-9a-f]{130}$/i.test(String(body?.signature ?? ""))) {
      return respond(401, { error: "invalid_challenge", message: "The mock wallet challenge did not match." });
    }
    const walletAddress = mockState.authMode === "mismatch" ? SECOND_BUYER : address;
    const expiresAt = mockState.authMode === "expired" ? new Date(Date.now() - 60_000).toISOString() : new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const sessionToken = `mock-session-${walletAddress}`;
    if (mockState.authMode === "valid") sessions.set(sessionToken, walletAddress);
    return respond(200, { sessionId: `session-${crypto.randomUUID()}`, sessionToken, walletAddress, expiresAt });
  }
  if (url.pathname === "/v1/quotes") {
    const payer = sessionWallet(request);
    if (!payer) return respond(401, { error: "unauthorized", message: "A valid wallet session is required." });
    if (!request.headers()["idempotency-key"]) return respond(400, { error: "idempotency_required", message: "Quote requests require an idempotency key." });
    if (Object.keys(body ?? {}).sort().join(",") !== "input,inputType,serviceId") return respond(400, { error: "invalid_quote_request", message: "Quote requests must bind the exact selected service and input." });
    const service = SERVICE_LIST.find(item => item.id === body.serviceId);
    if (!service || !String(body.input ?? "").trim()) return respond(422, { error: "invalid_quote_request", message: "Select a listed service and provide its exact input." });
    const price = BigInt(service.priceUnits);
    const terms = {
      providerBusinessId: BigInt(service.businessId),
      payer,
      serviceId: keccak256(stringToHex(body.serviceId)),
      inputHash: keccak256(stringToHex(body.input)),
      price,
      milestoneAmount: price / 4n,
      milestoneRecipient: RECIPIENT,
      tokenAddress: TOKEN,
      deliveryDeadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      acceptanceWindow: 86400n,
      salt: `0x${crypto.randomBytes(32).toString("hex")}`,
    };
    const signature = await SIGNER.signTypedData({ domain, types: quoteTypes, primaryType: "QuoteTerms", message: terms });
    const digest = hashTypedData({ domain, types: quoteTypes, primaryType: "QuoteTerms", message: terms });
    const inputDigest = crypto.createHash("sha256").update(body.input).digest("hex");
    mockState.quoteFacts.push({ payer, serviceId: body.serviceId, input: body.input, price: price.toString(), quoteId: digest, idempotencyKey: request.headers()["idempotency-key"] });
    return respond(200, {
      terms: Object.fromEntries(Object.entries(terms).map(([key, value]) => [key, typeof value === "bigint" ? value.toString() : value])),
      signature,
      quoteId: digest,
      digest,
      chainId: 44005,
      domain,
      kernelAddress: KERNEL,
      tokenAddress: TOKEN,
      tokenDecimals: 6,
      inputDigest,
    });
  }
  if (url.pathname === "/v1/jobs/report" && method === "POST") {
    const owner = sessionWallet(request);
    if (!owner) return respond(401, { error: "unauthorized", message: "Sign in with the submitting wallet before creating a report job." });
    const idempotencyKey = request.headers()["idempotency-key"];
    if (!idempotencyKey) return respond(400, { error: "idempotency_required", message: "A durable idempotency key is required." });
    if (!String(body?.input ?? "").trim() || !["csv", "json"].includes(String(body?.inputType))) return respond(422, { error: "invalid_report", message: "A non-empty CSV or JSON input is required." });
    const digest = crypto.createHash("sha256").update(`${body.inputType}:${body.input}`).digest("hex");
    const key = `${owner}:${idempotencyKey}`;
    let record = reportJobsByKey.get(key);
    if (record && record.inputDigest !== digest) return respond(409, { error: "idempotency_conflict", message: "This idempotency key is already bound to a different request digest." });
    if (!record) {
      const sequence = mockState.nextReportJob++;
      const jobId = `mock-report-job-${sequence}`;
      const artifactId = `mock-report-artifact-${sequence}`;
      const artifact = { rowCount: 2, duplicateRowsRemoved: 0, totalCents: 16500, inputDigest: digest, outputDigest: crypto.createHash("sha256").update(`fixture-output:${digest}`).digest("hex"), totalsByCategory: { fixture: 16500 } };
      record = { owner, inputDigest: digest, idempotencyKey, jobId, artifactId, state: "completed", artifactUrl: `/v1/artifacts/${artifactId}`, artifact };
      reportJobsByKey.set(key, record);
      reportJobsById.set(jobId, record);
    }
    return respond(200, { jobId: record.jobId, artifactId: record.artifactId, state: record.state, artifactUrl: record.artifactUrl });
  }
  const jobMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)$/);
  if (jobMatch && method === "GET") {
    const owner = sessionWallet(request);
    const record = reportJobsById.get(decodeURIComponent(jobMatch[1]));
    if (!owner) return respond(401, { error: "unauthorized", message: "A wallet session is required for job recovery." });
    if (!record || record.owner !== owner) return respond(404, { error: "not_found", message: "No job belongs to this authenticated wallet." });
    return respond(200, { jobId: record.jobId, artifactId: record.artifactId, state: record.state, artifactUrl: record.artifactUrl });
  }
  const artifactMatch = url.pathname.match(/^\/v1\/artifacts\/([^/]+)$/);
  if (artifactMatch && method === "GET") {
    const owner = sessionWallet(request);
    const artifactId = decodeURIComponent(artifactMatch[1]);
    const record = [...reportJobsById.values()].find(item => item.artifactId === artifactId);
    if (!owner) return respond(401, { error: "unauthorized", message: "A wallet session is required for artifact retrieval." });
    if (!record || record.owner !== owner) return respond(404, { error: "not_found", message: "No artifact belongs to this authenticated wallet." });
    return respond(200, { artifactId: record.artifactId, createdAt: "2026-12-09T12:00:00.000Z", digest: record.artifact.outputDigest, artifact: record.artifact });
  }
  return respond(404, { error: "not_found", message: "MERCERY API route not found" });
}

async function rpcResponse(route) {
  const request = route.request();
  const incoming = request.postDataJSON();
  if ((Array.isArray(incoming) ? incoming : [incoming]).some(rpc => rpc.method === "eth_getLogs")) mockState.getLogsCalls = (mockState.getLogsCalls ?? 0) + 1;
  const one = async (rpc) => {
    let result = "0x";
    if (rpc.method === "eth_chainId") result = "0xabe5";
    else if (rpc.method === "eth_blockNumber") result = "0x520000";
    else if (rpc.method === "eth_getBalance") result = `0x${(5n * 10n ** 18n).toString(16)}`;
    else if (rpc.method === "eth_call") {
      const tx = rpc.params[0];
      if (tx.to?.toLowerCase() === TOKEN.toLowerCase()) {
        const decoded = decodeFunctionData({ abi: tokenAbi, data: tx.data });
        if (decoded.functionName === "balanceOf") result = encodeFunctionResult({ abi: tokenAbi, functionName: "balanceOf", result: 5_000_000n });
      } else {
        const decoded = decodeFunctionData({ abi: kernelAbi, data: tx.data });
        const args = decoded.args ?? [];
        if (decoded.functionName === "totalEscrow" || decoded.functionName === "reservedImmediate") result = encodeFunctionResult({ abi: kernelAbi, functionName: decoded.functionName, result: 0n });
        else if (decoded.functionName === "businessOfOwner") result = encodeFunctionResult({ abi: kernelAbi, functionName: "businessOfOwner", result: 0n });
        else if (decoded.functionName === "nextBusinessId") result = encodeFunctionResult({ abi: kernelAbi, functionName: "nextBusinessId", result: 1n });
        else if (decoded.functionName === "businesses") result = encodeFunctionResult({ abi: kernelAbi, functionName: "businesses", result: [SIGNER.address, RECIPIENT, `0x${"00".repeat(32)}`, 0n, 0n, 0n, `0x${"00".repeat(20)}`, 0n, 0n, 0n, 0n, true] });
        else if (decoded.functionName === "quoteDigest") {
          const terms = args[0];
          const digest = hashTypedData({ domain, types: quoteTypes, primaryType: "QuoteTerms", message: terms });
          result = encodeFunctionResult({ abi: kernelAbi, functionName: "quoteDigest", result: digest });
        }
      }
    } else if (rpc.method === "eth_getLogs") result = [];
    else if (rpc.method === "eth_getCode") result = "0x6000";
    else if (rpc.method === "eth_getTransactionCount") result = "0x0";
    else if (rpc.method === "eth_estimateGas") result = "0x5208";
    else if (rpc.method === "eth_feeHistory") result = { oldestBlock: "0x1", baseFeePerGas: ["0x1", "0x1"], gasUsedRatio: [0.5], reward: [["0x1"]] };
    else if (rpc.method === "eth_gasPrice") result = "0x3b9aca00";
    return { jsonrpc: "2.0", id: rpc.id, result };
  };
  const answer = Array.isArray(incoming) ? await Promise.all(incoming.map(one)) : await one(incoming);
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) });
}

async function installMocks(page, { buyer = BUYER } = {}) {
  await page.route(`${API_URL}/**`, apiResponse);
  await page.route(`${RPC_URL}/**`, rpcResponse);
  await page.addInitScript(({ buyer }) => {
    const listeners = new Map();
    window.__merceryWriteCount = 0;
    window.ethereum = {
      request: async ({ method }) => {
        if (method === "eth_requestAccounts" || method === "eth_accounts") return [buyer];
        if (method === "eth_chainId") return "0xabe5";
        if (method === "personal_sign" || method === "eth_sign") return `0x${"11".repeat(65)}`;
        if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
        if (method === "eth_sendTransaction") {
          window.__merceryWriteCount++;
          return `0x${"ab".repeat(32)}`;
        }
        throw new Error(`Unsupported mock wallet request: ${method}`);
      },
      on: (event, callback) => listeners.set(event, callback),
      removeListener: (event) => listeners.delete(event),
    };
    }, { buyer });
}

async function assertResponsiveWorkspaces() {
  const errors = [];
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(`${width}px: ${error.message}`));
    await page.goto(APP_URL, { waitUntil: "networkidle" });
    const nav = page.getByRole("navigation", { name: "Main workspace navigation" });
    await nav.waitFor();
    assert.equal(await nav.getByRole("link").count(), 7, `${width}px should expose all seven workspace destinations`);
    for (const workspace of ["Exchange", "Orders", "Enterprise", "Treasury", "Clearing", "Records", "Developer"]) {
      const link = nav.getByRole("link", { name: workspace, exact: true });
      await link.click();
      await page.getByRole("heading", { level: 1, name: workspace }).waitFor();
      assert.equal(await link.getAttribute("aria-current"), "page", `${width}px: ${workspace} should be current in navigation`);
      const geometry = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
      assert.ok(geometry.document <= geometry.viewport, `${width}px ${workspace} overflows horizontally: ${JSON.stringify(geometry)}`);
      const unnamedButtons = await page.locator("button:visible").evaluateAll(buttons => buttons.filter(button => !((button.getAttribute("aria-label") || button.innerText || button.getAttribute("title") || "").trim())).length);
      assert.equal(unnamedButtons, 0, `${width}px ${workspace} contains an unnamed visible button`);
      const unnamedFields = await page.locator("input:visible,textarea:visible,select:visible").evaluateAll(fields => fields.filter(field => {
        const labelled = Boolean(field.getAttribute("aria-label") || field.getAttribute("aria-labelledby") || (field.labels && [...field.labels].some(label => label.innerText.trim())));
        return !labelled;
      }).map(field => `${field.tagName.toLowerCase()}[${field.getAttribute("placeholder") || "no placeholder"}]`));
      assert.deepEqual(unnamedFields, [], `${width}px ${workspace} contains form fields without accessible labels`);
      assert.ok(await page.getByRole("main").count(), `${width}px should have a main landmark`);
    }
    await context.close();
  }
  assert.deepEqual(errors, [], "responsive workspace navigation should not raise page errors");
}

async function assertMockedWalletQuoteFlow() {
  resetApiState();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await installMocks(page);
  await page.goto(APP_URL, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Sign in" }).waitFor();
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText(/Wallet signature accepted/).waitFor();
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  await page.getByLabel("Exact job input").fill("date,category,amount\n2026-12-01,Sales,125.00");
  const firstQuoteResponse = page.waitForResponse(response => response.url() === `${API_URL}/v1/quotes` && response.request().method() === "POST");
  await page.getByRole("button", { name: "Request signed quote" }).click();
  const firstQuote = await (await firstQuoteResponse).json();
  await page.waitForFunction(quoteId => document.body.innerText.includes(quoteId), firstQuote.quoteId);
  await page.getByText(RECIPIENT, { exact: true }).waitFor();
  const orderIdLine = () => page.locator(".resultPanel").filter({ hasText: "Verified EIP-712 quote · no funds moved" }).getByText("Unique buyer order ID").locator("xpath=..");
  const firstId = (await orderIdLine().innerText()).match(/0x[0-9a-fA-F]{64}/)?.[0];
  assert.ok(firstId, "signed quote should display a full buyer-specific order ID");
  await page.getByLabel("Exact job input").fill("date,category,amount\n2026-12-02,Costs,42.50");
  await page.getByLabel("Service").selectOption("normalize-csv");
  const secondQuoteResponse = page.waitForResponse(response => response.url() === `${API_URL}/v1/quotes` && response.request().method() === "POST");
  await page.getByRole("button", { name: "Request signed quote" }).click();
  const secondQuote = await (await secondQuoteResponse).json();
  await page.waitForFunction(quoteId => document.body.innerText.includes(quoteId), secondQuote.quoteId);
  const secondId = (await orderIdLine().innerText()).match(/0x[0-9a-fA-F]{64}/)?.[0];
  assert.ok(secondId && firstId !== secondId, `a different service and exact input must produce a distinct quote and buyer order identity: ${JSON.stringify({ firstId, secondId, quoteFacts: mockState.quoteFacts, quoteRequests: requests.filter(item => item.path === "/v1/quotes").length, message: await page.locator("main").innerText() })}`);
  await page.locator(".detailGrid").getByText(/0\.045 tUSD8/).waitFor();
  const quoteRequests = requests.filter(item => item.path === "/v1/quotes");
  assert.equal(quoteRequests.length, 2);
  assert.ok(quoteRequests.every(item => item.headers["authorization"] === `Bearer mock-session-${BUYER}` && item.headers["idempotency-key"]));
  assert.deepEqual(mockState.quoteFacts.map(item => [item.payer, item.serviceId, item.price]), [[BUYER, "operating-report", "120000"], [BUYER, "normalize-csv", "45000"]]);

  const secondContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const secondPage = await secondContext.newPage();
  secondPage.on("pageerror", error => errors.push(error.message));
  await installMocks(secondPage, { buyer: SECOND_BUYER });
  await secondPage.goto(APP_URL, { waitUntil: "networkidle" });
  await secondPage.getByRole("button", { name: "Connect wallet" }).click();
  await secondPage.getByRole("button", { name: "Sign in" }).click();
  await secondPage.getByText(/Wallet signature accepted/).waitFor();
  await secondPage.getByRole("link", { name: "Orders", exact: true }).click();
  await secondPage.getByLabel("Service").selectOption("normalize-csv");
  await secondPage.getByLabel("Exact job input").fill("date,category,amount\n2026-12-02,Costs,42.50");
  const thirdQuoteResponse = secondPage.waitForResponse(response => response.url() === `${API_URL}/v1/quotes` && response.request().method() === "POST");
  await secondPage.getByRole("button", { name: "Request signed quote" }).click();
  const thirdQuote = await (await thirdQuoteResponse).json();
  await secondPage.waitForFunction(quoteId => document.body.innerText.includes(quoteId), thirdQuote.quoteId);
  const thirdId = (await secondPage.locator(".resultPanel").filter({ hasText: "Verified EIP-712 quote · no funds moved" }).getByText("Unique buyer order ID").locator("xpath=..").innerText()).match(/0x[0-9a-fA-F]{64}/)?.[0];
  assert.ok(thirdId && thirdId !== secondId, "identical service/input quoted to another wallet must produce a different buyer order identity");
  assert.equal(mockState.quoteFacts.at(-1).payer, SECOND_BUYER);
  assert.equal(mockState.quoteFacts.at(-1).quoteId === mockState.quoteFacts[1].quoteId, false, "the EIP-712 quote digest must bind the authenticated payer");
  await secondContext.close();

  assert.equal(await page.evaluate(() => window.__merceryWriteCount), 0, "quote acquisition must not submit wallet transactions");
  await page.getByRole("button", { name: "Approve exact amount and fund signed quote" }).click();
  await page.getByText(/paid_service_jobs/).waitFor();
  assert.equal(await page.evaluate(() => window.__merceryWriteCount), 0, "funding stays blocked without advertised paid-job capability");
  assert.equal(requests.filter(item => item.path === "/v1/jobs/service").length, 0, "no paid-job POST may occur before a canonical funding receipt");
  assert.deepEqual(errors, [], "mocked wallet purchase quote flow should not raise page errors");
  await context.close();
}

async function assertSessionGating() {
  resetApiState({ authMode: "expired" });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await installMocks(page);
  await page.goto(APP_URL, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  const quoteButton = page.getByRole("button", { name: "Request signed quote" });
  assert.equal(await quoteButton.isDisabled(), true, "quote request must be gated before wallet connection and session authentication");
  await page.getByRole("button", { name: "Connect wallet" }).click();
  assert.equal(await quoteButton.isDisabled(), true, "wallet connection alone must not authorize an authenticated quote request");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText(/already expired/).waitFor();
  assert.equal(await quoteButton.isDisabled(), true, "an expired session returned by the API must leave checkout gated");
  await page.getByRole("link", { name: "Exchange", exact: true }).click();
  const previewButton = page.getByRole("button", { name: "Sign in to run preview" });
  await page.getByLabel("CSV or JSON input").fill("date,category,amount\n2026-12-09,fixture,1.00");
  assert.equal(await previewButton.isDisabled(), true, "durable report submission must remain gated without a valid session");
  await page.getByRole("link", { name: "Records", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Recover job" }).isDisabled(), true, "protected job recovery must remain gated without a valid session");
  assert.equal(requests.filter(item => ["/v1/quotes", "/v1/jobs/report"].includes(item.path)).length, 0, "gated actions must not reach authenticated mutation routes");
  assert.deepEqual(errors, [], "expired-session gating should not raise page errors");
  await context.close();
}

async function assertReportIdempotencyAndRecovery() {
  resetApiState();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await installMocks(page);
  await page.goto(APP_URL, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText(/Wallet signature accepted/).waitFor();
  const previewInput = "date,category,amount,description\n2026-12-01,fixture,125.00,synthetic browser fixture\n2026-12-02,fixture,40.00,synthetic browser fixture";
  await page.getByLabel("CSV or JSON input").fill(previewInput);
  const firstArtifactResponse = page.waitForResponse(response => response.url() === `${API_URL}/v1/artifacts/mock-report-artifact-1` && response.request().method() === "GET");
  await page.getByRole("button", { name: "Run unpriced preview" }).click();
  await firstArtifactResponse;
  await page.getByText("Preview result").waitFor();
  await page.getByText(/Authenticated report job mock-report-job-1 completed/).waitFor();
  const firstPost = requests.find(item => item.path === "/v1/jobs/report" && item.method === "POST");
  assert.ok(firstPost?.headers["idempotency-key"], "report submission must carry a durable API idempotency key");
  assert.equal(firstPost.headers.authorization, `Bearer mock-session-${BUYER}`);
  assert.equal(firstPost.body.input, previewInput);
  assert.equal(firstPost.body.inputType, "csv");
  assert.equal(await page.evaluate(() => window.__merceryWriteCount), 0, "an unpriced preview must not request a wallet transaction");

  const replayArtifactResponse = page.waitForResponse(response => response.url() === `${API_URL}/v1/artifacts/mock-report-artifact-1` && response.request().method() === "GET");
  await page.getByRole("button", { name: "Run unpriced preview" }).click();
  await replayArtifactResponse;
  await page.getByText(/Authenticated report job mock-report-job-1 completed/).waitFor();
  const reportPosts = requests.filter(item => item.path === "/v1/jobs/report" && item.method === "POST");
  assert.equal(reportPosts.length, 2, "retrying the same report input should safely replay the API request");
  assert.equal(reportPosts[0].headers["idempotency-key"], reportPosts[1].headers["idempotency-key"], "the client must reuse the same idempotency key for the same wallet and input digest");
  assert.equal(mockState.nextReportJob, 2, "the idempotent replay must resolve to one durable job, not create another job");

  await page.getByRole("link", { name: "Records", exact: true }).click();
  const jobIdField = page.getByLabel("Worker job ID");
  await jobIdField.fill("mock-report-job-1");
  await page.getByRole("button", { name: "Recover job" }).click();
  await page.getByText(/Recovered job mock-report-job-1 and fetched its authenticated artifact from D1/).waitFor();
  assert.equal(requests.filter(item => item.path === "/v1/jobs/mock-report-job-1" && item.method === "GET").length, 1);
  assert.equal(requests.filter(item => item.path === "/v1/artifacts/mock-report-artifact-1" && item.method === "GET").length, 3, "the two previews and explicit recovery should fetch the same protected artifact");

  const otherContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const otherPage = await otherContext.newPage();
  await installMocks(otherPage, { buyer: SECOND_BUYER });
  await otherPage.goto(APP_URL, { waitUntil: "networkidle" });
  await otherPage.getByRole("button", { name: "Connect wallet" }).click();
  await otherPage.getByRole("button", { name: "Sign in" }).click();
  await otherPage.getByText(/Wallet signature accepted/).waitFor();
  await otherPage.getByRole("link", { name: "Records", exact: true }).click();
  await otherPage.getByLabel("Worker job ID").fill("mock-report-job-1");
  await otherPage.getByRole("button", { name: "Recover job" }).click();
  await otherPage.getByText(/Job recovery failed: No job belongs to this authenticated wallet/).waitFor();
  assert.equal(requests.filter(item => item.path === "/v1/artifacts/mock-report-artifact-1" && item.method === "GET").length, 3, "a different signed-in wallet must not retrieve the first wallet's artifact");
  await otherContext.close();

  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("link", { name: "Records", exact: true }).click();
  await page.getByText(/Job mock-report/).waitFor();
  await page.getByLabel("Worker job ID").fill("mock-report-job-1");
  await page.getByRole("button", { name: "Recover job" }).click();
  await page.getByText(/Recovered job mock-report-job-1 and fetched its authenticated artifact from D1/).waitFor();
  assert.equal(requests.filter(item => item.path === "/v1/jobs/report" && item.method === "POST").length, 2, "resuming after reload must retrieve the existing artifact without creating a new report job");
  assert.equal(requests.filter(item => item.path === "/v1/artifacts/mock-report-artifact-1" && item.method === "GET").length, 4);
  assert.deepEqual(errors, [], "durable report retry and recovery should not raise page errors");
  await context.close();
}

async function assertTreasuryClearingAndRecordsSurfaces() {
  resetApiState();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await installMocks(page);
  await page.goto(APP_URL, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("link", { name: "Treasury", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Treasury" }).waitFor();
  await page.getByText("Actual token balances, vault cash, and policy.").waitFor();
  await page.locator(".treasuryMetric").filter({ hasText: "Wallet tUSD8" }).getByText("5 tUSD8", { exact: true }).waitFor();
  await page.getByText("Treasury controls are read-only until you connect a registered business owner wallet.").waitFor();

  await page.getByRole("link", { name: "Clearing", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Clearing" }).waitFor();
  await page.getByRole("heading", { name: "Net accepted deferred obligations" }).waitFor();
  await page.getByRole("button", { name: "Refresh purchase state" }).click();
  await page.getByText("Loaded 0 active supplier purchases from committed, delivered, and accepted contract states.").waitFor();
  await page.getByText("No active purchases loaded. Refresh purchase state to read the contract logs and current purchase getters.").waitFor();

  await page.getByRole("link", { name: "Records", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Records" }).waitFor();
  await page.getByRole("button", { name: "Load kernel event log" }).click();
  await page.getByText(/Loaded 0 decodable kernel event records from deployment block/).waitFor();
  assert.ok(mockState.getLogsCalls >= 2, "clearing and records refresh should read the local RPC mock's event log");
  assert.equal(await page.evaluate(() => window.__merceryWriteCount), 0, "surface inspection must not broadcast financial transactions");
  assert.deepEqual(errors, [], "treasury, clearing, and records surfaces should not raise page errors");
  await context.close();
}

(async () => {
  startServer();
  try {
    await waitForServer();
    const launchOptions = { headless: true };
    if (process.env.PLAYWRIGHT_EXECUTABLE_PATH) launchOptions.executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
    else if (process.env.CI && require("node:fs").existsSync("/usr/bin/chromium")) launchOptions.executablePath = "/usr/bin/chromium";
    browser = await chromium.launch(launchOptions);
    await assertResponsiveWorkspaces();
    console.log("PASS responsive workspace, overflow, and accessibility checks (320, 390, 768, 1024, 1440px)");
    await assertMockedWalletQuoteFlow();
    console.log("PASS mocked auth and dynamic payer/service/input-specific signed quote identity checks");
    await assertSessionGating();
    console.log("PASS expired-session gating for quote, report, and protected recovery actions");
    await assertReportIdempotencyAndRecovery();
    console.log("PASS authenticated report idempotency, artifact recovery, and reload/resume checks");
    await assertTreasuryClearingAndRecordsSurfaces();
    console.log("PASS read-only treasury, clearing event refresh, and records workspace checks");
  } finally {
    if (browser) await browser.close();
    if (server && !server.killed) { server.kill("SIGTERM"); await delay(500); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
