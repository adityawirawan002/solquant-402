# SOLQUANT-402

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-adityawirawan002-solquant-402-c802cc4f/badge.svg)](https://www.tensorblock.co/mcp/servers/github-adityawirawan002-solquant-402-c802cc4f)

> **Official MCP Registry:** [`org.dpdns.monis/solquant-402`](https://registry.modelcontextprotocol.io/v0.1/servers/org.dpdns.monis%2Fsolquant-402/versions/latest) · **Remote MCP (Streamable HTTP):** `https://x402.monis.dpdns.org/mcp` · **Glama:** [Connector](https://glama.ai/mcp/connectors/org.dpdns.monis/solquant-402) · **npm stdio bridge:** `npx -y solquant-402-mcp` · **A2A Card:** [`/.well-known/agent-card.json`](https://x402.monis.dpdns.org/.well-known/agent-card.json)
> [![SOLQUANT-402 MCP connector](https://glama.ai/mcp/connectors/org.dpdns.monis/solquant-402/badges/score.svg)](https://glama.ai/mcp/connectors/org.dpdns.monis/solquant-402)
> [![M8ven Trust](https://m8ven.ai/badge/mcp/adityawirawan002/solquant-402)](https://m8ven.ai/mcp/adityawirawan002/solquant-402?s=readme)
> **1-Click Execution:** Execute swaps & cross-chain bridges directly from AI agents via [AgentRoute](https://route.monis.dpdns.org/?chain=solana&tokenIn=USDC&tokenOut=SOL&amount=100&src=solquant-gh) (`org.dpdns.monis/agentroute`).

Production-grade **dual-chain x402 v2 + v1** pay-per-call quantitative
intelligence API, deployed on **Cloudflare Workers**, with **12 paid endpoints
from $0.001 USDC**, plus an **MCP 2025-03-26** JSON-RPC discovery endpoint.


> **Native In-Band MCP x402 Settlement:** Call `POST https://x402.monis.dpdns.org/mcp` (`tools/call`) with `params._meta["x402/payment"]` or a `PAYMENT-SIGNATURE` header to verify, execute, and settle Base or Solana USDC in a single MCP request (verified on [402index.io](https://402index.io)).

No API keys. No accounts. No npm runtime dependencies. A signed USDC payment
header on **Base Mainnet** or **Solana Mainnet** buys a JSON answer.

v1.3.0 adds three zero-API-key, zero-marginal-cost agent utilities on top of the
v1.2 analytics stack — **SSRF-guarded web extraction**, **Polymarket quant
signals**, and **GitHub engineering due diligence** — plus a live
**Kraken Spot/Hyperliquid/CoinGecko/Pyth crypto price oracle with x402 payment-flow health** at
`/x402/sol-price` ($0.001 USDC). Every route still returns explicit
`provenance`/`warnings[]` (or source metadata) instead of inventing a number
when an upstream fails.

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
| `GET /x402/web-extract` | $0.015 (15000) | **SSRF-guarded** public page extraction: strict http(s) URL validation (no loopback/private/link-local/`.internal`/`.local`, no credentials), 8 s timeout, 1.5 MB raw HTML cap, clean Markdown (headings, lists, links, code, paragraphs; `<script>/<style>/<nav>/<footer>` stripped), `title`, `description`, `canonicalUrl`, top 30 deduped `links`, up to 5 structured `tables`, parsed `jsonLd`, `wordCount`, `provenance`, `warnings[]` |
| `GET /x402/polymarket-intel` | $0.02 (20000) | Live Polymarket Gamma intelligence: `impliedYes`/`impliedNo`, `overroundBps`, best bid/ask or CLOB `spreadBps`, `volume24hr`, `liquidity`, `volumeToLiquidityRatio`, `daysToEnd`, and `opportunityFlags[]` (`WIDE_SPREAD_MM`, `HIGH_TURNOVER`, `NEAR_RESOLUTION`, `MISPRICED_OVERROUND`, `TAIL_PRICING`) with `provenance` + `warnings[]` |
| `GET /x402/github-intel` | $0.015 (15000) | Public GitHub due diligence: stars, forks, open issues, license, default branch, `pushedAt`, `daysSinceLastCommit`, `commitCadencePerWeek`, latest release, language, topics, archived/fork flags, deterministic 0–100 `maintenanceScore` + `signals[]`, `provenance`, `warnings[]` (anonymous rate-limit aware) |
| `GET /x402/sol-price` | $0.001 (1000) | Live spot crypto prices (USD): **Kraken Spot** `/0/public/Ticker` primary (single GET for all symbols, price, bid/ask confidence, 24h change, quote volume), **Hyperliquid Info** `/info` `{"type":"allMids"}` secondary (direct mids plus `kBONK / 1000`; USDC falls through), **CoinGecko** `/api/v3/simple/price` tertiary, **Pyth Hermes v2** quaternary. Covers `SOL,BTC,ETH,JUP,BONK,WIF` by default (up to 10 symbols including `USDC,LINK,ARB,AVAX`). Returns `priceUsd`, `confUsd`, `publishTime`, `change24hPct`, `quoteVolume24h`, top-level `source`/`timestamp`, and `x402Ping: true` payment-flow health. |

Free: `GET /`, `/.well-known/x402`, `/llms.txt`, `/openapi.json`, `/api/health`,
`/preview/pmamm`, `/preview/pq-audit`, `/preview/perps-hedge`,
`/preview/swap-route`, `/preview/token-safety`, `/preview/token-verdict`,
`/preview/wallet-risk`, `/preview/smart-money`, `/preview/web-extract`,
`/preview/polymarket-intel`, `/preview/github-intel`, `/preview/sol-price`
(alias `/api/preview/sol-price`).

MCP: `POST /mcp` (`initialize`, `tools/list`, `tools/call`, `ping`) advertising
`perps_hedge`, `pmamm_quote`, `pq_audit`, `swap_route`, `token_safety`,
`token_verdict`, `wallet_risk`, `smart_money`, `web_extract`,
`polymarket_intel`, `github_intel`, `sol_price` with their x402 URLs,
dual-chain prices, and JSON input schemas.

## Quickstart

### MCP (discover first, pay only when you call)

```sh
# list all 12 tools with x402 URLs, dual-chain prices and JSON schemas
curl -s -X POST https://x402.monis.dpdns.org/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | jq '.result.tools[] | {name, price: ._meta["solquant/priceAtomic"], url: ._meta["solquant/x402Url"]}'

# resolve one tool to its paid + free preview URL
curl -s -X POST https://x402.monis.dpdns.org/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"web_extract"}}' \
  | jq '.result.structuredContent'
```

### x402-fetch (Base or Solana USDC)

```js
import { wrapFetchWithPayment } from '@x402/fetch';
import { createSigner } from '@x402/svm';

// Solana: signer selects solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp
const signer = await createSigner('solana', process.env.SVM_PRIVATE_KEY);
const paidFetch = wrapFetchWithPayment(fetch, signer);

const res = await paidFetch(
  'https://x402.monis.dpdns.org/x402/web-extract?url=https%3A%2F%2Fexample.com%2F&maxChars=12000'
);
console.log(await res.json());
```

```js
// Base: the same wrapper works with an EVM signer; the payload network
// (eip155:8453) selects Base USDC verification and settlement.
import { createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';

const account = privateKeyToAccount(process.env.EVM_PRIVATE_KEY);
const wallet = createWalletClient({ account, chain: base, transport: http() });
const basePaidFetch = wrapFetchWithPayment(fetch, wallet);
const baseRes = await basePaidFetch(
  'https://x402.monis.dpdns.org/x402/github-intel?repo=cloudflare%2Fworkers-sdk'
);
```

```sh
# Inspect any route for free before paying.
curl -s https://x402.monis.dpdns.org/preview/web-extract | jq '{title, wordCount, warnings}'
curl -s 'https://x402.monis.dpdns.org/preview/polymarket-intel?limit=5' | jq '.markets[0]'
curl -s https://x402.monis.dpdns.org/preview/github-intel | jq '{repo, maintenanceScore, signals}'
curl -s https://x402.monis.dpdns.org/preview/sol-price | jq '{source, x402Ping, prices}'
```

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
src/lib/web-extract.mjs SSRF guard + dependency-free HTML -> Markdown extractor
src/lib/polymarket-intel.mjs Gamma markets + CLOB spread + opportunity flags
src/lib/github-intel.mjs GitHub repo/release/commit telemetry + maintenance score
src/lib/sol-price.mjs   live Kraken Spot -> Hyperliquid -> CoinGecko -> Pyth Hermes oracle
src/lib/mcp.mjs         MCP 2025-03-26 JSON-RPC discovery (tools/list, tools/call)
src/lib/routes.mjs      route table + pre-payment query validation
src/lib/discovery.mjs   .well-known/x402, llms.txt, OpenAPI 3.1
src/lib/render.mjs      dark-terminal landing page
src/app.mjs             Request -> Response router
src/worker.mjs          Workers entry (export default { fetch })
src/server.mjs          local node:http dev server
scripts/build-worker.mjs zero-dep single-file bundler
test/solquant402.test.mjs 135 node:test cases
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
  public RPC, Base public RPC, DexScreener, Blockscout, Polymarket CLOB, GitHub
  REST, Kraken Spot, Hyperliquid Info, CoinGecko, Pyth Hermes, and public web pages.
  Never asks for or stores private keys.
- **`web-extract` is SSRF-guarded twice.** The URL is validated before any
  payment work (scheme, credentials, loopback/private/link-local IPv4, ULA /
  link-local IPv6, `localhost`, `.local`, `.internal`, single-label and
  numeric/hex/octal hosts), then redirects are followed manually (max 3) and
  every hop is revalidated. The fetch has an 8 s timeout, reads at most 1.5 MB
  of raw HTML, and never uses a browser or npm parser. A blocked redirect or a
  non-2xx/non-HTML upstream returns `502` with `charged:false` before
  settlement.
- **`polymarket-intel` enriches at most the top 5 matches with CLOB
  `/spread`** (3 s timeout each, ≤ 5 concurrent). Gamma `bestBid`/`bestAsk`
  takes precedence; a missing CLOB row leaves `spreadBps: null` and adds
  `CLOB_SPREAD_UNAVAILABLE`. Gamma/CLOB outages return an empty market list
  with `provenance.sources[].status = "unavailable"` and warnings — never a
  fabricated probability.
- **Two-outcome markets map `impliedYes`/`impliedNo` to the first/second
  outcome probability** and carry `outcomeLabels` so team-vs-team sports
  markets are not misread as literal Yes/No. Markets with more than two
  outcomes return `impliedYes: null`, `impliedNo: null`,
  `overroundBps: null` and a `MULTI_OUTCOME_MARKET` flag.
- **`github-intel` sends `User-Agent: solquant-402/1.3.0`** and
  `X-GitHub-Api-Version: 2022-11-28` to the three public endpoints. A `403`/`429`
  with `x-ratelimit-remaining: 0` becomes `GITHUB_RATE_LIMITED`, null metrics
  and a `rate-limited` provenance source. `repo` must match
  `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` and contain real owner/name segments, so
  `.`/`..` path traversal is rejected with `400` before any fetch.
- **`sol-price` uses Kraken Spot first** (`https://api.kraken.com/0/public/Ticker?pair=...`),
  which serves all ten symbols in one keyless GET and includes bid/ask
  confidence, 24h change and quote volume. If unavailable or incomplete, it
  falls back to Hyperliquid Info (`POST https://api.hyperliquid.xyz/info` with
  `{"type":"allMids"}`), which maps SOL/BTC/ETH/JUP/WIF/LINK/ARB/AVAX directly
  and BONK via `kBONK / 1000`; USDC is intentionally not fabricated and falls
  through to CoinGecko `/api/v3/simple/price` (`include_24hr_change=true`), then
  Pyth Hermes v2 `/v2/updates/price/latest` with canonical mainnet feed IDs for
  SOL/BTC/ETH/JUP/BONK/WIF/USDC/LINK/ARB/AVAX (`env.PYTH_HERMES_BASE` override
  supported). A partial response falls back rather than mixing sources. If
  every source fails, the route returns `502` with `charged:false` before
  settlement. The free preview defaults to two symbols (`SOL,BTC`) and is also
  available at `/api/preview/sol-price`.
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
