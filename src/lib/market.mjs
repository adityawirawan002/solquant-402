/**
 * Live market intelligence: Jupiter Perps + Polymarket catalysts + Jupiter
 * Lite Swap routing. Zero API keys. Outbound calls stay in waves <= 5.
 */

import { CONFIG, fetchJson, runWaveSafe } from './http.mjs';

export const ASSETS = Object.freeze({
  USDC: {
    symbol: 'USDC',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    decimals: 6
  },
  SOL: {
    symbol: 'SOL',
    mint: 'So11111111111111111111111111111111111111112',
    decimals: 9,
    jupPerpsMint: 'So11111111111111111111111111111111111111112'
  },
  BTC: {
    symbol: 'BTC',
    mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh',
    decimals: 8,
    jupPerpsMint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh'
  },
  ETH: {
    symbol: 'ETH',
    mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
    decimals: 8,
    jupPerpsMint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs'
  }
});

const JUP_PRICE_FALLBACKS = Object.freeze({ SOL: 59.55, BTC: 47150, ETH: 1440 });

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function perpsMarket(fetchImpl, symbol) {
  const mint = ASSETS[symbol].jupPerpsMint;
  const [stats, pool] = await runWaveSafe([
    () => fetchJson(fetchImpl, `${CONFIG.jupiterPerps}/market-stats?mint=${mint}`, { headers: { Accept: 'application/json' } }, 7000),
    () => fetchJson(fetchImpl, `${CONFIG.jupiterPerps}/pool-info?mint=${mint}`, { headers: { Accept: 'application/json' } }, 7000)
  ]);
  const s = stats?.json || null;
  const p = pool?.json || null;
  return {
    symbol,
    mint,
    price: num(s?.price, JUP_PRICE_FALLBACKS[symbol]),
    priceChange24H: num(s?.priceChange24H),
    priceHigh24H: num(s?.priceHigh24H),
    priceLow24H: num(s?.priceLow24H),
    volume24H: num(s?.volume),
    live: Boolean(s?.price),
    pool: p
      ? {
          longAvailableLiquidity: num(p.longAvailableLiquidity),
          shortAvailableLiquidity: num(p.shortAvailableLiquidity),
          longBorrowRatePercent: num(p.longBorrowRatePercent),
          shortBorrowRatePercent: num(p.shortBorrowRatePercent),
          longUtilizationPercent: num(p.longUtilizationPercent),
          shortUtilizationPercent: num(p.shortUtilizationPercent),
          openFeePercent: num(p.openFeePercent),
          maxPriceImpactFeePercent: num(p.maxPriceImpactFeePercent),
          maxRequestExecutionSec: num(p.maxRequestExecutionSec)
        }
      : null
  };
}

function classifyCatalyst(question) {
  const q = String(question || '').toLowerCase();
  if (/(fed|rate|inflation|cpi|gdp|recession|treasury|yield|dollar|tariff)/.test(q)) return 'macro';
  if (/(bitcoin|btc|ethereum|eth|solana|sol|crypto|token|etf|stablecoin)/.test(q)) return 'crypto';
  return 'geopolitical';
}

function parsePrices(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((v) => num(v)) : [];
  } catch {
    return [];
  }
}

/**
 * Active, high-liquidity Polymarket catalysts. We keep only binary markets
 * with a YES price inside the actionable 5c-80c band, ranked by 24h volume.
 */
export async function fetchCatalysts(fetchImpl, limit = 40) {
  const url = `${CONFIG.polymarketGamma}/markets?active=true&closed=false&limit=${limit}&order=volume24hr&ascending=false`;
  const res = await fetchJson(fetchImpl, url, { headers: { Accept: 'application/json' } }, 7000);
  const rows = Array.isArray(res?.json) ? res.json : [];
  const catalysts = [];
  for (const row of rows) {
    if (row?.closed || row?.archived) continue;
    const outcomes = (() => {
      try {
        return JSON.parse(row.outcomes || '[]');
      } catch {
        return [];
      }
    })();
    if (!Array.isArray(outcomes) || outcomes.length !== 2) continue;
    const prices = parsePrices(row.outcomePrices);
    if (prices.length !== 2) continue;
    const yesPrice = prices[0];
    const actionable = yesPrice >= 0.05 && yesPrice <= 0.8;
    catalysts.push({
      id: String(row.id || ''),
      slug: row.slug || '',
      question: row.question || '',
      category: classifyCatalyst(row.question),
      yesPrice,
      noPrice: prices[1],
      actionable,
      liquidityUsd: num(row.liquidityNum ?? row.liquidity),
      volume24hUsd: num(row.volume24hr ?? row.volume),
      endDate: row.endDate || row.endDateIso || null,
      url: row.slug ? `https://polymarket.com/event/${row.slug}` : 'https://polymarket.com'
    });
  }
  const ranked = catalysts
    .filter((c) => c.actionable)
    .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
    .slice(0, 5);
  return {
    live: rows.length > 0,
    scanned: catalysts.length,
    actionableBand: '5c-80c',
    actionableCount: catalysts.filter((c) => c.actionable).length,
    ranked
  };
}

