# Customer bilateral cancellation candidate

The deployed V4 source stays at `contracts/CommerceKernel.sol`. Its Git blob is
`8fe2eba8039fe6839d0e544cec5301ff0876c3f8`, identical to the one at release
`4a86b858f00cfae197b3564c9e5b2654570da7ef`. Use the historical V4 compiler
inputs and constructor arguments for live verification.

The separate candidate is `contracts/CommerceKernelCancellationCandidate.sol`.
It reuses V4's vault code, with an immutable factory that only the candidate
kernel can call. The factory keeps vault creation bytecode out of the kernel's
runtime. Vaults are still owned by the registering business and controlled by
their originating kernel. New vault addresses derive from the factory.

## Authorization and settlement

The payer and the provider business owner each sign the same EIP-712
`OrderCancellation` payload. The domain uses `MERCERY CommerceKernel`, version
`2`, the chain ID and the candidate address. The typed payload contains, in
order, `orderId` (bytes32), `quoteId` (bytes32), `deliveryHash` (bytes32),
`deliveredAt` (uint64), `status` (uint8), `released` (uint256),
`providerPayment` (uint256) and `expiry` (uint64). Use the current on-chain
order fields. The quote ID commits to the original quote terms, and the token
is immutable for the signing domain. The payer refund equals the remaining
escrow minus the signed provider payment. Either party or a relayer can submit
both signatures. Expired consent, changed delivery or payment state, and
closed orders reject execution.

Accepted milestone transfers remain final. Any negotiated provider payment goes
to the registered provider vault. A refund goes to the original payer.
`OrderCancelled` records the signed split. A nonzero refund also emits
`OrderRefunded`. A full payout has terminal status `Completed`; any refund has
terminal status `Refunded`. Use the cancellation event to distinguish these
orders from ordinary acceptance and expiry.

## Migration boundary

The candidate is a separate deployment. V4 orders, vaults, escrows, operator
grants, supplier commitments, liabilities and clearing permissions stay with V4.
V4 has no upgrade or escrow import path. Bilateral cancellation applies only to
orders funded on the candidate, and V4 orders retain their original acceptance
and expiry refund rules.

Before any rollout, inventory outstanding rights by contract address and
reconcile balances, restricted escrow, pending commitments and open
obligations. Independently verify the candidate bytecode and factory behavior.
If approved for release, route only new quotes and orders to the candidate.
Keep lookup and settlement for existing records pinned to their originating
kernel. Each participating business must register and grant fresh permissions
on the candidate. Any cash moved between vaults must go through owner authorized
withdrawal of free cash and a new deposit. Continue to service both versions
until the old liabilities and reserves are resolved under V4's rules. This
change made no live deployment, transfer or state mutation.

## Reproduce the checks

```sh
forge build contracts/CommerceKernelCancellationCandidate.sol --sizes
forge test --no-match-contract AevumTokenForkTest
```

With Solidity 0.8.24, Shanghai, via IR and 200 optimizer runs, the candidate
kernel is 21,044 runtime bytes and 24,814 initcode bytes before constructor
arguments. Its runtime has 3,532 bytes of EIP-170 headroom. The factory is
3,461 runtime bytes and 3,500 initcode bytes. V4 is 24,472 runtime bytes and
24,675 initcode bytes under the same compiler settings.
