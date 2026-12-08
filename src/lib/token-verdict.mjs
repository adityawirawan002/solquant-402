/**
 * /x402/token-verdict — deterministic dual-chain token verdict.
 *
 * Solana: getAccountInfo (jsonParsed mint) + getTokenLargestAccounts top-10
 * concentration + DexScreener pair telemetry + Jupiter $100 USDC round trip.
 * Base:   eth_getCode + eth_call decimals()/totalSupply()/symbol() + DexScreener
 *         pairs filtered to chainId === "base".
 *
 * Scores are structural telemetry, never price predictions. A missing upstream
 * is reported through `warnings[]` with the metric left null — no value is
 * ever invented to fill a gap.
 */

import { CONFIG } from './x402.mjs';
import { fetchMintAccount } from './token-safety.mjs';
import {
  cdBaseRpc,
  cdDecodeString,
  cdDecodeUint,
  cdDexPairs,
  cdIsEvmAddress,
  cdJupiterQuote,
  cdResolveSymbol,
  cdRound,
  cdSolanaRpc,
  cdSymbolList,
  cdTopPair
} from './chain-data.mjs';

export const TOKEN_VERDICT_PRICE_ATOMIC = 10000;
export const VERDICT_DISCLAIMER =
  'Deterministic on-chain telemetry and structural risk scoring; not investment advice.';

const TV_ROUND_TRIP_ATOMIC = 100 * 1_000_000;
const ABI_DECIMALS = '0x313ce567';
const ABI_TOTAL_SUPPLY = '0x18160ddd';
const ABI_SYMBOL = '0x95d89b41';

