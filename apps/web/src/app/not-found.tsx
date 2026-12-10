import Link from "next/link";

export default function NotFound() {
  return (
    <div className="app">
      <header className="bar"><div className="barInner">
        <Link className="logo" href="/" aria-label="Mercery home"><span className="logoMark" aria-hidden="true"><i /><i /><i /></span><span className="logoWord">Mercery</span></Link>
      </div></header>
      <main className="page notFound" aria-labelledby="not-found-title">
        <div className="bigCode" aria-hidden="true">404</div>
        <div className="eyebrow">Route not found</div>
        <h1 id="not-found-title">That workspace does not exist.</h1>
          <p>The requested Mercery route is not available. Return to the public product page or open the commerce workspace.</p>
        <div className="buttonRow">
          <Link className="action" href="/exchange">Open workspace</Link>
          <Link className="action outline" href="/">Product overview</Link>
        </div>
      </main>
    </div>
  );
}
