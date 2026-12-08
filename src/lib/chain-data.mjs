/**
 * Shared keyless chain-data helpers for the v1.2 analytics endpoints.
 *
 * Zero API keys, zero npm dependencies, Cloudflare Workers safe. Every
 * outbound call goes through a caller-supplied fetch wrapper; no global fetch
 * is ever bound to an object.
 *
 * Sources:
 *   - Base Mainnet JSON-RPC (eth_getCode / eth_call / eth_getBalance /
 *     eth_getTransactionCount) with a small keyless host failover pool.
 *   - Solana Mainnet JSON-RPC with the same public host pool used elsewhere.
 *   - DexScreener public token endpoints (single and comma-batched lookups).
 *   - DexScreener token-boosts leaderboard for radar discovery.
 *   - Jupiter Lite Swap quote endpoint for Solana depth checks.
 *
 * All ABI decoding is local: uint256, dynamic `string`, and bytes32 symbols.
 */

import { CONFIG, fetchJson } from './x402.mjs';
import { isValidBase58Address } from './solana-intel.mjs';

export const CD_BASE_RPC_POOL = Object.freeze([
  'https://mainnet.base.org',
  'https://base.publicnode.com',
  'https://base.llamarpc.com'
]);

export const CD_SOLANA_RPC_POOL = Object.freeze([
  CONFIG.solanaRpcPocket,
  CONFIG.solanaRpcPrimary,
  CONFIG.solanaRpcAlt,
  CONFIG.solanaRpcTertiary,
  CONFIG.solanaRpcFallback
]);

export const CD_BASE_TOKENS = Object.freeze([
  { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
  { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
  { symbol: 'cbBTC', address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8 },
  { symbol: 'cbETH', address: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22', decimals: 18 },
  { symbol: 'AERO', address: '0x940181a94A35A4569E4529A3CDfB74e38FD98631', decimals: 18 },
  { symbol: 'VIRTUAL', address: '0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b', decimals: 18 }
]);

export const CD_SYMBOLS = Object.freeze({
  solana: Object.freeze({
    SOL: 'So11111111111111111111111111111111111111112',
    JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
  }),
  base: Object.freeze({
    WETH: '0x4200000000000000000000000000000000000006',
    ETH: '0x4200000000000000000000000000000000000006',
    USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    AERO: '0x940181a94A35A4569E4529A3CDfB74e38FD98631',
    VIRTUAL: '0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b',
    DEGEN: '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed',
    CBBTC: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf',
    CBETH: '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22'
  })
});

export const CD_WRAPPED_SOL = CD_SYMBOLS.solana.SOL;
export const CD_SOLANA_USDT = CD_SYMBOLS.solana.USDT;

export function cdIsEvmAddress(value) {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
}

/** Auto-detect the chain from an address literal. Returns null if malformed. */
export function cdDetectChain(value) {
  if (cdIsEvmAddress(value)) return 'base';
  if (isValidBase58Address(value)) return 'solana';
  return null;
}

export function cdSymbolList(chain = null) {
  if (chain === 'solana') return Object.keys(CD_SYMBOLS.solana).join(', ');
  if (chain === 'base') return Object.keys(CD_SYMBOLS.base).join(', ');
  return [...new Set([...Object.keys(CD_SYMBOLS.solana), ...Object.keys(CD_SYMBOLS.base)])].join(', ');
}

/** Resolve a ticker to a concrete address. Chain defaults to Solana. */
export function cdResolveSymbol(symbol, chain = null) {
  const key = String(symbol || '').trim().toUpperCase();
  if (!key) return null;
  const order = chain ? [chain] : ['solana', 'base'];
  for (const candidate of order) {
    const address = CD_SYMBOLS[candidate]?.[key];
    if (address) return { chain: candidate, address, symbol: key };
  }
  return null;
}

function cdRpcInit(body) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'solquant-402/1.2' },
    body: JSON.stringify(body)
  };
}

/** Base Mainnet JSON-RPC with sequential keyless failover. */
export async function cdBaseRpc(fetchImpl, method, params, timeoutMs = 4500) {
  let lastError = 'no Base RPC host answered';
  for (const rpcUrl of CD_BASE_RPC_POOL) {
    try {
      const res = await fetchJson(fetchImpl, rpcUrl, cdRpcInit({ jsonrpc: '2.0', id: 1, method, params }), timeoutMs);
      if (res.ok && res.json && !res.json.error) {
        return { result: res.json.result, rpcUrl };
      }
      lastError = res.json?.error?.message || `HTTP ${res.status}`;
    } catch (error) {
      lastError = error?.message || String(error);
    }
  }
  throw new Error(`Base RPC ${method} failed: ${lastError}`);
}

