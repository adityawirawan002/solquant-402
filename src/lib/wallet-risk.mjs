/**
 * /x402/wallet-risk — deterministic dual-chain wallet exposure scoring.
 *
 * Solana: getBalance + getTokenAccountsByOwner (SPL Token program) +
 *         getSignaturesForAddress (limit 25) + batched DexScreener pricing for
 *         up to the top 8 non-zero mints, with a hardcoded SOL/USDC/USDT
 *         fallback spot price so a missing DexScreener row never invents a
 *         number.
 * Base:   eth_getBalance + eth_getTransactionCount + eth_getCode plus parallel
 *         balanceOf(address) for 6 canonical Base tokens and an optional
 *         Blockscout v2 ERC-20 list with a 2.5 s timeout.
 *
 * Risk is a 0..100 exposure score (higher = riskier). Every deduction and
 * addition is mirrored into `risk_flags` for auditability.
 */

import { CONFIG } from './x402.mjs';
import { cdDetectChain } from './chain-data.mjs';
import {
  CD_BASE_TOKENS,
  CD_SOLANA_USDT,
  CD_WRAPPED_SOL,
  cdBaseRpc,
  cdDecodeUint,
  cdDexBatch,
  cdEncodeAddressArg,
  cdIsEvmAddress,
  cdRound,
  cdSolanaRpc
} from './chain-data.mjs';

export const WALLET_RISK_PRICE_ATOMIC = 8000;
export const FALLBACK_SPOT_USD = Object.freeze({ SOL: 150, USDC: 1, USDT: 1 });

const ABI_BALANCE_OF = '0x70a08231';
const BLOCKSCOUT_TIMEOUT_MS = 2500;
const MAX_PRICED_MINTS = 8;

