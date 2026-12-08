# SOLQUANT-402

Production-grade **x402 v2 + v1** pay-per-call quantitative intelligence API for
**Solana Mainnet USDC**, deployed on **Cloudflare Workers**.

No API keys. No accounts. No npm runtime dependencies. A signed USDC payment
header buys a JSON answer.

- Live: <https://x402.monis.dpdns.org>
- Merchant `payTo`: `AWLoj1kvKdq5BGWVa4BVhUyyp7RUpwYDBS6sfUdHa8DA`
- Asset: USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (6 decimals)
- Network v2: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` · v1: `solana`
- Facilitator: `https://facilitator.payai.network`

## Endpoints

| Route | Price | What you get |
| --- | --- | --- |
| `GET /x402/perps-hedge` | $0.01 (10000) | Jupiter Perps notional, 1% maintenance liquidation rail, JLP borrow carry, ranked Polymarket catalysts (5¢–80¢), optimal binary hedge sizing and drawdown reduction |
| `GET /x402/pmamm-quote` | $0.005 (5000) | Exact Paradigm static + dynamic pm-AMM quotes across 8 sizes ($100–$25k) vs pool-value-matched CPMM and LMSR, plus normalized LVR across p ∈ [0.05, 0.95]. `npm run bench:pmamm` measures a 0.085 ms median |
| `GET /x402/pq-audit` | $0.01 (10000) | Live Solana account audit: SOL balance, executable status, SPL accounts, signature history, Ed25519 harvest-now exposure, risk tier, readiness score, and Falcon-512 / ML-DSA-44 / SLH-DSA-128s tx overhead |
| `GET /x402/swap-route` | $0.005 (5000) | Live Jupiter Lite Swap quote with exact decimals, route hops, price impact, and optional unsigned versioned tx |

Free: `GET /`, `/.well-known/x402`, `/llms.txt`, `/openapi.json`, `/api/health`,
`/preview/pmamm`, `/preview/pq-audit`, `/preview/perps-hedge`, `/preview/swap-route`.

## Protocol behaviour

1. No `PAYMENT-SIGNATURE` / `X-PAYMENT` → `402` with base64 `PAYMENT-REQUIRED`
   (v2 challenge + bazaar extension) and a body carrying both v2 and v1 `accepts`.
2. Header present → base64 JSON decoded → version detected → facilitator
   `/verify`.
3. Handler executes **before** settlement, so an upstream failure returns `502`
   with `charged: false` and never debits the caller.
4. `/settle` → `200` with the base64 receipt in **both** `PAYMENT-RESPONSE` and
   `X-PAYMENT-RESPONSE`.

Every response carries CORS plus `X-Content-Type-Options: nosniff`; `OPTIONS`
returns `204`.

## Layout

```
src/lib/x402.mjs        protocol core (challenge, verify, execute, settle)
src/lib/pmamm.mjs       exact pm-AMM math (erfc CDF, Acklam inverse, bisection)
src/lib/solana-intel.mjs Solana RPC audit + PQ overhead table
src/lib/market.mjs      Jupiter Perps, Polymarket catalysts, Jupiter Swap
src/lib/routes.mjs      route table + pre-payment query validation
src/lib/discovery.mjs   .well-known/x402, llms.txt, OpenAPI 3.1
src/lib/render.mjs      dark-terminal landing page
src/app.mjs             Request -> Response router
src/worker.mjs          Workers entry (export default { fetch })
src/server.mjs          local node:http dev server
scripts/build-worker.mjs zero-dep single-file bundler
test/solquant402.test.mjs 34 node:test cases
```

## Develop

```sh
npm test          # build dist/worker.mjs, then run node --test
npm start         # http://127.0.0.1:8787
```

Deploy with Wrangler:

```sh
npx wrangler deploy
```

## Notes

- Outbound `fetch` is always wrapped (`(...args) => fetchImpl(...args)`), never
  bound to an object, avoiding Workers `Illegal invocation`.
- `src/**` has no `node:fs`, no Node built-ins, and no dynamic `import()`.
- PayAI `/supported` is cached for 5 minutes; the known-good Solana fee payer is
  used if the facilitator is unreachable.
- Concurrent outbound calls stay at ≤ 5 per wave.
- `/x402/pq-audit` races keyless RPC hosts (Pocket, publicnode, Tatum,
  api.mainnet-beta) and reads SPL holdings from Jupiter Ultra, because public
  providers block `getTokenAccountsByOwner` for anonymous callers. Verified
  10/10 live, 1.1–2.4 s.
- Workers freeze `performance.now()` during synchronous CPU, so `computeMs`
  can read `0` on the edge; `scripts/bench-pmamm.mjs` measures the identical
  pure module on Node (median 0.085 ms/quote, 739 deterministic math ops).
- Read-only data: Jupiter Perps, Jupiter Lite Swap, Polymarket Gamma, Solana
  public RPC. Never asks for or stores private keys.

MIT licensed.
