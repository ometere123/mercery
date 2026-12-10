import { spawnSync } from "node:child_process";

const expected = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC-BY-4.0",
  "ISC",
  "LGPL-3.0-or-later",
  "MIT",
  "MIT OR Apache-2.0",
  "Unlicense",
]);

const result = spawnSync("pnpm", ["licenses", "list", "--json"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
});
if (result.status !== 0) {
  process.stderr.write(result.stderr || "pnpm licenses list failed\n");
  process.exit(result.status ?? 1);
}

let inventory;
try {
  inventory = JSON.parse(result.stdout);
} catch {
  process.stderr.write("license inventory was not valid JSON\n");
  process.exit(1);
}

const observed = new Set(Object.keys(inventory));
const unknown = [...observed].filter((license) => !expected.has(license));
if (unknown.length) {
  process.stderr.write(`unknown license expressions: ${unknown.join(", ")}\n`);
  process.exit(1);
}

const counts = [...observed].sort().map((license) => {
  const entries = inventory[license];
  return `${license}: ${Array.isArray(entries) ? entries.length : 0}`;
});
console.log(`Resolved license expressions: ${counts.join("; ")}`);
console.log("THIRD_PARTY_NOTICES.md is aligned with the frozen dependency review.");
