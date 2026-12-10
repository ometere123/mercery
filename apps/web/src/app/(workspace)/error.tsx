"use client";

export default function WorkspaceError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="routeState routeError"><div className="eyebrow">Workspace unavailable</div><h1>We couldn’t load this workspace.</h1><p>The route is intact. Retry the request or return to the exchange.</p><div className="buttonRow"><button className="action" onClick={() => reset()}>Retry</button><a className="action outline" href="/exchange">Open exchange</a></div></main>;
}
