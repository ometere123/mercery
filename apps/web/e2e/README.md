# MERCERY web browser checks

Run the responsive and mocked-wallet suite from the workspace root:

```sh
pnpm --filter @mercery/web test:e2e
```

The runner pins the free Playwright OSS package at 1.62.0 in a temporary directory outside the repository and starts a local Next.js development server with isolated mock API and RPC hosts. It uses `/usr/bin/chromium` when present; otherwise Playwright uses its installed Chromium. Set `PLAYWRIGHT_EXECUTABLE_PATH` to select a local Chromium binary.

The viewport sweep checks 320, 390, 768, 1024, and 1440 CSS pixels, all seven workspace destinations, horizontal overflow, visible control names, form labels, and page errors. The wallet scenario injects a fake EIP-1193 provider, signs the application's wallet challenge, requests signed EIP-712 terms, checks buyer-specific order IDs, and confirms checkout stops before any wallet transaction when the paid-job capability is not advertised. No live wallet, network, account, or API is used.
