type KernelLog = {
  address: string;
  blockNumber: string;
  blockHash: string;
  logIndex: string;
  transactionHash: string;
  removed?: boolean;
};
type KernelIndexChain = {
  confirmedHead(): Promise<number>;
  hash(block: number): Promise<string>;
  logs(from: number, to: number): Promise<KernelLog[]>;
};
type Page = { from_block: number; to_block: number; block_hash: string };

export async function advanceKernelIndex(
  db: D1Database, scope: string, address: string, deployBlock: number, chain: KernelIndexChain, cooldownMs = 0
) {
  const lease = crypto.randomUUID();
  const now = Date.now();
  const claimed = await db.prepare(`INSERT INTO kernel_index_leases(scope,lease,until_ms) VALUES(?,?,?)
    ON CONFLICT(scope) DO UPDATE SET lease=excluded.lease, until_ms=excluded.until_ms
    WHERE kernel_index_leases.until_ms<=? RETURNING lease`)
    .bind(scope, lease, now + 60_000, now).first<{ lease: string }>();
  if (!claimed) return { state: "busy" };
  const ownsLease = "EXISTS (SELECT 1 FROM kernel_index_leases WHERE scope=? AND lease=? AND until_ms>?)";
  try {
    const page = await db.prepare("SELECT from_block,to_block,block_hash FROM kernel_index_pages WHERE scope=? ORDER BY from_block DESC LIMIT 1")
      .bind(scope).first<Page>();
    if (page && (await chain.hash(page.to_block)).toLowerCase() !== page.block_hash) {
      await db.prepare(`DELETE FROM kernel_index_pages WHERE scope=? AND from_block=? AND ${ownsLease}`)
        .bind(scope, page.from_block, scope, lease, Date.now()).run();
      return { state: "rewound", fromBlock: page.from_block };
    }
    const from = page ? page.to_block + 1 : deployBlock;
    const to = Math.min(await chain.confirmedHead(), from + 999);
    if (to < from) return { state: "current" };
    const hash = (await chain.hash(to)).toLowerCase();
    const logs = await chain.logs(from, to);
    if (logs.length > 90) throw new Error("Kernel index page exceeds the D1 write quota");
    if ((await chain.hash(to)).toLowerCase() !== hash) return { state: "retry" };
    const writtenAt = Date.now();
    const writes = [
      db.prepare(`INSERT INTO kernel_index_pages(scope,from_block,to_block,block_hash)
        SELECT ?,?,?,? WHERE ${ownsLease}`)
        .bind(scope, from, to, hash, scope, lease, writtenAt)
    ];
    for (const log of logs) {
      const block = Number(BigInt(log.blockNumber));
      const index = Number(BigInt(log.logIndex));
      if (log.removed || log.address.toLowerCase() !== address.toLowerCase() || block < from || block > to ||
        !Number.isSafeInteger(index) || index < 0 || !/^0x[0-9a-f]{64}$/i.test(log.transactionHash)) {
        throw new Error("Unexpected log returned by the kernel index RPC");
      }
      writes.push(db.prepare(`INSERT INTO kernel_index_logs(scope,page_start,block_number,log_index,raw_json)
        SELECT ?,?,?,?,? WHERE ${ownsLease}`)
        .bind(scope, from, block, index, JSON.stringify(log), scope, lease, writtenAt));
    }
    const result = await db.batch(writes);
    return result[0].meta.changes === 1 ? { state: "indexed", fromBlock: from, toBlock: to, logs: logs.length } : { state: "retry" };
  } finally {
    if (cooldownMs > 0) {
      await db.prepare("UPDATE kernel_index_leases SET until_ms=? WHERE scope=? AND lease=?")
        .bind(Date.now() + cooldownMs, scope, lease).run();
    } else {
      await db.prepare("DELETE FROM kernel_index_leases WHERE scope=? AND lease=?").bind(scope, lease).run();
    }
  }
}

export async function latestIndexedKernelEvents(db: D1Database, scope: string) {
  const [pages, logs] = await db.batch<{ raw_json?: string }>([
    db.prepare("SELECT to_block,block_hash FROM kernel_index_pages WHERE scope=? ORDER BY from_block DESC LIMIT 1").bind(scope),
    db.prepare(`SELECT raw_json FROM kernel_index_logs WHERE scope=?
      ORDER BY page_start DESC,block_number DESC,log_index DESC LIMIT 100`).bind(scope)
  ]);
  return { checkpoint: pages.results[0] ?? null, logs: logs.results.map(row => JSON.parse(String(row.raw_json))) };
}
