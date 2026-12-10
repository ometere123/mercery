// Read-only regression. The fixture wallet exposes its address without signing.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { formatUnits } from "viem";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const fixturePath = process.env.MERCERY_REFUND_FIXTURE ?? "/tmp/mercery-continuation-refunds.json";
const appUrl = process.env.MERCERY_PUBLIC_URL ?? "https://mercery.vercel.app";
const rpcOrigin = new URL(process.env.MERCERY_RPC_URL ?? "https://rpc-test.qday.info").origin;
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const addressPattern = /^0x[0-9a-f]{40}$/i;
const hashPattern = /^0x[0-9a-f]{64}$/i;
assert.equal(fixture.chainId, 44005);
assert.match(fixture.payer, addressPattern);
assert.match(fixture.kernel, addressPattern);
assert.equal(fixture.orders.length, 2);
assert.equal(new Set(fixture.orders.map(order => order.orderId.toLowerCase())).size, 2);
for (const order of fixture.orders) {
  assert.match(order.orderId, hashPattern);
  assert.match(order.funding, hashPattern);
  assert(BigInt(order.expectedRefund) > 0n);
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
const observations = [];

async function openOrders(address) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.addInitScript(wallet => {
    window.ethereum = {
      isMetaMask: true,
      isConnected: () => true,
      on() {},
      removeListener() {},
      request: request => window.refundWalletRequest(request.method, wallet),
    };
  }, address);
  await context.exposeBinding("refundWalletRequest", (_source, method, wallet) => {
    if (method === "eth_chainId") return "0xabe5";
    if (method === "net_version") return "44005";
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [wallet];
    if (method === "wallet_getPermissions") return [];
    blocked.push(`wallet ${method}`);
    throw new Error("The refund regression wallet cannot sign or send transactions");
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

function metricUnits(text) {
  const match = text.match(/^(\d[\d,]*)(?:\.(\d{1,6}))?\s+tUSD8$/);
  assert(match, `Unexpected tUSD8 display: ${text}`);
  return BigInt(match[1].replaceAll(",", "")) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
}

try {
  const outsider = "0x0000000000000000000000000000000000000001";
  assert.notEqual(outsider, fixture.payer.toLowerCase());
  const denied = await openOrders(outsider);
  await lookup(denied.page, fixture.orders[0]);
  await denied.page.getByText(/This order belongs to another payer wallet/).waitFor();
  assert.equal(await denied.page.locator(".orderDetails").count(), 0);
  await denied.context.close();

  for (const order of fixture.orders) {
    // A fresh context keeps an earlier order or paid workflow from affecting this lookup.
    const payer = await openOrders(fixture.payer);
    await lookup(payer.page, order);
    const details = payer.page.locator(".orderDetails");
    const status = await details.locator(".pill").innerText();
    const refund = BigInt(order.expectedRefund);
    const released = BigInt(order.milestone);
    assert((order.refund ? ["Refunded"] : [released ? "Partially accepted" : "Funded", "Refunded"]).includes(status),
      `Unexpected status for ${order.orderId}: ${status}`);
    const metric = async label => metricUnits(await details.locator(".metric").filter({ hasText: label }).locator("strong").innerText());
    assert.equal(await metric("Original value"), released + refund);
    assert.equal(await metric("Released"), released);
    assert.equal(await metric("Remaining escrow"), status === "Refunded" ? 0n : refund);
    assert.equal((await details.locator(".detailGrid > div").filter({ hasText: /^Payer/ }).locator("strong").innerText()).toLowerCase(), fixture.payer.toLowerCase());
    if (order.milestoneRecipient) {
      assert.equal((await details.locator(".detailGrid > div").filter({ hasText: /^Immutable milestone recipient/ }).locator("strong").innerText()).toLowerCase(), order.milestoneRecipient.toLowerCase());
    }
    await payer.page.waitForFunction(({ payer, id }) => {
      const entries = JSON.parse(localStorage.getItem(`mercery:orders:${payer.toLowerCase()}`) ?? "[]");
      return entries.some(entry => entry.orderId.toLowerCase() === id.toLowerCase());
    }, { payer: fixture.payer, id: order.orderId });
    const saved = await payer.page.evaluate(({ payer, id }) =>
      JSON.parse(localStorage.getItem(`mercery:orders:${payer.toLowerCase()}`) ?? "[]")
        .find(entry => entry.orderId.toLowerCase() === id.toLowerCase()),
    { payer: fixture.payer, id: order.orderId });
    assert.equal(saved.txHash?.toLowerCase(), order.funding.toLowerCase());
    assert.equal(saved.quoteId?.toLowerCase(), order.quoteId.toLowerCase());
    const refundEnabled = await details.getByRole("button", { name: "Claim expired refund" }).isEnabled();
    if (status === "Refunded") assert.equal(refundEnabled, false);
    observations.push({ orderId: order.orderId, status, releasedUnits: released.toString(), expectedRefundUnits: refund.toString(),
      expectedRefundTusd8: formatUnits(refund, 6), refundEnabled });
    await payer.context.close();
  }
  assert.deepEqual(blocked, [], "The page attempted a write or wallet signature");
  console.log(JSON.stringify({ appUrl, fixturePath, nonPayerDenied: true, walletMode: "address-only", observations }, null, 2));
} finally {
  await browser.close();
}
