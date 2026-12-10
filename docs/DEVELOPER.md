# Developer integration

The web app serves the integration guide at `/developer`, the OpenAPI document at `/developer/openapi.json`, and a Bash and curl example at `/developer/example.sh`. The schema covers discovery, wallet sessions and enterprise financial reads.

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
