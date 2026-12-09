# Live verification and evidence format

This guide describes what `scripts/verify-live.mjs` proves and what the active deployment manifest must contain. The verifier is deliberately fail-closed: a missing expected value is an evidence gap, not permission to infer success from a transaction hash, balance snapshot, HTTP response, or runtime-code existence.

## Run

```sh
node scripts/verify-live.mjs --self-test
pnpm live:verify
```

The self-test is offline and checks evidence-shape rejection, exact token-transfer counts, the six-decimal unit conversion, and the clearing arithmetic fixture. The live command reads Aevum RPC state and requires the current manifest at `deployments/aevum-44005.json`. It does not sign or broadcast transactions. A successful exit covers the checks listed below; it does not establish browser, Worker, D1, or full-product acceptance unless those separate tests and evidence exist.

## Required active deployment fields

Preserve the superseded kernel under a historical/archived field. The active fields below must refer only to the corrected deployment.

```json
{
  "chainId": 44005,
  "rpcUrl": "https://rpc-test.qday.info",
  "deploymentBlock": 0,
  "deployer": "0x...",
  "compilerSettings": {
    "solcVersion": "0.8.24+commit.e11b9ed9",
    "optimizerEnabled": true,
    "optimizerRuns": 200,
    "viaIR": true,
    "evmVersion": "shanghai",
    "bytecodeHash": "ipfs",
    "standardJsonInputSha256": "12a3f44bc8f1fa52c7cce01ec99bb61e3c51129d18a25acc6feb2ab5d298272c"
  },
  "contracts": {
    "CommerceKernel": {
      "address": "0x2AC135a45985354122E757DA63cf4B95096B8D80",
      "creationTx": "0x...",
      "constructorArgs": ["0x456569838f1d43009A91ebA4263147Afd7233483"],
      "runtimeByteLength": 24086,
      "runtimeKeccak256": "0xc2f0bdb209f934d43dafc236670e00e6c5fe3e1797ddfc3a9a0578c4f5304350",
      "sourceSha256": "8c50fd1ef87d28999ddec07ec3b4354fd799a46cf1d2d0a6802a88574d0738b3"
    },
    "EnterpriseVaults": [
      {
        "businessId": 1,
        "address": "0x...",
        "creationTx": "0x...",
        "from": "0x...",
        "constructorArgs": ["0x...token", "0x...kernel", "0x...owner"],
        "runtimeByteLength": 0,
        "runtimeKeccak256": "0x..."
      }
    ]
  }
}
```

The source hash in the example is `SHA-256` of the exact current `contracts/CommerceKernel.sol` file. The runtime hash is Keccak-256 of the exact deployed runtime, including the deployed immutable values. The verifier separately compares the compiled runtime template after filling the token/admin or token/kernel/owner immutables.

For the kernel's direct contract-creation transaction, the verifier ABI-encodes the published `constructorArgs` and requires the full transaction input to equal the compiled creation bytecode followed by those bytes. It also checks `from`, `to: null`, receipt status, canonical block, deployment address, and confirmations. For each vault created inside a kernel registration call, it checks the declared constructor tuple against the on-chain getters, compiled runtime and `BusinessRegistered` event, and verifies the registration transaction sender, destination, and decoded call. EVM receipts do not expose internal CREATE init code, so the verifier does not claim to have recovered internal constructor input bytes from a trace.

## Compiler input and source verification

The currently published compiler input is [`compiler-input-aevum-44005.json`](compiler-input-aevum-44005.json). Its SHA-256 is `12a3f44bc8f1fa52c7cce01ec99bb61e3c51129d18a25acc6feb2ab5d298272c`. It contains the complete Solidity Standard JSON input, with solc 0.8.24, optimizer 200, `viaIR`, Shanghai, and IPFS bytecode metadata settings.

Regenerate it from Foundry build information after changing Solidity source or build settings:

```sh
PATH="/home/agent/.foundry/bin:$PATH" forge build --build-info --force
node --input-type=module <<'NODE'
import fs from 'node:fs';
const dir = 'artifacts/forge/build-info';
const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
const match = files.map((name) => JSON.parse(fs.readFileSync(`${dir}/${name}`, 'utf8')))
  .find((item) => item.output?.contracts?.['contracts/CommerceKernel.sol']?.CommerceKernel);
if (!match) throw new Error('CommerceKernel build info not found');
fs.writeFileSync('docs/compiler-input-aevum-44005.json', `${JSON.stringify(match.input, null, 2)}\n`);
NODE
sha256sum docs/compiler-input-aevum-44005.json
```

