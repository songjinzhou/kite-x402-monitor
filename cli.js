import { monitor } from "./monitor.js";

const [chain, endpoint, ...args] = process.argv.slice(2);
try {
  const flags = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    if (
      !["--max-price", "--max-latency-ms", "--pay-to", "--timeout-ms"].includes(
        name,
      ) ||
      flags.has(name) ||
      args[i + 1] === undefined
    )
      throw new Error();
    flags.set(name, args[i + 1]);
  }
  function milliseconds(name, maximum = Number.MAX_SAFE_INTEGER) {
    const value = flags.get(name);
    if (value === undefined) return undefined;
    if (!/^[1-9]\d*$/.test(value) || Number(value) > maximum) throw new Error();
    return Number(value);
  }
  const budget = milliseconds("--max-latency-ms");
  const timeout = milliseconds("--timeout-ms", 300000);
  const result = await monitor(
    endpoint,
    chain,
    timeout,
    flags.get("--max-price"),
    flags.get("--pay-to"),
  );
  if (budget !== undefined) {
    result.maxLatencyMs = budget;
    result.latencyExceeded = result.latencyMs > result.maxLatencyMs;
    if (result.code === "ok" && result.latencyExceeded)
      result.code = "latency_exceeded";
  }
  console.log(JSON.stringify(result));
  process.exitCode = result.code === "ok" ? 0 : 1;
} catch {
  console.error(
    "Usage: node cli.js <testnet|mainnet> <http(s) endpoint> [--pay-to <address>] [--max-price <decimal>] [--max-latency-ms <integer>] [--timeout-ms <integer>]",
  );
  process.exitCode = 2;
}
