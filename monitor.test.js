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

test("price ceiling is inclusive and exact above Number.MAX_SAFE_INTEGER", async (t) => {
  const url = await serve(t, (_, res) => reply(res, [offer]));
  for (const [price, code] of [
    ["9007199254740993", "price_exceeded"],
    ["9007199254740993.000001", "ok"],
    ["9007199254740993.000002", "ok"],
    ["0", "price_exceeded"],
  ]) {
    const result = await monitor(url, "mainnet", 5000, price);
    assert.equal(result.code, code);
    assert.equal(result.maxPrice, price);
    assert.equal(result.atomic, offer.amount);
  }
});
test("invalid limits fail before contacting the endpoint", async (t) => {
  let calls = 0;
  const url = await serve(t, (_, res) => {
    calls++;
    reply(res, [offer]);
  });
  for (const price of ["-1", "1e3", "1.0000001", "1.", "", 1, "9".repeat(78)]) {
    await assert.rejects(monitor(url, "mainnet", 5000, price), RangeError);
  }
  assert.equal(calls, 0);
});
test("CLI reports a single atomic unit over the testnet ceiling", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const url = await serve(t, (_, res) =>
    reply(res, [
      {
        ...offer,
        network: "eip155:2368",
        asset: "0x38129cf4CE5E183eFF248F42A7D345Bb1B47621A",
        amount: "1000000000000001",
      },
    ]),
  );
  const run = (price) =>
    promisify(execFile)(
      process.execPath,
      ["cli.js", "testnet", url, "--max-price", price],
      { cwd: new URL(".", import.meta.url) },
    );
  await assert.rejects(
    run("0.001"),
    (e) => e.code === 1 && JSON.parse(e.stdout).code === "price_exceeded",
  );
  assert.equal(
    JSON.parse((await run("0.001000000000000001")).stdout).code,
    "ok",
  );
  await assert.rejects(run("abc"), { code: 2 });
});

test("CLI alerts on slow quotes while retaining price and HTTP failures", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  let calls = 0;
  const url = await serve(t, (_, res) => {
    calls++;
    setTimeout(
      () => (calls === 4 ? res.writeHead(503).end() : reply(res, [offer])),
      35,
    );
  });
  const run = (...args) =>
    promisify(execFile)(process.execPath, ["cli.js", "mainnet", url, ...args], {
      cwd: new URL(".", import.meta.url),
    });
  const flag = "--max-latency-ms";
  for (const args of [
    [flag],
    [flag, "0"],
    [flag, "1.5"],
    [flag, "5", flag, "6"],
    ["--unknown", "1"],
  ]) {
    await assert.rejects(run(...args), { code: 2 });
  }
  assert.equal(calls, 0);
  const quick = JSON.parse((await run(flag, "5000")).stdout);
  assert.equal(quick.latencyExceeded, false);
  assert.equal(quick.code, "ok");
  for (const [args, code] of [
    [[flag, "1"], "latency_exceeded"],
    [["--max-price", "0", flag, "1"], "price_exceeded"],
    [[flag, "1", "--max-price", "0"], "unexpected_status"],
  ]) {
    await assert.rejects(run(...args), (error) => {
      const data = JSON.parse(error.stdout);
      assert.equal(error.code, 1);
      assert.equal(data.code, code);
      assert.equal(data.latencyExceeded, true);
      assert.equal(data.maxLatencyMs, 1);
      assert.ok(data.latencyMs > 1);
      return true;
    });
  }
});

test("recipient selection precedes price checks and ignores malformed quotes", async (t) => {
  const recipient = "0x" + "ab".repeat(20);
  const url = await serve(t, (_, res) =>
    reply(res, [
      offer,
      { ...offer, payTo: recipient, amount: "0" },
      { ...offer, payTo: recipient, amount: "250000" },
    ]),
  );
  const inspect = (price) =>
    monitor(url, "mainnet", 5000, price, "0x" + "AB".repeat(20));
  const result = await inspect("0.25");
  assert.equal(result.code, "ok");
  assert.equal(result.amount, "0.25");
  assert.equal((await inspect("0.249999")).code, "price_exceeded");
  assert.equal((await monitor(url, "mainnet")).atomic, offer.amount);
});
test("CLI rejects bad recipients locally and reports a change without logging addresses", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  let calls = 0;
  const url = await serve(t, (_, res) => {
    calls++;
    reply(res, [offer]);
  });
  const run = (address) =>
    promisify(execFile)(
      process.execPath,
      ["cli.js", "mainnet", url, "--pay-to", address],
      { cwd: new URL(".", import.meta.url) },
    );
  for (const address of [
    "0x1234",
    "0x" + "0".repeat(40),
    "0x" + "g".repeat(40),
  ])
    await assert.rejects(run(address), { code: 2 });
  assert.equal(calls, 0);
  const other = "0x" + "2".repeat(40);
  await assert.rejects(run(other), (error) => {
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stdout).code, "recipient_mismatch");
    for (const address of [other, offer.payTo])
      assert.ok(!(error.stdout + error.stderr).includes(address));
    return true;
  });
  assert.equal(JSON.parse((await run(offer.payTo)).stdout).code, "ok");
});

test("CLI separates the request timeout from latency alerts", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  let calls = 0;
  const url = await serve(t, (_, res) => {
    calls++;
    const timer = setTimeout(() => reply(res, [offer]), 150);
    res.on("close", () => clearTimeout(timer));
  });
  const run = (value) =>
    promisify(execFile)(
      process.execPath,
      [
        "cli.js",
        "mainnet",
        url,
        "--timeout-ms",
        value,
        "--max-latency-ms",
        "1",
      ],
      { cwd: new URL(".", import.meta.url) },
    );
  for (const invalid of ["0", "-1", "10.5", "300001", "1e2"])
    await assert.rejects(run(invalid), { code: 2 });
  assert.equal(calls, 0);
  for (const [limit, expected] of [
    ["50", "timeout"],
    ["300000", "latency_exceeded"],
  ]) {
    await assert.rejects(run(limit), (error) => {
      assert.equal(error.code, 1);
      const result = JSON.parse(error.stdout);
      assert.equal(result.code, expected);
      assert.equal(result.latencyExceeded, true);
      assert.equal(result.status, expected === "timeout" ? null : 402);
      return true;
    });
  }
});

test("rejects ambiguous targets before GET and preserves encoded route data", async (t) => {
  const paths = [];
  const url = await serve(t, (req, res) => {
    paths.push(req.url);
    reply(res, [offer]);
  });
  for (const target of [
    url.replace("http://", "http:/"),
    url.replace("http://", "http:///"),
    url.replace("/v1/", "\\v1/"),
    url.replace("/echo", "\\echo"),
    url.replace("echo", "ec\nho"),
    url + "#",
  ]) {
    await assert.rejects(monitor(target, "mainnet"), /Invalid target/);
  }
  assert.deepEqual(paths, []);
  const exact = url + "%5Cpart?pattern=a%5Cb";
  assert.equal((await monitor(exact, "mainnet")).code, "ok");
  assert.deepEqual(paths, ["/v1/echo%5Cpart?pattern=a%5Cb"]);
});
