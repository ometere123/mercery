# @mercery/sdk

TypeScript SDK for wallet-authorized Mercery commerce on QDay Aevum.

Typed TypeScript client for Mercery’s wallet-authenticated Aevum commerce API and CommerceKernel.

```sh
npm install @mercery/sdk viem
```

The SDK verifies chain 44005, tUSD8 terms, EIP-712 quotes, canonical receipts, protected artifacts, treasury actions, owner approvals, purchase recovery, and atomic clearing. It never receives or stores private keys: provide a wallet adapter implementing `Signer` and a viem `PublicClient`.

Provider-owned wallets can sign terms for a separate customer payer with `signProviderQuote`. Enterprise registration uses the public `registerBusinessForSelf` contract method.

```ts
import { Mercery, chain } from "@mercery/sdk";

const mercery = new Mercery({ apiUrl: "https://mercery-api.delealufejoel.workers.dev", publicClient, signer });
await mercery.verifyNetwork();
await mercery.authenticate();
const catalog = await mercery.services();
```

Amounts are integer tUSD8 base units (six decimals). Financial writes require the connected wallet signature or a bounded on-chain operator already authorized by the enterprise owner.

See the [API documentation](https://mercery.vercel.app/developer) and [OpenAPI schema](https://mercery.vercel.app/developer/openapi.json).
