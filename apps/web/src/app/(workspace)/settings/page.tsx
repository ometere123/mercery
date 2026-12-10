import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Settings — MERCERY", description: "Review MERCERY account, wallet, network, and data preferences." };

export default function SettingsPage() {
  return <div className="app">
    <header className="bar"><div className="barInner">
      <Link className="logo" href="/" aria-label="MERCERY home"><span className="logoMark" aria-hidden="true"><i /><i /><i /></span><span className="logoWord">mercery</span></Link>
      <nav className="tabs" aria-label="Workspace navigation"><Link className="navItem" href="/exchange">Exchange</Link><Link className="navItem" href="/orders">Orders</Link><Link className="navItem" href="/enterprise">Enterprise</Link><Link className="navItem" href="/treasury">Treasury</Link><Link className="navItem" href="/clearing">Clearing</Link><Link className="navItem" href="/records">Records</Link><Link className="navItem active" href="/settings">Settings</Link></nav>
    </div></header>
    <main className="page settingsPage">
      <div className="eyebrow">Account and preferences</div><h1>Keep the operating context <em>explicit.</em></h1><p className="pageIntro">MERCERY keeps wallet authority, network context, and retention choices visible. Operational actions remain in their dedicated workspaces.</p>
      <div className="grid two settingsGrid">
        <section className="card"><div className="sectionHeading"><h2>Wallet &amp; network</h2><span className="statusBadge good">Aevum testnet</span></div><dl className="settingsList"><div><dt>Chain</dt><dd>QDay Aevum · 44005</dd></div><div><dt>Settlement asset</dt><dd>tUSD8 · 6 decimals</dd></div><div><dt>RPC</dt><dd className="mono">rpc-test.qday.info</dd></div></dl><Link className="action outline" href="/treasury">Open treasury</Link></section>
        <section className="card"><div className="sectionHeading"><h2>Privacy &amp; recovery</h2></div><p className="muted">Wallet sessions are revocable. Durable request intents, transaction receipts, and artifact access follow the authenticated enterprise boundary.</p><div className="buttonRow"><Link className="action" href="/developer">Read integration controls</Link><Link className="action outline" href="/records">Review records</Link></div></section>
      </div>
    </main>
  </div>;
}
