# MERCERY decisions

## 2026-12-09

- Use a single small, non-upgradeable CommerceKernel plus one immutable-reference vault per business. This keeps financial authority narrow and makes the public manifest easy to audit.
- Use provider-owner on-chain quote creation for the initial release. It proves exact terms without putting an owner key in a Worker; EIP-712 quote signatures remain a documented extension.
- Keep the direct allowance path as the only live payment mode. EIP-3009/EIP-2612 and relaying are optional only after live token behavior is verified; no unsupported token feature is marketed.
- Scale the specification’s reference amounts by 0.1 because the provisioned wallet held 1.000000 tUSD8. The ratios are retained: 0.085000 gross obligations, 0.030000 residual, 64.7% gross-volume reduction.
- Treat common control of the three demonstration businesses as explicit. Separate owner addresses and vaults prove accounting separation, not independent commercial adoption.
- Keep service work deterministic and local to the Worker runtime. No paid API or LLM is needed for the vertical; the report is inspectable and reproducible from bounded CSV/JSON input.

