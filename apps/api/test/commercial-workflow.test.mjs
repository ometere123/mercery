import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { buildSync } = createRequire(require.resolve("wrangler/package.json"))("esbuild");
const bundle = buildSync({
  entryPoints: [new URL("../src/commercial-workflow.ts", import.meta.url).pathname],
  bundle: true, platform: "node", format: "esm", write: false
}).outputFiles[0].text;
const { stepCommercialRun, enqueueCommercialRun, checkpointCommercialRun } = await import("data:text/javascript;base64," + Buffer.from(bundle).toString("base64"));

const money = atomicUnits => ({ asset: "tUSD8", decimals: 6, atomicUnits });
function fixture() {
  const seen = [];
  const run = { order_id: "order", business_id: "buyer", state_json: "", revision: 0 };
  const ports = {
    funding: async () => ({ active: true, revenue: 100n }),
    quotes: async (_, stage, input) => {
      seen.push([stage, input]);
      return [
        { id: "unapproved", supplierId: "other", serviceId: stage, amount: 1n, expiresAt: 20, mode: "deferred" },
        { id: stage, supplierId: "supplier", serviceId: stage, amount: 10n, expiresAt: 20, mode: "deferred" }
      ];
    },
    facts: async () => ({
      policy: { id: "owner-policy", version: 1, expiresAt: 20, asset: "tUSD8", decimals: 6,
        minimumMarginBps: 1000, maximumPerOrder: money(30n), maximumCumulativeSpend: money(100n),
        approvedSuppliers: ["supplier"], approvedServices: ["normalization", "analytics", "assurance"] },
      facts: { orderSpendToDate: money(0n), cash: money(100n), reserves: money(0n),
        immediateReservations: money(0n), payables: money(0n), cumulativeSpend: money(0n) }
    }),
    advance: async () => { throw Error("unexpected broadcast"); },
    escalate: async (_, reason) => seen.push(reason),
    monitor: async () => {}
  };
  return { seen, ports, step: state => stepCommercialRun(run, state, ports, 10) };
}
test("checkpoints each approved dependency before execution and reuses intent after ambiguity", async () => {
  const { seen, ports, step } = fixture();
  let state = await step({ input: "customer-artifact", results: [] });
  const saved = JSON.stringify(state);
  assert.equal(state.intent.supplierId, "supplier");
  ports.advance = async () => { throw Error("response lost"); };
  await assert.rejects(step(state), /response lost/);
  ports.advance = async (_, intent) => {
    assert.equal(intent.id, JSON.parse(saved).intent.id);
    return { status: "complete", artifact: "normalized", cost: 10n };
  };
  state = await step(JSON.parse(saved));
  for (const [stage, artifact] of [["analytics", "analyzed"], ["assurance", "assured"]]) {
    state = await step(state);
    assert.equal(state.intent.quoteId, stage);
    ports.advance = async () => ({ status: "complete", artifact, cost: 10n });
    state = await step(state);
  }
  assert.deepEqual(seen, [["normalization", "customer-artifact"], ["analytics", "normalized"], ["assurance", "analyzed"]]);
  assert.equal(state.results.at(-1).artifact, "assured");
});
test("escalates spending above the approved limit using observed prior costs", async () => {
  const { seen, step } = fixture();
  const result = await step({ input: "customer-artifact", results: [{ artifact: "normalized", settledCost: "25" }] });
  assert.equal(result.blocked, "owner_approval_required");
  assert.equal(seen.at(-1), result.blocked);
});
test("reconciles existing purchases without broadcasts after funding becomes inactive", async () => {
  const { ports, step } = fixture();
  const state = await step({ input: "customer-artifact", results: [] });
  ports.funding = async () => ({ active: false, revenue: 0n });
  ports.advance = async (_, intent, input, options) => {
    assert.equal(options.reconcileOnly, true);
    return { status: "pending" };
  };
  assert.deepEqual(await step(state), state);
});

test("SQL checkpoint rejects unfunded order and serializes concurrent ticks", async () => {
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE service_job_funding(order_id TEXT)");
  sql.exec(readFileSync(new URL("../../../migrations/0006_commercial_runs.sql", import.meta.url), "utf8"));
  const db = {
    prepare(query) {
      const statement = sql.prepare(query);
      return {
        bind(...args) {
          return {
            first: async () => statement.get(...args),
            run: async () => ({ meta: statement.run(...args) })
          };
        }
      };
    }
  };
  assert.equal(await enqueueCommercialRun(db, "order", "buyer", "input", 10), false);
  sql.exec("INSERT INTO service_job_funding VALUES ('order')");
  assert.equal(await enqueueCommercialRun(db, "order", "buyer", "input", 10), true);
  assert.equal(await enqueueCommercialRun(db, "order", "buyer", "replacement", 10), false);
  const { ports } = fixture();
  assert.deepEqual(await Promise.all([
    checkpointCommercialRun(db, "order", ports, 10),
    checkpointCommercialRun(db, "order", ports, 10)
  ]), [true, false]);
  const row = sql.prepare("SELECT * FROM commercial_runs").get();
  assert.equal(row.revision, 1);
  assert.equal(row.next_run, 70);
  assert.equal(JSON.parse(row.state_json).input, "input");
  assert.equal(JSON.parse(row.state_json).intent.quoteId, "normalization");
  sql.close();
});

