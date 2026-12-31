# Kite x402 Monitor

Check whether a paid HTTP route advertises an x402 v2 exact offer for Kite.
Run once per scheduled check and collect one JSON line per invocation. No wallet,
payment signature, or API key is required. Node.js 22 or newer, no dependencies.

## Usage

Start a local Kite x402 Hono testnet service with a protected echo route, then run

```sh
node cli.js testnet http://127.0.0.1:3000/v1/echo
npm test
```

Replace the example endpoint with your own service. Choose mainnet or testnet
explicitly. For periodic checks, run the command from a scheduler and append
stdout to a JSONL file. Use a separate file per endpoint. Reports omit URLs.

An unpaid GET defaults to a five-second timeout. The monitor does not follow redirects.
It checks HTTP 402, a base64 Payment-Required header and the first matching
valid exact offer. Each sample contains a UTC timestamp, HTTP status, elapsed
milliseconds, chain and result code. Successful samples include the network,
token and both atomic and decimal amounts as strings.

| Exit | Meaning |
| --- | --- |
| 0 | A matching offer was advertised |
| 1 | Timeout, transport error, unexpected status, malformed challenge or no valid matching offer |
| 2 | Invalid CLI arguments or unexpected execution failure |

## Network reference

The [Hono network definitions](https://github.com/BrKDDD/kite-x402-hono/blob/2cd5ff92657881e09639abcf73b1d6e8d53bd293/src/networks.ts)
pin USDC.e on eip155:2366 (6 decimals) and pieUSD on eip155:2368 (18 decimals).
Tests use loopback HTTP servers. A local interoperability check on 2026-12-21
against the Hono test harness at that revision returned 402 with 0.001 pieUSD
(1000000000000000 atomic units) and no verify, upstream or settle events.

Only check trusted endpoints you operate or have permission to monitor.
An advertised quote cannot confirm the intended merchant, upstream availability
or settlement. Never use a successful check as payment authorization.

## Alert on price changes

Set an inclusive ceiling for the first valid matching offer in token units.

```sh
node cli.js testnet http://127.0.0.1:3000/v1/echo --max-price 0.001
```

A quote above 0.001 pieUSD returns `price_exceeded` and exit status 1.
The JSON includes both the advertised price and the configured `maxPrice`.
The monitor compares integer atomic units, preserving even a one-unit difference.
Use a nonnegative decimal with at most 6 fractional places for mainnet or 18
for testnet. Invalid limits exit with status 2 before sending a request.
Omit the flag to check availability alone.

## Alert on slow responses

```sh
node cli.js testnet http://127.0.0.1:3000/v1/echo --max-latency-ms 750 --max-price 0.001
```

Use a positive integer number of milliseconds. The monitor still waits up to
the configured timeout for the response so a slow service can return a useful quote.
When the reported latency exceeds the limit, an otherwise successful check
returns `latency_exceeded` and exits with status 1. Price and HTTP failures keep
their original codes. Check `latencyExceeded` for a concurrent latency alert.
Omitting the flag preserves the original JSON format.

## Detect a change of payment recipient

Pass a known recipient address from your deployment configuration.

```sh
node cli.js testnet http://127.0.0.1:3000/v1/echo --pay-to "$PAY_TO" --max-price 0.001
```

The monitor checks the first valid offer for that recipient before applying
the price ceiling. It compares addresses case-insensitively. If valid offers
exist only for other recipients, the check reports `recipient_mismatch` and
exits with status 1. The JSON omits both addresses. A malformed or zero address
exits with status 2 before the request. Without this option, the first valid
offer on the selected network still determines the reported price.

## Summarize a monitoring window

Keep one file per service and select the time window before running the report.
For example, summarize the last 100 checks locally without making HTTP requests.

```sh
tail -n 100 checks.jsonl | node summary.js
```

The JSON groups samples by Kite network. Each group includes counts by result
code, failed checks (all non-ok results), and slow checks including latency
alerts that coincided with another failure. These counts can overlap.
The p50Ms and p95Ms fields use nearest rank over all recorded latencies,
including timeouts. Memory usage grows with sample count. Blank lines are
ignored. Empty input or malformed records exit with status 2 and no partial
report. By default a valid report exits with status 0 even when some checks failed.

### Select a UTC reporting window

To summarize December 25 in Beijing (UTC+8), use the two midnight boundaries
converted from local time.

```sh
node summary.js --since 2026-12-24T16:00:00Z --until 2026-12-25T16:00:00Z < checks.jsonl
```

The start is inclusive and the end exclusive. Either bound can be omitted.
Filtering uses each record's `checkedAt` in any input order. Use UTC timestamps
ending in Z with seconds and optional three-digit milliseconds. Invalid bounds,
missing or malformed timestamps during filtering, and windows with no samples
exit with status 2. Without filters, older records without timestamps still work.

### Set a request timeout

```sh
node cli.js testnet http://127.0.0.1:3000/v1/echo --max-latency-ms 750 --timeout-ms 2500
```

The latency threshold lets a slow quote arrive. The timeout aborts the request
if headers have not arrived in time. In this example, a valid quote after
900 ms reports `latency_exceeded`, while a request still waiting at 2500 ms
reports `timeout`. Both exit with status 1. Use an integer from 1 to 300000
milliseconds. Invalid values exit with status 2 before sending any request.

### Interpret the quote range

Each network with at least one recorded quote includes a `quotes` object.
For example, `{"token":"USDC.e","count":2,"min":"0.001","max":"0.002"}`
means two quotes were observed in the selected window. Price and latency
alerts still count when a quote was received. Records without an atomic
amount affect the check statistics alone. The report compares positive
uint256 atomic amounts as integers and prints token values as decimal
strings, preserving single-unit changes even for large amounts.

### Alert on repeated failures

Allow one failed check per network in the selected window.

```sh
node summary.js --since 2026-12-27T00:00:00Z --until 2026-12-28T00:00:00Z --max-failures 1 < checks.jsonl
```

Each non-OK sample counts once. The command prints the complete JSON report
with `maxFailures` and `failureLimitExceeded` per network. It exits with 1
if any network exceeds the limit, 0 if all stay within it, or 2 on input
errors. Use zero to alert on any failure. Omit the flag for reporting alone.

### Separate HTTP responses from monitoring outcomes

For each network with recorded status data, the summary includes an
`http` object. For example,
`{"statuses":{"402":2,"503":1},"noResponse":1,"unrecorded":1}`
describes five checks. Two received payment challenges, one received HTTP
503, one received no response, and one older record omitted the status.
An HTTP 402 can still fail a price or recipient check. Use `codes` for the
diagnostic verdicts. The HTTP breakdown does not change failure thresholds.

### Detect gaps in scheduled checks

For a service checked every five minutes, expect 12 records per hour.

```sh
node summary.js --since 2026-12-29T09:00:00Z --until 2026-12-29T10:00:00Z --min-samples 12 --max-failures 1 < checks.jsonl
```

Each network present in the window gets a `minSamples` target and an
`insufficientSamples` flag. Any shortfall exits with status 1, even when
every recorded check passed. Failed checks still count as samples. Use a
positive integer. This counts rows and does not deduplicate timestamps.
Use one file per expected network to catch a completely absent network.
An empty window exits with status 2. Alert on both nonzero statuses.

### Preserve the intended request path

Supply an absolute HTTP or HTTPS URL with two slashes after the scheme.
The monitor rejects missing or extra authority slashes, raw backslashes
before the query, tabs, line breaks and fragments (including an empty
trailing #). These checks run before sending the GET. Encode a literal
backslash in path data as %5C. Pass the original URL string when checking
configuration files because a constructed URL object may already have
normalized the path.
