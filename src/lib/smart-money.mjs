/**
 * /x402/smart-money — orderflow momentum and whale pressure.
 *
 * Token mode: DexScreener pairs for one token -> per-window buy/sell imbalance,
 * volume acceleration, liquidity turnover; on Solana also getTokenLargestAccounts
 * whale concentration and Jupiter $1k vs $10k depth-impact spread.
 *
 * Radar mode: DexScreener top boosted tokens -> pair lookup -> deterministic
 * flow-adjusted momentum ranking with a < $25k liquidity rug filter.
 *
 * Nothing is invented: a failed upstream yields null metrics plus warnings[].
 */

import { CONFIG } from './x402.mjs';
import {
  cdDexBatch,
  cdDexBoosts,
  cdDexPairs,
  cdIsEvmAddress,
  cdJupiterQuote,
  cdQuoteImpactBps,
  cdResolveSymbol,
  cdRound,
  cdSolanaRpc,
  cdSymbolList,
  cdTopPair
} from './chain-data.mjs';

export const SMART_MONEY_PRICE_ATOMIC = 10000;
export const RADAR_MIN_LIQUIDITY_USD = 25_000;
export const MAX_RADAR_LIMIT = 10;

const DEPTH_SMALL_ATOMIC = 1_000 * 1_000_000;
const DEPTH_LARGE_ATOMIC = 10_000 * 1_000_000;

