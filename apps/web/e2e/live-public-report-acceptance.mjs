import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { createPublicClient, createWalletClient, decodeFunctionData, defineChain, hexToString, http } = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const [action, fixturePath] = process.argv.slice(2);
assert(process.env.MERCERY_EXECUTE_V4_REPORT === "1" && ["acceptMilestone", "acceptFinal"].includes(action));
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const abi = JSON.parse(readFileSync(new URL("../../../deployments/abis/CommerceKernel-v4.json", import.meta.url)));
const customer = privateKeyToAccount(process.env.MERCERY_CUSTOMER_PRIVATE_KEY);
assert.equal(customer.address.toLowerCase(), fixture.quote.terms.payer.toLowerCase());
const kernel = fixture.kernel.toLowerCase();
const rpc = "https://rpc-test.qday.info";
const chain = defineChain({ id: 44005, name: "Aevum", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const publicClient = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account: customer, chain, transport: http(rpc) });
assert.equal(await publicClient.getChainId(), 44005);
const proxy = process.env.HTTPS_PROXY ? new URL(process.env.HTTPS_PROXY) : undefined;
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH ?? "/usr/bin/chromium",
  args: ["--no-sandbox"],
  ...(proxy ? { proxy: { server: proxy.origin, ...(proxy.username ? { username: decodeURIComponent(proxy.username) } : {}),
    ...(proxy.password ? { password: decodeURIComponent(proxy.password) } : {}) } } : {})
});
let writeHash;
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.exposeBinding("__merceryAcceptanceWallet", async (_source, { method, params = [] }) => {
    if (method === "eth_chainId") return "0xabe5";
    if (method === "eth_accounts" || method === "eth_requestAccounts") return [customer.address];
    if (method === "personal_sign") {
      assert.equal(String(params[1]).toLowerCase(), customer.address.toLowerCase());
      const message = hexToString(params[0]);
      assert.match(message, /MERCERY/i);
      return customer.signMessage({ message });
    }
    if (method === "eth_sendTransaction") {
      assert(!writeHash, "Only one wallet transaction is permitted per run.");
      const [tx] = params;
      assert.equal(tx.from.toLowerCase(), customer.address.toLowerCase());
      assert.equal(tx.to.toLowerCase(), kernel);
      assert.equal(BigInt(tx.value ?? 0), 0n);
      const decoded = decodeFunctionData({ abi, data: tx.data });
      assert.equal(decoded.functionName, action);
      assert.deepEqual(decoded.args, [fixture.orderId]);
      writeHash = await wallet.sendTransaction({ to: tx.to, data: tx.data });
      return writeHash;
    }
    throw Error(`Unsupported wallet request ${method}`);
  });
  await context.addInitScript(() => {
    window.ethereum = { request: args => window.__merceryAcceptanceWallet(args), on() {}, removeListener() {} };
  });
  await context.route(`${rpc}/**`, async route => {
    const request = route.request();
    const response = await fetch(request.url(), { method: request.method(),
      headers: { "content-type": "application/json" }, body: request.postData() ?? undefined });
    await route.fulfill({ status: response.status, contentType: "application/json",
      headers: { "access-control-allow-origin": "*" }, body: await response.text() });
  });
  const page = await context.newPage();
  await page.goto(process.env.MERCERY_PUBLIC_URL ?? "https://mercery.vercel.app");
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Sign out" }).waitFor({ timeout: 60000 });
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  await page.getByLabel("Order ID", { exact: true }).fill(fixture.orderId);
  await page.getByRole("button", { name: "Read and resume order" }).click();
  const label = action === "acceptMilestone" ? /Accept milestone/ : /Accept final/;
  await page.getByRole("button", { name: label }).click({ timeout: 120000 });
  for (let i = 0; !writeHash && i < 120; i++) await new Promise(resolve => setTimeout(resolve, 500));
  assert(writeHash, "The app did not request the expected transaction.");
  console.log(JSON.stringify({ action, orderId: fixture.orderId, hash: writeHash }));
  const receipt = await publicClient.waitForTransactionReceipt({ hash: writeHash, confirmations: 2 });
  assert.equal(receipt.status, "success");
  assert.equal((await publicClient.getBlock({ blockNumber: receipt.blockNumber })).hash, receipt.blockHash);
} finally { await browser.close(); }
