"use client";

import { useEffect, useMemo, useState } from "react";
import { createPublicClient, createWalletClient, custom, formatUnits, http, keccak256, stringToHex } from "viem";
import { addresses, chain, explorerAddress, formatTusd8, kernelAbi, tokenAbi } from "@mercery/protocol";

declare global { interface Window { ethereum?: { request(args: { method: string; params?: unknown[] }): Promise<unknown> } } }
type Service = { id: string; business: string; businessId: number; name: string; version: string; priceUnits: string; price: string; description: string; input: string; output: string };

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "";
const publicClient = createPublicClient({ chain, transport: http(process.env.NEXT_PUBLIC_RPC_URL ?? chain.rpcUrls.default.http[0]) });

export default function Home() {
  const [tab, setTab] = useState("Exchange");
  const [account, setAccount] = useState<`0x${string}`>();
  const [networkOk, setNetworkOk] = useState(false);
  const [tokenBalance, setTokenBalance] = useState<bigint>(0n);
  const [gasBalance, setGasBalance] = useState<bigint>(0n);
  const [services, setServices] = useState<Service[]>([]);
  const [reportInput, setReportInput] = useState("date,category,amount,description\n2026-12-01,Sales,125.00,Invoice 1\n2026-12-02,Sales,125.00,Invoice 1\n2026-12-03,Costs,40.00,Hosting");
  const [report, setReport] = useState<Record<string, unknown>>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const connect = async () => {
    if (!window.ethereum) { setNotice("No injected wallet detected. Explore mode remains available; use an EVM wallet on Aevum 44005 to sign."); return; }
    const client = createWalletClient({ chain, transport: custom(window.ethereum) });
    const [address] = await client.requestAddresses();
    const chainId = await client.getChainId();
    setAccount(address); setNetworkOk(chainId === chain.id);
    if (chainId !== chain.id) setNotice(`Connected to chain ${chainId}. Switch to QDay Aevum Testnet (${chain.id}) before signing.`);
    await refresh(address);
  };

  const refresh = async (address = account) => {
    if (!address) return;
    try { setTokenBalance(await publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [address] })); setGasBalance(await publicClient.getBalance({ address })); } catch { setNotice("Aevum reads are temporarily unavailable; no financial action was assumed successful."); }
  };

  useEffect(() => { fetch(`${apiUrl}/v1/services`).then(r => r.json()).then(body => setServices(body.services ?? [])).catch(() => setServices([])); }, []);
  useEffect(() => { if (account) { const timer = setInterval(() => refresh(), 15000); return () => clearInterval(timer); } }, [account]);

  const action = async (fn: () => Promise<string>) => { setBusy(true); setNotice(""); try { const hash = await fn(); setNotice(`Submitted ${hash.slice(0, 10)}… — receipt verification is still pending.`); await publicClient.waitForTransactionReceipt({ hash: hash as `0x${string}` }); setNotice(`Confirmed on Aevum: ${hash}`); await refresh(); } catch (error) { setNotice(error instanceof Error ? error.message : "Transaction failed; state was not reported as complete."); } finally { setBusy(false); } };

  const runReport = async () => { setBusy(true); setNotice(""); try { const response = await fetch(`${apiUrl}/v1/jobs/report`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input: reportInput, inputType: "csv", ownerAddress: account ?? "public-sample" }) }); const body = await response.json(); if (!response.ok) throw new Error(body.message ?? "service failed"); setReport(body.artifact); setNotice(`Deterministic service completed. Output digest ${String(body.artifact.outputDigest).slice(0, 16)}…`); } catch (error) { setNotice(error instanceof Error ? error.message : "Service unavailable"); } finally { setBusy(false); } };

  const providerAddress = (process.env.NEXT_PUBLIC_BUSINESS_A_OWNER ?? "") as `0x${string}`;
  const quoteId = process.env.NEXT_PUBLIC_DEMO_QUOTE_ID;
  const orderId = useMemo(() => keccak256(stringToHex("mercery-demo-order-v1")), []);

  const fundDemoOrder = async () => { if (!window.ethereum || !account || !quoteId || !networkOk) { setNotice("Connect the designated customer wallet on Aevum and load a published quote before funding."); return; } const client = createWalletClient({ chain, transport: custom(window.ethereum) }); await action(async () => { const approval = await client.writeContract({ address: addresses.token, abi: tokenAbi, functionName: "approve", args: [addresses.kernel, 120000n], account }); await publicClient.waitForTransactionReceipt({ hash: approval }); return client.writeContract({ address: addresses.kernel, abi: kernelAbi, functionName: "fundOrder", args: [quoteId as `0x${string}`, orderId], account }); }); };

  return <div className="shell">
    <aside className="sidebar"><div className="brand"><span className="mark">M</span>MERCERY</div><nav>{["Exchange", "Orders", "Enterprise", "Treasury", "Clearing", "Records", "Developer"].map(item => <button key={item} className={`navItem ${tab === item ? "active" : ""}`} onClick={() => setTab(item)}>{item}</button>)}</nav><div className="sidebarFoot">Aevum testnet only<br />tUSD8 has no redeemable value.<br /><br />Common demonstration control is disclosed; businesses are separate on-chain accounts.</div></aside>
    <main className="main">
      <header className="topbar"><div><div className="eyebrow">Commercial network · {tab}</div></div><div style={{ display: "flex", gap: 10, alignItems: "center" }}><span className="testnet">QDay Aevum · 44005</span><button className="wallet" onClick={connect}>{account ? `${account.slice(0, 6)}…${account.slice(-4)}` : "Connect wallet"}</button></div></header>
      {notice && <div className="notice" role="status" style={{ marginBottom: 18 }}>{notice}</div>}
      <section className="hero"><div className="heroCopy"><div className="eyebrow">Trade · Recover · Clear</div><h1>Useful work with financial memory.</h1><p>MERCERY coordinates real digital services, protects the identity of a purchase across retries, and lets consenting businesses clear accepted debts atomically on QDay Aevum.</p><div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 23 }}><button className="action" onClick={() => document.getElementById("services")?.scrollIntoView({ behavior: "smooth" })}>Explore services</button><button className="action outline" onClick={() => setTab("Records")}>View evidence</button></div></div><div className="heroCard"><div><div className="eyebrow" style={{ color: "#e9bd66" }}>Live network status</div><h2 style={{ color: "#fff", marginTop: 12 }}>Aevum is the source of truth.</h2><p>Every confirmed financial effect below is checked against the canonical tUSD8 token and the deployed kernel. Pending hashes never appear as completed.</p></div><div className="networkBox"><div className="status"><span className={`dot ${networkOk ? "" : "off"}`} />{networkOk ? "Wallet on Aevum 44005" : "Connect wallet to sign"}</div><div>tUSD8 balance · <strong>{formatTusd8(tokenBalance)}</strong></div><div>Gas balance · <strong>{formatUnits(gasBalance, 18)} tQDAY</strong></div></div></div></section>
      <section className="section grid three"><div className="card"><div className="eyebrow">01 · Trade</div><h3>Compose a service</h3><p>Versioned terms bind payer, provider, input commitment, price, deadline and milestone recipients.</p></div><div className="card"><div className="eyebrow">02 · Recover</div><h3>Resume one purchase</h3><p>Idempotent purchase identity and contract uniqueness prevent a lost response from becoming a second debit.</p></div><div className="card"><div className="eyebrow">03 · Clear</div><h3>Settle reciprocal debt</h3><p>Owners consent to exact obligations; the kernel derives net positions and reverts atomically on any failure.</p></div></section>
      <section className="section" id="services"><div style={{ display: "flex", justifyContent: "space-between", alignItems: "end", gap: 12, marginBottom: 14 }}><div><div className="eyebrow">Service exchange</div><h2>Buy inspectable digital work</h2></div><span className="footnote">Prices are base-unit tUSD8 terms.</span></div><div className="grid three">{services.length ? services.map(service => <article className="card serviceCard" key={service.id}><div className="serviceTag">Business {service.businessId} · {service.business}</div><h3>{service.name}</h3><p>{service.description}</p><div className="footnote">Input: {service.input}<br />Output: {service.output}</div><div className="serviceMeta"><span className="price">{service.price}</span><button className="action outline" onClick={() => setTab("Orders")}>Review terms</button></div></article>) : <div className="card"><p>Catalog is loading from the coordination API.</p></div>}</div></section>
      <section className="section grid two"><div className="card"><div className="eyebrow">Real service runtime</div><h2>Run an operating report</h2><p>Try the deterministic worker with your own bounded CSV. Duplicate rows are removed by exact row identity and every output is hashed.</p><textarea value={reportInput} onChange={e => setReportInput(e.target.value)} rows={6} style={{ width: "100%", border: "1px solid var(--line)", borderRadius: 10, padding: 12, resize: "vertical" }} aria-label="CSV input" /><button className="action" style={{ marginTop: 12 }} disabled={busy} onClick={runReport}>{busy ? "Running…" : "Run report"}</button>{report && <div style={{ marginTop: 14 }}><div className="metric"><span>Rows / duplicates removed</span><strong>{String(report.rowCount)} / {String(report.duplicateRowsRemoved)}</strong></div><div className="metric"><span>Total</span><strong>{(Number(report.totalCents) / 100).toFixed(2)}</strong></div><div className="artifact">{JSON.stringify({ inputDigest: report.inputDigest, outputDigest: report.outputDigest, totalsByCategory: report.totalsByCategory }, null, 2)}</div></div>}</div><div className="card"><div className="eyebrow">Customer funding</div><h2>Fund a quoted order</h2><p>Funding requires the exact approved quote, an allowance to the kernel, and a wallet on chain 44005. The contract—not this screen—creates the escrow liability.</p><div className="metric"><span>Designated provider</span><strong>{providerAddress ? `${providerAddress.slice(0, 8)}…` : "Published after deployment"}</strong></div><div className="metric"><span>Demo quote</span><strong>{quoteId ? `${quoteId.slice(0, 10)}…` : "Not configured"}</strong></div><div className="metric"><span>Order amount</span><strong>0.120000 tUSD8</strong></div><button className="action" disabled={busy || !quoteId} onClick={fundDemoOrder}>Approve & fund exact order</button><div className="footnote" style={{ marginTop: 10 }}>The demo fixture is scaled from the specification’s 1.20 tUSD8 reference to 0.12 tUSD8 so the public evidence fits one faucet-funded token.</div></div></section>
      <section className="section grid two"><div className="card"><div className="eyebrow">How a payment recovers</div><div className="steps"><div className="step"><div><h3>Quote</h3><p>The provider commits exact terms and a unique salt.</p></div></div><div className="step"><div><h3>Fund once</h3><p>Allowance and escrow event are verified before work begins.</p></div></div><div className="step"><div><h3>Retry safely</h3><p>A dropped response is reconciled by order ID and receipt, never by charging again.</p></div></div></div></div><div className="card"><div className="eyebrow">Public evidence</div><h2>Inspect the release</h2><p>Source, network facts and transaction receipts are part of the product. Evidence separates fixtures, pending effects, confirmed effects and finality policy.</p><div className="evidence"><a href={explorerAddress(addresses.token)} target="_blank" rel="noreferrer">Canonical tUSD8</a><a href={explorerAddress(addresses.kernel)} target="_blank" rel="noreferrer">Kernel contract</a><a href={`${apiUrl || "https://replace-with-cloudflare-worker.workers.dev"}/v1/evidence`} target="_blank" rel="noreferrer">Evidence API</a><a href="https://faucet.qday.info" target="_blank" rel="noreferrer">Official faucet</a></div><p className="footnote" style={{ marginTop: 22 }}>No post-quantum claim: the current wallet layer is classical ECDSA. Testnet tokens carry no real-money value.</p></div></section>
      <footer className="section footnote">MERCERY is a challenge-window testnet prototype. Common demonstration control is disclosed. It is not a lender, regulated clearing house, or guarantee of collection.</footer>
    </main>
  </div>;
}

