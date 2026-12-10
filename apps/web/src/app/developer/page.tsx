import Link from "next/link";

const REFERENCES = [
  { tag: "GET", path: "/developer/openapi.json", title: "OpenAPI schema", body: "Explore the public catalog, authentication flow, durable jobs, artifact retrieval, and financial reporting routes.", href: "/developer/openapi.json", cta: "Open the schema" },
  { tag: "SH", path: "/developer/example.sh", title: "CLI example", body: "Download the minimal shell example and adapt the request signing flow to your own agent or service.", href: "/developer/example.sh", cta: "Download the example", download: true },
];

export default function DeveloperDocumentation() {
  return <div className="app">
    <header className="bar"><div className="barInner">
      <Link className="logo" href="/" aria-label="MERCERY home"><span className="logoMark" aria-hidden="true"><i /><i /><i /></span><span className="logoWord">mercery</span></Link>
      <span className="barSpacer" />
      <Link className="action outline" href="/">Open workspace</Link>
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
            <span className="method">RUN</span>
            <div><h2>Try the first calls</h2><pre className="docsCode"><code>{"bash example.sh catalog\nbash example.sh report BUSINESS_ID"}</code></pre></div>
          </section>
          <section className="docsRow">
            <span className="method">TIP</span>
            <div><h2>Amounts are exact</h2><p>The report command prompts for an active owner session token. Amounts are returned in tUSD8 base units; one tUSD8 equals 1,000,000 units.</p><Link className="docsLink" href="/">Open the MERCERY workspace <span aria-hidden>→</span></Link></div>
          </section>
        </div>
        <aside className="docsAside" aria-label="Integration summary">
          <div className="eyebrow">Integration brief</div>
          <strong>One signed request at a time.</strong>
          <p>Quotes, artifacts, receipts, and enterprise reports stay bound to the wallet and tenant that authorized them.</p>
        </aside>
      </div>
    </main>
  </div>;
}