function tvNum(value, fallback = null) {
  // `Number(null)` and `Number('')` are both 0. Treating an absent upstream
  // field as zero would silently invent a value (e.g. "volume acceleration 0"
  // for a window that was never reported), so missing input keeps the fallback.
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function verdictFor(score) {
  if (score >= 75) return 'PASS';
  if (score >= 50) return 'CAUTION';
  if (score >= 25) return 'HIGH_RISK';
  return 'CRITICAL';
}

/**
 * Deterministic structural score. Starts at 100 safety points and subtracts
 * explicit penalties; every deduction is paired with a flag so a caller can
 * recompute the verdict from `risk_flags`.
 */
export function scoreTokenVerdict(input) {
  const { chain, mintInfo, contract, dex, dexStatus, roundTrip, top10Pct, supply } = input;
  const flags = [];
  let score = 100;

  if (chain === 'solana') {
    if (!mintInfo?.exists) {
      flags.push('MINT_NOT_FOUND');
      score -= 55;
    }
    if (mintInfo?.mintAuthority) {
      flags.push('MINT_AUTHORITY_ACTIVE');
      score -= 25;
    }
    if (mintInfo?.freezeAuthority) {
      flags.push('FREEZE_AUTHORITY_ACTIVE');
      score -= 20;
    }
    if (mintInfo?.exists && mintInfo?.isInitialized === false) {
      flags.push('MINT_NOT_INITIALIZED');
      score -= 15;
    }
    if (top10Pct !== null && top10Pct !== undefined) {
      if (top10Pct >= 60) {
        flags.push('TOP10_CONCENTRATION_EXTREME');
        score -= 25;
      } else if (top10Pct >= 40) {
        flags.push('TOP10_CONCENTRATION_HIGH');
        score -= 14;
      } else if (top10Pct >= 25) {
        score -= 6;
      }
    }
  } else {
    if (!contract?.hasCode) {
      flags.push('CONTRACT_NOT_VERIFIED');
      score -= 55;
    }
    if (contract?.symbol === null) {
      flags.push('SYMBOL_DECODE_FAILED');
      score -= 5;
    }
    if (contract?.decimals === null) {
      flags.push('DECIMALS_DECODE_FAILED');
      score -= 8;
    }
    if (supply !== null && supply !== undefined && Number(supply) === 0) {
      flags.push('ZERO_TOTAL_SUPPLY');
      score -= 15;
    }
  }

  // Hard caps encode "this cannot be a healthy token", so additive penalties
  // alone can never promote it back to PASS.
  let cap = 100;
  if (chain === 'solana' && !mintInfo?.exists) cap = Math.min(cap, 20);
  if (chain === 'base' && !contract?.hasCode) cap = Math.min(cap, 20);
  if (roundTrip && roundTrip.sellable === false) cap = Math.min(cap, 10);
  if (dexStatus === 'no-pair') cap = Math.min(cap, 45);

  const liquidity = tvNum(dex?.liquidityUsd, null);
  if (dexStatus === 'no-pair') {
    flags.push('NO_DEX_PAIR');
    score -= 25;
  } else if (liquidity === null) {
    flags.push('MARKET_DATA_UNAVAILABLE');
    score -= 10;
  } else if (liquidity < 10_000) {
    flags.push('LOW_LIQUIDITY');
    score -= 25;
  } else if (liquidity < 50_000) {
    flags.push('LOW_LIQUIDITY');
    score -= 15;
  } else if (liquidity < 250_000) {
    score -= 6;
  }

  if (dex?.ageHours !== null && dex?.ageHours !== undefined && dex.ageHours < 24) {
    flags.push('NEW_PAIR_UNDER_24H');
    score -= 10;
  }

  if (chain === 'solana') {
    if (!roundTrip || roundTrip.available === false) {
      flags.push('ROUNDTRIP_QUOTE_UNAVAILABLE');
      score -= 15;
    } else if (roundTrip.sellable === false) {
      flags.push('UNSELLABLE_HONEYPOT');
      score -= 60;
    } else {
      const loss = tvNum(roundTrip.roundtripSlippageBps, null);
      if (loss !== null) {
        if (loss > 500) {
          flags.push('HIGH_ROUNDTRIP_SLIPPAGE');
          score -= 25;
        } else if (loss > 200) {
          flags.push('HIGH_ROUNDTRIP_SLIPPAGE');
          score -= 15;
        } else if (loss > 100) {
          score -= 8;
        }
      }
    }
  }

  if (dex?.buySellRatio24h !== null && dex?.buySellRatio24h !== undefined && dex.buySellRatio24h < 0.5) {
    flags.push('SELL_PRESSURE_24H');
    score -= 5;
  }

  const verdictScore = Math.max(0, Math.min(cap, Math.round(score)));
  return { verdictScore, verdict: verdictFor(verdictScore), flags, cap };
}

async function solanaVerdict(fetchImpl, address, warnings, provenance) {
  const [accountSettled, largestSettled, dexSettled, outQuote] = await Promise.all([
    fetchMintAccount(fetchImpl, address).catch((error) => ({ error: error?.message || 'rpc failed' })),
    cdSolanaRpc(fetchImpl, 'getTokenLargestAccounts', [address, { commitment: 'confirmed' }]).catch(() => null),
    cdDexPairs(fetchImpl, address),
    cdJupiterQuote(fetchImpl, CONFIG.asset, address, TV_ROUND_TRIP_ATOMIC)
  ]);

  if (accountSettled?.error) {
    warnings.push(`SOLANA_RPC_UNAVAILABLE: ${accountSettled.error}`);
    provenance.push({ source: 'solana-rpc:getAccountInfo', status: 'unavailable' });
  } else {
    provenance.push({ source: 'solana-rpc:getAccountInfo', status: 'live', endpoint: accountSettled.rpcUrl || null });
  }

  const info = accountSettled?.info || null;
  const mintInfo = {
    exists: Boolean(accountSettled?.exists),
    owner: accountSettled?.owner || null,
    mintAuthority: info?.mintAuthority ?? null,
    freezeAuthority: info?.freezeAuthority ?? null,
    supply: info?.supply ?? null,
    decimals: tvNum(info?.decimals, null),
    isInitialized: info?.isInitialized === true
  };
  const supply = tvNum(mintInfo.supply, null);

  let top10Pct = null;
  const largest = Array.isArray(largestSettled?.result?.value) ? largestSettled.result.value : [];
  if (largestSettled) {
    provenance.push({ source: 'solana-rpc:getTokenLargestAccounts', status: 'live', endpoint: largestSettled.rpcUrl || null });
    const top10 = largest
      .slice(0, 10)
      .map((row) => tvNum(row?.uiAmount, null))
      .filter((value) => value !== null);
    if (top10.length && supply !== null && supply > 0) {
      const sum = top10.reduce((acc, value) => acc + value, 0);
      top10Pct = cdRound((sum / supply) * 100, 2);
    }
  } else {
    warnings.push('TOP_HOLDERS_UNAVAILABLE: getTokenLargestAccounts did not answer on any keyless host');
    provenance.push({ source: 'solana-rpc:getTokenLargestAccounts', status: 'unavailable' });
  }

  if (dexSettled.status !== 'live') {
    warnings.push(
      dexSettled.status === 'no-pair'
        ? 'DEXSCREENER_NO_PAIR: no Solana pair indexed for this mint'
        : 'DEXSCREENER_UNAVAILABLE: market telemetry could not be fetched'
    );
    provenance.push({ source: 'dexscreener', status: dexSettled.status });
  } else {
    provenance.push({ source: 'dexscreener', status: 'live' });
  }
  const dex = cdTopPair(dexSettled.pairs);

  let roundTrip = null;
  if (!outQuote?.outAmount) {
    warnings.push('JUPITER_BUY_QUOTE_UNAVAILABLE: could not price a $100 USDC buy');
    provenance.push({ source: 'jupiter:quote', status: 'unavailable' });
  } else {
    const backQuote = await cdJupiterQuote(fetchImpl, address, CONFIG.asset, outQuote.outAmount);
    if (!backQuote?.outAmount) {
      roundTrip = { available: true, sellable: false, reason: 'no sell quote (honeypot or no route)' };
      warnings.push('JUPITER_SELL_QUOTE_UNAVAILABLE: buy quoted but sell leg did not route');
      provenance.push({ source: 'jupiter:quote', status: 'partial' });
    } else {
      const usdcBack = Number(backQuote.outAmount);
      const lossBps = ((TV_ROUND_TRIP_ATOMIC - usdcBack) / TV_ROUND_TRIP_ATOMIC) * 10_000;
      roundTrip = {
        available: true,
        sellable: usdcBack > 0,
        inputUsd: 100,
        usdcBack: cdRound(usdcBack / 1_000_000, 6),
        roundtripSlippageBps: cdRound(lossBps, 2),
        buyPriceImpactPct: tvNum(outQuote.priceImpactPct, null),
        sellPriceImpactPct: tvNum(backQuote.priceImpactPct, null)
      };
      provenance.push({ source: 'jupiter:quote', status: 'live' });
    }
  }

  const scoring = scoreTokenVerdict({
    chain: 'solana',
    mintInfo,
    dex,
    dexStatus: dexSettled.status,
    roundTrip,
    top10Pct,
    supply
  });

  const symbol = dex?.baseToken?.symbol || null;
  if (!symbol) warnings.push('SYMBOL_UNRESOLVED: no DexScreener base symbol for this mint');

  return {
    chain: 'solana',
    address,
    symbol,
    verdict_score: scoring.verdictScore,
    verdict: scoring.verdict,
    risk_flags: scoring.flags,
    metrics: {
      liquidity_usd: tvNum(dex?.liquidityUsd, null),
      volume_24h_usd: tvNum(dex?.volumeUsd?.h24, null),
      fdv_usd: tvNum(dex?.fdvUsd, null),
      pair_age_hours: tvNum(dex?.ageHours, null),
      buy_sell_ratio_24h: tvNum(dex?.buySellRatio24h, null),
      top10_holder_pct: top10Pct,
      contract_verified_code: null,
      roundtrip_slippage_bps: roundTrip?.roundtripSlippageBps ?? null,
      supply: mintInfo.supply,
      decimals: mintInfo.decimals
    },
    token: {
      program: mintInfo.owner,
      mint_authority: mintInfo.mintAuthority,
      freeze_authority: mintInfo.freezeAuthority,
      is_initialized: mintInfo.isInitialized
    },
    roundtrip: roundTrip,
    top_pair: dex
      ? {
          dex: dex.dexId,
          pair: dex.pairAddress,
          quote_symbol: dex.quoteToken.symbol,
          price_usd: dex.priceUsd,
          price_change_pct: dex.priceChangePct
        }
      : null
  };
}

async function baseVerdict(fetchImpl, address, warnings, provenance) {
  const [codeSettled, decimalsSettled, supplySettled, symbolSettled, dexSettled] = await Promise.all([
    cdBaseRpc(fetchImpl, 'eth_getCode', [address, 'latest']).catch(() => null),
    cdBaseRpc(fetchImpl, 'eth_call', [{ to: address, data: ABI_DECIMALS }, 'latest']).catch(() => null),
    cdBaseRpc(fetchImpl, 'eth_call', [{ to: address, data: ABI_TOTAL_SUPPLY }, 'latest']).catch(() => null),
    cdBaseRpc(fetchImpl, 'eth_call', [{ to: address, data: ABI_SYMBOL }, 'latest']).catch(() => null),
    cdDexPairs(fetchImpl, address)
  ]);

  const hasCode = typeof codeSettled?.result === 'string' && codeSettled.result !== '0x' && codeSettled.result.length > 2;
  if (!codeSettled) {
    warnings.push('BASE_RPC_UNAVAILABLE: eth_getCode did not answer on any keyless host');
    provenance.push({ source: 'base-rpc:eth_getCode', status: 'unavailable' });
  } else {
    provenance.push({ source: 'base-rpc:eth_getCode', status: 'live', endpoint: codeSettled.rpcUrl });
  }

  const decimals = decimalsSettled ? cdDecodeUint(decimalsSettled.result) : null;
  const totalSupply = supplySettled ? cdDecodeUint(supplySettled.result) : null;
  const symbol = symbolSettled ? cdDecodeString(symbolSettled.result) : null;

  if (!decimalsSettled) warnings.push('DECIMALS_CALL_FAILED: decimals() reverted or RPC unavailable');
  if (!supplySettled) warnings.push('SUPPLY_CALL_FAILED: totalSupply() reverted or RPC unavailable');
  if (!symbolSettled) warnings.push('SYMBOL_CALL_FAILED: symbol() reverted or RPC unavailable');
  if (decimalsSettled || supplySettled || symbolSettled) {
    provenance.push({ source: 'base-rpc:eth_call', status: 'live' });
  }

  const decimalsNum = decimals === null ? null : Number(decimals);
  const supplyNum = totalSupply === null ? null : Number(totalSupply);
  const supplyUi = totalSupply !== null && decimalsNum !== null && decimalsNum >= 0 && decimalsNum <= 36
    ? cdRound(Number(totalSupply) / 10 ** decimalsNum, 6)
    : null;

  if (dexSettled.status !== 'live') {
    warnings.push(
      dexSettled.status === 'no-pair'
        ? 'DEXSCREENER_NO_PAIR: no Base pair indexed for this token'
        : 'DEXSCREENER_UNAVAILABLE: market telemetry could not be fetched'
    );
    provenance.push({ source: 'dexscreener', status: dexSettled.status });
  } else {
    provenance.push({ source: 'dexscreener', status: 'live' });
  }
  const basePairs = dexSettled.pairs.filter((pair) => String(pair.chainId || '').toLowerCase() === 'base');
  if (dexSettled.status === 'live' && !basePairs.length) {
    warnings.push('NO_BASE_PAIR: DexScreener returned pairs on other chains only');
  }
  const dex = cdTopPair(basePairs);

  const contract = {
    hasCode,
    codeBytes: typeof codeSettled?.result === 'string' ? Math.max(0, (codeSettled.result.length - 2) / 2) : null,
    decimals: decimalsNum,
    totalSupply: totalSupply === null ? null : String(totalSupply),
    symbol
  };

  const scoring = scoreTokenVerdict({
    chain: 'base',
    contract,
    dex,
    dexStatus: basePairs.length ? 'live' : dexSettled.status === 'live' ? 'no-pair' : dexSettled.status,
    roundTrip: null,
    top10Pct: null,
    supply: supplyNum
  });

  return {
    chain: 'base',
    address,
    symbol: symbol || dex?.baseToken?.symbol || null,
    verdict_score: scoring.verdictScore,
    verdict: scoring.verdict,
    risk_flags: scoring.flags,
    metrics: {
      liquidity_usd: tvNum(dex?.liquidityUsd, null),
      volume_24h_usd: tvNum(dex?.volumeUsd?.h24, null),
      fdv_usd: tvNum(dex?.fdvUsd, null),
      pair_age_hours: tvNum(dex?.ageHours, null),
      buy_sell_ratio_24h: tvNum(dex?.buySellRatio24h, null),
      top10_holder_pct: null,
      contract_verified_code: hasCode,
      roundtrip_slippage_bps: null,
      supply: contract.totalSupply,
      supply_ui: supplyUi,
      decimals: decimalsNum,
      code_bytes: contract.codeBytes
    },
    token: {
      contract_code: hasCode,
      decimals: decimalsNum,
      total_supply: contract.totalSupply
    },
    roundtrip: null,
    top_pair: dex
      ? {
          dex: dex.dexId,
          pair: dex.pairAddress,
          quote_symbol: dex.quoteToken.symbol,
          price_usd: dex.priceUsd,
          price_change_pct: dex.priceChangePct
        }
      : null
  };
}

export async function computeTokenVerdict(params, ctx = {}) {
  const started = performance.now();
  const fetchImpl = ctx.fetchImpl;
  const warnings = [];
  const provenance = [];
  const fetchedAt = new Date().toISOString();

  const { chain, address, symbol } = params;
  let body;
  if (chain === 'base') {
    body = await baseVerdict(fetchImpl, address, warnings, provenance);
  } else {
    body = await solanaVerdict(fetchImpl, address, warnings, provenance);
  }

  return {
    ...body,
    ...(symbol ? { requested_symbol: symbol } : {}),
    provenance: {
      sources: provenance,
      fetched_at: fetchedAt,
      upstreams: ['solana-rpc', 'base-rpc', 'dexscreener', 'jupiter']
    },
    warnings,
    disclaimer: VERDICT_DISCLAIMER,
    compute_ms: Number((performance.now() - started).toFixed(2))
  };
}

/** Resolve + validate the token-verdict query into { chain, address, symbol }. */
export function resolveTokenVerdictTarget({ address, mint, symbol, chain }) {
  const raw = String(address || mint || '').trim();
  if (raw) {
    if (cdIsEvmAddress(raw)) {
      if (chain && chain !== 'base') {
        return { error: '?chain=solana does not match a 0x EVM address', field: 'chain' };
      }
      return { chain: 'base', address: raw, symbol: symbol ? String(symbol).toUpperCase() : null };
    }
    if (/^0x/i.test(raw)) {
      return { error: '?address must be a 40-hex-digit 0x EVM address', field: 'address' };
    }
    const resolved = cdResolveSymbol(raw, null);
    if (resolved && raw.length <= 10) {
      // A bare ticker passed through ?address is accepted for convenience.
      if (chain && chain !== resolved.chain) {
        return { error: `?symbol ${raw.toUpperCase()} is not available on ${chain}`, field: 'symbol' };
      }
      return { chain: resolved.chain, address: resolved.address, symbol: resolved.symbol };
    }
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
      return { error: '?address must be a base58 Solana mint or 0x EVM token address', field: 'address' };
    }
    if (chain && chain !== 'solana') {
      return { error: '?chain=base does not match a base58 Solana address', field: 'chain' };
    }
    return { chain: 'solana', address: raw, symbol: symbol ? String(symbol).toUpperCase() : null };
  }

  const ticker = String(symbol || '').trim();
  if (!ticker) {
    return { error: '?address (or ?mint, or ?symbol) is required', field: 'address', missing: true };
  }
  const resolved = cdResolveSymbol(ticker, chain || null);
  if (!resolved) {
    return {
      error: `Unknown symbol ${ticker.toUpperCase()}. Supported: ${cdSymbolList(chain || null)}`,
      field: 'symbol'
    };
  }
  return resolved;
}