/** Solana Mainnet JSON-RPC with sequential keyless failover. */
export async function cdSolanaRpc(fetchImpl, method, params, timeoutMs = 4500) {
  let lastError = 'no Solana RPC host answered';
  for (const rpcUrl of CD_SOLANA_RPC_POOL) {
    try {
      const res = await fetchJson(fetchImpl, rpcUrl, cdRpcInit({ jsonrpc: '2.0', id: 1, method, params }), timeoutMs);
      if (res.ok && res.json && !res.json.error) {
        return { result: res.json.result, rpcUrl };
      }
      lastError = res.json?.error?.message || `HTTP ${res.status}`;
    } catch (error) {
      lastError = error?.message || String(error);
    }
  }
  throw new Error(`Solana RPC ${method} failed: ${lastError}`);
}

export function cdHexToBigInt(hex) {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]*$/.test(hex)) return null;
  const body = hex.slice(2);
  if (!body) return null;
  try {
    return BigInt(`0x${body}`);
  } catch {
    return null;
  }
}

export function cdDecodeUint(hex) {
  return cdHexToBigInt(hex);
}

function cdHexToUtf8(hex) {
  if (hex.length % 2 !== 0) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  try {
    return new TextDecoder().decode(bytes).replace(/\u0000+$/g, '');
  } catch {
    return null;
  }
}

function cdDecodeBytes32(raw) {
  let end = raw.length;
  while (end >= 2 && raw.slice(end - 2, end) === '00') end -= 2;
  return cdHexToUtf8(raw.slice(0, end));
}

/** Decode an ABI-encoded dynamic string (or a bytes32 symbol fallback). */
export function cdDecodeString(hex) {
  if (typeof hex !== 'string' || !hex.startsWith('0x')) return null;
  const raw = hex.slice(2);
  if (!raw) return null;
  if (raw.length === 64) return cdDecodeBytes32(raw);
  if (raw.length < 128) return null;
  const offset = Number(cdHexToBigInt(`0x${raw.slice(0, 64)}`));
  if (!Number.isSafeInteger(offset) || offset < 0) return null;
  const cursor = offset * 2;
  if (cursor + 64 > raw.length) return null;
  const length = Number(cdHexToBigInt(`0x${raw.slice(cursor, cursor + 64)}`));
  if (!Number.isSafeInteger(length) || length < 0 || length > 1024) return null;
  const start = cursor + 64;
  const end = start + length * 2;
  if (end > raw.length) return null;
  return cdHexToUtf8(raw.slice(start, end));
}

