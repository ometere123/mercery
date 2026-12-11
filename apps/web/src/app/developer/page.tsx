import Link from "next/link";
import type { Metadata } from "next";
import { WorkspaceApp } from "../workspace-app";

export const metadata: Metadata = { title: "Developer | Mercery", description: "Integrate with the Mercery SDK, REST API, OpenAPI schema, and remote MCP transport." };

const REFERENCES = [
  { tag: "GET", path: "/developer/openapi.json", title: "OpenAPI schema", body: "Explore the public catalog, authentication flow, durable jobs, artifact retrieval, and financial reporting routes.", href: "/developer/openapi.json", cta: "Open the schema" },
  { tag: "SH", path: "/developer/example.sh", title: "CLI example", body: "Download the minimal shell example and adapt the request signing flow to your own agent or service.", href: "/developer/example.sh", cta: "Download the example", download: true },
];

export default function DeveloperDocumentation() {
  return <>
  <div className="app">
    <header className="bar"><div className="barInner">
      <Link className="logo" href="/" aria-label="Mercery home"><span className="logoMark" aria-hidden="true"><i /><i /><i /></span><span className="logoWord">Mercery</span></Link>
      <span className="barSpacer" />
      <Link className="action outline" href="/exchange">Open workspace</Link>
    </div></header>
    <main className="page docs">
      <section className="docsHero" aria-labelledby="developer-title">
        <div className="eyebrow">Developer surface</div>
        <h1 id="developer-title">Build on the <em>commerce layer.</em></h1>
        <p>Discover services and Aevum network configuration, authenticate with a wallet, and read enterprise financial records through stable, inspectable interfaces.</p>
        <div className="docsFoot"><span>Wallet-authenticated</span><span>tUSD8 · 6 decimals</span><span>Chain 44005</span></div>
      </section>
      <div className="docsLayout">
        <div className="docsMain">
          {REFERENCES.map(item => <section className="docsRow" key={item.path}>
            <span className="method">{item.tag}</span>
            <div><h2>{item.title}</h2><p>{item.body}</p><a className="docsLink" href={item.href} download={item.download}>{item.cta} <span aria-hidden>{item.download ? "↓" : "↗"}</span></a></div>
          </section>)}
          <section className="docsRow">
            <span className="method">NPM</span>
            <div><h2>Install the public packages</h2><p>Use your own Aevum wallet adapter. The client verifies quotes, identities, receipts, artifacts, and policy-bound financial actions.</p><pre className="docsCode"><code>{"npm install @mercery/protocol@0.2.0 @mercery/sdk@0.2.0 viem\n// chain 44005 · tUSD8 · 6 decimals"}</code></pre><div className="evidence"><a className="docsLink" href="https://www.npmjs.com/package/@mercery/protocol/v/0.2.0" rel="noreferrer">Protocol 0.2.0 ↗</a><a className="docsLink" href="https://www.npmjs.com/package/@mercery/sdk/v/0.2.0" rel="noreferrer">SDK 0.2.0 ↗</a></div><p className="footnote">Both packages were installed anonymously from registry.npmjs.org in a clean consumer project and their exported functions were exercised.</p></div>
          </section>
          <section className="docsRow">
            <span className="method">MCP</span>
            <div><h2>Remote agent transport</h2><p>Compatible agents can inspect the public network and tenant-scoped records over Streamable HTTP. Financial writes remain wallet-signed and are not exposed as unrestricted MCP tools.</p><pre className="docsCode"><code>{"https://mercery-api.delealufejoel.workers.dev/mcp\ntransport: Streamable HTTP\nprotocol: 2025-11-25"}</code></pre><a className="docsLink" href="https://mercery-api.delealufejoel.workers.dev/mcp" rel="noreferrer">Open endpoint <span aria-hidden>↗</span></a></div>
          </section>
          <section className="docsRow">
            <span className="method">RUN</span>
            <div><h2>Try the first calls</h2><pre className="docsCode"><code>{"bash example.sh catalog\nbash example.sh report BUSINESS_ID"}</code></pre></div>
          </section>
          <section className="docsRow">
            <span className="method">TIP</span>
            <div><h2>Amounts are exact</h2><p>The report command prompts for an active owner session token. Amounts are returned in tUSD8 base units; one tUSD8 equals 1,000,000 units.</p><Link className="docsLink" href="/exchange">Open the Mercery workspace <span aria-hidden>→</span></Link></div>
          </section>
        </div>
        <aside className="docsAside" aria-label="Integration summary">
          <div className="eyebrow">Integration brief</div>
          <strong>One signed request at a time.</strong>
          <p>Quotes, artifacts, receipts, and enterprise reports stay bound to the wallet and tenant that authorized them.</p>
        </aside>
      </div>
    </main>
  </div>
  <WorkspaceApp initialWorkspace="Developer" />
  </>;
}
