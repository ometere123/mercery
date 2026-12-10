import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { advanceKernelIndex, latestIndexedKernelEvents } from "../src/kernel-event-index.ts";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../../../migrations/0010_kernel_event_index.sql", import.meta.url), "utf8"));
  const db = {
    prepare(sql) {
      return { bind(...args) {
        const statement = sqlite.prepare(sql);
        return {
          async first() { return statement.get(...args) ?? null; },
          async run() { return { meta: statement.run(...args) }; },
          async all() { return { results: statement.all(...args) }; },
          runSync() { return sql.startsWith("SELECT") ? { results: statement.all(...args) } : { meta: statement.run(...args) }; }
        };
      }};
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const result = statements.map(item => item.runSync());
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    }
  };
  return { sqlite, db };
}

test("advances bounded pages and discards logs when the canonical page hash changes", async t => {
  const { sqlite, db } = fixture();
  t.after(() => sqlite.close());
  const address = "0x" + "11".repeat(20);
  const scope = `44005:${address}`;
  let branch = "aa";
  const requests = [];
  const chain = {
    async confirmedHead() { return 1200; },
    async hash() { return "0x" + branch.repeat(32); },
    async logs(from, to) {
      requests.push([from, to]);
      return [{ address, blockNumber: `0x${to.toString(16)}`, logIndex: "0x0",
        blockHash: await this.hash(), transactionHash: "0x" + branch.repeat(32) }];
    },
  };
  assert.equal((await advanceKernelIndex(db, scope, address, 1, chain)).state, "indexed");
  assert.equal((await advanceKernelIndex(db, scope, address, 1, chain)).state, "indexed");
  assert.deepEqual(requests, [[1, 1000], [1001, 1200]]);
  assert.equal((await latestIndexedKernelEvents(db, scope)).logs.length, 2);
  branch = "bb";
  assert.equal((await advanceKernelIndex(db, scope, address, 1, chain)).state, "rewound");
  assert.equal((await advanceKernelIndex(db, scope, address, 1, chain)).state, "rewound");
  assert.deepEqual(await latestIndexedKernelEvents(db, scope), { checkpoint: null, logs: [] });
  assert.equal((await advanceKernelIndex(db, scope, address, 1, chain)).state, "indexed");
  assert.equal((await latestIndexedKernelEvents(db, scope)).logs[0].transactionHash, "0x" + "bb".repeat(32));
});
