"use client";

export default function RootError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="routeState routeError"><div className="eyebrow">Mercery route error</div><h1>The request did not complete.</h1><p>Retry the page. Wallet and transaction intent remain recoverable from the dedicated workspace.</p><button className="action" onClick={() => reset()}>Retry route</button></main>;
}
