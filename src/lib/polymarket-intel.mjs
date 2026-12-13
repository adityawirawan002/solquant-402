/**
 * Polymarket prediction-market intelligence for /x402/polymarket-intel.
 *
 * Zero API keys, zero npm dependencies, Cloudflare Workers safe. Reads the
 * public Gamma markets endpoint, then optionally enriches the top matches with
 * the public CLOB spread endpoint. Every number is derived from an upstream
 * field; a missing field becomes null and a warning, never a fabricated value.
 */

import { CONFIG, fetchJson, makeFetch } from './x402.mjs';

export const PM_DEFAULT_LIMIT = 10;
export const PM_MAX_LIMIT = 25;
export const PM_DEFAULT_MIN_LIQUIDITY = 5000;
export const PM_GAMMA_LIMIT = 100;
export const PM_CLOB_TOP_N = 5;
export const PM_WIDE_SPREAD_BPS = 500;
export const PM_HIGH_TURNOVER = 0.5;
export const PM_NEAR_RESOLUTION_DAYS = 3;
export const PM_MISPRICED_OVERROUND_BPS = 300;

export function pmNum(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function pmRound(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Gamma returns JSON-encoded arrays inside string fields. */
export function pmParseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Pure signal computation for one Gamma market row.
 * `overrides.spread` lets the caller inject a CLOB spread.
 */
export function computeMarketSignals(market, now = Date.now(), overrides = {}) {
  const row = market || {};
  const outcomes = pmParseJsonArray(row.outcomes).map((outcome) => String(outcome));
  const prices = pmParseJsonArray(row.outcomePrices).map((price) => pmNum(price));
  const yesIndex = outcomes.findIndex((outcome) => /^yes$/i.test(outcome));
  const noIndex = outcomes.findIndex((outcome) => /^no$/i.test(outcome));
  const binary = outcomes.length === 2;
  const impliedYes = binary ? (yesIndex >= 0 ? prices[yesIndex] ?? null : prices[0] ?? null) : null;
  const impliedNo = binary ? (noIndex >= 0 ? prices[noIndex] ?? null : prices[1] ?? null) : null;
  const overroundBps =
    impliedYes != null && impliedNo != null ? pmRound((impliedYes + impliedNo - 1) * 10000, 2) : null;

  const bestBid = pmNum(row.bestBid);
  const bestAsk = pmNum(row.bestAsk);
  let spread = null;
  let spreadSource = null;
  if (bestBid != null && bestAsk != null && bestAsk >= bestBid) {
    spread = pmRound(bestAsk - bestBid, 6);
    spreadSource = 'gamma-best-bid-ask';
  } else if (overrides.spread != null) {
    spread = pmRound(overrides.spread, 6);
    spreadSource = 'clob-spread';
  } else {
    const gammaSpread = pmNum(row.spread);
    if (gammaSpread != null && gammaSpread >= 0) {
      spread = pmRound(gammaSpread, 6);
      spreadSource = 'gamma-spread';
    }
  }
  const spreadBps = spread != null ? pmRound(spread * 10000, 2) : null;

  const volume24hr = pmNum(row.volume24hr ?? row.volume24Hr);
  const liquidity = pmNum(row.liquidityNum ?? row.liquidity);
  const volumeToLiquidityRatio =
    volume24hr != null && liquidity != null && liquidity > 0 ? pmRound(volume24hr / liquidity, 4) : null;

  const endRaw = row.endDate ?? row.end_date_iso ?? row.endDateIso ?? null;
  const endMs = typeof endRaw === 'number' ? endRaw : endRaw ? Date.parse(endRaw) : NaN;
  const daysToEnd = Number.isFinite(endMs) ? pmRound((endMs - now) / 86400000, 2) : null;

  const opportunityFlags = [];
  if (spreadBps != null && spreadBps >= PM_WIDE_SPREAD_BPS) opportunityFlags.push('WIDE_SPREAD_MM');
  if (volumeToLiquidityRatio != null && volumeToLiquidityRatio >= PM_HIGH_TURNOVER) opportunityFlags.push('HIGH_TURNOVER');
  if (daysToEnd != null && daysToEnd >= 0 && daysToEnd <= PM_NEAR_RESOLUTION_DAYS) opportunityFlags.push('NEAR_RESOLUTION');
  if (overroundBps != null && Math.abs(overroundBps) >= PM_MISPRICED_OVERROUND_BPS) {
    opportunityFlags.push('MISPRICED_OVERROUND');
  }
  if (impliedYes != null && (impliedYes <= 0.05 || impliedYes >= 0.95)) opportunityFlags.push('TAIL_PRICING');
  if (outcomes.length > 2) opportunityFlags.push('MULTI_OUTCOME_MARKET');

  return {
    outcomes,
    binary,
    impliedYes,
    impliedNo,
    overroundBps,
    bestBid,
    bestAsk,
    spread,
    spreadBps,
    spreadSource,
    volume24hr,
    liquidity,
    volumeToLiquidityRatio,
    daysToEnd,
    opportunityFlags
  };
}

function pmMarketView(row, signals) {
  const slug = row.slug || row.market_slug || null;
  return {
    id: row.id ?? row.conditionId ?? null,
    question: row.question || row.title || null,
    slug,
    url: slug ? `https://polymarket.com/event/${slug}` : null,
    outcomes: signals.outcomes,
    outcomeLabels: signals.outcomes,
    binary: signals.binary,
    impliedYes: signals.impliedYes,
    impliedNo: signals.impliedNo,
    overroundBps: signals.overroundBps,
    spreadBps: signals.spreadBps,
    spreadSource: signals.spreadSource,
    bestBid: signals.bestBid,
    bestAsk: signals.bestAsk,
    volume24hr: signals.volume24hr,
    liquidity: signals.liquidity,
    volumeToLiquidityRatio: signals.volumeToLiquidityRatio,
    daysToEnd: signals.daysToEnd,
    endDate: row.endDate ?? row.end_date_iso ?? null,
    opportunityFlags: signals.opportunityFlags,
    active: row.active ?? null,
    closed: row.closed ?? null
  };
}

function pmLiquidity(row) {
  return pmNum(row?.liquidityNum ?? row?.liquidity);
}

function pmVolume(row) {
  return pmNum(row?.volume24hr ?? row?.volume24Hr, 0);
}

async function pmClobSpread(fetchImpl, row) {
  const tokenIds = pmParseJsonArray(row.clobTokenIds);
  const tokenId = tokenIds[0];
  if (!tokenId) return { status: 'missing-token-id' };
  const url = `${CONFIG.polymarketClob}/spread?token_id=${encodeURIComponent(String(tokenId))}`;
  try {
    const res = await fetchJson(
      fetchImpl,
      url,
      { headers: { Accept: 'application/json', 'User-Agent': `solquant-402/${CONFIG.version}` } },
      3000
    );
    if (res.ok && res.json) {
      const spread = pmNum(res.json.spread ?? res.json.data?.spread);
      if (spread != null && spread >= 0) return { status: 'live', spread, url };
    }
    return { status: 'unavailable', url };
  } catch {
    return { status: 'unavailable', url };
  }
}

const PM_PREVIEW_MARKETS = Object.freeze([
  {
    id: 'preview-1',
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
    endDate: '2026-12-16T00:00:00.000Z',
    opportunityFlags: ['HIGH_TURNOVER', 'NEAR_RESOLUTION'],
    active: true,
    closed: false
  },
  {
    id: 'preview-2',
    question: 'Will SOL trade above $100 before 2027?',
    slug: 'sol-above-100-2027',
    url: 'https://polymarket.com/event/sol-above-100-2027',
    outcomes: ['Yes', 'No'],
    impliedYes: 0.12,
    impliedNo: 0.91,
    overroundBps: 300,
    spreadBps: 700,
    spreadSource: 'clob-spread',
    bestBid: 0.1,
    bestAsk: 0.14,
    volume24hr: 120000,
    liquidity: 80000,
    volumeToLiquidityRatio: 1.5,
    daysToEnd: 380,
    endDate: '2027-01-01T00:00:00.000Z',
    opportunityFlags: ['WIDE_SPREAD_MM', 'HIGH_TURNOVER', 'MISPRICED_OVERROUND'],
    active: true,
    closed: false
  }
]);

export function polymarketPreview(params = {}) {
  return {
    query: params.query ?? null,
    limit: Math.min(Math.max(pmNum(params.limit, PM_DEFAULT_LIMIT), 1), PM_MAX_LIMIT),
    minLiquidity: pmNum(params.minLiquidity, PM_DEFAULT_MIN_LIQUIDITY),
    count: PM_PREVIEW_MARKETS.length,
    markets: PM_PREVIEW_MARKETS,
    provenance: {
      source: 'deterministic-preview',
      fetched_at: '2026-12-13T00:00:00.000Z',
      sources: [{ source: 'preview-fixture', status: 'sample' }]
    },
    warnings: [],
    preview: true
  };
}

/**
 * Paid handler for /x402/polymarket-intel. Upstream failures degrade to an
 * empty market list with explicit provenance and warnings (never invented
 * prices), so a temporary Gamma/CLOB outage does not produce a fake signal.
 */
export async function computePolymarketIntel(params, ctx = {}) {
  if (ctx.preview) return polymarketPreview(params);
  const fetchImpl = makeFetch(ctx.fetchImpl);
  const warnings = [];
  const sources = [];
  const now = Date.now();
  const limit = Math.min(Math.max(pmNum(params.limit, PM_DEFAULT_LIMIT), 1), PM_MAX_LIMIT);
  const minLiquidity = pmNum(params.minLiquidity, PM_DEFAULT_MIN_LIQUIDITY);
  const gammaUrl =
    `${CONFIG.polymarketGamma}/markets?active=true&closed=false&limit=${PM_GAMMA_LIMIT}` +
    '&order=volume24hr&ascending=false';

  let rows = [];
  let gammaStatus = 'unavailable';
  let gammaHttpStatus = null;
  try {
    const res = await fetchJson(
      fetchImpl,
      gammaUrl,
      { headers: { Accept: 'application/json', 'User-Agent': `solquant-402/${CONFIG.version}` } },
      8000
    );
    gammaHttpStatus = res.status;
    const payload = res.json;
    if (res.ok && Array.isArray(payload)) {
      rows = payload;
      gammaStatus = 'live';
    } else if (res.ok && Array.isArray(payload?.data)) {
      rows = payload.data;
      gammaStatus = 'live';
    } else {
      warnings.push(`POLYMARKET_UNAVAILABLE: HTTP ${res.status}`);
    }
  } catch (error) {
    warnings.push(`POLYMARKET_UNAVAILABLE: ${error?.message || String(error)}`);
  }
  sources.push({
    source: 'polymarket-gamma',
    url: gammaUrl,
    status: gammaStatus,
    httpStatus: gammaHttpStatus
  });

  const query = params.query ? String(params.query).trim().toLowerCase() : null;
  let missingLiquidity = 0;
  const candidates = rows.filter((row) => {
    const liquidity = pmLiquidity(row);
    if (liquidity == null) {
      missingLiquidity += 1;
      return false;
    }
    if (liquidity < minLiquidity) return false;
    if (query) {
      const haystack = `${row.question || ''} ${row.slug || ''} ${row.description || ''}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
  if (missingLiquidity > 0) warnings.push(`MISSING_LIQUIDITY_FILTERED: ${missingLiquidity}`);

  candidates.sort((a, b) => {
    const volumeDelta = pmVolume(b) - pmVolume(a);
    if (volumeDelta !== 0) return volumeDelta;
    return (pmLiquidity(b) ?? 0) - (pmLiquidity(a) ?? 0);
  });
  const selected = candidates.slice(0, limit);

  const clobTargets = [];
  selected.forEach((row, index) => {
    const hasBestBidAsk = pmNum(row.bestBid) != null && pmNum(row.bestAsk) != null;
    const hasGammaSpread = pmNum(row.spread) != null;
    if (!hasBestBidAsk && !hasGammaSpread) clobTargets.push({ row, index });
  });
  const clob = await Promise.all(
    clobTargets.slice(0, PM_CLOB_TOP_N).map(async (target) => ({
      index: target.index,
      ...(await pmClobSpread(fetchImpl, target.row))
    }))
  );
  const clobByIndex = new Map(clob.map((entry) => [entry.index, entry]));
  const clobLive = clob.filter((entry) => entry.status === 'live').length;
  const clobMissing = clob.filter((entry) => entry.status === 'missing-token-id').length;
  const clobFailed = clob.filter((entry) => entry.status === 'unavailable').length;
  sources.push({
    source: 'polymarket-clob',
    status: clobLive > 0 ? 'live' : clob.length ? 'unavailable' : 'not-requested',
    queried: clob.length,
    live: clobLive
  });
  if (clobFailed > 0) warnings.push(`CLOB_SPREAD_UNAVAILABLE: ${clobFailed} of ${clob.length} markets`);
  if (clobMissing > 0) warnings.push(`CLOB_TOKEN_IDS_MISSING: ${clobMissing}`);

  const markets = selected.map((row, index) => {
    const clobEntry = clobByIndex.get(index);
    const overrides = clobEntry?.status === 'live' ? { spread: clobEntry.spread } : {};
    return pmMarketView(row, computeMarketSignals(row, now, overrides));
  });
  const partialOutcomePrices = markets.filter((market) => market.impliedYes == null || market.impliedNo == null).length;
  if (partialOutcomePrices > 0) warnings.push(`OUTCOME_PRICES_PARTIAL: ${partialOutcomePrices}`);

  if (gammaStatus === 'live' && markets.length === 0) {
    warnings.push(query ? 'NO_MARKETS_MATCHED_QUERY' : 'NO_MARKETS_ABOVE_MIN_LIQUIDITY');
  }

  return {
    query: params.query ?? null,
    limit,
    minLiquidity,
    count: markets.length,
    markets,
    provenance: {
      fetched_at: new Date().toISOString(),
      sources
    },
    warnings
  };
}
