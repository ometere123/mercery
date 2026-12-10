import Link from "next/link";

export default function NotFound() {
  return (
    <main className="developerPage" aria-labelledby="not-found-title">
      <section className="docsIntro">
        <div className="eyebrow">404 · Route not found</div>
        <h1 id="not-found-title">That workspace does not exist.</h1>
        <p>The requested MERCERY route is not available. Return to the commerce workspace or open the developer surface.</p>
        <div className="buttonRow">
          <Link className="action" href="/">Open workspace</Link>
          <Link className="action outline" href="/developer">Developer surface</Link>
        </div>
      </section>
    </main>
  );
}
