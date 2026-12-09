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
  if (url.pathname === "/v1/auth/challenge") return respond(200, { challengeId: "challenge-1", message: "Sign in to MERCERY browser test" });
  if (url.pathname === "/v1/auth/verify") return respond(200, { sessionId: "session-1", sessionToken: "mock-session-token", walletAddress: BUYER, expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() });
  if (url.pathname === "/v1/quotes") {
    assert.equal(request.headers()["authorization"], "Bearer mock-session-token", "quote request must use the wallet session");
    assert.ok(request.headers()["idempotency-key"], "quote request must have an idempotency key");
    assert.deepEqual(Object.keys(body).sort(), ["input", "inputType", "serviceId"], "quote API receives exact user quote request fields");
    const terms = {
      providerBusinessId: 1n,
      payer: BUYER,
      serviceId: keccak256(stringToHex(body.serviceId)),
      inputHash: keccak256(stringToHex(body.input)),
      price: 120000n,
      milestoneAmount: 20000n,
      milestoneRecipient: RECIPIENT,
      tokenAddress: TOKEN,
      deliveryDeadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
      acceptanceWindow: 86400n,
      salt: `0x${crypto.randomBytes(32).toString("hex")}`,
    };
    const signature = await SIGNER.signTypedData({ domain, types: quoteTypes, primaryType: "QuoteTerms", message: terms });
    const digest = hashTypedData({ domain, types: quoteTypes, primaryType: "QuoteTerms", message: terms });
    const inputDigest = crypto.createHash("sha256").update(body.input).digest("hex");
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
  return respond(404, { error: "not_found", message: "MERCERY API route not found" });
}

async function rpcResponse(route) {
  const request = route.request();
  const incoming = request.postDataJSON();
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
    } else if (rpc.method === "eth_getCode") result = "0x6000";
    else if (rpc.method === "eth_getTransactionCount") result = "0x0";
    else if (rpc.method === "eth_estimateGas") result = "0x5208";
    else if (rpc.method === "eth_feeHistory") result = { oldestBlock: "0x1", baseFeePerGas: ["0x1", "0x1"], gasUsedRatio: [0.5], reward: [["0x1"]] };
    else if (rpc.method === "eth_gasPrice") result = "0x3b9aca00";
    return { jsonrpc: "2.0", id: rpc.id, result };
  };
  const answer = Array.isArray(incoming) ? await Promise.all(incoming.map(one)) : await one(incoming);
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) });
}

async function installMocks(page) {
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
  }, { buyer: BUYER });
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
  requests.length = 0;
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
  await page.getByRole("button", { name: "Request signed quote" }).click();
  await page.getByText("Verified EIP-712 quote · no funds moved").waitFor();
  await page.getByText(RECIPIENT, { exact: true }).waitFor();
  const firstId = (await page.getByText(/Unique buyer order ID/).locator("xpath=.." ).innerText()).match(/0x[0-9a-fA-F]{64}/)?.[0];
  assert.ok(firstId, "signed quote should display a full buyer-specific order ID");
  await page.getByRole("button", { name: "Request signed quote" }).click();
  await page.getByText("Verified EIP-712 quote · no funds moved").waitFor();
  const ids = await page.locator("text=Unique buyer order ID").locator("xpath=.." ).allInnerTexts();
  const secondId = ids.join(" ").match(/0x[0-9a-fA-F]{64}/)?.[0];
  assert.ok(secondId && firstId !== secondId, "a second quote for the same buyer/input must produce a distinct order identity");
  const quoteRequests = requests.filter(item => item.path === "/v1/quotes");
  assert.equal(quoteRequests.length, 2);
  assert.ok(quoteRequests.every(item => item.headers["authorization"] === "Bearer mock-session-token" && item.headers["idempotency-key"]));
  assert.equal(await page.evaluate(() => window.__merceryWriteCount), 0, "quote acquisition must not submit wallet transactions");
  await page.getByRole("button", { name: "Approve exact amount and fund signed quote" }).click();
  await page.getByText(/paid_service_jobs/).waitFor();
  assert.equal(await page.evaluate(() => window.__merceryWriteCount), 0, "funding stays blocked without advertised paid-job capability");
  assert.equal(requests.filter(item => item.path === "/v1/jobs/service").length, 0, "no paid-job POST may occur before a canonical funding receipt");
  assert.deepEqual(errors, [], "mocked wallet purchase quote flow should not raise page errors");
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
    console.log("PASS injected-wallet sign-in and authenticated EIP-712 quote/recovery safety checks");
  } finally {
    if (browser) await browser.close();
    if (server && !server.killed) { server.kill("SIGTERM"); await delay(500); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
