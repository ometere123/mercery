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
- Treasury, clearing, and records workspace surfaces with read-only local balance fixtures and empty local event logs. The test asserts that inspecting those surfaces sends no wallet write.

The browser suite does not contact a live wallet, API, RPC, or Aevum network and does not produce financial evidence. The report fixture is synthetic test data only; live financial flows and contract execution require separate verification. The runner uses `/usr/bin/chromium` if present, otherwise it installs Playwright's Chromium into the temporary test directory. Set `PLAYWRIGHT_EXECUTABLE_PATH` to select a local browser binary.
