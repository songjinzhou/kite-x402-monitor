import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const run = (input) =>
  spawnSync(process.execPath, ["summary.js"], {
    cwd: new URL(".", import.meta.url),
    input,
    encoding: "utf8",
  });
test("partitions chains, counts concurrent alerts once and uses nearest-rank p95", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    chain: "mainnet",
    code: "ok",
    latencyMs: 20 - i,
  }));
  Object.assign(rows[0], { code: "price_exceeded", latencyExceeded: true });
  Object.assign(rows[1], { code: "latency_exceeded", latencyExceeded: true });
  rows.push({ chain: "testnet", code: "timeout", latencyMs: 5000 });
  const result = run(rows.map((row) => JSON.stringify(row)).join("\r\n\r\n"));
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    mainnet: {
      samples: 20,
      failed: 2,
      slow: 2,
      p50Ms: 10,
      p95Ms: 19,
      codes: { ok: 18, price_exceeded: 1, latency_exceeded: 1 },
    },
    testnet: {
      samples: 1,
      failed: 1,
      slow: 0,
      p50Ms: 5000,
      p95Ms: 5000,
      codes: { timeout: 1 },
    },
  });
});
test("bad input does not leak data or emit partial summaries", () => {
  const good = '{"chain":"mainnet","code":"ok","latencyMs":0}\n';
  for (const input of [
    "",
    good + "SECRET",
    good + good.replace("mainnet", "unknown"),
    good.replace(":0", ":-1"),
  ]) {
    const result = run(input);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /SECRET/);
  }
});
