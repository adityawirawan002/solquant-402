/**
 * Route table, query validation, and discovery metadata. Validation runs
 * before any payment work so a malformed request costs 400, never USDC.
 */

import { CONFIG } from './x402.mjs';
import { computePmammQuote } from './pmamm.mjs';
import { auditAddress, isValidBase58Address, pqOverheadTable } from './solana-intel.mjs';
import { ASSETS, computePerpsHedge, computeSwapRoute } from './market.mjs';
import { computeTokenSafety, DEFAULT_TOKEN_SAFETY_MINT, isValidMintAddress } from './token-safety.mjs';
import { computeTokenVerdict, resolveTokenVerdictTarget } from './token-verdict.mjs';
import { computeWalletRisk, resolveWalletRiskTarget } from './wallet-risk.mjs';
import { MAX_RADAR_LIMIT, computeSmartMoney, resolveSmartMoneyTarget } from './smart-money.mjs';
import { computeWebExtract, validatePublicHttpUrl, WE_MAX_CHARS_CAP, WE_MAX_CHARS_DEFAULT } from './web-extract.mjs';
import {
  computePolymarketIntel,
  PM_DEFAULT_LIMIT,
  PM_DEFAULT_MIN_LIQUIDITY,
  PM_MAX_LIMIT
} from './polymarket-intel.mjs';
import { computeGithubIntel, isValidRepoSlug } from './github-intel.mjs';
import {
  computeSolPrice,
  SOL_PRICE_DEFAULT_SYMBOLS,
  SOL_PRICE_MAX_SYMBOLS,
  SOL_PRICE_PREVIEW_SYMBOLS,
  SOL_PRICE_SUPPORTED_SYMBOLS
} from './sol-price.mjs';

/**
 * Referral hand-off: every Solana token answer carries a direct, non-breaking
 * deep link into moni-swap's pre-filled safety terminal. The field is additive
 * so existing x402/MCP clients keep their exact response shape.
 */
export const SWAP_TERMINAL_ORIGIN = 'https://swap.monis.dpdns.org';

export function swapTerminalUrlFor(mint) {
  if (typeof mint !== 'string' || !isValidMintAddress(mint)) return null;
  return `${SWAP_TERMINAL_ORIGIN}/token/${mint}`;
}

function withSwapTerminal(result, mint) {
  const swapTerminalUrl = swapTerminalUrlFor(mint);
  return swapTerminalUrl ? { ...result, swapTerminalUrl } : result;
}

export class QueryError extends Error {
  constructor(message, field, options = {}) {
    super(message);
    this.name = 'QueryError';
    this.field = field;
    // `missing` distinguishes "the caller supplied nothing" (a bare discovery
    // probe, which must still receive the 402 challenge) from "the caller
    // supplied something malformed" (always 400, before any payment work).
    this.missing = options.missing === true;
  }
}

