import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { monitor } from "./monitor.js";

const offer = {
  scheme: "exact",
  network: "eip155:2366",
  asset: "0x7aB6f3ed87C42eF0aDb67Ed95090f8bF5240149e",
  amount: "9007199254740993000001",
  payTo: "0x" + "1".repeat(40),
  maxTimeoutSeconds: 60,
};
async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return "http://127.0.0.1:" + server.address().port + "/v1/echo";
}
function reply(res, accepts) {
  res.writeHead(402, {
    "Payment-Required": Buffer.from(
      JSON.stringify({ x402Version: 2, accepts }),
    ).toString("base64"),
  });
  res.end();
}
test("unpaid GET finds a matching alternative and preserves large quotes", async (t) => {
  const url = await serve(t, (req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.headers["payment-signature"], undefined);
    reply(res, [{ ...offer, network: "eip155:1" }, offer]);
  });
  const result = await monitor(url, "mainnet");
  assert.equal(result.amount, "9007199254740993.000001");
  assert.equal(result.code, "ok");
  assert.equal((await monitor(url, "testnet")).code, "no_kite_offer");
});
test("testnet uses 18 decimals", async (t) => {
  const url = await serve(t, (_, res) =>
    reply(res, [
      {
        ...offer,
        network: "eip155:2368",
        asset: "0x38129cf4CE5E183eFF248F42A7D345Bb1B47621A",
        amount: "1000000000000000",
      },
    ]),
  );
  assert.equal((await monitor(url, "testnet")).amount, "0.001");
});
test("rejects malformed 402, zero, overflow and unrecognized asset", async (t) => {
  const variants = [
    { amount: "0" },
    { amount: String(1n << 256n) },
    { asset: "0x" + "1".repeat(40) },
  ];
  const url = await serve(t, (_, res) => {
    if (variants.length) reply(res, [{ ...offer, ...variants.shift() }]);
    else res.writeHead(402, { "Payment-Required": "???" }).end();
  });
  for (const code of [
    "invalid_offer",
    "invalid_offer",
    "no_kite_offer",
    "invalid_header",
  ])
    assert.equal((await monitor(url, "mainnet")).code, code);
});
test("redirects are reported without following", async (t) => {
  let calls = 0;
  const url = await serve(t, (_, res) => {
    calls++;
    res.writeHead(302, { location: "/other" }).end();
  });
  assert.equal((await monitor(url, "mainnet")).status, 302);
  assert.equal(calls, 1);
});
test("limits wait time", async (t) => {
  const url = await serve(t, () => {});
  assert.equal((await monitor(url, "mainnet", 50)).code, "timeout");
});
test("rejects credentials before fetch", async () => {
  await assert.rejects(monitor("https://user:pass@example.org", "mainnet"));
});
