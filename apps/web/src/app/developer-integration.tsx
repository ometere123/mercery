"use client";

import { useEffect, useRef, useState } from "react";
import { fetchFinancialExport } from "./financial-export";

type Props = {
  apiUrl: string;
  enterprise?: { id: number | bigint; owner: string };
  session?: { walletAddress: string; sessionToken: string; expiresAt: string };
};

export function DeveloperIntegration({ apiUrl, enterprise, session }: Props) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const owner = enterprise?.owner.toLowerCase();
  const businessId = Number(enterprise?.id);
  const token = session?.sessionToken;
  const expiresAt = session?.expiresAt;
  const authorized = Boolean(owner && session?.walletAddress.toLowerCase() === owner && token && Date.parse(expiresAt ?? "") > Date.now());

  useEffect(() => {
    setNotice("");
    setBusy(false);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [apiUrl, businessId, owner, token, expiresAt]);

  async function download() {
    if (!authorized || !token || pending.current || Date.parse(expiresAt ?? "") <= Date.now()) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setNotice("");
    try {
      const result = await fetchFinancialExport(apiUrl, businessId, token, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `mercery-enterprise-${businessId}-financial-export.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(result.coverage.signedRecordsComplete && !result.coverage.reportMayBeCapped ?
        "Financial export downloaded." : "Financial export downloaded. Worker limits may exclude older records or journal lines.");
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "Financial export failed.");
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false); }
    }
  }

  return <section className="card section" aria-label="Developer integration">
    <h2>Developer integration</h2>
    <div className="evidence">
      <a href="/developer/openapi.json">OpenAPI schema</a>
      <a href="/developer/example.sh" download>Download CLI example</a>
    </div>
    {enterprise && <button type="button" className="action outline" disabled={!authorized || busy} onClick={download}>
      {busy ? "Preparing export…" : "Download enterprise financial export"}
    </button>}
    {!authorized && <p>Select an enterprise and sign in with its owner wallet to export financial records.</p>}
    <p role="status">{notice}</p>
  </section>;
}