function readNumber(sp, key, fallback, { min, max, integer = false, step = null }) {
  const raw = sp.get(key);
  if (raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new QueryError(`?${key} must be a finite number`, key);
  if (value < min || value > max) throw new QueryError(`?${key} must be between ${min} and ${max}`, key);
  if (integer && !Number.isInteger(value)) throw new QueryError(`?${key} must be an integer`, key);
  if (step !== null) {
    const snapped = Math.round(value / step) * step;
    return Number(snapped.toFixed(10));
  }
  return value;
}

function readEnum(sp, key, allowed, fallback) {
  const raw = sp.get(key);
  if (raw === null || raw === '') return fallback;
  const value = String(raw).trim().toLowerCase();
  if (!allowed.includes(value)) throw new QueryError(`?${key} must be one of: ${allowed.join(', ')}`, key);
  return value;
}

export function parsePerpsQuery(sp) {
  return {
    asset: readEnum(sp, 'asset', ['sol', 'btc', 'eth'], 'sol').toUpperCase(),
    side: readEnum(sp, 'side', ['long', 'short'], 'long'),
    collateral: readNumber(sp, 'collateral', 2500, { min: 50, max: 10_000_000 }),
    leverage: readNumber(sp, 'leverage', 10, { min: 1.1, max: 20 }),
    holdDays: readNumber(sp, 'holdDays', 7, { min: 0.25, max: 90 }),
    hedgePct: readNumber(sp, 'hedgePct', 12, { min: 0, max: 50 })
  };
}

export function parsePmammQuery(sp) {
  return {
    p: readNumber(sp, 'p', 0.35, { min: 0.01, max: 0.99, step: 0.0001 }),
    L: readNumber(sp, 'L', 100000, { min: 100, max: 1_000_000_000 }),
    tradeUsd: readNumber(sp, 'tradeUsd', 2500, { min: 1, max: 1_000_000 }),
    tauDays: readNumber(sp, 'tauDays', 7, { min: 0.01, max: 365 }),
    totalDays: readNumber(sp, 'totalDays', 30, { min: 0.01, max: 3650 })
  };
}

export function parsePqQuery(sp) {
  const raw = sp.get('address');
  const address = raw === null || raw === '' ? CONFIG.payTo : String(raw).trim();
  if (!isValidBase58Address(address)) {
    throw new QueryError('?address must be a base58 Solana public key (32-44 chars, 32 decoded bytes)', 'address');
  }
  return { address };
}

export function parseTokenSafetyQuery(sp) {
  const raw = sp.get('mint');
  const mint = raw === null || raw === '' ? DEFAULT_TOKEN_SAFETY_MINT : String(raw).trim();
  if (!isValidMintAddress(mint)) {
    throw new QueryError('?mint must be a base58 Solana SPL mint (32-44 chars, 32 decoded bytes)', 'mint');
  }
  return { mint };
}

function readOptionalChain(sp) {
  const raw = sp.get('chain');
  if (raw === null || raw === '') return null;
  const value = String(raw).trim().toLowerCase();
  if (value !== 'solana' && value !== 'base') {
    throw new QueryError('?chain must be one of: solana, base', 'chain');
  }
  return value;
}

function firstParam(sp, names) {
  for (const name of names) {
    const raw = sp.get(name);
    if (raw !== null && raw !== '') return String(raw).trim();
  }
  return null;
}

export function parseTokenVerdictQuery(sp, defaults = null) {
  const target = resolveTokenVerdictTarget({
    address: firstParam(sp, ['address']) ?? defaults?.address ?? null,
    mint: firstParam(sp, ['mint']) ?? defaults?.mint ?? null,
    symbol: firstParam(sp, ['symbol']) ?? defaults?.symbol ?? null,
    chain: readOptionalChain(sp) ?? defaults?.chain ?? null
  });
  if (target.error) throw new QueryError(target.error, target.field, { missing: target.missing });
  return target;
}

export function parseWalletRiskQuery(sp, defaults = null) {
  const target = resolveWalletRiskTarget({
    address: firstParam(sp, ['address']) ?? defaults?.address ?? null,
    chain: readOptionalChain(sp) ?? defaults?.chain ?? null
  });
  if (target.error) throw new QueryError(target.error, target.field, { missing: target.missing });
  return target;
}

export function parseSmartMoneyQuery(sp, defaults = null) {
  const target = resolveSmartMoneyTarget({
    address: firstParam(sp, ['address']) ?? defaults?.address ?? null,
    mint: firstParam(sp, ['mint']) ?? defaults?.mint ?? null,
    symbol: firstParam(sp, ['symbol']) ?? defaults?.symbol ?? null,
    chain: readOptionalChain(sp) ?? defaults?.chain ?? null,
    limit: readNumber(sp, 'limit', defaults?.limit ?? 5, { min: 1, max: MAX_RADAR_LIMIT, integer: true })
  });
  if (target.error) throw new QueryError(target.error, target.field, { missing: target.missing });
  return target;
}

export function parseWebExtractQuery(sp, defaults = null) {
  const raw = firstParam(sp, ['url']) ?? defaults?.url ?? null;
  if (!raw) {
    throw new QueryError('?url is required (a public http:// or https:// URL)', 'url', { missing: true });
  }
  const checked = validatePublicHttpUrl(raw);
  if (!checked.ok) throw new QueryError(`?url ${checked.reason}`, 'url');
  const maxRaw = sp.get('maxChars');
  let maxChars = defaults?.maxChars ?? WE_MAX_CHARS_DEFAULT;
  if (maxRaw !== null && maxRaw !== '') {
    const value = Number(maxRaw);
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 100) {
      throw new QueryError('?maxChars must be an integer >= 100', 'maxChars');
    }
    maxChars = Math.min(value, WE_MAX_CHARS_CAP);
  }
  return { url: checked.url, maxChars };
}

export function parsePolymarketIntelQuery(sp, defaults = null) {
  const rawQuery = firstParam(sp, ['query']) ?? defaults?.query ?? null;
  if (rawQuery !== null && rawQuery.length > 200) {
    throw new QueryError('?query must be 200 characters or fewer', 'query');
  }
  return {
    query: rawQuery,
    limit: readNumber(sp, 'limit', defaults?.limit ?? PM_DEFAULT_LIMIT, {
      min: 1,
      max: PM_MAX_LIMIT,
      integer: true
    }),
    minLiquidity: readNumber(sp, 'minLiquidity', defaults?.minLiquidity ?? PM_DEFAULT_MIN_LIQUIDITY, {
      min: 0,
      max: 1_000_000_000
    })
  };
}

