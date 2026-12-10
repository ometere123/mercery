import fs from "node:fs";

const [source = "/tmp/mercery-restricted-report.json", destination = "evidence/v4-paid-report-2026-12-10.json"] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(source, "utf8"));
delete state.intents;
delete state.quoteKey;
state.publicEvidence = {
  privateSigningBytesOmitted: true,
  note: "Signed transaction bytes and idempotency secrets are intentionally excluded; hashes, canonical receipts, terms, artifacts, and replay evidence remain independently verifiable.",
};
fs.writeFileSync(destination, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o644 });
console.log(JSON.stringify({ destination, orderId: state.orderId, funding: state.records?.funding?.hash, delivery: state.records?.delivery?.deliveryTxHash ?? state.records?.delivery?.hash, acceptance: state.records?.accept?.hash }));