const LIQUIDATION_MAINTENANCE_RATE = 0.01;

export async function computePerpsHedge(params, ctx) {
  const fetchImpl = ctx.fetchImpl;
  const [market, catalysts] = await runWaveSafe([
    () => perpsMarket(fetchImpl, params.asset),
    () => fetchCatalysts(fetchImpl)
  ]);

  const price = market.price;
  const collateral = params.collateral;
  const leverage = params.leverage;
  const holdDays = params.holdDays;
  const hedgePct = params.hedgePct;
  const notional = collateral * leverage;
  const sizeAsset = price > 0 ? notional / price : 0;
  const liquidationPrice =
    params.side === 'long'
      ? price * (1 - 1 / leverage + LIQUIDATION_MAINTENANCE_RATE)
      : price * (1 + 1 / leverage - LIQUIDATION_MAINTENANCE_RATE);
  const liquidationDistancePct = Math.abs((liquidationPrice - price) / price) * 100;

  const borrowRatePct = params.side === 'long'
    ? market.pool?.longBorrowRatePercent ?? 0.0014
    : market.pool?.shortBorrowRatePercent ?? 0.0005;
  const openFeePct = market.pool?.openFeePercent ?? 0.06;
  const openFeeUsd = (notional * openFeePct) / 100;
  const borrowCarryUsd = notional * (borrowRatePct / 100) * holdDays;
  const jlpCarryUsd = openFeeUsd + borrowCarryUsd;

  // hedgePct is the share of posted collateral spent on the binary hedge.
  const hedgeBudget = (collateral * hedgePct) / 100;
  const top = catalysts.ranked[0] || null;
  const hedgeYesPrice = top ? Math.min(0.8, Math.max(0.05, top.yesPrice)) : 0.35;
  const hedgeShares = hedgeYesPrice > 0 ? hedgeBudget / hedgeYesPrice : 0;
  const payoutIfYes = hedgeShares; // $1 per winning share
  const payoutMultiple = hedgeBudget > 0 ? payoutIfYes / hedgeBudget : 0;
  const hedgeProfitIfYes = payoutIfYes - hedgeBudget;
  const maxLossWithoutHedge = collateral;
  // Conditional on the catalyst resolving YES: the hedge payout offsets part of
  // the perp loss. If it resolves NO the premium is simply lost.
  const maxLossWithHedgeIfYes = Math.max(0, collateral - hedgeProfitIfYes);
  const drawdownReductionIfYesPct = maxLossWithoutHedge > 0
    ? Math.max(0, Math.min(100, (hedgeProfitIfYes / maxLossWithoutHedge) * 100))
    : 0;
  const breakEvenYesProbability = payoutMultiple > 0 ? 1 / payoutMultiple : null;

  return {
    preview: Boolean(params.preview),
    asset: params.asset,
    side: params.side,
    market: {
      markPrice: Number(price.toFixed(6)),
      change24H: market.priceChange24H,
      high24H: market.priceHigh24H,
      low24H: market.priceLow24H,
      volume24H: market.volume24H,
      live: market.live,
      source: 'Jupiter Perps market-stats'
    },
    position: {
      collateralUsd: collateral,
      leverage,
      notionalUsd: Number(notional.toFixed(2)),
      sizeAsset: Number(sizeAsset.toFixed(6)),
      holdDays,
      maintenanceMarginPct: LIQUIDATION_MAINTENANCE_RATE * 100,
      liquidationPrice: Number(liquidationPrice.toFixed(6)),
      liquidationDistancePct: Number(liquidationDistancePct.toFixed(3))
    },
    carry: {
      openFeePct,
      openFeeUsd: Number(openFeeUsd.toFixed(4)),
      borrowRatePctPerDay: borrowRatePct,
      borrowCarryUsd: Number(borrowCarryUsd.toFixed(4)),
      totalJlpCarryUsd: Number(jlpCarryUsd.toFixed(4)),
      carryPctOfCollateral: Number(((jlpCarryUsd / collateral) * 100).toFixed(4)),
      longUtilizationPct: market.pool?.longUtilizationPercent ?? null,
      shortUtilizationPct: market.pool?.shortUtilizationPercent ?? null
    },
    hedge: {
      sizingBasis: 'percent of posted collateral',
      hedgePctOfCollateral: hedgePct,
      hedgeBudgetUsd: Number(hedgeBudget.toFixed(2)),
      catalyst: top,
      entryYesPrice: hedgeYesPrice,
      shares: Number(hedgeShares.toFixed(4)),
      payoutIfYesUsd: Number(payoutIfYes.toFixed(2)),
      payoutMultiple: Number(payoutMultiple.toFixed(3)),
      hedgeProfitIfYesUsd: Number(hedgeProfitIfYes.toFixed(2)),
      maxLossWithoutHedgeUsd: Number(maxLossWithoutHedge.toFixed(2)),
      maxLossWithHedgeIfCatalystYesUsd: Number(maxLossWithHedgeIfYes.toFixed(2)),
      maxLossWithHedgeIfCatalystNoUsd: Number((collateral + hedgeBudget).toFixed(2)),
      drawdownReductionIfCatalystYesPct: Number(drawdownReductionIfYesPct.toFixed(2)),
      breakEvenYesProbability: breakEvenYesProbability === null ? null : Number(breakEvenYesProbability.toFixed(4))
    },
    catalysts: catalysts.ranked,
    catalystsMeta: { scanned: catalysts.scanned, actionableCount: catalysts.actionableCount, live: catalysts.live },
    sources: ['Jupiter Perps', 'Polymarket Gamma'],
    computedAt: new Date().toISOString()
  };
}