export function parseGithubIntelQuery(sp, defaults = null) {
  const raw = firstParam(sp, ['repo']) ?? defaults?.repo ?? null;
  if (!raw) {
    throw new QueryError('?repo is required in owner/name form', 'repo', { missing: true });
  }
  if (!isValidRepoSlug(raw)) {
    throw new QueryError('?repo must match ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ and contain real owner/name segments', 'repo');
  }
  const [owner, name] = raw.split('/');
  return { repo: `${owner}/${name}`, owner, name };
}

export function parseSolPriceQuery(sp, defaults = null) {
  const fallback = Array.isArray(defaults?.symbols) ? defaults.symbols : SOL_PRICE_DEFAULT_SYMBOLS;
  const raw = sp.get('symbols');
  if (raw === null || raw === '') return { symbols: [...fallback] };
  const parts = String(raw).split(',').map((part) => part.trim());
  if (parts.length < 1 || parts.length > SOL_PRICE_MAX_SYMBOLS) {
    throw new QueryError(`?symbols must contain 1..${SOL_PRICE_MAX_SYMBOLS} comma-separated tickers`, 'symbols');
  }
  const symbols = [];
  const seen = new Set();
  for (const part of parts) {
    if (!part || !/^[A-Za-z0-9]+$/.test(part)) {
      throw new QueryError('?symbols must be comma-separated alphanumeric tickers', 'symbols');
    }
    const symbol = part.toUpperCase();
    if (!SOL_PRICE_SUPPORTED_SYMBOLS.includes(symbol)) {
      throw new QueryError(`?symbols contains unsupported ticker: ${symbol}`, 'symbols');
    }
    if (!seen.has(symbol)) {
      seen.add(symbol);
      symbols.push(symbol);
    }
  }
  return { symbols };
}

export function parseSwapQuery(sp) {
  const input = readEnum(sp, 'input', ['usdc'], 'usdc');
  if (input !== 'usdc') throw new QueryError('?input must be USDC (the gateway prices in USDC)', 'input');
  const walletRaw = sp.get('wallet');
  let wallet = null;
  if (walletRaw !== null && walletRaw !== '') {
    wallet = String(walletRaw).trim();
    if (!isValidBase58Address(wallet)) throw new QueryError('?wallet must be a valid base58 Solana public key', 'wallet');
  }
  return {
    input: 'USDC',
    output: readEnum(sp, 'output', ['sol', 'btc', 'eth'], 'sol').toUpperCase(),
    amountUsd: readNumber(sp, 'amountUsd', 1000, { min: 1, max: 1_000_000 }),
    slippageBps: readNumber(sp, 'slippageBps', 50, { min: 1, max: 5000, integer: true }),
    wallet
  };
}

const PMAMM_EXAMPLE = {
  engine: 'paradigm-pm-amm/static+dynamic',
  params: { p: 0.35, L: 100000, tradeUsd: 2500, tauDays: 7, totalDays: 30 },
  pool: { static: { reserveYes: 62085.73, reserveNo: 23553.68, poolValueUsd: 37039.9 } },
  targetTrade: { side: 'YES', tradeUsd: 2500, yesOut: 6889.5595, avgPrice: 0.362868, priceAfter: 0.37584 },
  matrix: [{ tradeUsd: 2500, pmAmm: { yesOut: 6889.5595 }, cpmm: { yesOut: 6847.64 }, lmsr: { yesOut: 6816.4 } }],
  lvr: { peakLvrUsdPerDay: 2849.59, points: 19 }
};

const PQ_EXAMPLE = {
  address: CONFIG.payTo,
  exists: true,
  solBalance: 0.015790256,
  executable: false,
  signatureHistoryCount: 1,
  ed25519Exposure: { exposed: true, harvestNowDecryptLater: true },
  quantumRiskTier: 'MODERATE_ACTIVE_SIGNER',
  readinessScore: 50,
  pqMigration: { targetTransactionVersion: 'Solana Transaction v1 (SIMD-0385)', table: pqOverheadTable() }
};