function smNum(value, fallback = null) {
  // `Number(null)` and `Number('')` are both 0. Treating an absent upstream
  // field as zero would silently invent a value (e.g. "volume acceleration 0"
  // for a window that was never reported), so missing input keeps the fallback.
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** (buys - sells) / (buys + sells), in [-1, 1]. Null when there is no flow. */
export function flowImbalance(window) {
  const buys = smNum(window?.buys, 0) || 0;
  const sells = smNum(window?.sells, 0) || 0;
  const total = buys + sells;
  if (!total) return null;
  return Number(((buys - sells) / total).toFixed(4));
}

export function volumeAcceleration(volume) {
  const h1 = smNum(volume?.h1, null);
  const h24 = smNum(volume?.h24, null);
  if (h1 === null || h24 === null) return null;
  return Number(((h1 * 24) / Math.max(h24, 1)).toFixed(4));
}

export function liquidityTurnover(volume, liquidityUsd) {
  const h24 = smNum(volume?.h24, null);
  if (h24 === null) return null;
  return Number((h24 / Math.max(smNum(liquidityUsd, 0) || 0, 1)).toFixed(4));
}

export function whalePressure(whale) {
  // whale = { top10Pct, imbalance24h, buySellRatio24h }
  const top10 = smNum(whale?.top10Pct, null);
  const imbalance = smNum(whale?.imbalance24h, null);
  const ratio = smNum(whale?.buySellRatio24h, null);
  if (top10 !== null && top10 >= 90) return 'THIN_BOOK';
  if (imbalance !== null && imbalance >= 0.15) return 'ACCUMULATION';
  if (imbalance !== null && imbalance <= -0.15) return 'DISTRIBUTION';
  if (imbalance === null && ratio !== null) {
    if (ratio >= 1.25) return 'ACCUMULATION';
    if (ratio <= 0.8) return 'DISTRIBUTION';
  }
  return 'NEUTRAL';
}

/**
 * Deterministic momentum score 0..100 from flow and market structure.
 * Starts at 50 and applies symmetric, bounded adjustments.
 */
export function scoreMomentum(input) {
  const { pair, imbalance1h, imbalance24h, accel1h, turnover, depthSpreadBps, whaleTop10Pct } = input;
  let score = 50;

  if (imbalance1h !== null) score += imbalance1h * 28;
  if (imbalance24h !== null) score += imbalance24h * 12;

  const change1h = smNum(pair?.priceChangePct?.h1, null);
  if (change1h !== null) score += Math.max(-8, Math.min(8, change1h));

  if (accel1h !== null) {
    if (accel1h >= 2) score += 10;
    else if (accel1h >= 1.2) score += 5;
    else if (accel1h < 0.5) score -= 5;
  }
  if (turnover !== null) {
    if (turnover >= 2) score += 6;
    else if (turnover >= 0.5) score += 3;
    else if (turnover < 0.05) score -= 6;
  }
  const liquidity = smNum(pair?.liquidityUsd, null);
  if (liquidity !== null) {
    if (liquidity < RADAR_MIN_LIQUIDITY_USD) score -= 12;
    else if (liquidity < 100_000) score -= 4;
  }
  if (depthSpreadBps !== null) {
    if (depthSpreadBps > 400) score -= 10;
    else if (depthSpreadBps > 150) score -= 5;
    else if (depthSpreadBps <= 40) score += 4;
  }
  if (whaleTop10Pct !== null && whaleTop10Pct >= 90) score -= 8;

  return Math.max(0, Math.min(100, Math.round(score)));
}

function windowSummary(pair, key) {
  const buys = smNum(pair?.txns?.[key]?.buys, 0) || 0;
  const sells = smNum(pair?.txns?.[key]?.sells, 0) || 0;
  return {
    buys,
    sells,
    total: buys + sells,
    imbalance: flowImbalance({ buys, sells }),
    buy_sell_ratio: sells > 0 ? Number((buys / sells).toFixed(4)) : null
  };
}

async function solanaWhale(fetchImpl, mint, warnings, provenance) {
  const largest = await cdSolanaRpc(fetchImpl, 'getTokenLargestAccounts', [mint, { commitment: 'confirmed' }]).catch(() => null);
  if (!largest) {
    warnings.push('WHALE_CONCENTRATION_UNAVAILABLE: getTokenLargestAccounts did not answer');
    provenance.push({ source: 'solana-rpc:getTokenLargestAccounts', status: 'unavailable' });
    return { top10Pct: null, accounts: 0 };
  }
  provenance.push({ source: 'solana-rpc:getTokenLargestAccounts', status: 'live', endpoint: largest.rpcUrl });
  const rows = Array.isArray(largest.result?.value) ? largest.result.value : [];
  const amounts = rows.map((row) => smNum(row?.uiAmount, 0) || 0).filter((v) => v > 0);
  const total = amounts.reduce((a, b) => a + b, 0);
  if (!total) return { top10Pct: null, accounts: amounts.length };
  const top10 = [...amounts].sort((a, b) => b - a).slice(0, 10).reduce((a, b) => a + b, 0);
  return { top10Pct: cdRound((top10 / total) * 100, 2), accounts: amounts.length };
}

async function solanaDepth(fetchImpl, mint, warnings, provenance) {
  const [small, large] = await Promise.all([
    cdJupiterQuote(fetchImpl, CONFIG.asset, mint, DEPTH_SMALL_ATOMIC),
    cdJupiterQuote(fetchImpl, CONFIG.asset, mint, DEPTH_LARGE_ATOMIC)
  ]);
  if (!small || !large) {
    warnings.push('DEPTH_QUOTE_UNAVAILABLE: Jupiter could not quote $1k and $10k legs');
    provenance.push({ source: 'jupiter:depth', status: 'unavailable' });
    return { smallImpactBps: null, largeImpactBps: null, spreadBps: null, depthRatio: null };
  }
  const smallImpactBps = cdQuoteImpactBps(small);
  const largeImpactBps = cdQuoteImpactBps(large);
  const spreadBps = smallImpactBps === null || largeImpactBps === null ? null : cdRound(largeImpactBps - smallImpactBps, 2);
  const smallOut = smNum(small.outAmount, null);
  const largeOut = smNum(large.outAmount, null);
  const depthRatio = smallOut && largeOut ? cdRound(largeOut / smallOut, 4) : null;
  provenance.push({ source: 'jupiter:depth', status: 'live' });
  return { smallImpactBps, largeImpactBps, spreadBps, depthRatio };
}

async function tokenMode(fetchImpl, params, warnings, provenance) {
  const { chain, address, symbol } = params;
  const dex = await cdDexPairs(fetchImpl, address);
  const pairs = chain === 'base'
    ? dex.pairs.filter((pair) => String(pair.chainId || '').toLowerCase() === 'base')
    : dex.pairs.filter((pair) => String(pair.chainId || '').toLowerCase() === 'solana');

  if (dex.status !== 'live') {
    warnings.push(
      dex.status === 'no-pair'
        ? 'DEXSCREENER_NO_PAIR: no pair indexed for this token'
        : 'DEXSCREENER_UNAVAILABLE: pair telemetry could not be fetched'
    );
    provenance.push({ source: 'dexscreener', status: dex.status });
  } else {
    provenance.push({ source: 'dexscreener', status: 'live' });
    if (!pairs.length) warnings.push(`NO_${chain.toUpperCase()}_PAIR: pairs exist on other chains only`);
  }

  const top = cdTopPair(pairs);
  const windows = top
    ? {
        m5: windowSummary(top, 'm5'),
        h1: windowSummary(top, 'h1'),
        h6: windowSummary(top, 'h6'),
        h24: windowSummary(top, 'h24')
      }
    : null;

  let whale = { top10Pct: null, accounts: 0 };
  let depth = { smallImpactBps: null, largeImpactBps: null, spreadBps: null, depthRatio: null };
  if (chain === 'solana') {
    [whale, depth] = await Promise.all([
      solanaWhale(fetchImpl, address, warnings, provenance),
      solanaDepth(fetchImpl, address, warnings, provenance)
    ]);
  }

  const accel1h = top ? volumeAcceleration(top.volumeUsd) : null;
  const turnover = top ? liquidityTurnover(top.volumeUsd, top.liquidityUsd) : null;
  const imbalance1h = windows?.h1?.imbalance ?? null;
  const imbalance24h = windows?.h24?.imbalance ?? null;

  const momentumScore = top
    ? scoreMomentum({
        pair: top,
        imbalance1h,
        imbalance24h,
        accel1h,
        turnover,
        depthSpreadBps: depth.spreadBps,
        whaleTop10Pct: whale.top10Pct
      })
    : 0;

  const pressure = whalePressure({
    top10Pct: whale.top10Pct,
    imbalance24h,
    buySellRatio24h: top?.buySellRatio24h ?? null
  });

  const signals = [];
  if (imbalance1h !== null) {
    if (imbalance1h >= 0.15) signals.push('BUY_PRESSURE_1H');
    else if (imbalance1h <= -0.15) signals.push('SELL_PRESSURE_1H');
  }
  if (accel1h !== null && accel1h >= 1.5) signals.push('VOLUME_ACCELERATION');
  if (accel1h !== null && accel1h < 0.5) signals.push('VOLUME_DECAY');
  if (turnover !== null && turnover >= 1) signals.push('HIGH_TURNOVER');
  if (depth.spreadBps !== null && depth.spreadBps > 200) signals.push('FRAGILE_DEPTH');
  if (whale.top10Pct !== null && whale.top10Pct >= 90) signals.push('WHALE_DOMINATED_SUPPLY');
  if (top && (smNum(top.liquidityUsd, 0) || 0) < RADAR_MIN_LIQUIDITY_USD) signals.push('THIN_LIQUIDITY');

  const rankedPairs = [...pairs]
    .sort((a, b) => (smNum(b.liquidityUsd, 0) || 0) - (smNum(a.liquidityUsd, 0) || 0))
    .slice(0, 5)
    .map((pair) => ({
      dex: pair.dexId,
      pair: pair.pairAddress,
      quote_symbol: pair.quoteToken.symbol,
      liquidity_usd: pair.liquidityUsd,
      volume_24h_usd: pair.volumeUsd.h24,
      price_change_pct: pair.priceChangePct,
      buy_sell_ratio_1h: windowSummary(pair, 'h1').buy_sell_ratio,
      buy_sell_ratio_24h: pair.buySellRatio24h
    }));

  return {
    mode: 'token',
    chain,
    address,
    symbol: symbol || top?.baseToken?.symbol || null,
    momentum_score: momentumScore,
    whale_pressure: pressure,
    flow_signals: signals,
    metrics: {
      imbalance_5m: windows?.m5?.imbalance ?? null,
      imbalance_1h: windows?.h1?.imbalance ?? null,
      imbalance_6h: windows?.h6?.imbalance ?? null,
      imbalance_24h: windows?.h24?.imbalance ?? null,
      buy_sell_ratio_1h: windows?.h1?.buy_sell_ratio ?? null,
      volume_accel_1h: accel1h,
      liquidity_turnover: turnover,
      liquidity_usd: top ? top.liquidityUsd : null,
      volume_24h_usd: top ? top.volumeUsd.h24 : null,
      price_change_1h_pct: top?.priceChangePct?.h1 ?? null,
      top10_holder_pct: whale.top10Pct,
      depth_small_usd: 1000,
      depth_large_usd: 10000,
      depth_small_impact_bps: depth.smallImpactBps,
      depth_large_impact_bps: depth.largeImpactBps,
      depth_impact_spread_bps: depth.spreadBps,
      depth_out_ratio: depth.depthRatio
    },
    windows,
    top_pairs: rankedPairs
  };
}

async function radarMode(fetchImpl, params, warnings, provenance) {
  const { chain, limit } = params;
  const boosts = await cdDexBoosts(fetchImpl);
  if (boosts.status !== 'live') {
    warnings.push(
      boosts.status === 'no-pair'
        ? 'BOOSTS_EMPTY: DexScreener returned no boosted tokens'
        : 'BOOSTS_UNAVAILABLE: token-boosts leaderboard could not be fetched'
    );
    provenance.push({ source: 'dexscreener:token-boosts', status: boosts.status });
    return { mode: 'radar', chain, limit, radar: [] };
  }
  provenance.push({ source: 'dexscreener:token-boosts', status: 'live' });

  const wantedChain = chain === 'base' ? 'base' : 'solana';
  const candidates = boosts.boosts
    .filter((row) => String(row?.chainId || '').toLowerCase() === wantedChain)
    .slice(0, Math.max(limit * 3, limit));
  if (!candidates.length) {
    warnings.push(`NO_BOOSTED_${wantedChain.toUpperCase()}_TOKENS: leaderboard has no ${wantedChain} entries`);
    return { mode: 'radar', chain: wantedChain, limit, radar: [] };
  }

  const batch = await cdDexBatch(fetchImpl, candidates.map((row) => row.tokenAddress).filter(Boolean));
  provenance.push({ source: 'dexscreener:batch', status: batch.status });
  if (batch.status !== 'live') warnings.push('PAIR_LOOKUP_UNAVAILABLE: boosted tokens could not be priced');

  const rows = [];
  for (const boost of candidates) {
    const key = String(boost.tokenAddress || '').toLowerCase();
    const pairs = (batch.pairsByAddress[key] || []).filter(
      (pair) => String(pair.chainId || '').toLowerCase() === wantedChain
    );
    if (!pairs.length) continue;
    const top = cdTopPair(pairs);
    const liquidity = smNum(top.liquidityUsd, null);
    if (liquidity !== null && liquidity < RADAR_MIN_LIQUIDITY_USD) continue;
    const imbalance1h = windowSummary(top, 'h1').imbalance;
    const imbalance24h = windowSummary(top, 'h24').imbalance;
    const accel1h = volumeAcceleration(top.volumeUsd);
    const turnover = liquidityTurnover(top.volumeUsd, liquidity);
    const score = scoreMomentum({
      pair: top,
      imbalance1h,
      imbalance24h,
      accel1h,
      turnover,
      depthSpreadBps: null,
      whaleTop10Pct: null
    });
    rows.push({
      rank: 0,
      symbol: top.baseToken.symbol,
      address: top.baseToken.address,
      pair: top.pairAddress,
      dex: top.dexId,
      momentum_score: score,
      whale_pressure: whalePressure({ top10Pct: null, imbalance24h, buySellRatio24h: top.buySellRatio24h }),
      buy_sell_ratio_1h: windowSummary(top, 'h1').buy_sell_ratio,
      volume_accel_1h: accel1h,
      liquidity_usd: liquidity,
      volume_24h_usd: top.volumeUsd.h24,
      price_change_1h_pct: top.priceChangePct.h1,
      boost_total: smNum(boost.totalAmount, null)
    });
  }

  const ranked = rows
    .sort((a, b) => b.momentum_score - a.momentum_score || (b.volume_24h_usd || 0) - (a.volume_24h_usd || 0))
    .slice(0, limit)
    .map((row, index) => ({ ...row, rank: index + 1 }));

  if (!ranked.length) warnings.push('NO_RADAR_CANDIDATES: every boosted token was filtered out (< $25k liquidity)');

  return {
    mode: 'radar',
    chain: wantedChain,
    limit,
    radar: ranked,
    filter: { min_liquidity_usd: RADAR_MIN_LIQUIDITY_USD, ranked_by: 'momentum_score' }
  };
}

export async function computeSmartMoney(params, ctx = {}) {
  const started = performance.now();
  const fetchImpl = ctx.fetchImpl;
  const warnings = [];
  const provenance = [];
  const fetchedAt = new Date().toISOString();

  const body = params.address
    ? await tokenMode(fetchImpl, params, warnings, provenance)
    : await radarMode(fetchImpl, params, warnings, provenance);

  return {
    ...body,
    provenance: {
      sources: provenance,
      fetched_at: fetchedAt,
      upstreams: ['dexscreener', 'solana-rpc', 'jupiter']
    },
    warnings,
    methodology:
      'Momentum 0..100 starts at 50: 1h/24h orderflow imbalance, 1h price change, volume acceleration (vol_h1*24/vol_h24), liquidity turnover, depth-impact spread ($1k vs $10k Jupiter quotes) and whale concentration each apply bounded adjustments. Radar filters pairs under $25k liquidity.',
    compute_ms: Number((performance.now() - started).toFixed(2))
  };
}

/** Resolve + validate smart-money query into token or radar mode. */
export function resolveSmartMoneyTarget({ address, mint, symbol, chain, limit }) {
  const wantedChain = chain || 'solana';
  const raw = String(address || mint || '').trim();
  if (!raw) {
    // No address/mint: a ticker still selects token mode, otherwise radar.
    const ticker = String(symbol || '').trim();
    if (!ticker) return { mode: 'radar', chain: wantedChain, limit };
    const resolved = cdResolveSymbol(ticker, chain || null);
    if (!resolved) {
      return { error: `Unknown symbol ${ticker.toUpperCase()}. Supported: ${cdSymbolList(chain || null)}`, field: 'symbol' };
    }
    return { mode: 'token', ...resolved, limit };
  }
  if (cdIsEvmAddress(raw)) {
    if (chain && chain !== 'base') return { error: '?chain=solana does not match a 0x EVM address', field: 'chain' };
    return { mode: 'token', chain: 'base', address: raw, symbol: symbol ? String(symbol).toUpperCase() : null, limit };
  }
  if (/^0x/i.test(raw)) {
    return { error: '?address must be a 40-hex-digit 0x EVM address', field: 'address' };
  }
  const resolvedTicker = raw.length <= 10 ? cdResolveSymbol(raw, chain || null) : null;
  if (resolvedTicker) {
    return { mode: 'token', ...resolvedTicker, limit };
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
    return { error: '?address must be a base58 Solana mint or 0x EVM token address', field: 'address' };
  }
  if (chain && chain !== 'solana') {
    return { error: '?chain=base does not match a base58 Solana address', field: 'chain' };
  }
  return { mode: 'token', chain: 'solana', address: raw, symbol: symbol ? String(symbol).toUpperCase() : null, limit };
}
