/**
 * Token safety scoring for /x402/token-safety.
 *
 * Zero API keys, read-only, Cloudflare Workers safe. Every outbound call goes
 * through a `(...args) => fetchImpl(...args)` wrapper; no global fetch is ever
 * bound to an object.
 *
 * Sources:
 *   1. Solana Mainnet JSON-RPC getAccountInfo (jsonParsed) for mint authority,
 *      freeze authority, supply, decimals, initialization and owner.
 *   2. DexScreener public token endpoint (best effort, non-fatal) for the top
 *      Solana pair: liquidity, 24h volume, FDV, age, dex, buy/sell ratio.
 *   3. Jupiter Lite Swap quote round trip: $100 USDC -> mint -> USDC, which
 *      measures executable slippage and detects honeypots that quote one way
 *      but cannot be sold.
 *
 * Concurrency is capped at 3 in the first wave and 1 in the second (<= 5).
 */

import { CONFIG, fetchJson, makeFetch } from './x402.mjs';

export const DEFAULT_TOKEN_SAFETY_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
export const TOKEN_SAFETY_PRICE_ATOMIC = 4000;
export const ROUND_TRIP_USD = 100;
export const ROUND_TRIP_ATOMIC = ROUND_TRIP_USD * 1_000_000;

const TS_BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const TS_BASE58_MAP = new Map([...TS_BASE58_ALPHABET].map((c, i) => [c, BigInt(i)]));

export function isValidMintAddress(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  for (const char of value) {
    if (!TS_BASE58_MAP.has(char)) return false;
  }
  let num = 0n;
  for (const char of value) num = num * 58n + TS_BASE58_MAP.get(char);
  let bytes = 0;
  let probe = num;
  while (probe > 0n) {
    bytes += 1;
    probe >>= 8n;
  }
  for (const char of value) {
    if (char !== '1') break;
    bytes += 1;
  }
  return bytes === 32;
}

function tsNum(value, fallback = null) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function tsRpcRequest(fetchImpl, rpcUrl, method, params, timeoutMs = 4500) {
  return fetchJson(
    fetchImpl,
    rpcUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'solquant-402/1.1' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    },
    timeoutMs
  );
}

const TS_RPC_POOL = Object.freeze([
  CONFIG.solanaRpcPocket,
  CONFIG.solanaRpcPrimary,
  CONFIG.solanaRpcAlt,
  CONFIG.solanaRpcFallback,
  CONFIG.solanaRpcTertiary
]);

/**
 * getAccountInfo with the same keyless failover list used by solana-intel.
 *
 * The first two hosts are raced concurrently (Pocket + publicnode) because
 * anonymous public RPCs shed load in unpredictable bursts; the remainder are
 * tried sequentially. Peak concurrency is 2 here, so the whole request stays
 * inside the 5-call wave budget.
 *
 * Returns { info, owner, rpcUrl, exists } or throws after every host fails.
 */
export async function fetchMintAccount(fetchImpl, mint, timeoutMs = 4000) {
  const [first, second, ...rest] = TS_RPC_POOL;
  const params = [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }];

  const attempt = async (rpcUrl) => {
    const res = await tsRpcRequest(fetchImpl, rpcUrl, 'getAccountInfo', params, timeoutMs);
    if (!res.ok || !res.json) throw new Error(`HTTP ${res.status}`);
    if (res.json.error) throw new Error(res.json.error.message || 'RPC error');
    const value = res.json.result?.value ?? null;
    if (!value) return { info: null, owner: null, rpcUrl, exists: false };
    const parsed = value?.data?.parsed;
    return { info: parsed?.info || null, owner: value?.owner || null, rpcUrl, exists: true };
  };

  let lastError = 'no RPC host answered';
  try {
    return await Promise.any([attempt(first), attempt(second)]);
  } catch (error) {
    lastError = error?.errors?.map((e) => e?.message).filter(Boolean).join(' | ') || error?.message || lastError;
  }

  for (const rpcUrl of rest) {
    try {
      return await attempt(rpcUrl);
    } catch (error) {
      lastError = error?.message || String(error);
    }
  }
  throw new Error(`Solana RPC getAccountInfo failed: ${lastError}`);
}

/** Pick the deepest Solana pair out of either DexScreener response shape. */
function pickTopSolanaPair(payload) {
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.pairs) ? payload.pairs : [];
  return rows
    .filter((p) => String(p?.chainId || '').toLowerCase() === 'solana')
    .sort((a, b) => tsNum(b?.liquidity?.usd, 0) - tsNum(a?.liquidity?.usd, 0))[0] || null;
}

/**
 * Top Solana pair from DexScreener. Best effort and strictly non-fatal: the
 * public endpoint occasionally resets connections, so try the canonical
 * /latest/dex/tokens route twice, then the flat /tokens/v1/solana route.
 *
 * Returns { status, pair }:
 *   live        - at least one Solana pair was found
 *   no-pair     - DexScreener answered, but this mint has no Solana pair
 *   unavailable - every attempt failed at the transport/HTTP level
 */