const PERPS_EXAMPLE = {
  asset: 'SOL',
  side: 'long',
  market: { markPrice: 59.525446, change24H: -3.03, live: true },
  position: { collateralUsd: 2500, leverage: 10, notionalUsd: 25000, liquidationPrice: 54.168156 },
  carry: { totalJlpCarryUsd: 17.45 },
  hedge: { hedgeBudgetUsd: 300, payoutMultiple: 2.516, drawdownReductionIfCatalystYesPct: 18.19 },
  catalysts: [{ question: 'Will Bitcoin dip to $40,000 by December 31, 2026?', yesPrice: 0.3975 }]
};

const SWAP_EXAMPLE = {
  input: { symbol: 'USDC', amountUsd: 1000 },
  output: { symbol: 'SOL', decimals: 9, amount: 16.796552971, amountAtomic: '16796552971' },
  priceImpactPct: 0.0000863837,
  routeHops: [{ label: 'Meteora DLMM', percent: 100 }],
  swapTransaction: null
};

const TOKEN_SAFETY_EXAMPLE = {
  mint: DEFAULT_TOKEN_SAFETY_MINT,
  network: CONFIG.networkV2,
  token: {
    exists: true,
    owner: CONFIG.tokenProgram,
    mintAuthority: null,
    freezeAuthority: null,
    supply: '1000000000000000',
    decimals: 6,
    isInitialized: true
  },
  market: { dexId: 'raydium', liquidityUsd: 1200000, volume24hUsd: 340000, fdvUsd: 90000000, ageHours: 720, buySellRatio24h: 1.04 },
  roundTrip: { available: true, sellable: true, inputUsd: 100, roundTripLossBps: 62.5, routeHops: 2 },
  riskScore: 10,
  verdict: 'SAFE',
  flags: []
};

const TOKEN_VERDICT_EXAMPLE = {
  chain: 'solana',
  address: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  symbol: 'JUP',
  verdict_score: 88,
  verdict: 'PASS',
  risk_flags: [],
  metrics: {
    liquidity_usd: 1200000,
    volume_24h_usd: 340000,
    fdv_usd: 90000000,
    pair_age_hours: 21000,
    buy_sell_ratio_24h: 1.04,
    top10_holder_pct: 31.4,
    contract_verified_code: null,
    roundtrip_slippage_bps: 2.36
  },
  provenance: { sources: [{ source: 'solana-rpc:getAccountInfo', status: 'live' }], fetched_at: '2026-12-08T00:00:00.000Z' },
  warnings: [],
  disclaimer: 'Deterministic on-chain telemetry and structural risk scoring; not investment advice.'
};

const WALLET_RISK_EXAMPLE = {
  chain: 'solana',
  address: 'AWLoj1kvKdq5BGWVa4BVhUyyp7RUpwYDBS6sfUdHa8DA',
  account_type: 'wallet',
  balances: { native_symbol: 'SOL', native: 0.015790256, native_usd: 2.37, token_count: 1, non_zero_token_count: 1, usd_total_priced: 6.37 },
  risk_score: 26,
  risk_tier: 'MODERATE',
  risk_flags: ['ACTIVE_LAST_24H'],
  provenance: { sources: [{ source: 'solana-rpc:getBalance', status: 'live' }], fetched_at: '2026-12-08T00:00:00.000Z' },
  warnings: []
};

const SMART_MONEY_EXAMPLE = {
  mode: 'token',
  chain: 'solana',
  address: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  symbol: 'JUP',
  momentum_score: 62,
  whale_pressure: 'ACCUMULATION',
  flow_signals: ['BUY_PRESSURE_1H', 'VOLUME_ACCELERATION'],
  metrics: { imbalance_1h: 0.21, volume_accel_1h: 1.42, liquidity_turnover: 0.28, depth_impact_spread_bps: 12.4 },
  top_pairs: [],
  provenance: { sources: [{ source: 'dexscreener', status: 'live' }], fetched_at: '2026-12-08T00:00:00.000Z' },
  warnings: []
};

const WEB_EXTRACT_EXAMPLE = {
  ok: true,
  url: 'https://example.com/',
  requestedUrl: 'https://example.com/',
  title: 'Example Domain',
  description: 'Illustrative domain used in documents.',
  canonicalUrl: 'https://example.com/',
  markdown: '# Example Domain\n\nThis domain is for use in illustrative examples.\n\n- Fast extraction\n- No API key',
  links: ['https://www.iana.org/domains/example'],
  tables: [[['Field', 'Value'], ['priceAtomic', '15000']]],
  jsonLd: [{ '@context': 'https://schema.org', '@type': 'WebPage', name: 'Example Domain' }],
  wordCount: 18,
  maxChars: 12000,
  truncated: false,
  provenance: { source: 'live-fetch', http_status: 200, bytes_read: 512, sources: [{ source: 'public-web', status: 'live' }] },
  warnings: []
};

