"use client";

import { useState, type FormEvent } from "react";

type Props = {
  apiUrl: string;
  session?: { sessionToken: string; walletAddress: string; expiresAt: string };
  owner?: string;
};

export function CommercialRunPanel({ apiUrl, session, owner }: Props) {
  const [orderId, setOrderId] = useState("");
  const [status, setStatus] = useState<Record<string, unknown>>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const authorized = Boolean(owner && session?.walletAddress.toLowerCase() === owner.toLowerCase());
  async function request(path: string, body?: unknown) {
    if (!authorized || !session || Date.parse(session.expiresAt) <= Date.now()) throw new Error("Sign in as the enterprise owner.");
    if (!/^0x[0-9a-f]{64}$/i.test(orderId)) throw new Error("Enter a valid funded order ID.");
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/v1/commercial/${orderId}${path}`, {
      method: body === undefined ? "GET" : "POST",
      cache: "no-store",
      headers: { authorization: `Bearer ${session.sessionToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message ?? data.error ?? "Commercial request failed.");
    return data;
  }

  async function action(work: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try { await work(); } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  const load = () => action(async () => { setStatus(await request("")); });
  function enroll(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void action(async () => {
      await request("", {
        expiresAt: Math.floor(Date.now() / 1000) + Number(form.get("hours")) * 3600,
        maximumUnits: String(form.get("maximum")),
        minimumMarginBps: Number(form.get("margin")),
        suppliers: String(form.get("suppliers")).split(",").map(id => id.trim()),
      });
      setStatus(await request(""));
    });
  }

  function tick(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void action(async () => {
      const acceptance = String(form.get("acceptance")).trim();
      const data = await request("/tick", {
        purchaseId: String(form.get("purchase")),
        commitment: { txHash: String(form.get("commitment")), logIndex: Number(form.get("commitIndex")) },
        ...(acceptance ? { acceptance: { txHash: acceptance, logIndex: Number(form.get("acceptIndex")) } } : {}),
      });
      setStatus(data.run);
      if (!data.saved) setNotice("The run is busy or waiting for its next checkpoint.");
    });
  }

  if (!authorized) return null;
  return <section className="card section" aria-labelledby="commercial-run-title">
    <h2 id="commercial-run-title">Commercial run</h2>
    <p>Enroll a funded order and reconcile supplier work. The normalization stage uses a committed purchase and its chain receipt. Supplier and customer acceptance stay in their wallets.</p>
    <label className="formLabel">Funded order ID
      <input className="formControl mono" value={orderId} onChange={event => { setOrderId(event.target.value.trim()); setStatus(undefined); }} />
    </label>
    <button className="action outline" type="button" disabled={busy} onClick={load}>Load commercial run</button>
    <div className="grid two section">
      <form onSubmit={enroll}>
        <h3>Approve a budget</h3>
        <label className="formLabel">Maximum cost in tUSD8 base units<input className="formControl" name="maximum" required pattern="[1-9][0-9]*" inputMode="numeric" /></label>
        <label className="formLabel">Minimum margin in basis points<input className="formControl" name="margin" type="number" min="0" max="10000" defaultValue="0" required /></label>
        <label className="formLabel">Approved supplier IDs, separated by commas<input className="formControl" name="suppliers" required /></label>
        <label className="formLabel">Authorization hours<input className="formControl" name="hours" type="number" min="1" max="24" defaultValue="12" required /></label>
        <button className="action" disabled={busy}>Enroll order</button>
      </form>
      <form onSubmit={tick}>
        <h3>Reconcile normalization purchase</h3>
        <label className="formLabel">Purchase ID<input className="formControl mono" name="purchase" required /></label>
        <label className="formLabel">Commitment transaction<input className="formControl mono" name="commitment" required /></label>
        <label className="formLabel">Commitment log index<input className="formControl" name="commitIndex" type="number" min="0" required /></label>
        <label className="formLabel">Acceptance transaction, if available<input className="formControl mono" name="acceptance" /></label>
        <label className="formLabel">Acceptance log index<input className="formControl" name="acceptIndex" type="number" min="0" /></label>
        <button className="action" disabled={busy}>Advance run</button>
      </form>
    </div>
    <div aria-live="polite">
      {notice && <p>{notice}</p>}
      {status && <p>Checkpoint {String(status.revision ?? "pending")}. Stages completed {String(status.completedStages ?? 0)} of 3.
        {status.exception ? ` Exception ${String(status.exception)}.` : ""}</p>}
    </div>
  </section>;
}
