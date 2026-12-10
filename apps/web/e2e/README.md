# MERCERY web browser checks

Run the responsive and mocked-wallet suite from the workspace root:

```sh
pnpm --filter @mercery/web test:e2e
```

The runner pins the free Playwright OSS package at 1.62.0 in a temporary directory outside the repository and starts a local Next.js development server with isolated mock API and RPC hosts. It uses `/usr/bin/chromium` when present; otherwise it installs Chromium into the same temporary directory. Set `PLAYWRIGHT_EXECUTABLE_PATH` to select a local browser binary.

The browser suite runs the local Next.js app against intercepted API/RPC hosts and an injected fake EIP-1193 wallet. It covers:

- 320, 390, 768, 1024, and 1440 CSS pixel viewports across all seven workspaces, including horizontal overflow, named visible controls, labelled fields, and page errors.
- Wallet challenge/session gating, including rejection of expired sessions before quote, report, or protected recovery requests.
- Signed quote validation where service, exact input, authenticated payer, dynamic catalog price, EIP-712 digest, and buyer order identity are checked against local mock responses.
- A durable unpriced report retry using the same idempotency key, one mock job, protected artifact retrieval, and recovery again after a page reload.
- Completed paid-service recovery responses with no top-level `artifactUrl`: the UI selects the JSON result descriptor from either the job's `artifacts` list or nested `result.artifacts`, fetches that private object, and rejects a descriptor whose SHA-256 digest does not match the returned artifact bytes.
- Public treasury reads, active clearing refresh, and decoded event-log loading with empty local chain logs; these inspections must not send wallet writes.
- Authenticated enterprise-owner operations: capability checks send the wallet session, supplier/service approval and operator grants submit decoded contract calldata, and treasury deposit/withdraw submit an exact token allowance followed by the selected vault calls against mocked successful receipts.
- Tenant-scoped financial report loading: the owner session is sent to the financial head, records, and report routes; balanced tUSD8 totals render, and journal signing remains gated until an eligible canonical event is selected.
- Durable owner-approval proposal recovery: the approval inbox restores the original supplier, purchase amount, and exact committed input into the clearing form.

The browser suite does not contact a live wallet, API, RPC, or Aevum network and does not produce financial evidence. Wallet writes and successful receipts in the owner-action test are deterministic mocks; they verify rendered flows, authenticated requests, and exact submitted calldata, not on-chain effects. The report and approval fixtures are synthetic test data. The browser suite does not prove a supplier job was executed or recovered from a live API, nor does it sign and persist a financial journal record against a real receipt. The runner uses `/usr/bin/chromium` if present, otherwise it installs Playwright's Chromium into the temporary test directory. Set `PLAYWRIGHT_EXECUTABLE_PATH` to select a local browser binary.
