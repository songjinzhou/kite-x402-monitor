import { monitor } from "./monitor.js";

const [chain, endpoint, ...args] = process.argv.slice(2);
try {
  const flags = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    if (
      !["--max-price", "--max-latency-ms", "--pay-to"].includes(name) ||
      flags.has(name) ||
      args[i + 1] === undefined
    )
      throw new Error();
    flags.set(name, args[i + 1]);
  }
  const budget = flags.get("--max-latency-ms");
  if (
    budget !== undefined &&
    (!/^[1-9]\d*$/.test(budget) || !Number.isSafeInteger(Number(budget)))
  )
    throw new Error();

  const result = await monitor(
    endpoint,
    chain,
    5000,
    flags.get("--max-price"),
    flags.get("--pay-to"),
  );
  if (budget !== undefined) {
    result.maxLatencyMs = Number(budget);
    result.latencyExceeded = result.latencyMs > result.maxLatencyMs;
    if (result.code === "ok" && result.latencyExceeded)
      result.code = "latency_exceeded";
  }
  console.log(JSON.stringify(result));
  process.exitCode = result.code === "ok" ? 0 : 1;
} catch {
  console.error(
    "Usage: node cli.js <testnet|mainnet> <http(s) endpoint> [--pay-to <address>] [--max-price <decimal>] [--max-latency-ms <integer>]",
  );
  process.exitCode = 2;
}