The QDay explorer v2 endpoint reports `is_verified: true` and `is_fully_verified: true` for CommerceKernel. The compatibility submission returned GUID `2ac135a45985354122e757da63cf4b95096b8d806b19b5a9` with status `Pass - Verified`. The source record reports solc `v0.8.24+commit.e11b9ed9`, optimizer enabled with 200 runs, `viaIR: true`, Shanghai, and the expected token constructor argument. Its source text matches local `contracts/CommerceKernel.sol` after normalizing a trailing blank line; both SHA-256 values are `8c50fd1ef87d28999ddec07ec3b4354fd799a46cf1d2d0a6802a88574d0738b3`. The verified record is [on the QDay explorer](https://explorer-test.qday.info/address/0x2AC135a45985354122E757DA63cf4B95096B8D80#code). There is no current source-verification limitation for CommerceKernel. Individual vault endpoints currently expose runtime/creation bytecode but no source-verification flag or source text; the verifier separately compares those deployed runtimes against the locally compiled vault with live immutable values.

## Transaction evidence

Every `verification.transactions[]` record must contain:

```json
{
  "label": "descriptive operation",
  "hash": "0x...",
  "from": "0x...",
  "to": "0x...",
  "calldata": "0x... full input ...",
  "functionName": "optional decoded kernel function",
  "args": ["optional exact decoded arguments"],
  "events": [
    {
      "contract": "kernel",
      "signature": "OrderFunded(bytes32,bytes32,uint256)",
      "args": {"orderId": "0x...", "quoteId": "0x...", "amount": "120000"},
      "count": 1
    }
  ],
  "transfers": [
    {"from": "0x...", "to": "0x...", "amountUnits": "120000"}
  ]
}
```

`to` must be explicitly `null` for a contract-creation transaction. `events` and `transfers` must be present even when empty. The verifier reads the transaction and successful receipt independently; checks sender, recipient, exact calldata, receipt hash/status, canonical block and confirmations; decodes expected event signatures and named arguments; and compares the complete ordered tUSD8 `Transfer` list by sender, recipient and base units. It also reconciles every address touched by tUSD8 transfer events against `balanceOf` immediately before/after the containing block and all tUSD8 transfer logs in that block.

The verifier scans all kernel event logs from the active deployment block and requires every event-producing transaction to have a receipt record. Every event emitted by the kernel or a registered vault in those receipts must be fully represented by decoded expected-event arguments. It also scans tUSD8 `Transfer` logs and requires receipt evidence for every transfer involving the kernel or a registered vault. This prevents an otherwise valid but incomplete receipt list from silently omitting financial activity.

For user-created enterprise registration, include `from` and `nameHash` in the vault manifest record when available. For event records use `contract: "kernel"`, `"token"`, `"vault:<businessId>"`, or the explicit contract address. Keep all units as decimal integer strings to avoid JSON number precision loss.

## Liability and treasury reconciliation

The verifier scans `OrderFunded` and `PurchaseCommitted` events from the active deployment block in 1,000-block ranges. It reads every corresponding mapping entry and calculates:

- each order's outstanding escrow as `price - released - refunded`;
- sum of order liabilities versus kernel `totalEscrow` and actual kernel tUSD8 balance;
- accepted deferred obligations and pending purchases per debtor versus `businessExposure`;
- pending immediate commitments versus kernel `reservedImmediate` and each vault's `kernelReserved`;
- each vault's actual tUSD8 balance, reserve floor and free cash.

The manifest must contain `verification.currentEscrowUnits` and `verification.currentVaultBalances`, one record per registered business (`businessId`, `units`). The verifier also checks that all live registered businesses and vaults are represented by the manifest. When dynamic business registration changes, refresh this snapshot before claiming that the verifier covers the current deployment state.

## Clearing evidence

The `verification.clearing` record requires the exact `executeTx`, `batchHash`, sorted unique `obligations` (each with `id`, `amountUnits`, `debtorBusinessId`, and `creditorBusinessId`), `expiry`, `salt`, `grossUnits`, `residualUnits`, complete `beforeVaultBalances` and `afterVaultBalances`, and `restrictedEscrowUnits`. Include `restrictedOrderId` and `fullSettlementLiquidityUnits` when the scenario has a named customer order and reported full-settlement funding total.

The verifier recomputes the hash from the obligations/expiry/salt, reads each purchase at the pre-execution block, recalculates gross and net debt, requires each participant's current owner approval and approval epoch, and confirms each debtor cannot fund its own full direct settlement at the same prestate using both `freeCash` and a read-only `eth_call`. It checks pre/post balances, cash conservation, exact transfer-derived balance deltas, unchanged total/customer escrow, and gas for the successful approval receipts and batch receipt. It reports actual transfer volume, reduction, initial full-settlement liquidity, net residual liquidity, shortfall, approvals and gas from receipts rather than from prose values.

For the specified scenario, the manifest should record the expected constrained setup (one net debtor with exactly residual cash, the other participants with zero available tUSD8, and restricted customer escrow held separately and unchanged). Local adversarial/fuzz tests remain separate evidence and cannot replace this live prestate proof.

## Current result

The current checked-in manifest still names the old kernel and has no `compilerSettings` or transaction receipt evidence records in the format above. Therefore the full verifier currently exits nonzero and specifically rejects the superseded kernel address. That behavior is intentional. The old kernel and receipts are retained in [EVIDENCE.md](../EVIDENCE.md) as archival evidence only. No balance, clearing, or product gate should be marked complete until the corrected manifest passes this verifier and independent application tests pass.