test("owner enrollment, monitoring and policy checks use persisted terms and treasury facts", async () => {
  const compiled = buildSync({
    entryPoints: [new URL("../src/commercial-adapter.ts", import.meta.url).pathname],
    bundle: true, platform: "node", format: "esm", write: false
  }).outputFiles[0].text;
  const { enrollOwnerRun, commercialPorts, getOwnerRunStatus } = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  const sql = new DatabaseSync(":memory:");
  sql.exec("CREATE TABLE service_job_funding(order_id TEXT); INSERT INTO service_job_funding VALUES ('order')");
  for (const migration of ["0006_commercial_runs", "0007_commercial_enrollment"]) {
    sql.exec(readFileSync(new URL(`../../../migrations/${migration}.sql`, import.meta.url), "utf8"));
  }
  const db = {
    prepare(query) {
      const statement = sql.prepare(query);
      return { bind: (...args) => ({
        first: async () => statement.get(...args), run: async () => ({ meta: statement.run(...args) })
      }) };
    }
  };
  const chain = {
    order: async () => ({ owner: "owner", businessId: "1", active: true, revenue: 100n, input: "input" }),
    treasury: async () => ({ cash: 20n, pending: 15n, payable: 5n })
  };
  const terms = { expiresAt: 20, maximumUnits: "40", minimumMarginBps: 1000, suppliers: ["2"] };
  await assert.rejects(enrollOwnerRun(db, chain, "order", "operator", terms, 10), /owner_required/);
  await enrollOwnerRun(db, chain, "order", "owner", terms, 10);
  await enrollOwnerRun(db, chain, "order", "owner", terms, 10);
  await assert.rejects(enrollOwnerRun(db, chain, "order", "owner", { ...terms, maximumUnits: "41" }, 10), /terms_conflict/);
  const ports = commercialPorts(db, chain, {
    quotes: async () => [{ id: "quote", serviceId: "normalize-csv", supplierId: "2", mode: "immediate", amount: 10n, expiresAt: 20 }],
    advance: async () => assert.fail("underfunded purchase must never advance")
  }, "tUSD8");
  assert.equal(await checkpointCommercialRun(db, "order", ports, 10), true);
  const observed = sql.prepare("SELECT * FROM commercial_observations").get();
  assert.deepEqual(JSON.parse(observed.facts_json), { cash: "20", pending: "15", payable: "5" });
  assert.equal(observed.exception, "owner_approval_required");
  assert.equal(await getOwnerRunStatus(db, "order", "operator"), null);
  const status = await getOwnerRunStatus(db, "order", "owner");
  assert.equal(status.exception, "owner_approval_required");
  assert.equal(status.revision, 1);
  assert.equal(Object.hasOwn(status, "input"), false);
  sql.close();
});

test("reconciled driver refuses substituted commitments and suppresses delivery when authorization expires", async () => {
  const compiled = buildSync({
    entryPoints: [new URL("../src/commercial-driver.ts", import.meta.url).pathname],
    bundle: true, platform: "node", format: "esm", write: false
  }).outputFiles[0].text;
  const { parseTickProof, reconciledProcurement } = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  const proof = parseTickProof({ purchaseId: "0x" + "01".repeat(32), commitment: { txHash: "0x" + "02".repeat(32), logIndex: 0 } });
  const { keccak256, stringToHex } = await import("viem");
  let sends = 0;
  const driver = reconciledProcurement(proof, {
    purchase: async () => ({ debtor: "buyer", supplier: "supplier", service: "normalize-csv",
      input: keccak256(stringToHex("input")), amount: 10n, expiresAt: 20, status: 2, immediate: false }),
    accepted: async () => null, bind: async () => {}, deliver: async () => { sends++; }
  });
  const run = { order_id: "order", business_id: "buyer", state_json: "", revision: 0 };
  assert.deepEqual(await driver.quotes(run, "normalization", "modified"), []);
  const [quote] = await driver.quotes(run, "normalization", "input");
  const intent = { id: quote.purchaseId, quoteId: quote.id, supplierId: quote.supplierId,
    serviceId: quote.serviceId, amount: "10", mode: "deferred" };
  assert.deepEqual(await driver.advance(run, { ...intent, id: "different" }, "input", { now: 10, reconcileOnly: false }), { status: "pending" });
  await driver.advance(run, intent, "input", { now: 10, reconcileOnly: true });
  assert.equal(sends, 0);
  await driver.advance(run, intent, "input", { now: 10, reconcileOnly: false });
  assert.equal(sends, 1);
});
