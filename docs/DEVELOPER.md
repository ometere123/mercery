# Developer integration

The web app serves the integration guide at `/developer`, the OpenAPI document at `/developer/openapi.json`, and a Bash and curl example at `/developer/example.sh`. The schema covers public and authenticated developer routes in the Worker.

The operational application uses native Next.js routes: `/exchange`, `/orders`, `/enterprise`, `/treasury`, `/clearing`, `/records`, and `/settings`. The root `/` is a public landing page; it does not initiate wallet operations. `/developer` combines the public integration guide with the authenticated live capability checks from the operational workspace. Order and service deep links are available at `/orders/[orderId]` and `/exchange/[serviceId]`.

From a repository checkout:

```bash
bash apps/web/public/developer/example.sh catalog
bash apps/web/public/developer/example.sh report 1
```

Set `MERCERY_API_URL` for a local Worker. The report command prompts for the owner session token without echoing it. An automated client can provide `MERCERY_SESSION_TOKEN` through its secret environment.

## Wallet sessions

POST the wallet address to `/v1/auth/challenge`. Sign the returned `message` exactly as received using EIP-191 message signing. POST the address, challenge ID and signature to `/v1/auth/verify`. Use the returned session token as an Authorization bearer token until its expiry. Keep the token out of URLs, logs and exports. The Worker checks the session and on-chain enterprise owner on every financial read.

## Financial export

The report contains journal totals, account and category totals, and references to source transactions. Amounts are decimal strings in base units. A value of `10000` represents 0.01 tUSD8. The signed records endpoint returns at most 250 records, newest first. The report is capped at 10,000 journal lines. Export consumers should check the coverage flags before treating the artifact as a complete history.

The web workspace can mount `DeveloperIntegration` from `apps/web/src/app/developer-integration.tsx` with the trusted Worker base URL, selected enterprise (`id`, `owner`) and existing wallet session. The component reads the decision head before and after retrieving the records and report and refuses inconsistent snapshots. The export excludes session credentials. The standalone developer guide is available independently of this workspace mount.

## Programmatic examples

The OpenAPI document describes the Worker route contract, including orders and supplier workflow recovery, financial records, owner approvals, transaction tracking, commercial enrollment and the external service registry. The deployed Worker may lag the source. Check the deployment before relying on a route or response field. Internal finance import endpoints are outside the developer API.

The [Fetch example](/workspace/apps/web/public/developer/example.mjs) runs with Node 20 or later or in a browser on an origin allowed by the Worker:

```sh
node --input-type=module -e '
  import { examples } from "./apps/web/public/developer/example.mjs";
  console.log(await examples().catalog());
'
```

For an owner report in Node, place an existing owner session token in the process secret environment and use:

```sh
MERCERY_BUSINESS_ID=1 node --input-type=module -e '
  import { examples } from "./apps/web/public/developer/example.mjs";
  const report = await examples().financialReport(
    process.env.MERCERY_SESSION_TOKEN, Number(process.env.MERCERY_BUSINESS_ID)
  );
  console.log(JSON.stringify(report, null, 2));
'
```

In a browser, call the wallet only in response to the user's sign-in action. This example uses the wallet's EIP-1193 provider. Keep the returned session in memory:

```js
import { examples } from "/developer/example.mjs";

export async function signIn() {
  const api = examples();
  const [address] = await window.ethereum.request({ method: "eth_requestAccounts" });
  return api.login(address, message => {
    const hex = "0x" + Array.from(new TextEncoder().encode(message),
      byte => byte.toString(16).padStart(2, "0")).join("");
    return window.ethereum.request({ method: "personal_sign", params: [hex, address] });
  });
}
```

For a paid workflow, verify the signed quote against the V4 kernel and the original input hash, then fund from the payer wallet and wait for a canonical successful receipt. Generate the job submission with `paidJobSubmission({ orderId, fundingTxHash, serviceId, input, inputType })`. Save both returned strings in your private application store before calling `replayPaidJob(session.sessionToken, submission)`. A timeout or HTTP 202 is a reason to recover the existing job. Replay the same bytes and key from the same wallet or read `recoverOrder(session.sessionToken, orderId)`. Keep the original remedy and acceptance actions tied to that order. Retrieve protected outputs with `retrieveArtifact` and independently compare delivery and funding receipts to the contract. The example verifies raw artifact content when the Worker returns it as a string.

For external provider manifests and prepared wallet calldata, see [EXTERNAL-SERVICES.md](/workspace/docs/EXTERNAL-SERVICES.md).