export async function computeSwapRoute(params, ctx) {
  const fetchImpl = ctx.fetchImpl;
  const input = ASSETS.USDC;
  const output = ASSETS[params.output];
  const amountAtomic = Math.round(params.amountUsd * 10 ** 6);
  const quoteUrl =
    `${CONFIG.jupiterSwap}/quote?inputMint=${encodeURIComponent(input.mint)}` +
    `&outputMint=${encodeURIComponent(output.mint)}` +
    `&amount=${amountAtomic}` +
    `&slippageBps=${params.slippageBps}` +
    `&restrictIntermediateTokens=true`;
  const quote = await fetchJson(fetchImpl, quoteUrl, { headers: { Accept: 'application/json' } }, 9000);
  if (!quote.ok || !quote.json?.outAmount) {
    throw new Error(`Jupiter quote failed: HTTP ${quote.status} ${quote.json?.error || quote.text.slice(0, 160)}`);
  }
  const q = quote.json;
  const outAmount = Number(q.outAmount) / 10 ** output.decimals;
  const inAmount = Number(q.inAmount) / 10 ** 6;
  const hops = (q.routePlan || []).map((hop) => ({
    label: hop?.swapInfo?.label || 'unknown',
    ammKey: hop?.swapInfo?.ammKey || null,
    percent: num(hop?.percent),
    inAmount: hop?.swapInfo?.inAmount || null,
    outAmount: hop?.swapInfo?.outAmount || null
  }));
  const result = {
    preview: Boolean(params.preview),
    input: { symbol: 'USDC', mint: CONFIG.asset, decimals: 6, amountUsd: params.amountUsd, amountAtomic },
    output: {
      symbol: output.symbol,
      mint: output.mint,
      decimals: output.decimals,
      amount: Number(outAmount.toFixed(output.decimals)),
      amountAtomic: String(q.outAmount)
    },
    executionPrice: Number((inAmount / outAmount).toFixed(8)),
    priceImpactPct: num(q.priceImpactPct),
    slippageBps: params.slippageBps,
    otherAmountThreshold: q.otherAmountThreshold || null,
    routeHops: hops,
    routeCount: hops.length,
    swapTransaction: null,
    note: 'Unsigned quote only. Pass wallet=<base58> to receive an unsigned versioned transaction; SOLQUANT-402 never requests private keys.',
    contextSlot: q.contextSlot || null,
    sources: ['Jupiter Lite Swap /quote']
  };

  if (params.wallet) {
    const swap = await fetchJson(
      fetchImpl,
      `${CONFIG.jupiterSwap}/swap`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          quoteResponse: q,
          userPublicKey: params.wallet,
          wrapAndUnwrapSol: true,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: 'auto'
        })
      },
      12000
    );
    if (swap.ok && swap.json?.swapTransaction) {
      result.swapTransaction = swap.json.swapTransaction;
      result.swapTransactionEncoding = 'base64';
      result.lastValidBlockHeight = swap.json.lastValidBlockHeight || null;
      result.note = 'Unsigned versioned transaction returned for the caller to sign locally. No private keys are requested or stored.';
    } else {
      result.swapTransactionError = swap.json?.error || `HTTP ${swap.status}`;
    }
  }
  return result;
}
