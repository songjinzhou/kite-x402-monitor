import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const run = (input, ...args) =>
  spawnSync(process.execPath, ["summary.js", ...args], {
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

test("half-open UTC windows partition unordered samples without double counting", () => {
  const start = "2026-12-24T00:00:00Z";
  const end = "2026-12-25T00:00:00Z";
  const input = [
    end,
    "2026-12-24T23:59:59.999Z",
    start,
    "2026-12-23T23:59:59.999Z",
  ]
    .map((checkedAt, i) =>
      JSON.stringify({ checkedAt, chain: "testnet", code: "ok", latencyMs: i }),
    )
    .join("\n");
  const result = run(input, "--until", end, "--since", start);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).testnet.samples, 2);
  assert.equal(JSON.parse(result.stdout).testnet.p95Ms, 2);
  for (const [flag, value] of [
    ["--until", start],
    ["--since", end],
  ])
    assert.equal(JSON.parse(run(input, flag, value).stdout).testnet.samples, 1);
  const empty = run(input, "--since", "2027-01-01T00:00:00Z");
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /No samples/);
});
test("invalid windows and undated records produce no partial output", () => {
  const start = "2026-12-24T00:00:00Z";
  const row = JSON.stringify({
    chain: "mainnet",
    code: "ok",
    latencyMs: 10,
    checkedAt: start,
  });
  for (const args of [
    ["--since", "2026-02-30T00:00:00Z"],
    ["--since", start, "--until", start],
    ["--since", start, "--since", start],
    ["--until"],
    ["--since", "2026-01-01T00:00:00"],
  ]) {
    const result = run(row, ...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
  }
  assert.equal(
    run(row + "\n" + row.replace("checkedAt", "missing"), "--since", start)
      .status,
    2,
  );
});

test("reports exact quote ranges per network including price alerts", () => {
  const row = (chain, atomic, code = "ok") =>
    JSON.stringify({ chain, code, atomic, latencyMs: 3 });
  const result = run(
    [
      row("mainnet", "9007199254740993000002", "price_exceeded"),
      row("testnet", "1"),
      row("mainnet", undefined, "timeout"),
      row("mainnet", "9007199254740993000001"),
      row("testnet", "10000000000000000000", "latency_exceeded"),
    ].join("\n"),
  );
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.mainnet.quotes, {
    token: "USDC.e",
    count: 2,
    min: "9007199254740993.000001",
    max: "9007199254740993.000002",
  });
  assert.deepEqual(report.testnet.quotes, {
    token: "pieUSD",
    count: 2,
    min: "0.000000000000000001",
    max: "10",
  });
});
test("rejects invalid atomic quotes without reporting partial ranges", () => {
  for (const atomic of [0, "0", "01", "-1", "0.5", String(1n << 256n)]) {
    const result = run(
      JSON.stringify({ chain: "mainnet", latencyMs: 1, code: "ok", atomic }),
    );
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
  }
});
