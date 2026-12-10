import { decodeEventLog, decodeFunctionData, decodeFunctionResult, encodeFunctionData, parseAbi, toEventSelector, type Abi, type Address, type Hex } from "viem";
import { reconcileAccounting, type AccountingAction, type AccountingBalance } from "@mercery/commerce";

const abi = parseAbi([
  "function orders(bytes32) view returns (bytes32,address,uint256,uint256,uint256,address,uint256,uint256,uint64,uint64,bytes32,bytes32,uint64,uint8,bool)",
  "function purchases(bytes32) view returns (uint256,uint256,uint256,uint64,uint64,uint64,uint64,uint64,bytes32,bytes32,bytes32,uint256,uint256,bool,bool,bool,uint8)",
  "function businesses(uint256) view returns (address,address,bytes32,uint256,uint256,uint256,address,uint64,uint256,uint256,uint256,bool)",
  "function balanceOf(address) view returns (uint256)",
  "function businessOfVault(address) view returns (uint256)",
  "function executeBatch(bytes32[],uint64,bytes32)",
  "event BusinessRegistered(uint256 indexed businessId,address indexed owner,address vault,bytes32 nameHash)",
  "event OrderFunded(bytes32 indexed orderId,bytes32 indexed quoteId,uint256 amount)",
  "event MilestoneAccepted(bytes32 indexed orderId,uint256 amount)",
  "event OrderCompleted(bytes32 indexed orderId,uint256 amount)",
  "event OrderRefunded(bytes32 indexed orderId,uint256 amount)",
  "event PurchaseCommitted(bytes32 indexed purchaseId,uint256 indexed debtor,uint256 indexed creditor,uint256 amount)",
  "event PurchaseCancelled(bytes32 indexed purchaseId,uint256 releasedExposure,uint256 releasedReserve)",
  "event PurchaseResolved(bytes32 indexed purchaseId,uint256 payment,uint256 discharged)",
  "event ObligationAccepted(bytes32 indexed obligationId,uint256 amount)",
  "event DirectSettlement(bytes32 indexed obligationId,uint256 amount)",
  "event BatchExecuted(bytes32 indexed batchHash,uint256 gross,uint256 residual)",
  "event Deposited(address indexed from,uint256 amount)",
  "event Withdrawn(address indexed to,uint256 amount)",
  "event Transfer(address indexed from,address indexed to,uint256 value)",
]);

type Log = { address: Address; data: Hex; topics: [Hex, ...Hex[]]; logIndex: Hex };
type Receipt = { transactionHash: Hex; blockHash: Hex; blockNumber: Hex; transactionIndex: Hex; status: Hex; logs: Log[] };
type Block = { hash: Hex; timestamp: Hex };
type Rpc = <T>(method: string, params: unknown[]) => Promise<T>;
type Config = { kernel: Address; token: Address; chainId: string; confirmations: bigint; deployBlock: bigint };
type Checkpoint = { tx_hash: string; block_hash: string; block_number: number; state_json: string };
export class FinanceError extends Error {}

export async function authorizeFinance(header: string, secret?: string) {
  if (!secret || header.length > 1024) return false;
  const hash = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [actual, expected] = await Promise.all([hash(header), hash(`Bearer ${secret}`)]);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= actual[i] ^ expected[i];
  return difference === 0;
}

