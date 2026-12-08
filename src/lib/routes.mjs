/**
 * Route table, query validation, and discovery metadata. Validation runs
 * before any payment work so a malformed request costs 400, never USDC.
 */

import { CONFIG } from './x402.mjs';
import { computePmammQuote } from './pmamm.mjs';
import { auditAddress, isValidBase58Address, pqOverheadTable } from './solana-intel.mjs';
import { ASSETS, computePerpsHedge, computeSwapRoute } from './market.mjs';
import { computeTokenSafety, DEFAULT_TOKEN_SAFETY_MINT, isValidMintAddress } from './token-safety.mjs';

export class QueryError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'QueryError';
    this.field = field;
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
    handler: (params, ctx) => computeSwapRoute(params, ctx),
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
    handler: (params, ctx) => computeTokenSafety(params, ctx),
    outputExample: TOKEN_SAFETY_EXAMPLE,
    query: {
      mint: `base58 Solana SPL mint (default JUP ${DEFAULT_TOKEN_SAFETY_MINT})`
    },
    bazaar: { queryParams: { mint: DEFAULT_TOKEN_SAFETY_MINT } }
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
  }
});

export const TOKEN_DECIMALS = Object.freeze({ USDC: 6, SOL: 9, BTC: 8, ETH: 8 });

export { ASSETS };