/** ABI-encode an address as one 32-byte argument. */
export function cdEncodeAddressArg(address) {
  return String(address).toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

function cdNum(value, fallback = null) {
  // `Number(null)` and `Number('')` are both 0. Treating an absent upstream
  // field as zero would silently invent a value (e.g. "volume acceleration 0"
  // for a window that was never reported), so missing input keeps the fallback.
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function cdWindow(txns, key) {
  const row = txns?.[key];
  return { buys: cdNum(row?.buys, 0), sells: cdNum(row?.sells, 0) };
}

/** Normalize a DexScreener pair into a stable, fully numeric shape. */
export function cdShapePair(pair) {
  const createdAt = cdNum(pair?.pairCreatedAt, null);
  const ageHours = createdAt ? Math.max(0, (Date.now() - createdAt) / 3_600_000) : null;
  const windows = {
    m5: cdWindow(pair?.txns, 'm5'),
    h1: cdWindow(pair?.txns, 'h1'),
    h6: cdWindow(pair?.txns, 'h6'),
    h24: cdWindow(pair?.txns, 'h24')
  };
  return {
    chainId: pair?.chainId || null,
    dexId: pair?.dexId || null,
    pairAddress: pair?.pairAddress || null,
    url: pair?.url || null,
    baseToken: {
      address: pair?.baseToken?.address || null,
      symbol: pair?.baseToken?.symbol || null,
      name: pair?.baseToken?.name || null
    },
    quoteToken: {
      address: pair?.quoteToken?.address || null,
      symbol: pair?.quoteToken?.symbol || null,
      name: pair?.quoteToken?.name || null
    },
    priceUsd: cdNum(pair?.priceUsd, null),
    priceNative: cdNum(pair?.priceNative, null),
    liquidityUsd: cdNum(pair?.liquidity?.usd, null),
    fdvUsd: cdNum(pair?.fdv, null),
    marketCapUsd: cdNum(pair?.marketCap, null),
    pairCreatedAt: createdAt,
    ageHours: ageHours === null ? null : Number(ageHours.toFixed(2)),
    volumeUsd: {
      m5: cdNum(pair?.volume?.m5, null),
      h1: cdNum(pair?.volume?.h1, null),
      h6: cdNum(pair?.volume?.h6, null),
      h24: cdNum(pair?.volume?.h24, null)
    },
    txns: windows,
    priceChangePct: {
      m5: cdNum(pair?.priceChange?.m5, null),
      h1: cdNum(pair?.priceChange?.h1, null),
      h6: cdNum(pair?.priceChange?.h6, null),
      h24: cdNum(pair?.priceChange?.h24, null)
    },
    buys24h: windows.h24.buys,
    sells24h: windows.h24.sells,
    buySellRatio24h: windows.h24.sells > 0 ? Number((windows.h24.buys / windows.h24.sells).toFixed(4)) : null
  };
}

function cdDexRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.pairs)) return payload.pairs;
  return [];
}

async function cdDexLookupPaths(fetchImpl, paths, timeoutMs) {
  let answered = false;
  for (const path of paths) {
    const url = `https://api.dexscreener.com${path}`;
    try {
      const res = await fetchJson(fetchImpl, url, { headers: { Accept: 'application/json', 'User-Agent': 'solquant-402/1.2' } }, timeoutMs, 0);
      if (!res.ok || !res.json) continue;
      answered = true;
      const rows = cdDexRows(res.json);
      if (rows.length) return { status: 'live', rows };
    } catch {
      // Transport reset / timeout: try next route shape.
    }
  }
  return { status: answered ? 'live' : 'unavailable', rows: [] };
}

/** All DexScreener pairs for one token address. */
async function cdGeckoFallbackPairs(fetchImpl, chainHint, address, timeoutMs) {
  const url = `https://api.geckoterminal.com/api/v2/networks/${chainHint}/tokens/${encodeURIComponent(address)}/pools?page=1`;
  try {
    const res = await fetchJson(fetchImpl, url, { headers: { Accept: 'application/json', 'User-Agent': 'solquant-402/1.2' } }, timeoutMs, 0);
    if (!res.ok || !Array.isArray(res.json?.data) || !res.json.data.length) return null;
    return res.json.data.map((row) => {
      const a = row?.attributes || {};
      const tx = a.transactions || {};
      const pc = a.price_change_percentage || {};
      const vol = a.volume_usd || {};
      const created = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
      return cdShapePair({
        chainId: chainHint,
        dexId: row?.relationships?.dex?.data?.id || 'geckoterminal',
        pairAddress: a.address || null,
        url: null,
        baseToken: { address, symbol: (a.name || '').split(/\s*\/\s*/)[0] || null, name: a.name || null },
        quoteToken: { address: null, symbol: (a.name || '').split(/\s*\/\s*/)[1] || null },
        priceUsd: a.base_token_price_usd ?? null,
        liquidity: { usd: a.reserve_in_usd ?? null },
        fdv: a.fdv_usd ?? null,
        marketCap: a.market_cap_usd ?? null,
        pairCreatedAt: Number.isFinite(created) ? created : null,
        volume: { m5: vol.m5 ?? null, h1: vol.h1 ?? null, h6: vol.h6 ?? null, h24: vol.h24 ?? null },
        priceChange: { m5: pc.m5 ?? null, h1: pc.h1 ?? null, h6: pc.h6 ?? null, h24: pc.h24 ?? null },
        txns: {
          m5: { buys: tx.m5?.buys ?? 0, sells: tx.m5?.sells ?? 0 },
          h1: { buys: tx.h1?.buys ?? 0, sells: tx.h1?.sells ?? 0 },
          h6: { buys: tx.h6?.buys ?? 0, sells: tx.h6?.sells ?? 0 },
          h24: { buys: tx.h24?.buys ?? 0, sells: tx.h24?.sells ?? 0 }
        }
      });
    });
  } catch {
    return null;
  }
}