export async function ingestFinanceReceipt(db: D1Database, rpc: Rpc, config: Config, hash: Hex, expected?: { height: number; index: number; blockHash: Hex }) {
  const kernel = config.kernel.toLowerCase() as Address;
  const token = config.token.toLowerCase();
  const scope = `${config.chainId}:${kernel}:${token}`;
  const [receipt, head, chain] = await Promise.all([
    rpc<Receipt | null>("eth_getTransactionReceipt", [hash]),
    rpc<Hex>("eth_blockNumber", []),
    rpc<Hex>("eth_chainId", []),
  ]);
  if (BigInt(chain) !== BigInt(config.chainId)) throw new FinanceError("wrong accounting chain");
  if (!receipt || receipt.status !== "0x1" || receipt.transactionHash.toLowerCase() !== hash) {
    throw new FinanceError("successful receipt unavailable");
  }
  const height = BigInt(receipt.blockNumber);
  if (expected && (height !== BigInt(expected.height) || BigInt(receipt.transactionIndex) !== BigInt(expected.index) ||
      receipt.blockHash !== expected.blockHash)) throw new FinanceError("receipt does not match indexed position");
  if (height < config.deployBlock || BigInt(head) - height + 1n < config.confirmations) {
    throw new FinanceError("receipt outside confirmed accounting range");
  }
  const block = await rpc<Block | null>("eth_getBlockByNumber", [receipt.blockNumber, false]);
  if (!block || block.hash !== receipt.blockHash) throw new FinanceError("receipt is not canonical");

  const previous = await db.prepare(`SELECT * FROM finance_receipts WHERE scope=?
    ORDER BY block_number DESC, tx_index DESC LIMIT 1`).bind(scope).first<Checkpoint>();
  if (previous) {
    const anchor = await rpc<Block | null>("eth_getBlockByNumber", [`0x${previous.block_number.toString(16)}`, false]);
    if (anchor?.hash !== previous.block_hash) {
      await recordExceptions([{ id: previous.tx_hash, reason: "accounting checkpoint reorganized; rebuild required" }]);
      throw new FinanceError("accounting checkpoint reorganized");
    }
  }
  const saved = await db.prepare("SELECT block_hash FROM finance_receipts WHERE scope=? AND tx_hash=?")
    .bind(scope, hash).first<{ block_hash: string }>();
  if (saved?.block_hash === block.hash) return { status: "replayed" };
  if (saved) throw new FinanceError("recorded receipt block changed");

  async function recordExceptions(exceptions: { id: string; reason: string }[]) {
    if (!receipt || !exceptions.length) return;
    await db.batch(exceptions.map(({ id, reason }) => db.prepare(
      "INSERT OR IGNORE INTO finance_exceptions VALUES (?,?,?,?,?)",
    ).bind(scope, hash, receipt.blockHash, id, reason)));
  }

  const call = async <const Name extends "orders" | "purchases" | "businesses" | "businessOfVault">(
    functionName: Name, args: readonly [Hex] | readonly [bigint],
  ) => {
    const data = encodeFunctionData({ abi, functionName, args } as Parameters<typeof encodeFunctionData<typeof abi>>[0]);
    const result = await rpc<Hex>("eth_call", [{ to: kernel, data }, receipt.blockNumber]);
    return decodeFunctionResult<Abi, string>({ abi, functionName, data: result }) as
      import("viem").ContractFunctionReturnType<typeof abi, "view", Name>;
  };
  const vaults = new Map<bigint, Address>();
  const vault = async (id: bigint) => {
    if (!vaults.has(id)) {
      const business = await call("businesses", [id]);
      vaults.set(id, business[1].toLowerCase() as Address);
    }
    return vaults.get(id)!;
  };
  const purchase = async (id: Hex) => {
    const p = await call("purchases", [id]);
    return { obligation: { id, debtor: await vault(p[0]), creditor: await vault(p[1]), amount: p[2] }, immediate: p[13] };
  };

  const actions: AccountingAction[] = [];
  let transfers: AccountingAction["transfers"][number][] = [];
  try {
    if (receipt.logs.length > 256) throw new FinanceError("receipt exceeds accounting log quota");
    for (const log of [...receipt.logs].sort((a, b) => Number(BigInt(a.logIndex) - BigInt(b.logIndex)))) {
      const address = log.address.toLowerCase() as Address;
      let decoded;
      try { decoded = decodeEventLog({ abi, data: log.data, topics: log.topics }); }
      catch { continue; }
      const { eventName, args } = decoded;
      if (eventName === "BusinessRegistered") continue;
      if (eventName === "Transfer") {
        if (address === token) transfers.push({ from: args.from.toLowerCase(), to: args.to.toLowerCase(), amount: args.value });
        continue;
      }
      const base = { id: `${hash}:${BigInt(log.logIndex)}`, occurredAt: Number(BigInt(block.timestamp)), transfers };
      let action: AccountingAction;
      if (eventName === "Deposited" || eventName === "Withdrawn") {
        if (await call("businessOfVault", [address]) === 0n) continue;
        action = { ...base, kind: eventName === "Deposited" ? "deposit" : "withdrawal", vault: address,
          wallet: ("from" in args ? args.from : args.to).toLowerCase(), amount: args.amount };
      } else {
        if (address !== kernel) continue;
        switch (eventName) {
          case "OrderFunded":
          case "MilestoneAccepted":
          case "OrderCompleted":
          case "OrderRefunded": {
            const order = await call("orders", [args.orderId]);
            const recipient = eventName === "MilestoneAccepted" ? order[5].toLowerCase() as Address : await vault(order[2]);
            action = { ...base, orderId: args.orderId, payer: order[1].toLowerCase(), recipient,
              recipientIsVault: await call("businessOfVault", [recipient]) !== 0n, amount: args.amount,
              kind: eventName === "OrderFunded" ? "fund" : eventName === "OrderRefunded" ? "refund" :
                eventName === "MilestoneAccepted" ? "milestone" : "completion" };
            // A full-value milestone emits the zero-value completion marker before its payout event.
            if (action.kind === "completion" && action.amount === 0n) action = { ...action, transfers: [] };
            break;
          }
          case "BatchExecuted": {
            const tx = await rpc<{ input: Hex; to: Address; blockHash: Hex }>("eth_getTransactionByHash", [hash]);
            if (tx.to?.toLowerCase() !== kernel || tx.blockHash !== block.hash) throw new FinanceError("unsupported clearing calldata");
            const invocation = decodeFunctionData({ abi, data: tx.input });
            if (invocation.functionName !== "executeBatch") throw new FinanceError("invalid clearing calldata");
            const obligations = await Promise.all(invocation.args[0].map(async id => (await purchase(id)).obligation));
            action = { ...base, kind: "clear", obligations, gross: args.gross, residual: args.residual };
            break;
          }
          default: {
            const id = "purchaseId" in args ? args.purchaseId : args.obligationId;
            const { obligation, immediate } = await purchase(id);
            const amount = "amount" in args ? args.amount : "discharged" in args ? args.discharged : args.releasedExposure;
            if (amount !== obligation.amount) throw new FinanceError("purchase amount differs from canonical state");
            if ((eventName === "PurchaseCommitted" || eventName === "PurchaseCancelled") && !immediate) continue;
            if (eventName === "PurchaseCancelled" && args.releasedReserve !== amount) throw new FinanceError("released reserve mismatch");
            action = { ...base, obligation, kind: eventName === "PurchaseCommitted" ? "reserve" :
              eventName === "PurchaseCancelled" ? "release" : eventName === "ObligationAccepted" ? "accept" :
              eventName === "PurchaseResolved" ? "resolve" : immediate ? "immediate" : "direct",
              payment: eventName === "PurchaseResolved" ? args.payment : undefined };
          }
        }
      }
      actions.push(action);
      if (action.transfers === transfers) transfers = [];
    }
    if (transfers.length) throw new FinanceError("unclassified token movement");
  } catch (error) {
    if (!(error instanceof FinanceError) && !(error instanceof Error && error.name.startsWith("Abi"))) throw error;
    await recordExceptions([{ id: hash, reason: error.message }]);
    return { status: "exception", count: 1 };
  }

  if (!actions.length) return { status: "ignored" };

  const opening = (JSON.parse(previous?.state_json ?? "[]") as (Omit<AccountingBalance, "units"> & { units: string })[])
    .map(row => ({ ...row, units: BigInt(row.units) }));
  const result = reconcileAccounting({ asset: { asset: "tUSD8", decimals: 6 }, escrowAddress: kernel, actions, opening });
  if (!result.reconciled) {
    await recordExceptions(result.exceptions);
    return { status: "exception", count: result.exceptions.length };
  }
  const touchedVaults = new Set(result.entries.filter(entry => entry.lines.some(line =>
    line.account === "vault_cash" || line.account === "reserved_cash")).map(entry => entry.enterpriseId));
  const touchesEscrow = result.entries.some(entry => entry.lines.some(line => line.account === "restricted_escrow"));
  const touched = [...touchedVaults, ...(touchesEscrow ? [kernel] : [])];
  if (touched.length) {
    const blockTransfers = await rpc<(Log & { transactionIndex: Hex; blockHash: Hex })[]>("eth_getLogs", [{
      blockHash: block.hash, address: token,
      topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"],
    }]);
    if (blockTransfers.length > 2048) throw new FinanceError("block exceeds accounting transfer quota");
    const laterDelta = new Map<string, bigint>();
    for (const log of blockTransfers) {
      if (log.blockHash !== block.hash || log.address.toLowerCase() !== token) throw new FinanceError("wrong token log block or address");
      if (BigInt(log.transactionIndex) <= BigInt(receipt.transactionIndex)) continue;
      const { args } = decodeEventLog({ abi, eventName: "Transfer", data: log.data, topics: log.topics });
      const from = args.from.toLowerCase();
      const to = args.to.toLowerCase();
      laterDelta.set(from, (laterDelta.get(from) ?? 0n) - args.value);
      laterDelta.set(to, (laterDelta.get(to) ?? 0n) + args.value);
    }
    const checks = await Promise.all(touched.map(async entity => {
      const data = encodeFunctionData({ abi, functionName: "balanceOf", args: [entity as Address] });
      const raw = await rpc<Hex>("eth_call", [{ to: token, data }, receipt.blockNumber]);
      const observed = decodeFunctionResult({ abi, functionName: "balanceOf", data: raw }) - (laterDelta.get(entity) ?? 0n);
      const recorded = result.balances.reduce((sum, row) => {
        const included = entity === kernel ? row.account === "restricted_escrow" :
          row.entity === entity && (row.account === "vault_cash" || row.account === "reserved_cash");
        return included ? sum + row.units : sum;
      }, 0n);
      return { id: entity, reason: `recorded token balance ${recorded}, observed ${observed}`, matches: recorded === observed };
    }));
    const mismatches = checks.filter(check => !check.matches);
    if (mismatches.length) {
      await recordExceptions(mismatches);
      return { status: "exception", count: mismatches.length };
    }
  }
  // Capture canonicality again after the historical reads, before persisting.
  if ((await rpc<Block | null>("eth_getBlockByNumber", [receipt.blockNumber, false]))?.hash !== block.hash) {
    throw new FinanceError("receipt changed during accounting");
  }
  const state = JSON.stringify(result.balances.filter(row => row.units !== 0n).map(row => ({ ...row, units: row.units.toString() })));
  if (new TextEncoder().encode(state).byteLength > 90_000) {
    await recordExceptions([{ id: hash, reason: "accounting snapshot exceeds storage quota" }]);
    return { status: "exception", count: 1 };
  }
  await db.batch([
    db.prepare("INSERT INTO finance_receipts VALUES (?,?,?,?,?,?,?)").bind(
      scope, hash, block.hash, Number(height), Number(BigInt(receipt.transactionIndex)), previous?.tx_hash ?? "", state),
    db.prepare(`INSERT INTO finance_journal_lines
      SELECT ?, ?, json_extract(value,'$[0]'), json_extract(value,'$[1]'), json_extract(value,'$[2]'),
        json_extract(value,'$[3]'), json_extract(value,'$[4]'), json_extract(value,'$[5]'),
        json_extract(value,'$[6]'), json_extract(value,'$[7]'), json_extract(value,'$[8]')
      FROM json_each(?)`).bind(scope, hash, JSON.stringify(result.entries.flatMap(entry =>
        entry.lines.map((line, index) => [entry.id, index, entry.enterpriseId, entry.sourceEventId,
          line.account, line.side, line.amount.atomicUnits.toString(), line.memo ?? null, entry.occurredAt])))),
  ]);
  return { status: "posted", entries: result.entries.length };
}

