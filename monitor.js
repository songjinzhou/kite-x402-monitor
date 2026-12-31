// Kite payment assets, pinned to the network definitions linked in README.
const chains = {
  mainnet: [
    "eip155:2366",
    "0x7ab6f3ed87c42ef0adb67ed95090f8bf5240149e",
    6,
    "USDC.e",
  ],
  testnet: [
    "eip155:2368",
    "0x38129cf4ce5e183eff248f42a7d345bb1b47621a",
    18,
    "pieUSD",
  ],
};

function isRecipient(value) {
  return (
    typeof value === "string" &&
    /^0x[0-9a-f]{40}$/i.test(value) &&
    !/^0x0+$/i.test(value)
  );
}

export function isAtomicQuote(value) {
  return (
    typeof value === "string" &&
    /^[1-9]\d{0,77}$/.test(value) &&
    BigInt(value) < 1n << 256n
  );
}

export function tokenAmount(chain, atomic) {
  const [, , decimals, token] = chains[chain];
  const digits = atomic.padStart(decimals + 1, "0");
  const amount = (
    digits.slice(0, -decimals) +
    "." +
    digits.slice(-decimals)
  ).replace(/\.?0+$/, "");
  return { token, amount };
}

function quote(header, chain, recipient) {
  if (!header || header.length > 16384) return { code: "invalid_header" };
  const bytes = Buffer.from(header, "base64");
  if (bytes.toString("base64") !== header) return { code: "invalid_header" };
  let data;
  try {
    data = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
  } catch {
    return { code: "invalid_header" };
  }
  if (data?.x402Version !== 2 || !Array.isArray(data.accepts))
    return { code: "invalid_challenge" };
  const [network, asset] = chains[chain];
  const offers = data.accepts.filter(
    (o) =>
      o?.network === network &&
      o.scheme === "exact" &&
      typeof o.asset === "string" &&
      o.asset.toLowerCase() === asset,
  );
  if (!offers.length) return { code: "no_kite_offer" };
  const validOffers = offers.filter(
    (o) =>
      isAtomicQuote(o.amount) &&
      isRecipient(o.payTo) &&
      Number.isSafeInteger(o.maxTimeoutSeconds) &&
      o.maxTimeoutSeconds > 0,
  );
  if (!validOffers.length) return { code: "invalid_offer" };
  const valid =
    recipient === undefined
      ? validOffers[0]
      : validOffers.find((o) => o.payTo.toLowerCase() === recipient);
  if (!valid) return { code: "recipient_mismatch" };
  return {
    code: "ok",
    network,
    ...tokenAmount(chain, valid.amount),
    atomic: valid.amount,
  };
}

function parseLimit(value, decimals) {
  if (
    typeof value !== "string" ||
    value.length > 80 ||
    !/^(0|[1-9]\d*)(\.\d+)?$/.test(value)
  )
    throw new RangeError("Invalid token limit");
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals)
    throw new RangeError("Excess token precision");
  const limit = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (limit >= 1n << 256n) throw new RangeError("Token limit out of range");
  return limit;
}

export async function monitor(
  endpoint,
  chain,
  timeoutMs = 5000,
  maxPrice,
  expectedPayTo,
) {
  if (expectedPayTo !== undefined && !isRecipient(expectedPayTo))
    throw new RangeError("Invalid recipient");
  // Check the original text before URL parsing repairs an ambiguous target.
  const target = String(endpoint);
  if (
    !/^https?:\/\/[^/\\?#\s]/i.test(target) ||
    /[\t\r\n]/.test(target) ||
    /^[^?#]*\\/.test(target)
  )
    throw new Error("Invalid target");
  const url = new URL(target);
  if (
    !Object.hasOwn(chains, chain) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href.includes("#")
  )
    throw new Error("Invalid target");
  const limit =
    maxPrice === undefined ? undefined : parseLimit(maxPrice, chains[chain][2]);
  const signal = AbortSignal.timeout(timeoutMs);
  const checkedAt = new Date().toISOString();
  const start = performance.now();
  let response;
  let result;
  try {
    response = await fetch(url, {
      signal,
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
    });
    result =
      response.status === 402
        ? quote(
            response.headers.get("payment-required"),
            chain,
            expectedPayTo?.toLowerCase(),
          )
        : { code: "unexpected_status" };
  } catch (error) {
    if (!signal.aborted && !(error instanceof TypeError)) throw error;
    result = { code: signal.aborted ? "timeout" : "unreachable" };
  } finally {
    await response?.body?.cancel().catch(() => {});
  }
  if (result.code === "ok" && limit !== undefined) {
    result.maxPrice = maxPrice;
    if (BigInt(result.atomic) > limit) result.code = "price_exceeded";
  }
  return {
    checkedAt,
    chain,
    status: response?.status ?? null,
    latencyMs: Math.round(performance.now() - start),
    ...result,
  };
}