export async function fetchDexScreener(fetchImpl, mint) {
  const canonical = `${CONFIG.dexscreener}/tokens/${encodeURIComponent(mint)}`;
  const attempts = [canonical, canonical, `https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(mint)}`];
  let answered = false;
  for (const url of attempts) {
    try {
      const res = await fetchJson(
        fetchImpl,
        url,
        { headers: { Accept: 'application/json', 'User-Agent': 'solquant-402/1.1' } },
        4000,
        0
      );
      if (!res.ok || !res.json) continue;
      answered = true;
      const top = pickTopSolanaPair(res.json);
      if (top) return { status: 'live', pair: shapeDexPair(top) };
    } catch {
      // Transport reset / timeout: try the next shape.
    }
  }
  return { status: answered ? 'no-pair' : 'unavailable', pair: null };
}

function shapeDexPair(top) {
  const createdAt = tsNum(top.pairCreatedAt, null);
  const ageHours = createdAt ? Math.max(0, (Date.now() - createdAt) / 3_600_000) : null;
  const buys = tsNum(top?.txns?.h24?.buys, 0);
  const sells = tsNum(top?.txns?.h24?.sells, 0);
  return {
    pairAddress: top.pairAddress || null,
    dexId: top.dexId || null,
    baseSymbol: top?.baseToken?.symbol || null,
    quoteSymbol: top?.quoteToken?.symbol || null,
    priceUsd: tsNum(top.priceUsd, null),
    liquidityUsd: tsNum(top?.liquidity?.usd, null),
    volume24hUsd: tsNum(top?.volume?.h24, null),
    fdvUsd: tsNum(top?.fdv, null),
    marketCapUsd: tsNum(top?.marketCap, null),
    pairCreatedAt: createdAt,
    ageHours: ageHours === null ? null : Number(ageHours.toFixed(2)),
    buySellRatio24h: sells > 0 ? Number((buys / sells).toFixed(4)) : null,
    buys24h: buys,
    sells24h: sells
  };
}

async function jupiterQuote(fetchImpl, inputMint, outputMint, amount) {
  const url =
    `${CONFIG.jupiterSwap}/quote?inputMint=${encodeURIComponent(inputMint)}` +
    `&outputMint=${encodeURIComponent(outputMint)}` +
    `&amount=${encodeURIComponent(String(amount))}` +
    '&slippageBps=50&restrictIntermediateTokens=true';
  const res = await fetchJson(fetchImpl, url, { headers: { Accept: 'application/json', 'User-Agent': 'solquant-402/1.1' } }, 6000);
  if (!res.ok || !res.json || !res.json.outAmount) return null;
  return res.json;
}

function routeHopCount(quote) {
  const plan = Array.isArray(quote?.routePlan) ? quote.routePlan : [];
  return plan.length;
}

function routeLabels(quote) {
  const plan = Array.isArray(quote?.routePlan) ? quote.routePlan : [];
  return plan.map((hop) => hop?.swapInfo?.label || hop?.swapInfo?.ammKey || 'unknown').slice(0, 6);
}