type IndexedLog = Log & { blockNumber: Hex; blockHash: Hex; transactionHash: Hex; transactionIndex: Hex; removed?: boolean };
const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const registryTopic = "BusinessRegistered(uint256,address,address,bytes32)";

/** Consume one contiguous slice of indexed blocks and at most one candidate receipt. */
export async function importIndexedFinance(db: D1Database, rpc: Rpc, config: Config) {
  const kernel = config.kernel.toLowerCase();
  const token = config.token.toLowerCase();
  const indexScope = `${config.chainId}:${kernel}`;
  const scope = `${indexScope}:${token}`;
  if (BigInt(await rpc<Hex>("eth_chainId", [])) !== BigInt(config.chainId)) throw new FinanceError("wrong accounting chain");
  const cursor = await db.prepare("SELECT * FROM finance_import_cursors WHERE scope=?").bind(scope)
    .first<{ block_number: number; tx_index: number; block_hash: string }>();
  const hex = (height: number) => `0x${height.toString(16)}` as Hex;
  const canonical = async (height: number) => (await rpc<Block | null>("eth_getBlockByNumber", [hex(height), false]))?.hash;
  if (cursor && await canonical(cursor.block_number) !== cursor.block_hash) {
    throw new FinanceError("finance import cursor reorganized; rebuild required");
  }
  // -1 means that the entire cursor block has been consumed.
  const start = cursor ? cursor.block_number + (cursor.tx_index === -1 ? 1 : 0) : Number(config.deployBlock);
  const page = await db.prepare(`SELECT from_block,to_block,block_hash FROM kernel_index_pages
    WHERE scope=? AND from_block<=? AND to_block>=? ORDER BY from_block DESC LIMIT 1`)
    .bind(indexScope, start, start).first<{ from_block: number; to_block: number; block_hash: string }>();
  if (!page) return { status: "awaiting_index", nextBlock: start };
  if (await canonical(page.to_block) !== page.block_hash) throw new FinanceError("kernel index page reorganized");
  const end = Math.min(page.to_block, start + 99);
  const head = BigInt(await rpc<Hex>("eth_blockNumber", []));
  if (head - BigInt(end) + 1n < config.confirmations) return { status: "awaiting_confirmations" };
  const endHash = await canonical(end);
  if (!endHash) throw new FinanceError("finance import range has no canonical endpoint");

  const indexed = await db.prepare(`SELECT raw_json FROM kernel_index_logs
    WHERE scope=? AND page_start=? AND block_number BETWEEN ? AND ? ORDER BY block_number,log_index`)
    .bind(indexScope, page.from_block, start, end).all<{ raw_json: string }>();
  const registrations = await db.prepare(`SELECT raw_json FROM kernel_index_logs
    WHERE scope=? AND block_number<=? AND lower(json_extract(raw_json,'$.topics[0]'))=? LIMIT 129`)
    .bind(indexScope, end, toEventSelector(registryTopic)).all<{ raw_json: string }>();
  if (registrations.results.length > 128) throw new FinanceError("finance import vault quota exceeded");
  const addresses = new Set([kernel]);
  for (const row of registrations.results) {
    const log = JSON.parse(row.raw_json) as IndexedLog;
    const event = decodeEventLog({ abi, eventName: "BusinessRegistered", data: log.data, topics: log.topics });
    addresses.add(event.args.vault.toLowerCase());
  }

  const tokenLogs = await rpc<IndexedLog[]>("eth_getLogs", [{
    address: token, fromBlock: hex(start), toBlock: hex(end), topics: [transferTopic],
  }]);
  if (tokenLogs.length > 2048) throw new FinanceError("finance import token log quota exceeded");
  if (await canonical(end) !== endHash || await canonical(page.to_block) !== page.block_hash) {
    throw new FinanceError("finance import range reorganized during discovery");
  }
  const candidates = new Map<Hex, { hash: Hex; height: number; index: number; blockHash: Hex }>();
  const add = (log: IndexedLog) => {
    const height = Number(BigInt(log.blockNumber));
    const index = Number(BigInt(log.transactionIndex));
    if (log.removed || height < start || height > end || !Number.isSafeInteger(index) || index < 0 ||
        !/^0x[0-9a-f]{64}$/i.test(log.transactionHash)) throw new FinanceError("invalid indexed finance log");
    if (cursor && cursor.block_number === height && index <= cursor.tx_index) return;
    const hash = log.transactionHash.toLowerCase() as Hex;
    const existing = candidates.get(hash);
    if (existing && (existing.height !== height || existing.index !== index || existing.blockHash !== log.blockHash)) {
      throw new FinanceError("indexed receipt has conflicting positions");
    }
    candidates.set(hash, { hash, height, index, blockHash: log.blockHash });
  };
  for (const row of indexed.results) {
    const log = JSON.parse(row.raw_json) as IndexedLog;
    if (log.address.toLowerCase() !== kernel) throw new FinanceError("unexpected indexed kernel log address");
    add(log);
  }
  for (const log of tokenLogs) {
    if (log.address.toLowerCase() !== token) throw new FinanceError("unexpected finance transfer address");
    const { args } = decodeEventLog({ abi, eventName: "Transfer", data: log.data, topics: log.topics });
    if (addresses.has(args.from.toLowerCase()) || addresses.has(args.to.toLowerCase())) add(log);
  }
  const ordered = [...candidates.values()].sort((a, b) => a.height - b.height || a.index - b.index);
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i - 1].height === ordered[i].height && ordered[i - 1].index === ordered[i].index) {
      throw new FinanceError("multiple indexed receipts share a transaction position");
    }
  }
  for (const candidate of ordered.slice(0, 1)) {
    const result = await ingestFinanceReceipt(db, rpc, config, candidate.hash, candidate);
    if (result.status === "exception") return { ...result, hash: candidate.hash };
  }
  const last = ordered.length > 1 ? ordered[0] : { height: end, index: -1, blockHash: endHash };
  if (await canonical(last.height) !== last.blockHash) throw new FinanceError("finance import checkpoint reorganized");
  const written = await db.prepare(`INSERT INTO finance_import_cursors VALUES (?,?,?,?)
    ON CONFLICT(scope) DO UPDATE SET block_number=excluded.block_number,tx_index=excluded.tx_index,block_hash=excluded.block_hash
    WHERE block_number=? AND tx_index=? AND block_hash=?`)
    .bind(scope, last.height, last.index, last.blockHash, cursor?.block_number ?? -1, cursor?.tx_index ?? -1, cursor?.block_hash ?? "").run();
  return { status: written.meta.changes === 1 ? "advanced" : "retry", block: last.height, processed: Math.min(ordered.length, 1) };
}
