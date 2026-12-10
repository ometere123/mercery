// Fetch examples for browsers and Node 20+. No SDK or wallet key is needed.
const productionWorker = "https://mercery-api.delealufejoel.workers.dev";
const addressPattern = /^0x[0-9a-f]{40}$/i;
const hashPattern = /^0x[0-9a-f]{64}$/i;
const identifierPattern = /^[A-Za-z0-9:_-]{1,256}$/;
const keyPattern = /^[A-Za-z0-9._:-]{8,128}$/;

export function examples(origin = productionWorker) {
  const url = new URL(origin);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))) throw new Error("Use a bare trusted HTTPS Worker origin.");
  async function send(path, { token, body, key } = {}) {
    const response = await fetch(url.origin + path, {
      method: body === undefined ? "GET" : "POST", body, redirect: "error", cache: "no-store",
      credentials: "omit", signal: AbortSignal.timeout(35_000),
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(key ? { "Idempotency-Key": key } : {}) },
    });
    const value = await response.json();
    if (!response.ok) throw new Error(`Worker request failed (HTTP ${response.status})`);
    return { value, status: response.status };
  }
  return {
    catalog: async () => (await send("/v1/services")).value,
    async login(address, signMessage) {
      if (!addressPattern.test(address) || typeof signMessage !== "function") throw new Error("A wallet address and signer are required.");
      const { value: challenge } = await send("/v1/auth/challenge", { body: JSON.stringify({ address }) });
      if (!identifierPattern.test(challenge.challengeId) ||
          challenge.message !== `MERCERY login\nAddress: ${address.toLowerCase()}\nChain: 44005\nChallenge: ${challenge.challengeId}` ||
          !(Date.parse(challenge.expiresAt) > Date.now())) throw new Error("Worker challenge does not match the selected wallet or chain.");
      const signature = await signMessage(challenge.message);
      const { value: session } = await send("/v1/auth/verify", { body: JSON.stringify({ address, challengeId: challenge.challengeId, signature }) });
      if (session.walletAddress?.toLowerCase() !== address.toLowerCase() || !(Date.parse(session.expiresAt) > Date.now()) ||
          typeof session.sessionToken !== "string" || !session.sessionToken) throw new Error("Worker returned an invalid wallet session.");
      return session;
    },
    async replayPaidJob(token, submission) {
      if (!token || !keyPattern.test(submission.key) || typeof submission.body !== "string") throw new Error("A wallet session and persisted request are required.");
      return send("/v1/jobs/service", { token, body: submission.body, key: submission.key });
    },
    async recoverOrder(token, orderId) {
      if (!token || !hashPattern.test(orderId)) throw new Error("A wallet session and bytes32 order ID are required.");
      return (await send(`/v1/orders/${orderId}/workflow`, { token })).value;
    },
    async retrieveArtifact(token, artifactId) {
      if (!token || !identifierPattern.test(artifactId)) throw new Error("A wallet session and artifact ID are required.");
      const { value } = await send(`/v1/artifacts/${encodeURIComponent(artifactId)}`, { token });
      if (value.artifactId !== artifactId) throw new Error("Unexpected artifact identity.");
      if (typeof value.content === "string") {
        const bytes = new TextEncoder().encode(value.content);
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), x => x.toString(16).padStart(2, "0")).join("");
        if (digest !== value.digest) throw new Error("Artifact content failed SHA-256 verification.");
      }
      return value;
    },
    async financialReport(token, businessId) {
      if (!token || !Number.isSafeInteger(businessId) || businessId < 1) throw new Error("An owner session and enterprise ID are required.");
      const { value } = await send(`/v1/financial/report?businessId=${businessId}`, { token });
      if (value.businessId !== businessId) throw new Error("Unexpected enterprise identity.");
      return value;
    },
  };
}

export function paidJobSubmission({ orderId, fundingTxHash, serviceId, input, inputType }) {
  if (!hashPattern.test(orderId) || !hashPattern.test(fundingTxHash) ||
      !["operating-report", "normalize-csv", "assurance-check"].includes(serviceId) ||
      typeof input !== "string" || input.length === 0 || !["csv", "json"].includes(inputType) ||
      (serviceId === "assurance-check" && inputType !== "json")) throw new Error("Provide the original paid order, receipt, and input.");
  // Persist these exact strings before sending anything to the Worker.
  return { key: `service-${orderId.slice(2).toLowerCase()}`, body: JSON.stringify({ orderId, fundingTxHash, serviceId, input, inputType }) };
}
