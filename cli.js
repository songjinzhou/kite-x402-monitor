import { monitor } from "./monitor.js";
try {
  if (process.argv.length !== 4) throw new Error();
  const result = await monitor(process.argv[3], process.argv[2]);
  console.log(JSON.stringify(result));
  process.exitCode = result.code === "ok" ? 0 : 1;
} catch {
  console.error("Usage: node cli.js <testnet|mainnet> <http(s) endpoint>");
  process.exitCode = 2;
}
