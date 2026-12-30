import { isAtomicQuote, tokenAmount } from "./monitor.js";
import { createInterface } from "node:readline";

function timestamp(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
  )
    throw new Error();
  const ms = Date.parse(value);
  if (
    new Date(ms).toISOString() !==
    value.replace(/(\d{2}:\d{2}:\d{2})Z$/, "$1.000Z")
  )
    throw new Error();
  return ms;
}

let maxFailures;
let minSamples;
let since = -Infinity;
let until = Infinity;
try {
  const args = process.argv.slice(2);
  const seen = new Set();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (seen.has(key)) throw new Error();
    seen.add(key);
    if (key === "--since") since = timestamp(args[i + 1]);
    else if (key === "--until") until = timestamp(args[i + 1]);
    else if (key === "--max-failures" || key === "--min-samples") {
      const value = args[i + 1];
      if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)))
        throw new Error();
      if (key === "--min-samples") {
        if (value === "0") throw new Error();
        minSamples = Number(value);
      } else maxFailures = Number(value);
    } else throw new Error();
  }
  if (since >= until) throw new Error();
} catch {
  console.error(
    "Usage: node summary.js [--since <UTC timestamp>] [--until <UTC timestamp>] [--max-failures <count>] [--min-samples <count>]",
  );
  process.exit(2);
}

const groups = new Map();
let line = 0;
try {
  for await (const raw of createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })) {
    line++;
    if (!raw.trim()) continue;
    const {
      chain,
      code,
      latencyMs,
      latencyExceeded,
      checkedAt,
      atomic,
      status,
    } = JSON.parse(raw);
    if (
      !["mainnet", "testnet"].includes(chain) ||
      typeof code !== "string" ||
      !/^[a-z][a-z_]{0,63}$/.test(code) ||
      !Number.isSafeInteger(latencyMs) ||
      latencyMs < 0 ||
      (latencyExceeded !== undefined && typeof latencyExceeded !== "boolean")
    )
      throw new Error();
    if (since !== -Infinity || until !== Infinity) {
      const at = timestamp(checkedAt);
      if (at < since || at >= until) continue;
    }
    const group = groups.get(chain) ?? {
      codes: Object.create(null),
      times: [],
      slow: 0,
    };
    if (status !== undefined) {
      if (
        status !== null &&
        (!Number.isInteger(status) || status < 100 || status > 599)
      )
        throw new Error();
      const http = (group.http ??= {
        statuses: {},
        noResponse: 0,
        recorded: 0,
      });
      http.recorded++;
      if (status === null) http.noResponse++;
      else http.statuses[status] = (http.statuses[status] ?? 0) + 1;
    }
    if (atomic !== undefined) {
      if (!isAtomicQuote(atomic)) throw new Error();
      const value = BigInt(atomic);
      const range = (group.range ??= { min: value, max: value, count: 0 });
      range.count++;
      if (value < range.min) range.min = value;
      if (value > range.max) range.max = value;
    }
    group.codes[code] = (group.codes[code] ?? 0) + 1;
    if (latencyExceeded || code === "latency_exceeded") group.slow++;
    group.times.push(latencyMs);
    groups.set(chain, group);
  }
  if (!groups.size) throw new Error("no samples");
  const report = {};
  for (const [chain, { codes, times, slow, range, http }] of groups) {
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
    if (minSamples !== undefined) {
      const result = report[chain];
      result.minSamples = minSamples;
      result.insufficientSamples = samples < minSamples;
      if (result.insufficientSamples) process.exitCode = 1;
    }
    if (maxFailures !== undefined) {
      const result = report[chain];
      result.maxFailures = maxFailures;
      result.failureLimitExceeded = result.failed > maxFailures;
      if (result.failureLimitExceeded) process.exitCode = 1;
    }
    if (http)
      report[chain].http = {
        statuses: http.statuses,
        noResponse: http.noResponse,
        unrecorded: samples - http.recorded,
      };
    if (range) {
      const { token, amount: min } = tokenAmount(chain, String(range.min));
      const { amount: max } = tokenAmount(chain, String(range.max));
      report[chain].quotes = { token, count: range.count, min, max };
    }
  }
  console.log(JSON.stringify(report));
} catch (error) {
  console.error(
    error.message === "no samples"
      ? "No samples in reporting window"
      : "Invalid monitor input at line " + line,
  );
  process.exitCode = 2;
}