function wrNum(value, fallback = null) {
  // `Number(null)` and `Number('')` are both 0. Treating an absent upstream
  // field as zero would silently invent a value (e.g. "volume acceleration 0"
  // for a window that was never reported), so missing input keeps the fallback.
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function riskTier(score) {
  if (score <= 24) return 'LOW';
  if (score <= 49) return 'MODERATE';
  if (score <= 74) return 'ELEVATED';
  return 'HIGH';
}

/** Herfindahl-Hirschman index over positive USD values, 0..1. */
export function hhi(values) {
  const clean = values.map((v) => wrNum(v, 0)).filter((v) => v > 0);
  const total = clean.reduce((a, b) => a + b, 0);
  if (!total) return 0;
  return Number(clean.reduce((acc, v) => acc + (v / total) ** 2, 0).toFixed(6));
}

function ageHoursFrom(blockTime) {
  if (!blockTime) return null;
  return Math.max(0, (Date.now() - blockTime * 1000) / 3_600_000);
}

async function solanaWallet(fetchImpl, address, warnings, provenance) {
  const [balanceSettled, tokensSettled, sigsSettled] = await Promise.all([
    cdSolanaRpc(fetchImpl, 'getBalance', [address, { commitment: 'confirmed' }]).catch(() => null),
    cdSolanaRpc(fetchImpl, 'getTokenAccountsByOwner', [
      address,
      { programId: CONFIG.tokenProgram },
      { encoding: 'jsonParsed', commitment: 'confirmed' }
    ]).catch(() => null),
    cdSolanaRpc(fetchImpl, 'getSignaturesForAddress', [address, { limit: 25, commitment: 'confirmed' }]).catch(() => null)
  ]);

  if (!balanceSettled) {
    warnings.push('SOLANA_BALANCE_UNAVAILABLE: getBalance did not answer on any keyless host');
    provenance.push({ source: 'solana-rpc:getBalance', status: 'unavailable' });
  } else {
    provenance.push({ source: 'solana-rpc:getBalance', status: 'live', endpoint: balanceSettled.rpcUrl });
  }

  const lamports = wrNum(balanceSettled?.result?.value, 0) || 0;
  const solBalance = lamports / 1e9;

  const tokenRows = [];
  if (!tokensSettled) {
    warnings.push('SPL_ACCOUNTS_UNAVAILABLE: getTokenAccountsByOwner blocked or rate-limited on every host');
    provenance.push({ source: 'solana-rpc:getTokenAccountsByOwner', status: 'unavailable' });
  } else {
    provenance.push({ source: 'solana-rpc:getTokenAccountsByOwner', status: 'live', endpoint: tokensSettled.rpcUrl });
    const rows = Array.isArray(tokensSettled.result?.value) ? tokensSettled.result.value : [];
    for (const entry of rows) {
      const info = entry?.account?.data?.parsed?.info;
      if (!info?.mint) continue;
      const amount = wrNum(info?.tokenAmount?.uiAmount, 0) || 0;
      tokenRows.push({
        mint: info.mint,
        amount,
        decimals: wrNum(info?.tokenAmount?.decimals, null),
        isFrozen: Boolean(info?.state === 'frozen')
      });
    }
  }

  const signatures = Array.isArray(sigsSettled?.result) ? sigsSettled.result : [];
  if (!sigsSettled) {
    warnings.push('SIGNATURE_HISTORY_UNAVAILABLE: getSignaturesForAddress did not answer');
    provenance.push({ source: 'solana-rpc:getSignaturesForAddress', status: 'unavailable' });
  } else {
    provenance.push({ source: 'solana-rpc:getSignaturesForAddress', status: 'live', endpoint: sigsSettled.rpcUrl });
  }

  const failed = signatures.filter((sig) => sig?.err !== null && sig?.err !== undefined).length;
  const failedRate = signatures.length ? failed / signatures.length : null;
  const lastActivityHours = signatures[0]?.blockTime ? ageHoursFrom(signatures[0].blockTime) : null;

  // Price up to 8 non-zero mints in one batched DexScreener call.
  const nonZero = tokenRows.filter((row) => row.amount > 0).sort((a, b) => b.amount - a.amount);
  const pricedMints = nonZero.slice(0, MAX_PRICED_MINTS).map((row) => row.mint);
  const includeWrappedSol = solBalance > 0 && !pricedMints.includes(CD_WRAPPED_SOL);
  const lookupMints = includeWrappedSol ? [...pricedMints, CD_WRAPPED_SOL] : pricedMints;
  const batch = lookupMints.length ? await cdDexBatch(fetchImpl, lookupMints) : { status: 'no-pair', pairsByAddress: {} };
  if (lookupMints.length) provenance.push({ source: 'dexscreener:batch', status: batch.status });

  const priceFor = (mint) => {
    const pairs = batch.pairsByAddress[String(mint).toLowerCase()] || [];
    const top = [...pairs].sort((a, b) => (wrNum(b.liquidityUsd, 0) || 0) - (wrNum(a.liquidityUsd, 0) || 0))[0];
    const usd = wrNum(top?.priceUsd, null);
    if (usd !== null) return { price: usd, source: 'dexscreener' };
    if (mint === CD_WRAPPED_SOL) return { price: FALLBACK_SPOT_USD.SOL, source: 'fallback-spot' };
    if (mint === CONFIG.asset) return { price: FALLBACK_SPOT_USD.USDC, source: 'fallback-spot' };
    if (mint === CD_SOLANA_USDT) return { price: FALLBACK_SPOT_USD.USDT, source: 'fallback-spot' };
    return { price: null, source: 'unpriced' };
  };

  const holdings = [];
  let unpricedCount = 0;
  for (const row of nonZero) {
    if (row.amount <= 0) continue;
    const quote = priceFor(row.mint);
    const usd = quote.price === null ? null : cdRound(row.amount * quote.price, 2);
    if (usd === null) unpricedCount += 1;
    holdings.push({
      mint: row.mint,
      amount: cdRound(row.amount, 6),
      usd,
      price_source: quote.source,
      frozen: row.isFrozen
    });
  }

  const pricedUsd = holdings.map((h) => h.usd).filter((v) => v !== null);
  const tokenUsd = pricedUsd.reduce((a, b) => a + b, 0);
  const nativeUsd = cdRound(solBalance * (priceFor(CD_WRAPPED_SOL).price ?? FALLBACK_SPOT_USD.SOL), 2);
  const totalUsd = cdRound(nativeUsd + tokenUsd, 2);
  const concentration = hhi([nativeUsd, ...pricedUsd]);
  const dustCount = holdings.filter((h) => h.usd !== null && h.usd < 1).length;
  const coverage = nonZero.length ? pricedUsd.length / nonZero.length : 1;

  const flags = [];
  let score = 20;
  if (!balanceSettled) {
    flags.push('BALANCE_UNKNOWN');
    score += 10;
  }
  if (!tokensSettled) {
    flags.push('SPL_ACCOUNTS_UNKNOWN');
    score += 8;
  }
  if (failedRate !== null && failedRate > 0.2) {
    flags.push('HIGH_FAILED_TX_RATE');
    score += 18;
  } else if (failedRate !== null && failedRate > 0.05) {
    flags.push('ELEVATED_FAILED_TX_RATE');
    score += 8;
  }
  if (lastActivityHours !== null && lastActivityHours < 24) {
    flags.push('ACTIVE_LAST_24H');
    score += 4;
  } else if (lastActivityHours !== null && lastActivityHours > 24 * 90) {
    flags.push('DORMANT_OVER_90D');
    score -= 4;
  }
  if (concentration > 0.9) {
    flags.push('SINGLE_ASSET_CONCENTRATION');
    score += 10;
  } else if (concentration > 0.75) {
    flags.push('HIGH_CONCENTRATION');
    score += 6;
  }
  if (unpricedCount >= 5) {
    flags.push('MANY_UNPRICED_TOKENS');
    score += 8;
  } else if (unpricedCount > 0) {
    flags.push('UNPRICED_TOKENS');
    score += 3;
  }
  if (dustCount >= 5) {
    flags.push('DUST_HEAVY');
    score += 4;
  }
  if (totalUsd !== null && totalUsd >= 100_000) {
    flags.push('HIGH_VALUE_WALLET');
    score += 12;
  } else if (totalUsd !== null && totalUsd >= 10_000) {
    score += 5;
  }
  if (signatures.length === 0) {
    flags.push('NO_RECENT_ACTIVITY');
    score -= 6;
  }
  if (pricedUsd.length && coverage < 0.5) {
    flags.push('LOW_VALUATION_COVERAGE');
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  return {
    chain: 'solana',
    address,
    account_type: 'wallet',
    balances: {
      native_symbol: 'SOL',
      native: cdRound(solBalance, 9),
      native_usd: nativeUsd,
      token_count: tokenRows.length,
      non_zero_token_count: nonZero.length,
      usd_total_priced: totalUsd
    },
    holdings: holdings.slice(0, 20),
    activity: {
      signatures_sampled: signatures.length,
      failed_transactions: failed,
      failed_tx_rate: failedRate === null ? null : cdRound(failedRate, 4),
      last_activity_at: signatures[0]?.blockTime ? new Date(signatures[0].blockTime * 1000).toISOString() : null,
      activity_age_hours: lastActivityHours === null ? null : cdRound(lastActivityHours, 2)
    },
    concentration: {
      hhi: concentration,
      top_holding_share: holdings.length && totalUsd ? cdRound(Math.max(...pricedUsd, 0) / Math.max(totalUsd, 1), 4) : null,
      valuation_coverage: cdRound(coverage, 4),
      unpriced_tokens: unpricedCount,
      dust_tokens: dustCount
    },
    risk_score: score,
    risk_tier: riskTier(score),
    risk_flags: flags
  };
}

async function blockscoutTokens(fetchImpl, address, warnings) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), BLOCKSCOUT_TIMEOUT_MS);
  try {
    const response = await fetchImpl(`https://base.blockscout.com/api/v2/addresses/${address}/tokens?type=ERC-20`, {
      headers: { Accept: 'application/json', 'User-Agent': 'solquant-402/1.2' },
      signal: controller.signal
    });
    if (!response.ok) {
      warnings.push(`BLOCKSCOUT_UNAVAILABLE: HTTP ${response.status}`);
      return null;
    }
    const body = await response.json();
    const items = Array.isArray(body?.items) ? body.items : [];
    return items.map((item) => ({
      address: item?.token?.address || null,
      symbol: item?.token?.symbol || null,
      decimals: wrNum(item?.token?.decimals, null),
      amount: wrNum(item?.value, null) === null ? null : Number(item.value) / 10 ** (wrNum(item?.token?.decimals, 0) || 0)
    }));
  } catch {
    warnings.push('BLOCKSCOUT_UNAVAILABLE: request timed out or failed');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function baseWallet(fetchImpl, address, warnings, provenance) {
  const balanceOf = (token) => [{ to: token.address, data: `${ABI_BALANCE_OF}${cdEncodeAddressArg(address)}` }, 'latest'];

  const [balanceSettled, nonceSettled, codeSettled, blockscout, ...tokenSettled] = await Promise.all([
    cdBaseRpc(fetchImpl, 'eth_getBalance', [address, 'latest']).catch(() => null),
    cdBaseRpc(fetchImpl, 'eth_getTransactionCount', [address, 'latest']).catch(() => null),
    cdBaseRpc(fetchImpl, 'eth_getCode', [address, 'latest']).catch(() => null),
    blockscoutTokens(fetchImpl, address, warnings),
    ...CD_BASE_TOKENS.map((token) => cdBaseRpc(fetchImpl, 'eth_call', balanceOf(token)).catch(() => null))
  ]);

  if (!balanceSettled) {
    warnings.push('BASE_BALANCE_UNAVAILABLE: eth_getBalance did not answer');
    provenance.push({ source: 'base-rpc:eth_getBalance', status: 'unavailable' });
  } else {
    provenance.push({ source: 'base-rpc:eth_getBalance', status: 'live', endpoint: balanceSettled.rpcUrl });
  }
  if (!nonceSettled) {
    warnings.push('BASE_NONCE_UNAVAILABLE: eth_getTransactionCount did not answer');
    provenance.push({ source: 'base-rpc:eth_getTransactionCount', status: 'unavailable' });
  } else {
    provenance.push({ source: 'base-rpc:eth_getTransactionCount', status: 'live', endpoint: nonceSettled.rpcUrl });
  }
  if (!codeSettled) {
    warnings.push('BASE_CODE_UNAVAILABLE: eth_getCode did not answer');
    provenance.push({ source: 'base-rpc:eth_getCode', status: 'unavailable' });
  } else {
    provenance.push({ source: 'base-rpc:eth_getCode', status: 'live', endpoint: codeSettled.rpcUrl });
  }

  const wei = balanceSettled ? cdDecodeUint(balanceSettled.result) : null;
  const ethBalance = wei === null ? null : Number(wei) / 1e18;
  const nonce = nonceSettled ? Number(cdDecodeUint(nonceSettled.result) ?? 0) : null;
  const hasCode = typeof codeSettled?.result === 'string' && codeSettled.result !== '0x' && codeSettled.result.length > 2;

  const canonical = CD_BASE_TOKENS.map((token, index) => {
    const settled = tokenSettled[index];
    const raw = settled ? cdDecodeUint(settled.result) : null;
    return {
      symbol: token.symbol,
      address: token.address,
      raw: raw === null ? null : String(raw),
      amount: raw === null ? null : Number(raw) / 10 ** token.decimals
    };
  });

  const canonicalByAddress = new Map(canonical.map((row) => [row.address.toLowerCase(), row]));
  const extra = [];
  if (Array.isArray(blockscout)) {
    provenance.push({ source: 'blockscout:v2', status: 'live', items: blockscout.length });
    for (const row of blockscout) {
      if (!row.address) continue;
      const key = row.address.toLowerCase();
      if (canonicalByAddress.has(key)) continue;
      if (!row.amount || row.amount <= 0) continue;
      extra.push({ symbol: row.symbol, address: row.address, amount: row.amount, usd: null });
    }
  } else {
    provenance.push({ source: 'blockscout:v2', status: 'unavailable' });
  }

  const priced = canonical
    .filter((row) => row.amount !== null && row.amount > 0)
    .map((row) => ({
      symbol: row.symbol,
      address: row.address,
      amount: cdRound(row.amount, 6),
      usd: row.symbol === 'USDC' ? cdRound(row.amount, 2) : null,
      price_source: row.symbol === 'USDC' ? 'stablecoin-peg' : 'unpriced'
    }));

  const usdcUsd = priced.find((row) => row.symbol === 'USDC')?.usd ?? 0;
  const nativeUsd = null; // No invented ETH price.
  if (ethBalance !== null && ethBalance > 0) {
    warnings.push('NATIVE_ETH_PRICE_UNAVAILABLE: native ETH is reported in units only, not valued in USD');
  }

  const pricedValues = priced.map((row) => row.usd).filter((v) => v !== null);
  const totalPricedUsd = cdRound(pricedValues.reduce((a, b) => a + b, 0), 2);
  const coverage = priced.length ? pricedValues.length / priced.length : 1;
  const concentration = hhi(pricedValues);
  const unpricedCount = priced.filter((row) => row.usd === null).length;

  const flags = [];
  let score = 20;
  if (!balanceSettled) {
    flags.push('BALANCE_UNKNOWN');
    score += 10;
  }
  if (hasCode) {
    flags.push('CONTRACT_ACCOUNT');
    score += 6;
  }
  if (nonce !== null && nonce === 0) {
    flags.push('NEVER_SENT_TRANSACTION');
    score += 4;
  } else if (nonce !== null && nonce > 1000) {
    flags.push('HIGH_ACTIVITY_NONCE');
    score += 8;
  } else if (nonce !== null && nonce > 100) {
    score += 3;
  }
  if (unpricedCount >= 4) {
    flags.push('MANY_UNPRICED_TOKENS');
    score += 8;
  } else if (unpricedCount > 0) {
    flags.push('UNPRICED_TOKENS');
    score += 3;
  }
  if (concentration > 0.9 && pricedValues.length > 1) {
    flags.push('SINGLE_ASSET_CONCENTRATION');
    score += 10;
  } else if (concentration > 0.75 && pricedValues.length > 1) {
    flags.push('HIGH_CONCENTRATION');
    score += 6;
  }
  if (totalPricedUsd >= 100_000) {
    flags.push('HIGH_VALUE_WALLET');
    score += 12;
  } else if (totalPricedUsd >= 10_000) {
    score += 5;
  }
  if (priced.length && coverage < 0.5) flags.push('LOW_VALUATION_COVERAGE');
  if (extra.length >= 10) {
    flags.push('LARGE_TOKEN_FOOTPRINT');
    score += 4;
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  return {
    chain: 'base',
    address,
    account_type: hasCode ? 'contract' : 'eoa',
    balances: {
      native_symbol: 'ETH',
      native: ethBalance === null ? null : cdRound(ethBalance, 9),
      native_usd: nativeUsd,
      token_count: priced.length + extra.length,
      non_zero_token_count: priced.length + extra.length,
      usdc_usd: cdRound(usdcUsd, 2),
      usd_total_priced: totalPricedUsd
    },
    holdings: [
      ...priced.map((row) => ({ ...row, canonical: true })),
      ...extra.slice(0, 12)
    ],
    activity: {
      nonce,
      activity_tier: nonce === null ? 'unknown' : nonce === 0 ? 'inactive' : nonce > 1000 ? 'very_high' : nonce > 100 ? 'high' : 'normal',
      contract: hasCode
    },
    concentration: {
      hhi: concentration,
      valuation_coverage: cdRound(coverage, 4),
      unpriced_tokens: unpricedCount,
      blockscout_tokens: Array.isArray(blockscout) ? blockscout.length : null
    },
    risk_score: score,
    risk_tier: riskTier(score),
    risk_flags: flags
  };
}

export async function computeWalletRisk(params, ctx = {}) {
  const started = performance.now();
  const fetchImpl = ctx.fetchImpl;
  const warnings = [];
  const provenance = [];
  const fetchedAt = new Date().toISOString();
  const { chain, address } = params;

  const body = chain === 'base'
    ? await baseWallet(fetchImpl, address, warnings, provenance)
    : await solanaWallet(fetchImpl, address, warnings, provenance);

  return {
    ...body,
    provenance: {
      sources: provenance,
      fetched_at: fetchedAt,
      upstreams: ['solana-rpc', 'base-rpc', 'dexscreener', 'blockscout']
    },
    warnings,
    methodology:
      'Exposure score 0..100 starting at 20: failed-tx rate, balance coverage, asset concentration (HHI), unpriced/dust tokens, account type, nonce activity and priced value each add or subtract explicit points. Tiers: LOW <= 24, MODERATE <= 49, ELEVATED <= 74, HIGH >= 75.',
    compute_ms: Number((performance.now() - started).toFixed(2))
  };
}

/** Resolve + validate the wallet-risk query into { chain, address }. */
export function resolveWalletRiskTarget({ address, chain }) {
  const raw = String(address || '').trim();
  if (!raw) return { error: '?address is required', field: 'address', missing: true };
  const detected = cdDetectChain(raw);
  if (!detected) {
    return { error: '?address must be a base58 Solana public key or 0x EVM address', field: 'address' };
  }
  if (chain && chain !== detected) {
    return { error: `?chain=${chain} does not match the ${detected} address format`, field: 'chain' };
  }
  if (detected === 'base' && !cdIsEvmAddress(raw)) {
    return { error: '?address must be a 40-hex-digit 0x EVM address', field: 'address' };
  }
  return { chain: detected, address: raw };
}
