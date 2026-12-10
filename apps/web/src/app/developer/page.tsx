import Link from "next/link";

export default function DeveloperDocumentation() {
  return <main className="developerPage">
    <div className="docsHeader">
      <section className="docsIntro" aria-labelledby="developer-title">
        <div className="eyebrow">Developer surface</div>
        <h1 id="developer-title">Build on the commerce layer.</h1>
        <p>Discover services and Aevum network configuration, authenticate with a wallet, and read enterprise financial records through stable, inspectable interfaces.</p>
        <div className="docsFoot"><span>Wallet-authenticated</span><span>tUSD8 · 6 decimals</span><span>Chain 44005</span></div>
      </section>
      <aside className="docsAside" aria-label="Integration summary">
        <div className="eyebrow gold">Integration brief</div>
        <strong>One signed request at a time.</strong>
        <p>Quotes, artifacts, receipts, and enterprise reports stay bound to the wallet and tenant that authorized them.</p>
      </aside>
    </div>
    <div className="docsGrid">
      <section className="docsCard">
        <div className="eyebrow">Reference</div>
        <h2>OpenAPI schema</h2>
        <p>Explore the public catalog, authentication flow, durable jobs, artifact retrieval, and financial reporting routes.</p>
        <a className="docsLink" href="/developer/openapi.json">Open the schema <span aria-hidden>↗</span></a>
      </section>
      <section className="docsCard">
        <div className="eyebrow">Runnable client</div>
        <h2>CLI example</h2>
        <p>Download the minimal shell example and adapt the request signing flow to your own agent or service.</p>
        <a className="docsLink" href="/developer/example.sh" download>Download the example <span aria-hidden>↓</span></a>
      </section>
      <section className="docsCard">
        <div className="eyebrow">Public package</div>
        <h2>Install the SDK</h2>
        <p>Use your own Aevum wallet adapter. The client verifies quotes, identities, receipts, artifacts and policy-bound financial actions.</p>
        <pre className="docsCode"><code>{'npm install @mercery/sdk viem\n// chain 44005 · tUSD8 · 6 decimals'}</code></pre>
        <a className="docsLink" href="https://www.npmjs.com/package/@mercery/sdk" rel="noreferrer">View package release <span aria-hidden>↗</span></a>
      </section>
      <section className="docsCard">
        <div className="eyebrow">Agent transport</div>
        <h2>Remote MCP</h2>
        <p>Compatible agents can inspect the public network and tenant-scoped records over Streamable HTTP. Financial writes remain wallet-signed and are not exposed as unrestricted MCP tools.</p>
        <pre className="docsCode"><code>{'https://mercery-api.delealufejoel.workers.dev/mcp\ntransport: Streamable HTTP\nprotocol: 2025-11-25'}</code></pre>
        <a className="docsLink" href="https://mercery-api.delealufejoel.workers.dev/mcp" rel="noreferrer">Open endpoint <span aria-hidden>↗</span></a>
      </section>
      <section className="docsCard">
        <div className="eyebrow">Quickstart</div>
        <h2>Try the first calls</h2>
        <pre className="docsCode"><code>{'bash example.sh catalog\nbash example.sh report BUSINESS_ID'}</code></pre>
      </section>
      <section className="docsCard">
        <div className="eyebrow">Accounting note</div>
        <h2>Amounts are exact</h2>
        <p>The report command prompts for an active owner session token. Amounts are returned in tUSD8 base units; one tUSD8 equals 1,000,000 units.</p>
        <Link className="docsLink" href="/">Open the MERCERY workspace <span aria-hidden>→</span></Link>
      </section>
    </div>
  </main>;
}