export async function cdDexPairs(fetchImpl, address, timeoutMs = 4500) {
  const enc = encodeURIComponent(address);
  const chainHint = /^0x[0-9a-fA-F]{40}$/.test(String(address || '')) ? 'base' : 'solana';
  const res = await cdDexLookupPaths(
    fetchImpl,
    [`/latest/dex/tokens/${enc}`, `/tokens/v1/${chainHint}/${enc}`],
    timeoutMs
  );
  if (res.status === 'live' && res.rows.length) {
    return { status: 'live', pairs: res.rows.map(cdShapePair) };
  }
  const gecko = await cdGeckoFallbackPairs(fetchImpl, chainHint, address, timeoutMs);
  if (gecko && gecko.length) return { status: 'live', pairs: gecko };
  if (res.status === 'live') return { status: 'no-pair', pairs: [] };
  return { status: 'unavailable', pairs: [] };
}

/** Batched DexScreener lookup for up to 30 comma-separated token addresses. */
export async function cdDexBatch(fetchImpl, addresses, timeoutMs = 5000) {
  const list = [...new Set(addresses.filter(Boolean))].slice(0, 30);
  if (!list.length) return { status: 'no-pair', pairsByAddress: {} };
  const enc = encodeURIComponent(list.join(','));
  const allEvm = list.every((a) => /^0x[0-9a-fA-F]{40}$/.test(String(a)));
  const allSol = list.every((a) => !/^0x/i.test(String(a)));
  const paths = [`/latest/dex/tokens/${enc}`];
  if (allEvm) paths.push(`/tokens/v1/base/${enc}`);
  else if (allSol) paths.push(`/tokens/v1/solana/${enc}`);
  const res = await cdDexLookupPaths(fetchImpl, paths, timeoutMs);
  const pairsByAddress = {};
  if (res.status !== 'live') return { status: 'unavailable', pairsByAddress };
  for (const pair of res.rows.map(cdShapePair)) {
    const key = String(pair.baseToken.address || '').toLowerCase();
    if (!key) continue;
    if (!pairsByAddress[key]) pairsByAddress[key] = [];
    pairsByAddress[key].push(pair);
  }
  return { status: Object.keys(pairsByAddress).length ? 'live' : 'no-pair', pairsByAddress };
}

/** DexScreener top boosted tokens (radar discovery). */
export async function cdDexBoosts(fetchImpl, timeoutMs = 4500) {
  const res = await cdDexLookupPaths(fetchImpl, ['/token-boosts/top/v1', '/token-boosts/latest/v1'], timeoutMs);
  if (res.status !== 'live') return { status: 'unavailable', boosts: [] };
  return { status: res.rows.length ? 'live' : 'no-pair', boosts: res.rows };
}

/** Pick the deepest pair for a token from a shaped pair list. */
export function cdTopPair(pairs) {
  return [...pairs].sort((a, b) => cdNum(b.liquidityUsd, 0) - cdNum(a.liquidityUsd, 0))[0] || null;
}

/** Jupiter Lite Swap quote. Returns null on any failure (never throws). */
export async function cdJupiterQuote(fetchImpl, inputMint, outputMint, amount, timeoutMs = 6000) {
  const url =
    `${CONFIG.jupiterSwap}/quote?inputMint=${encodeURIComponent(inputMint)}` +
    `&outputMint=${encodeURIComponent(outputMint)}` +
    `&amount=${encodeURIComponent(String(amount))}` +
    '&slippageBps=50&restrictIntermediateTokens=true';
  try {
    const res = await fetchJson(fetchImpl, url, { headers: { Accept: 'application/json', 'User-Agent': 'solquant-402/1.2' } }, timeoutMs);
    if (!res.ok || !res.json || !res.json.outAmount) return null;
    return res.json;
  } catch {
    return null;
  }
}

export function cdQuoteImpactBps(quote) {
  const pct = cdNum(quote?.priceImpactPct, null);
  if (pct === null) return null;
  return Number((Math.abs(pct) * 100).toFixed(2));
}

export function cdRound(value, digits = 6) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  return Number(Number(value).toFixed(digits));
}
