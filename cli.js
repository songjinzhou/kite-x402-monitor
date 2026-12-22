import { monitor } from "./monitor.js";

const [chain, endpoint, flag, maxPrice] = process.argv.slice(2);
try {
  if (
    process.argv.length !== 4 &&
    !(process.argv.length === 6 && flag === "--max-price")
  )
    throw new Error();
  const result = await monitor(endpoint, chain, 5000, maxPrice);
  console.log(JSON.stringify(result));
  process.exitCode = result.code === "ok" ? 0 : 1;
} catch {
  console.error(
    "Usage: node cli.js <testnet|mainnet> <http(s) endpoint> [--max-price <decimal>]",
  );
  process.exitCode = 2;
}