export function scoreTokenSafety({ mint, account, dex, dexStatus = dex ? 'live' : 'unavailable', roundTrip }) {
  const flags = [];
  let score = 0;

  const info = account?.info || null;
  const exists = Boolean(account?.exists);
  if (!exists) {
    flags.push('MINT_NOT_FOUND');
    score += 60;
  }

  const mintAuthority = info?.mintAuthority ?? null;
  const freezeAuthority = info?.freezeAuthority ?? null;
  const isInitialized = info?.isInitialized === true;
  if (mintAuthority) {
    flags.push('MINT_AUTHORITY_ACTIVE');
    score += 35;
  }
  if (freezeAuthority) {
    flags.push('FREEZE_AUTHORITY_ACTIVE');
    score += 25;
  }
  if (exists && !isInitialized) {
    flags.push('MINT_NOT_INITIALIZED');
    score += 15;
  }

  const liquidity = tsNum(dex?.liquidityUsd, null);
  if (dex && liquidity !== null) {
    if (liquidity < 10_000) {
      flags.push('LOW_LIQUIDITY');
      score += 20;
    } else if (liquidity < 50_000) {
      flags.push('LOW_LIQUIDITY');
      score += 12;
    } else if (liquidity < 250_000) {
      score += 6;
    }
  } else if (dexStatus === 'no-pair') {
    flags.push('NO_DEX_PAIR');
    score += 12;
  } else {
    // Missing market data is not itself evidence of risk; surface it without
    // inflating the score (DexScreener is a public best-effort dependency).
    flags.push('MARKET_DATA_UNAVAILABLE');
  }

  if (dex?.ageHours !== null && dex?.ageHours !== undefined && dex.ageHours < 24) {
    flags.push('NEW_PAIR_UNDER_24H');
    score += 10;
  }

  if (roundTrip && roundTrip.sellable === false) {
    flags.push('UNSELLABLE_HONEYPOT');
    score += 70;
  } else if (!roundTrip || roundTrip.available === false) {
    flags.push('ROUNDTRIP_QUOTE_UNAVAILABLE');
    score += 20;
  } else {
    const loss = tsNum(roundTrip.roundTripLossBps, null);
    if (loss !== null) {
      if (loss > 500) {
        flags.push('HIGH_ROUNDTRIP_SLIPPAGE');
        score += 25;
      } else if (loss > 200) {
        flags.push('HIGH_ROUNDTRIP_SLIPPAGE');
        score += 15;
      } else if (loss > 100) {
        score += 8;
      }
    }
  }

  if (dex?.buySellRatio24h !== null && dex?.buySellRatio24h !== undefined && dex.buySellRatio24h < 0.5) {
    flags.push('SELL_PRESSURE_24H');
    score += 5;
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const verdict = score <= 25 ? 'SAFE' : score <= 60 ? 'CAUTION' : 'HIGH_RISK';
  return { riskScore: score, verdict, flags };
}

export async function computeTokenSafety(params, ctx = {}) {
  const started = performance.now();
  // Always wrap: a bare global fetch bound to an object throws
  // "Illegal invocation" on Cloudflare Workers.
  const fetchImpl = makeFetch(ctx.fetchImpl);
  const mint = params?.mint || DEFAULT_TOKEN_SAFETY_MINT;

  // Wave 1: three independent reads (<= 5 concurrent).
  const [accountSettled, dexSettled, outQuoteSettled] = await Promise.all([
    fetchMintAccount(fetchImpl, mint).catch((error) => ({ error: error?.message || 'rpc failed' })),
    fetchDexScreener(fetchImpl, mint),
    jupiterQuote(fetchImpl, CONFIG.asset, mint, ROUND_TRIP_ATOMIC).catch(() => null)
  ]);

  if (accountSettled?.error) {
    throw new Error(`Token safety RPC unavailable: ${accountSettled.error}`);
  }
  const account = { info: accountSettled.info, owner: accountSettled.owner, exists: accountSettled.exists, rpcUrl: accountSettled.rpcUrl };
  const outQuote = outQuoteSettled;

  // Wave 2: sell leg only after we know how many tokens $100 buys.
  let backQuote = null;
  if (outQuote?.outAmount) {
    backQuote = await jupiterQuote(fetchImpl, mint, CONFIG.asset, outQuote.outAmount).catch(() => null);
  }

  let roundTrip;
  if (!outQuote?.outAmount) {
    roundTrip = { available: false, sellable: false, reason: 'no buy quote' };
  } else if (!backQuote?.outAmount) {
    roundTrip = { available: true, sellable: false, reason: 'no sell quote (honeypot or no route)' };
  } else {
    const usdcBack = Number(backQuote.outAmount);
    const lossBps = ((ROUND_TRIP_ATOMIC - usdcBack) / ROUND_TRIP_ATOMIC) * 10_000;
    roundTrip = {
      available: true,
      sellable: usdcBack > 0,
      inputUsd: ROUND_TRIP_USD,
      buyOutAmount: String(outQuote.outAmount),
      sellOutAmount: String(backQuote.outAmount),
      usdcBack: Number((usdcBack / 1_000_000).toFixed(6)),
      roundTripLossBps: Number(lossBps.toFixed(2)),
      buyPriceImpactPct: tsNum(outQuote.priceImpactPct, null),
      sellPriceImpactPct: tsNum(backQuote.priceImpactPct, null),
      routeHops: Math.max(routeHopCount(outQuote), routeHopCount(backQuote)),
      routeLabels: [...new Set([...routeLabels(outQuote), ...routeLabels(backQuote)])].slice(0, 8)
    };
  }

  const dexPair = dexSettled?.pair ?? null;
  const scoring = scoreTokenSafety({
    mint,
    account,
    dex: dexPair,
    dexStatus: dexSettled?.status || 'unavailable',
    roundTrip
  });
  const info = account.info || {};

  return {
    mint,
    network: CONFIG.networkV2,
    token: {
      exists: account.exists,
      owner: account.owner,
      program: account.owner,
      mintAuthority: info.mintAuthority ?? null,
      freezeAuthority: info.freezeAuthority ?? null,
      supply: info.supply ?? null,
      decimals: tsNum(info.decimals, null),
      isInitialized: info.isInitialized === true
    },
    market: dexPair,
    roundTrip,
    riskScore: scoring.riskScore,
    verdict: scoring.verdict,
    flags: scoring.flags,
    sources: {
      rpc: account.rpcUrl || null,
      dexscreener: dexSettled?.status === 'live' ? 'live' : dexSettled?.status || 'unavailable',
      jupiter: roundTrip.available ? 'live' : 'unavailable'
    },
    methodology:
      'Deterministic additive score from a 0 baseline: mint authority +35, freeze authority +25, unsellable honeypot +70, high round-trip slippage +15..25, low liquidity +12..20, new pair +10, no DEX pair +12, not initialized +15, sell pressure +5. Missing DexScreener data is flagged but adds 0. Verdict: SAFE <= 25, CAUTION 26..60, HIGH_RISK > 60.',
    computeMs: Number((performance.now() - started).toFixed(2))
  };
}

export { isValidMintAddress as isValidBase58Mint };
