// Read-only public UI check. No credentials are loaded and no acceptance is clicked.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { keccak256, stringToHex } from "viem";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const statePath = process.argv[2];
assert(statePath, "Pass the paid-report fixture state path.");
const appUrl = process.env.MERCERY_PUBLIC_URL ?? "https://mercery.vercel.app";
const rpcOrigin = new URL(process.env.MERCERY_RPC_URL ?? "https://rpc-test.qday.info").origin;
const state = JSON.parse(readFileSync(statePath, "utf8"));
assert.equal(state.chainId, 44005);
assert.match(state.orderId, /^0x[0-9a-f]{64}$/i);
assert.match(state.records.funding.hash, /^0x[0-9a-f]{64}$/i);
const payerAddress = state.quote.terms.payer;
assert.match(payerAddress, /^0x[0-9a-f]{40}$/i);
const original = JSON.parse(state.jobBody ?? state.quoteBody);
assert.equal(original.serviceId, "operating-report");
assert.equal(original.input, state.input);
assert.equal(original.inputType, "csv");
assert.equal(keccak256(stringToHex(original.input)), state.quote.terms.inputHash);
if (state.jobBody) {
  assert.equal(original.orderId, state.orderId);
  assert.equal(original.fundingTxHash, state.records.funding.hash);
}

const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH ?? "/usr/bin/chromium";
const proxy = process.env.HTTPS_PROXY ? new URL(process.env.HTTPS_PROXY) : undefined;
const browser = await chromium.launch({
  ...(existsSync(executablePath) ? { executablePath } : {}),
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
  ...(proxy ? { proxy: { server: proxy.origin, ...(proxy.username ? { username: decodeURIComponent(proxy.username), password: decodeURIComponent(proxy.password) } : {}) } } : {}),
});
const blocked = [];
const rpcReads = new Set(["eth_call", "eth_blockNumber", "eth_chainId", "eth_getLogs", "eth_getCode",
  "eth_getBalance", "eth_getBlockByNumber", "eth_getBlockByHash", "eth_getTransactionByHash", "eth_getTransactionReceipt", "net_version"]);

async function openOrders(address) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.addInitScript(wallet => {
    window.ethereum = {
      isMetaMask: true,
      isConnected: () => true,
      on() {},
      removeListener() {},
      request: request => window.reportWalletRequest(request.method, wallet),
    };
  }, address);
  await context.exposeBinding("reportWalletRequest", (_source, method, wallet) => {
    if (method === "eth_chainId") return "0xabe5";
    if (method === "net_version") return "44005";
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [wallet];
    if (method === "wallet_getPermissions") return [];
    blocked.push(`wallet ${method}`);
    throw new Error("The report regression wallet cannot sign or send transactions");
  });
  await context.route("**/*", async route => {
    const request = route.request();
    if (["GET", "HEAD", "OPTIONS"].includes(request.method())) return route.continue();
    if (request.method() === "POST" && new URL(request.url()).origin === rpcOrigin) {
      let body;
      try { body = request.postDataJSON(); } catch { /* Reject malformed RPC. */ }
      const batch = Array.isArray(body) ? body : [body];
      if (batch.length && batch.every(call => rpcReads.has(call?.method))) {
        try {
          const response = await fetch(request.url(), {
            method: "POST", headers: { "content-type": "application/json" },
            body: request.postData(), redirect: "error", signal: AbortSignal.timeout(25_000),
          });
          return route.fulfill({ status: response.status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: await response.text() });
        } catch { return route.abort(); }
      }
    }
    blocked.push(`${request.method()} ${new URL(request.url()).pathname}`);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(75_000);
  await page.goto(appUrl, { waitUntil: "domcontentloaded" });
  const connect = page.getByRole("button", { name: "Connect wallet", exact: true });
  // The server-rendered button can appear before its React handler is attached.
  for (let attempt = 0; attempt < 5 && await connect.count(); attempt++) {
    await connect.click({ timeout: 10_000 });
    try { await connect.waitFor({ state: "hidden", timeout: 2_000 }); break; }
    catch (error) { if (error.name !== "TimeoutError" || attempt === 4) throw error; }
  }
  await page.getByText("CommerceKernel ready", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  return { context, page };
}

async function lookup(page, order) {
  await page.getByLabel("Order ID", { exact: true }).fill(order.orderId);
  await page.getByRole("button", { name: "Read and resume order" }).click();
}

try {
  const { page, context } = await openOrders(payerAddress);
  await lookup(page, state);
  const details = page.locator(".orderDetails");
  const status = await details.locator(".pill").innerText();
  assert(["Funded", "Delivered", "Partially accepted", "Completed"].includes(status), `Unexpected order state: ${status}`);
  await page.waitForFunction(({ payer, id, funding, quote }) => {
    const rows = JSON.parse(localStorage.getItem(`mercery:orders:${payer.toLowerCase()}`) ?? "[]");
    return rows.some(row => row.orderId === id && row.txHash?.toLowerCase() === funding.toLowerCase() && row.quoteId === quote);
  }, { payer: payerAddress, id: state.orderId, funding: state.records.funding.hash, quote: state.quote.quoteId });
  if (state.job?.outputDigest) {
    const displayedDigest = await details.locator(".detailGrid > div").filter({ hasText: /^Delivery digest/ }).locator("strong").innerText();
    assert.equal(displayedDigest, `0x${state.job.outputDigest}`);
  }
  const milestoneEnabled = await details.getByRole("button", { name: "Accept milestone", exact: true }).isEnabled();
  const finalEnabled = await details.getByRole("button", { name: "Accept final", exact: true }).isEnabled();
  if (status !== "Delivered") assert(!milestoneEnabled && !finalEnabled);
  if (status === "Delivered" && state.records.redeliver) {
    assert(!milestoneEnabled, "The accepted milestone cannot be paid again.");
    if (BigInt(state.records.redeliver.acceptanceEnd) > BigInt(Math.floor(Date.now() / 1000) + 10)) {
      assert(finalEnabled, "The payer should be able to accept the refreshed delivery before expiry.");
    }
  }
  if (state.records.accept) assert.equal(status, "Completed");
  await context.close();
  assert.deepEqual(blocked, [], "The page attempted a write or signature");
  console.log(JSON.stringify({ appUrl, orderId: state.orderId, status, milestoneEnabled, finalEnabled, walletMode: "address-only" }, null, 2));
} finally {
  await browser.close();
}