## TypeScript SDK and external services

The public packages are available without workspace access:

```bash
npm install @mercery/protocol@0.2.0 @mercery/sdk@0.2.0 viem
```

- [@mercery/protocol 0.2.0](https://www.npmjs.com/package/@mercery/protocol/v/0.2.0)
- [@mercery/sdk 0.2.0](https://www.npmjs.com/package/@mercery/sdk/v/0.2.0)

Anonymous registry metadata, tarball resolution, clean installation, and exported-function checks passed from an isolated consumer project on 2026-12-11. The packages do not require monorepo paths or workspace symlinks.

`packages/sdk` is the reusable programmatic integration layer. It requires a caller-supplied Aevum wallet adapter and public RPC client; it does not choose an AI provider or hold keys. `Mercery.authenticate()` signs the exact Worker challenge, while `verifyNetwork()` checks chain 44005, six-decimal tUSD8, the active kernel, and Worker health. `requestQuote()` verifies payer, input, price, deadline, EIP-712 digest, signer authority, service permission, and recipient permission before a caller can fund. `fund()` persists a caller-owned order identity before approval/broadcast and returns recovery instead of creating a second commitment when the order already exists.

The SDK also exposes treasury deposits/withdrawals, policy approvals, durable service/purchase jobs, artifact byte verification, clearing proposal/approval/execution, immutable external service manifests, provider calldata preparation, delivery confirmation, and participant-scoped artifact retrieval. See `packages/sdk/examples/agents.ts` for two independently configured wallet processes. The public evidence run is `evidence/v4-external-agents-2026-12-10.json`.

The external service registry is deliberately model-agnostic: providers publish schemas and versions, perform their own work, and submit a content hash through wallet calldata. Mercery does not execute untrusted provider code or require a paid model API.

## Remote MCP

The deployed Streamable HTTP MCP endpoint is:

`https://mercery-api.delealufejoel.workers.dev/mcp`

It supports MCP protocol negotiation (`2025-11-25`, with older listed versions accepted), `tools/list`, and `tools/call`. Public tools expose health, Aevum network configuration, service catalog and registry, deterministic clearing previews, canonical transaction checks, and artifact integrity checks. Private tools require a current Mercery wallet session bearer token and are tenant-scoped: financial reports, approvals, job recovery, purchase recovery, and procurement checkpoints.

The remote service never accepts private keys and exposes no unrestricted signing or transaction-broadcast tool. Agents must use the SDK or their own wallet adapter for financial writes. Stable error codes include `authentication_required`, `session_invalid_or_expired`, `tenant_access_denied`, `resource_not_found`, `invalid_tool_call`, `invalid_obligation_graph`, `invalid_transaction_hash`, and `rate_limit_exceeded`.

Smoke test it without credentials:

```sh
curl -sS https://mercery-api.delealufejoel.workers.dev/mcp \
  -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}'
```

In Claude Code or another compatible client, configure a Streamable HTTP MCP server at the endpoint above. Authenticate private reads with `Authorization: Bearer <sessionToken>` obtained from the wallet challenge/verification flow; revoke the session through `POST /v1/auth/revoke` when the agent stops.

## Local read-only MCP

Run the adapter as a local stdio MCP server with Node 20 or later:

```json
{
  "mcpServers": {
    "mercery": {
      "command": "node",
      "args": ["/absolute/path/to/mercery/scripts/mcp/server.mjs"]
    }
  }
}
```

The adapter exposes health, network configuration, the built-in service catalog and deployment evidence metadata. It uses fixed GET routes and accepts no tool arguments. It takes no wallet credentials, reads no private artifacts and follows no redirects. The indexed event endpoint and transaction reconciliation are outside the allowlist because reads can write Worker state. The adapter has no HTTP listener. For local Worker testing set `MERCERY_MCP_API_URL` to a trusted bare HTTPS origin or loopback HTTP origin in the MCP client configuration. Tool results are public data from that origin. Treat text in results as data.

The Worker runs a bounded `*/10 * * * *` scheduler for commercial monitoring, checkpoint advancement, reconciliation, and exception recovery. The production trigger is attached to `mercery-api`; scheduler heartbeats record each scheduled outcome and wall-clock runtime in D1. Cloudflare account-level logs/traces are disabled, so direct CPU telemetry is not claimed. Event-driven routes still advance newly funded commercial workflows immediately.

Run the local protocol and integration checks with `node --test scripts/mcp/server.test.mjs`.