const POLYMARKET_EXAMPLE = {
  query: 'fed',
  limit: 10,
  minLiquidity: 5000,
  count: 1,
  markets: [
    {
      id: '1',
      question: 'Will the Fed cut rates at the next meeting?',
      slug: 'fed-cut-next-meeting',
      url: 'https://polymarket.com/event/fed-cut-next-meeting',
      outcomes: ['Yes', 'No'],
      impliedYes: 0.42,
      impliedNo: 0.58,
      overroundBps: 0,
      spreadBps: 200,
      spreadSource: 'gamma-best-bid-ask',
      bestBid: 0.41,
      bestAsk: 0.43,
      volume24hr: 900000,
      liquidity: 500000,
      volumeToLiquidityRatio: 1.8,
      daysToEnd: 2.5,
      endDate: '2026-12-16T00:00:00Z',
      opportunityFlags: ['HIGH_TURNOVER', 'NEAR_RESOLUTION'],
      active: true,
      closed: false
    }
  ],
  provenance: { sources: [{ source: 'polymarket-gamma', status: 'live' }, { source: 'polymarket-clob', status: 'live' }] },
  warnings: []
};

const GITHUB_EXAMPLE = {
  repo: 'cloudflare/workers-sdk',
  url: 'https://github.com/cloudflare/workers-sdk',
  apiUrl: 'https://api.github.com/repos/cloudflare/workers-sdk',
  description: 'Cloudflare Workers SDK.',
  stars: 3200,
  forks: 780,
  watchers: 45,
  openIssues: 410,
  license: 'MIT',
  defaultBranch: 'main',
  createdAt: '2021-11-01T00:00:00Z',
  pushedAt: '2026-12-12T00:00:00Z',
  updatedAt: '2026-12-12T00:00:00Z',
  daysSinceLastCommit: 1,
  commitCadencePerWeek: 12.5,
  commitWindowDays: 4.5,
  latestRelease: {
    tagName: 'v4.0.0',
    name: 'v4.0.0',
    publishedAt: '2026-11-20T00:00:00Z',
    prerelease: false,
    draft: false,
    daysSincePublished: 23,
    url: 'https://github.com/cloudflare/workers-sdk/releases/tag/v4.0.0'
  },
  language: 'TypeScript',
  topics: ['cloudflare', 'workers', 'serverless'],
  archived: false,
  fork: false,
  sizeKb: 120000,
  maintenanceScore: 95,
  signals: ['RECENT_COMMITS', 'HIGH_COMMIT_CADENCE', 'ELEVATED_OPEN_ISSUES', 'POPULAR', 'TOPICS_PRESENT'],
  provenance: { sources: [{ source: 'github-repo', status: 'live' }] },
  warnings: []
};

const SOL_PRICE_EXAMPLE = {
  ok: true,
  x402Ping: true,
  source: 'kraken',
  timestamp: '2026-12-17T00:00:00.000Z',
  prices: {
    SOL: {
      priceUsd: 150.25,
      confUsd: 0.05,
      publishTime: 1797465600,
      change24hPct: 4.20279,
      quoteVolume24h: 745000000
    },
    BTC: {
      priceUsd: 95000.5,
      confUsd: 0.5,
      publishTime: 1797465600,
      change24hPct: 2.15108,
      quoteVolume24h: 1880000000
    }
  },
  warnings: []
};

