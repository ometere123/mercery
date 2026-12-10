import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fetchFinancialExport } from "../src/app/financial-export.ts";

const head = { businessId: 7, ownerAddress: "owner", sequence: 1, lastHash: "hash" };

function fixture({ status = 200, lastHead = head, records = [{ sequence: 1, record_hash: "hash" }] } = {}) {
  let headReads = 0;
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    const endpoint = new URL(url).pathname.split("/").at(-1);
    if (status !== 200) return new Response(null, { status });
    return Response.json({
      head: endpoint === "head" && ++headReads > 1 ? lastHead : head,
      records: { businessId: 7, records },
      report: { businessId: 7, head, journalLineCount: 2 },
    }[endpoint]);
  };
  return { calls, run: () => fetchFinancialExport("https://worker.example/", 7, "private-token", undefined, request) };
}

test("owner export uses authenticated noncached reads and excludes the token", async () => {
  const { calls, run } = fixture();
  const result = await run();
  assert.equal(result.records.length, 1);
  assert.equal(result.coverage.signedRecordsComplete, true);
  assert.equal(calls.length, 4);
  for (const { url, options } of calls) {
    assert.equal(new URL(url).search, "?businessId=7");
    assert.equal(options.headers.Authorization, "Bearer private-token");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
  }
  assert.doesNotMatch(JSON.stringify(result), /private-token/);
});

test("denied sessions never produce exports or trigger more reads", async () => {
  for (const [status, message] of [[401, /Sign in/], [403, /owner/]]) {
    const { calls, run } = fixture({ status });
    await assert.rejects(run, message);
    assert.equal(calls.length, 1);
  }
});

test("rejects another tenant, a changed head or an inconsistent record page", async () => {
  await assert.rejects(fixture({ lastHead: { ...head, businessId: 8 } }).run, /different enterprise/);
  await assert.rejects(fixture({ lastHead: { ...head, sequence: 2 } }).run, /snapshot/);
  await assert.rejects(fixture({ records: [{ sequence: 1, record_hash: "wrong" }] }).run, /snapshot/);
});

test("documents owner authentication for every export endpoint", async () => {
  const spec = JSON.parse(await readFile(new URL("../public/developer/openapi.json", import.meta.url), "utf8"));
  for (const name of ["head", "records", "report"]) {
    const operation = spec.paths[`/v1/financial/${name}`].get;
    assert.deepEqual(operation.security, [{ walletSession: [] }]);
    assert.equal(operation.parameters[0].name, "businessId");
    assert.equal(operation.parameters[0].required, true);
  }
});
