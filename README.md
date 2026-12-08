# SOLQUANT-402

Production-grade **dual-chain x402 v2 + v1** pay-per-call quantitative
intelligence API, deployed on **Cloudflare Workers**, plus an **MCP 2025-03-26**
JSON-RPC discovery endpoint.

No API keys. No accounts. No npm runtime dependencies. A signed USDC payment
header on **Base Mainnet** or **Solana Mainnet** buys a JSON answer.

v1.2.0 adds the three highest-demand Bazaar categories: **token verdicts**,
**wallet/address risk**, and **smart-money orderflow** — each dual-chain where
it applies, each returning explicit `provenance` + `warnings[]` instead of
inventing a number when an upstream fails.

- Live: <https://x402.monis.dpdns.org>
- Base Mainnet (`eip155:8453` / v1 `base`)
  - USDC: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (6 decimals)
  - `payTo`: `0x9FEBfE0faE405d8A150E4734bf65B02565B28D3C`
  - EIP-712 extra: `{ "name": "USD Coin", "version": "2" }`
- Solana Mainnet (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` / v1 `solana`)
  - USDC: `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (6 decimals)
  - `payTo`: `AWLoj1kvKdq5BGWVa4BVhUyyp7RUpwYDBS6sfUdHa8DA`
  - Dynamic PayAI `feePayer` in `extra`
- Facilitator: `https://facilitator.payai.network`

## Endpoints

| Route | Price | What you get |
| --- | --- | --- |
| `GET /x402/perps-hedge` | $0.01 (10000) | Jupiter Perps notional, 1% maintenance liquidation rail, JLP borrow carry, ranked Polymarket catalysts (5¢–80¢), optimal binary hedge sizing and drawdown reduction |
| `GET /x402/pmamm-quote` | $0.005 (5000) | Exact Paradigm static + dynamic pm-AMM quotes across 8 sizes ($100–$25k) vs pool-value-matched CPMM and LMSR, plus normalized LVR across p ∈ [0.05, 0.95]. `npm run bench:pmamm` measures a 0.085 ms median |
| `GET /x402/pq-audit` | $0.01 (10000) | Live Solana account audit: SOL balance, executable status, SPL accounts, signature history, Ed25519 harvest-now exposure, risk tier, readiness score, and Falcon-512 / ML-DSA-44 / SLH-DSA-128s tx overhead |
| `GET /x402/swap-route` | $0.005 (5000) | Live Jupiter Lite Swap quote with exact decimals, route hops, price impact, and optional unsigned versioned tx |
| `GET /x402/token-safety` | $0.004 (4000) | SPL mint audit: mint/freeze authority, supply, DexScreener liquidity/FDV/pair age/buy-sell ratio, Jupiter `$100` USDC round-trip honeypot + slippage check, deterministic `riskScore` 0–100, `SAFE`/`CAUTION`/`HIGH_RISK` verdict, explicit `flags[]` |
| `GET /x402/token-verdict` | $0.01 (10000) | **Dual-chain** token verdict. Solana: `getAccountInfo` mint/freeze authority, `getTokenLargestAccounts` top-10 concentration, DexScreener liquidity/volume/FDV/pair age/buy-sell ratio, Jupiter `$100` buy→sell round trip. Base: `eth_getCode` + `eth_call` `decimals()`/`totalSupply()`/`symbol()` (local ABI decode) + Base-filtered DexScreener pairs. Deterministic `verdict_score` 0–100 → `PASS`/`CAUTION`/`HIGH_RISK`/`CRITICAL`, `risk_flags[]`, `provenance`, `warnings[]` |
| `GET /x402/wallet-risk` | $0.008 (8000) | **Dual-chain** wallet exposure. Solana: `getBalance`, `getTokenAccountsByOwner` (SPL Token), `getSignaturesForAddress` (25) failed-tx rate, activity age, HHI concentration, dust/unpriced tokens, batched DexScreener pricing (SOL/USDC/USDT spot fallback). Base: `eth_getBalance`, `eth_getTransactionCount`, `eth_getCode` EOA-vs-contract, parallel `balanceOf(address)` for USDC/WETH/cbBTC/cbETH/AERO/VIRTUAL, optional Blockscout v2 token list (2.5 s timeout). `risk_score` 0–100 → `LOW`/`MODERATE`/`ELEVATED`/`HIGH` |
| `GET /x402/smart-money` | $0.01 (10000) | Orderflow momentum + whale pressure. Token mode: 5m/1h/6h/24h buy-vs-sell imbalance, volume acceleration `(vol_h1*24)/vol_h24`, liquidity turnover, Solana `getTokenLargestAccounts` whale concentration, Jupiter `$1k` vs `$10k` depth-impact spread. Radar mode: DexScreener token-boosts → pair lookup → flow-adjusted ranking with a `< $25k` liquidity rug filter. `momentum_score` 0–100, `whale_pressure`, `flow_signals[]` |

Free: `GET /`, `/.well-known/x402`, `/llms.txt`, `/openapi.json`, `/api/health`,
`/preview/pmamm`, `/preview/pq-audit`, `/preview/perps-hedge`,
`/preview/swap-route`, `/preview/token-safety`, `/preview/token-verdict`,
`/preview/wallet-risk`, `/preview/smart-money`.

MCP: `POST /mcp` (`initialize`, `tools/list`, `tools/call`, `ping`) advertising
`perps_hedge`, `pmamm_quote`, `pq_audit`, `swap_route`, `token_safety`,
`token_verdict`, `wallet_risk`, `smart_money` with their x402 URLs, dual-chain
prices, and JSON input schemas.

## Protocol behaviour

1. No `PAYMENT-SIGNATURE` / `X-PAYMENT` → `402` with base64 `PAYMENT-REQUIRED`
   whose `accepts[]` carries **both** v2 networks (`solana:5eykt4...` and
   `eip155:8453`), plus a body with v2 Base, v2 Solana, v1 Base, v1 Solana.
2. Header present → base64 JSON decoded → version detected → the payload's
   `network` (or `accepted.network`) selects Base or Solana requirements →
   facilitator `/verify`.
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
src/lib/token-safety.mjs SPL mint audit: RPC + DexScreener + Jupiter round trip
src/lib/chain-data.mjs  shared keyless helpers: Base/Solana RPC pools, local ABI
                        decode (uint256 / dynamic string / bytes32), DexScreener
                        single+batch+boosts, Jupiter quotes, symbol table
src/lib/token-verdict.mjs dual-chain token verdict + deterministic scoring
src/lib/wallet-risk.mjs dual-chain wallet exposure + HHI scoring
src/lib/smart-money.mjs orderflow momentum, whale pressure, radar ranking
src/lib/mcp.mjs         MCP 2025-03-26 JSON-RPC discovery (tools/list, tools/call)
src/lib/routes.mjs      route table + pre-payment query validation
src/lib/discovery.mjs   .well-known/x402, llms.txt, OpenAPI 3.1
src/lib/render.mjs      dark-terminal landing page
src/app.mjs             Request -> Response router
src/worker.mjs          Workers entry (export default { fetch })
src/server.mjs          local node:http dev server
scripts/build-worker.mjs zero-dep single-file bundler
test/solquant402.test.mjs 84 node:test cases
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
- Concurrent outbound calls stay at ≤ 5 per wave. `/x402/token-safety` races
  Pocket + publicnode for `getAccountInfo`, then quotes Jupiter buy/sell in
  sequence (peak 2 concurrent).
- DexScreener is best effort: if the public API resets or has no pair, the
  response sets `sources.dexscreener` to `unavailable` / `no-pair` and adds
  `MARKET_DATA_UNAVAILABLE` (or `NO_DEX_PAIR`) without inflating the score.
- `/x402/pq-audit` races keyless RPC hosts (Pocket, publicnode, Tatum,
  api.mainnet-beta) and reads SPL holdings from Jupiter Ultra, because public
  providers block `getTokenAccountsByOwner` for anonymous callers. Verified
  10/10 live, 1.1–2.4 s.
- Workers freeze `performance.now()` during synchronous CPU, so `computeMs`
  can read `0` on the edge; `scripts/bench-pmamm.mjs` measures the identical
  pure module on Node (median 0.085 ms/quote, 739 deterministic math ops).
- Read-only data: Jupiter Perps, Jupiter Lite Swap, Polymarket Gamma, Solana
  public RPC, Base public RPC, DexScreener, Blockscout. Never asks for or stores
  private keys.
- **No fabricated numbers.** If an upstream fails, the affected metric is
  `null` and a machine-readable `warnings[]` entry names the source (e.g.
  `DEXSCREENER_UNAVAILABLE: ...`). `provenance.sources[]` records `live` /
  `unavailable` per upstream so a caller can see exactly what was partial.
  Only `/x402/pq-audit` hard-fails (502, `charged:false`) when its single
  required RPC is unreachable; the analytics routes settle with partial data.
- **Bare URLs still return 402.** A discovery probe with no query params and no
  payment header receives the payment challenge so Bazaar/x402scan indexers can
  price the route; only a malformed value (or a paid call with missing input)
  returns 400. No probe or rejection ever calls `/verify` or `/settle`.
- **Base ABI decoding is local** (`src/lib/chain-data.mjs`): `uint256` from hex,
  ABI dynamic `string` with offset/length validation, and the legacy `bytes32`
  symbol fallback — no ABI library, no npm dependency.
- **Base native ETH is never priced.** `wallet-risk` reports `native` in units
  and sets `native_usd: null` with a `NATIVE_ETH_PRICE_UNAVAILABLE` warning
  rather than guessing a rate; USDC is valued at its $1 peg.
- `wallet-risk` on Solana prices at most the top 8 non-zero mints in one batched
  DexScreener call; SOL/USDC/USDT fall back to a fixed spot table only when
  DexScreener has no row, and the per-holding `price_source` says which was used.

MIT licensed.