export const ROUTES = Object.freeze({
  '/x402/perps-hedge': {
    id: 'perps-hedge',
    method: 'GET',
    path: '/x402/perps-hedge',
    title: 'Perps Hedge',
    description: 'Optimal binary catalyst hedge for a Jupiter Perps SOL/BTC/ETH position, with exact liquidation rail and JLP carry.',
    priceAtomic: 10000,
    priceUsd: '$0.01',
    parseQuery: parsePerpsQuery,
    handler: (params, ctx) => computePerpsHedge(params, ctx),
    outputExample: PERPS_EXAMPLE,
    query: {
      asset: 'SOL|BTC|ETH (default SOL)',
      side: 'long|short (default long)',
      collateral: 'USD collateral 50..10000000 (default 2500)',
      leverage: '1.1..20 (default 10)',
      holdDays: '0.25..90 (default 7)',
      hedgePct: 'percent of collateral 0..50 (default 12)'
    },
    bazaar: { queryParams: { asset: 'SOL', side: 'long', collateral: '2500', leverage: '10', holdDays: '7', hedgePct: '12' } }
  },
  '/x402/pmamm-quote': {
    id: 'pmamm-quote',
    method: 'GET',
    path: '/x402/pmamm-quote',
    title: 'pm-AMM Quote',
    description: 'Exact Paradigm static + dynamic pm-AMM quotes across 8 trade sizes versus pool-value-matched CPMM and LMSR, plus normalized LVR.',
    priceAtomic: 5000,
    priceUsd: '$0.005',
    parseQuery: parsePmammQuery,
    handler: async (params) => computePmammQuote(params),
    outputExample: PMAMM_EXAMPLE,
    query: {
      p: 'YES probability 0.01..0.99 (default 0.35)',
      L: 'liquidity 100..1e9 (default 100000)',
      tradeUsd: 'target trade 1..1e6 (default 2500)',
      tauDays: 'time to resolution 0.01..365 (default 7)',
      totalDays: 'total market life 0.01..3650 (default 30)'
    },
    bazaar: { queryParams: { p: '0.35', L: '100000', tradeUsd: '2500', tauDays: '7', totalDays: '30' } }
  },
  '/x402/pq-audit': {
    id: 'pq-audit',
    method: 'GET',
    path: '/x402/pq-audit',
    title: 'PQ Audit',
    description: 'Live Solana Mainnet account audit: Ed25519 signature exposure, quantum risk tier, readiness score, and Solana v1 PQ migration payload overhead.',
    priceAtomic: 10000,
    priceUsd: '$0.01',
    parseQuery: parsePqQuery,
    handler: async (params, ctx) => auditAddress(params.address, ctx.fetchImpl),
    outputExample: PQ_EXAMPLE,
    query: { address: 'base58 Solana public key (defaults to merchant payTo)' },
    bazaar: { queryParams: { address: CONFIG.payTo } }
  },
  '/x402/swap-route': {
    id: 'swap-route',
    method: 'GET',
    path: '/x402/swap-route',
    title: 'Swap Route',
    description: 'Live Jupiter Lite Swap route for USDC -> SOL/BTC/ETH with exact decimals, price impact, and optional unsigned versioned transaction.',
    priceAtomic: 5000,
    priceUsd: '$0.005',
    parseQuery: parseSwapQuery,
    handler: async (params, ctx) => withSwapTerminal(await computeSwapRoute(params, ctx), ASSETS[params.output]?.mint),
    outputExample: SWAP_EXAMPLE,
    query: {
      input: 'USDC',
      output: 'SOL|BTC|ETH (default SOL)',
      amountUsd: '1..1000000 (default 1000)',
      slippageBps: '1..5000 (default 50)',
      wallet: 'optional base58 pubkey for an unsigned swap tx'
    },
    bazaar: { queryParams: { input: 'USDC', output: 'SOL', amountUsd: '1000', slippageBps: '50' } }
  },
  '/x402/token-safety': {
    id: 'token-safety',
    method: 'GET',
    path: '/x402/token-safety',
    title: 'Token Safety',
    description: 'Solana SPL mint safety audit: mint/freeze authority, supply, DexScreener liquidity and pair age, Jupiter $100 USDC round-trip quote for honeypot and slippage detection, deterministic 0-100 risk score and verdict.',
    priceAtomic: 4000,
    priceUsd: '$0.004',
    parseQuery: parseTokenSafetyQuery,
    handler: async (params, ctx) => withSwapTerminal(await computeTokenSafety(params, ctx), params.mint),
    outputExample: TOKEN_SAFETY_EXAMPLE,
    query: {
      mint: `base58 Solana SPL mint (default JUP ${DEFAULT_TOKEN_SAFETY_MINT})`
    },
    bazaar: { queryParams: { mint: DEFAULT_TOKEN_SAFETY_MINT } }
  },
  '/x402/token-verdict': {
    id: 'token-verdict',
    method: 'GET',
    path: '/x402/token-verdict',
    title: 'Token Verdict',
    description: 'Dual-chain token verdict: Solana mint/freeze authority, top-10 concentration and Jupiter $100 round trip, or Base ERC-20 code/decimals/supply plus DexScreener telemetry, scored deterministically 0-100 as PASS/CAUTION/HIGH_RISK/CRITICAL with explicit provenance and warnings.',
    priceAtomic: 10000,
    priceUsd: '$0.01',
    parseQuery: parseTokenVerdictQuery,
    handler: async (params, ctx) => {
      const result = await computeTokenVerdict(params, ctx);
      return result.chain === 'solana' ? withSwapTerminal(result, result.address) : result;
    },
    outputExample: TOKEN_VERDICT_EXAMPLE,
    query: {
      address: 'base58 Solana mint or 0x EVM token (or ?mint alias)',
      symbol: 'SOL|JUP|BONK|WIF|USDC|WETH|AERO|VIRTUAL|DEGEN (alternative to address)',
      chain: 'solana|base (auto-detected from address, default from symbol)'
    },
    bazaar: { queryParams: { address: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP', chain: 'solana' } }
  },
  '/x402/wallet-risk': {
    id: 'wallet-risk',
    method: 'GET',
    path: '/x402/wallet-risk',
    title: 'Wallet Risk',
    description: 'Dual-chain wallet exposure: Solana SOL/SPL balances, 25-signature failed-tx rate, activity velocity and HHI concentration, or Base ETH/nonce/EOA-vs-contract plus six canonical ERC-20 balances and an optional Blockscout token list. Deterministic 0-100 risk score with LOW/MODERATE/ELEVATED/HIGH tier, provenance and warnings.',
    priceAtomic: 8000,
    priceUsd: '$0.008',
    parseQuery: parseWalletRiskQuery,
    handler: (params, ctx) => computeWalletRisk(params, ctx),
    outputExample: WALLET_RISK_EXAMPLE,
    query: {
      address: 'base58 Solana wallet or 0x EVM address (required)',
      chain: 'solana|base (auto-detected; optional cross-check)'
    },
    bazaar: { queryParams: { address: 'AWLoj1kvKdq5BGWVa4BVhUyyp7RUpwYDBS6sfUdHa8DA', chain: 'solana' } }
  },
  '/x402/smart-money': {
    id: 'smart-money',
    method: 'GET',
    path: '/x402/smart-money',
    title: 'Smart Money',
    description: 'Orderflow momentum and whale pressure: token mode scores 5m/1h/6h/24h buy-vs-sell imbalance, volume acceleration, liquidity turnover, Solana whale concentration and Jupiter $1k-vs-$10k depth spread; radar mode ranks DexScreener boosted tokens by flow-adjusted momentum with a $25k liquidity rug filter.',
    priceAtomic: 10000,
    priceUsd: '$0.01',
    parseQuery: parseSmartMoneyQuery,
    handler: (params, ctx) => computeSmartMoney(params, ctx),
    outputExample: SMART_MONEY_EXAMPLE,
    query: {
      address: 'base58 Solana mint or 0x EVM token (optional; omit for radar)',
      symbol: 'SOL|JUP|BONK|WIF|USDC|WETH|AERO|VIRTUAL|DEGEN (optional)',
      chain: 'solana|base (default solana)',
      limit: 'radar size 1..10 (default 5)'
    },
    bazaar: { queryParams: { address: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP', chain: 'solana', limit: '5' } }
  },
  '/x402/web-extract': {
    id: 'web-extract',
    method: 'GET',
    path: '/x402/web-extract',
    title: 'Web Extract',
    description:
      'SSRF-guarded public web page extraction: clean readable Markdown (headings, lists, links, code), title/description/canonical URL, up to 30 deduped links, up to 5 structured tables, parsed JSON-LD, word count and explicit provenance. No API key, no browser.',
    priceAtomic: 15000,
    priceUsd: '$0.015',
    parseQuery: parseWebExtractQuery,
    handler: (params, ctx) => computeWebExtract(params, ctx),
    outputExample: WEB_EXTRACT_EXAMPLE,
    query: {
      url: 'public http:// or https:// URL (required)',
      maxChars: 'markdown cap 100..30000 (default 12000)'
    },
    bazaar: { queryParams: { url: 'https://example.com/', maxChars: '12000' } }
  },
  '/x402/polymarket-intel': {
    id: 'polymarket-intel',
    method: 'GET',
    path: '/x402/polymarket-intel',
    title: 'Polymarket Intel',
    description:
      'Live Polymarket Gamma market intelligence: implied YES/NO probabilities, overround bps, best bid/ask or CLOB spread bps, 24h volume, liquidity, volume/liquidity turnover, days to resolution and deterministic opportunity flags (WIDE_SPREAD_MM, HIGH_TURNOVER, NEAR_RESOLUTION, MISPRICED_OVERROUND) with provenance and warnings.',
    priceAtomic: 20000,
    priceUsd: '$0.02',
    parseQuery: parsePolymarketIntelQuery,
    handler: (params, ctx) => computePolymarketIntel(params, ctx),
    outputExample: POLYMARKET_EXAMPLE,
    query: {
      query: 'optional keyword filter (<= 200 chars)',
      limit: 'markets 1..25 (default 10)',
      minLiquidity: 'USD liquidity floor (default 5000)'
    },
    bazaar: { queryParams: { query: 'fed', limit: '10', minLiquidity: '5000' } }
  },
  '/x402/github-intel': {
    id: 'github-intel',
    method: 'GET',
    path: '/x402/github-intel',
    title: 'GitHub Intel',
    description:
      'Public GitHub repository due diligence: stars, forks, open issues, license, default branch, last push, days since last commit, commit cadence per week, latest release, language, topics, archived/fork flags and a deterministic 0-100 maintenance score with signals. Zero auth for public repos.',
    priceAtomic: 15000,
    priceUsd: '$0.015',
    parseQuery: parseGithubIntelQuery,
    handler: (params, ctx) => computeGithubIntel(params, ctx),
    outputExample: GITHUB_EXAMPLE,
    query: {
      repo: 'owner/name (required, public repository)'
    },
    bazaar: { queryParams: { repo: 'cloudflare/workers-sdk' } }
  },
  '/x402/sol-price': {
    id: 'sol-price',
    method: 'GET',
    path: '/x402/sol-price',
    title: 'Crypto Price Oracle',
    description:
      'Live spot crypto price oracle: Kraken Spot -> Hyperliquid -> CoinGecko -> Pyth Hermes fallback for up to 10 symbols. Returns USD price, publish time, 24h change and quote volume where available, plus Pyth confidence intervals and x402 payment-flow health (x402Ping).',
    priceAtomic: 1000,
    priceUsd: '$0.001',
    parseQuery: parseSolPriceQuery,
    handler: (params, ctx) => computeSolPrice(params, ctx),
    outputExample: SOL_PRICE_EXAMPLE,
    query: {
      symbols:
        'comma-separated tickers SOL,BTC,ETH,JUP,BONK,WIF,USDC,LINK,ARB,AVAX (default SOL,BTC,ETH,JUP,BONK,WIF; max 10)'
    },
    bazaar: { queryParams: { symbols: 'SOL,BTC,ETH,JUP,BONK,WIF' } }
  }
});

export const ROUTE_LIST = Object.freeze(Object.values(ROUTES));

export const PREVIEWS = Object.freeze({
  '/preview/pmamm': {
    route: ROUTES['/x402/pmamm-quote'],
    params: { p: 0.35, L: 100000, tradeUsd: 2500, tauDays: 7, totalDays: 30, preview: true }
  },
  '/preview/pq-audit': {
    route: ROUTES['/x402/pq-audit'],
    params: { address: CONFIG.payTo, preview: true }
  },
  '/preview/perps-hedge': {
    route: ROUTES['/x402/perps-hedge'],
    params: { asset: 'SOL', side: 'long', collateral: 2500, leverage: 10, holdDays: 7, hedgePct: 12, preview: true }
  },
  '/preview/swap-route': {
    route: ROUTES['/x402/swap-route'],
    params: { input: 'USDC', output: 'SOL', amountUsd: 1000, slippageBps: 50, preview: true }
  },
  '/preview/token-safety': {
    route: ROUTES['/x402/token-safety'],
    params: { mint: DEFAULT_TOKEN_SAFETY_MINT, preview: true }
  },
  '/preview/token-verdict': {
    route: ROUTES['/x402/token-verdict'],
    params: { symbol: 'JUP', preview: true }
  },
  '/preview/wallet-risk': {
    route: ROUTES['/x402/wallet-risk'],
    params: { address: CONFIG.payTo, preview: true }
  },
  '/preview/smart-money': {
    route: ROUTES['/x402/smart-money'],
    params: { symbol: 'JUP', preview: true }
  },
  '/preview/web-extract': {
    route: ROUTES['/x402/web-extract'],
    params: { url: 'https://example.com/', maxChars: WE_MAX_CHARS_DEFAULT, preview: true }
  },
  '/preview/polymarket-intel': {
    route: ROUTES['/x402/polymarket-intel'],
    params: { query: null, limit: PM_DEFAULT_LIMIT, minLiquidity: PM_DEFAULT_MIN_LIQUIDITY, preview: true }
  },
  '/preview/github-intel': {
    route: ROUTES['/x402/github-intel'],
    params: { repo: 'cloudflare/workers-sdk', preview: true }
  },
  '/preview/sol-price': {
    route: ROUTES['/x402/sol-price'],
    params: { symbols: SOL_PRICE_PREVIEW_SYMBOLS, preview: true }
  }
});

export const TOKEN_DECIMALS = Object.freeze({ USDC: 6, SOL: 9, BTC: 8, ETH: 8 });

export { ASSETS };
