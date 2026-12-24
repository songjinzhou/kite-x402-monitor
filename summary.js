import { createInterface } from "node:readline";

const groups = new Map();
let line = 0;
try {
  for await (const raw of createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })) {
    line++;
    if (!raw.trim()) continue;
    const { chain, code, latencyMs, latencyExceeded } = JSON.parse(raw);
    if (
      !["mainnet", "testnet"].includes(chain) ||
      typeof code !== "string" ||
      !/^[a-z][a-z_]{0,63}$/.test(code) ||
      !Number.isSafeInteger(latencyMs) ||
      latencyMs < 0 ||
      (latencyExceeded !== undefined && typeof latencyExceeded !== "boolean")
    )
      throw new Error();
    const group = groups.get(chain) ?? {
      codes: Object.create(null),
      times: [],
      slow: 0,
    };
    group.codes[code] = (group.codes[code] ?? 0) + 1;
    if (latencyExceeded || code === "latency_exceeded") group.slow++;
    group.times.push(latencyMs);
    groups.set(chain, group);
  }
  if (!groups.size) throw new Error();
  const report = {};
  for (const [chain, { codes, times, slow }] of groups) {
    times.sort((a, b) => a - b);
    const samples = times.length;
    const percentile = (p) => times[Math.ceil((samples * p) / 100) - 1];
    report[chain] = {
      samples,
      failed: samples - (codes.ok ?? 0),
      slow,
      p50Ms: percentile(50),
      p95Ms: percentile(95),
      codes,
    };
  }
  console.log(JSON.stringify(report));
} catch {
  console.error("Invalid or empty monitor input at line " + line);
  process.exitCode = 2;
}
