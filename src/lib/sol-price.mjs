/**
 * Live crypto spot price oracle for /x402/sol-price.
 *
 * Pure Web-standard, zero npm dependencies, Cloudflare Workers safe.
 * Waterfall:
 *   1. Kraken Public Spot Ticker (`/0/public/Ticker`) — one keyless GET for
 *      all supported symbols, with price, bid/ask confidence, 24h change and
 *      quote volume.
 *   2. Hyperliquid Info API (`/info`, `{"type":"allMids"}`) — keyless mids
 *      for every supported symbol except USDC (intentionally absent, so USDC
 *      queries fall through).
 *   3. CoinGecko `/api/v3/simple/price` — USD price, 24h change, update time.
 *   4. Pyth Hermes v2 `/v2/updates/price/latest` — confidence interval and
 *      publish time when public access or env.PYTH_HERMES_BASE is available.
 *
 * A partial response from any source throws so the next source handles the
 * entire request (sources are never mixed). If every source fails the handler
 * throws, so the x402 gateway returns 502 before settlement and the caller is
 * never charged.
 */

import { CONFIG, fetchJson, makeFetch } from './x402.mjs';

export const SOL_PRICE_MAX_SYMBOLS = 10;
export const SOL_PRICE_DEFAULT_SYMBOLS = Object.freeze(['SOL', 'BTC', 'ETH', 'JUP', 'BONK', 'WIF']);
export const SOL_PRICE_PREVIEW_SYMBOLS = Object.freeze(['SOL', 'BTC']);

/** Canonical Pyth mainnet crypto/USD price feed IDs. */
export const SOL_PRICE_FEEDS = Object.freeze({
  SOL: 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
  BTC: 'e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43',
  ETH: 'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace',
  JUP: '0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996',
  BONK: '72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419',
  WIF: '4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54cd4cc61fc',
  USDC: 'eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a',
  LINK: '8ac0c70fff57e9aefdf5edf44b51d62c2d433653cbb2cf5cc06bb115af04d221',
  ARB: '3fa4252848f9f0a1480be62745a4629d9eb1322aebab8a791e344b3b9c1adcf5',
  AVAX: '93da3352f9f1d105fdfe4971cfa80e9dd777bfc5d0f683ebb6e1294b92137bb7'
});

export const SOL_PRICE_SUPPORTED_SYMBOLS = Object.freeze(Object.keys(SOL_PRICE_FEEDS));

const SOL_PRICE_COINGECKO_IDS = Object.freeze({
  SOL: 'solana',
  BTC: 'bitcoin',
  ETH: 'ethereum',
  JUP: 'jupiter-exchange-solana',
  BONK: 'bonk',
  WIF: 'dogwifcoin',
  USDC: 'usd-coin',
  LINK: 'chainlink',
  ARB: 'arbitrum',
  AVAX: 'avalanche-2'
});

const SOL_PRICE_KRAKEN_PAIRS = Object.freeze({
  SOL: Object.freeze({ request: 'SOLUSD', response: Object.freeze(['SOLUSD']) }),
  BTC: Object.freeze({ request: 'XBTUSD', response: Object.freeze(['XXBTZUSD', 'XBTUSD']) }),
  ETH: Object.freeze({ request: 'ETHUSD', response: Object.freeze(['XETHZUSD', 'ETHUSD']) }),
  JUP: Object.freeze({ request: 'JUPUSD', response: Object.freeze(['JUPUSD']) }),
  BONK: Object.freeze({ request: 'BONKUSD', response: Object.freeze(['BONKUSD']) }),
  WIF: Object.freeze({ request: 'WIFUSD', response: Object.freeze(['WIFUSD']) }),
  USDC: Object.freeze({ request: 'USDCUSD', response: Object.freeze(['USDCUSD']) }),
  LINK: Object.freeze({ request: 'LINKUSD', response: Object.freeze(['LINKUSD']) }),
  ARB: Object.freeze({ request: 'ARBUSD', response: Object.freeze(['ARBUSD']) }),
  AVAX: Object.freeze({ request: 'AVAXUSD', response: Object.freeze(['AVAXUSD']) })
});

const SOL_PRICE_PROVIDER_TIMEOUT_MS = 5000;

function solPriceFinite(value, { positive = false, nonNegative = false } = {}) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  if (positive && number <= 0) return null;
  if (nonNegative && number < 0) return null;
  return number;
}

function solPriceTrim(value, digits = 12) {
  if (!Number.isFinite(value)) return null;
  return Number(value.toPrecision(digits));
}

function solPriceTrimOrNull(value) {
  return value === null ? null : solPriceTrim(value);
}

/** Convert Pyth integer mantissa + exponent into a human USD number. */
export function solPriceScale(raw, expo) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  if (expo === null || expo === undefined || expo === '' || typeof expo === 'boolean') return null;
  if (typeof expo !== 'string' && typeof expo !== 'number') return null;
  const mantissa = Number(raw);
  const exponent = Number(expo);
  if (!Number.isFinite(mantissa) || !Number.isInteger(exponent)) return null;
  if (exponent < -18 || exponent > 18) return null;
  const value = mantissa * 10 ** exponent;
  if (!Number.isFinite(value)) return null;
  const digits = Math.max(0, Math.min(12, -exponent));
  const factor = 10 ** digits;
  return solPriceTrim(Math.round(value * factor) / factor);
}

function solPriceUnixSeconds(value) {
  const parsed = solPriceFinite(value, { positive: true });
  if (parsed === null) return null;
  return parsed > 1e12 ? Math.floor(parsed / 1000) : Math.floor(parsed);
}

/**
 * Parse a Pyth Hermes v2 `/v2/updates/price/latest` JSON document. Returns
 * the requested symbol map plus any missing tickers so callers can fall back
 * instead of silently serving a partial oracle.
 */
export function parsePythLatest(json, symbols = SOL_PRICE_DEFAULT_SYMBOLS) {
  const parsed = Array.isArray(json?.parsed) ? json.parsed : [];
  const byId = new Map();
  for (const row of parsed) {
    const id = String(row?.id || '').trim().replace(/^0x/i, '').toLowerCase();
    const priceNode = row?.price;
    if (!id || !priceNode || typeof priceNode !== 'object') continue;
    const priceUsd = solPriceScale(priceNode.price, priceNode.expo);
    if (priceUsd === null || priceUsd <= 0) continue;
    const confRaw = solPriceScale(priceNode.conf, priceNode.expo);
    byId.set(id, {
      priceUsd,
      confUsd: confRaw !== null && confRaw >= 0 ? confRaw : null,
      publishTime: solPriceUnixSeconds(priceNode.publish_time ?? priceNode.publishTime),
      change24hPct: null,
      quoteVolume24h: null
    });
  }

  const prices = {};
  const missing = [];
  const requested = Array.isArray(symbols) ? symbols : SOL_PRICE_DEFAULT_SYMBOLS;
  for (const rawSymbol of requested) {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    const feedId = Object.hasOwn(SOL_PRICE_FEEDS, symbol) ? SOL_PRICE_FEEDS[symbol] : null;
    const item = feedId ? byId.get(feedId.toLowerCase()) : null;
    if (item) prices[symbol] = item;
    else missing.push(symbol || String(rawSymbol || ''));
  }
  return { prices, missing };
}

function solPriceHttpBase(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/\/+$/, '');
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : fallback;
}

function solPricePythUrl(symbols, base) {
  const query = symbols
    .map((symbol) => `ids[]=${encodeURIComponent(SOL_PRICE_FEEDS[symbol])}`)
    .join('&');
  return `${base}/v2/updates/price/latest?${query}&parsed=true`;
}

function solPriceResponse(source, prices, warnings) {
  return {
    ok: true,
    x402Ping: true,
    source,
    timestamp: new Date().toISOString(),
    prices,
    warnings
  };
}

function solPriceRequestHeaders() {
  return {
    Accept: 'application/json',
    'User-Agent': `solquant-402/${CONFIG.version}`
  };
}

function solPriceErrorMessage(error) {
  const message =
    error && typeof error === 'object' && 'message' in error
      ? error.message
      : error;
  return (
    String(message || 'unknown error')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180) || 'unknown error'
  );
}

function solPriceWarning(label, error) {
  return `${label}: ${solPriceErrorMessage(error)}`;
}

function solPriceKrakenUrl(base, symbols) {
  const pairs = symbols.map((symbol) => {
    const mapping = SOL_PRICE_KRAKEN_PAIRS[symbol];
    if (!mapping) throw new Error(`symbol mapping unavailable: ${symbol}`);
    return mapping.request;
  });
  return `${base}/0/public/Ticker?pair=${pairs.join(',')}`;
}

async function solPriceFromKraken(fetchImpl, base, symbols) {
  const url = solPriceKrakenUrl(base, symbols);
  const res = await fetchJson(
    fetchImpl,
    url,
    { headers: solPriceRequestHeaders() },
    SOL_PRICE_PROVIDER_TIMEOUT_MS,
    0
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = res.json;
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('unexpected response');
  }
  if (Array.isArray(json.error) && json.error.length > 0) {
    throw new Error(json.error.map((item) => String(item)).join('; ') || 'provider error');
  }
  const result = json.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('unexpected response');
  }

  const at = (value, index) => (Array.isArray(value) ? value[index] : null);
  const publishTime = Math.floor(Date.now() / 1000);
  const prices = {};
  for (const symbol of symbols) {
    const mapping = SOL_PRICE_KRAKEN_PAIRS[symbol];
    if (!mapping) throw new Error(`symbol mapping unavailable: ${symbol}`);
    let row = null;
    for (const key of mapping.response) {
      if (!Object.hasOwn(result, key)) continue;
      const candidate = result[key];
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        row = candidate;
        break;
      }
    }
    if (!row) throw new Error(`missing ${symbol}`);

    const priceUsd = solPriceFinite(at(row.c, 0), { positive: true });
    if (priceUsd === null) throw new Error(`missing ${symbol}`);
    const ask = solPriceFinite(at(row.a, 0), { positive: true });
    const bid = solPriceFinite(at(row.b, 0), { positive: true });
    const open = solPriceFinite(row.o, { positive: true });
    const vol24h = solPriceFinite(at(row.v, 1), { positive: true });
    const vwap24h = solPriceFinite(at(row.p, 1), { positive: true });

    prices[symbol] = {
      priceUsd: solPriceTrim(priceUsd),
      confUsd: ask !== null && bid !== null && ask >= bid ? solPriceTrim((ask - bid) / 2, 8) : null,
      publishTime,
      change24hPct: open !== null ? solPriceTrim(((priceUsd - open) / open) * 100, 6) : null,
      quoteVolume24h: vol24h !== null && vwap24h !== null ? solPriceTrim(vol24h * vwap24h) : null
    };
  }
  return prices;
}

async function solPriceFromHyperliquid(fetchImpl, base, symbols) {
  if (symbols.includes('USDC')) throw new Error('missing USDC');
  const url = `${base}/info`;
  const res = await fetchJson(
    fetchImpl,
    url,
    {
      method: 'POST',
      headers: { ...solPriceRequestHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'allMids' })
    },
    SOL_PRICE_PROVIDER_TIMEOUT_MS,
    0
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const mids = res.json;
  if (!mids || typeof mids !== 'object' || Array.isArray(mids)) {
    throw new Error('unexpected response');
  }

  const prices = {};
  for (const symbol of symbols) {
    let priceUsd;
    if (symbol === 'BONK') {
      const kbonk = solPriceFinite(mids.kBONK, { positive: true });
      if (kbonk === null) throw new Error('missing BONK');
      priceUsd = kbonk / 1000;
    } else {
      const raw = Object.hasOwn(mids, symbol)
        ? solPriceFinite(mids[symbol], { positive: true })
        : null;
      if (raw === null) throw new Error(`missing ${symbol}`);
      priceUsd = raw;
    }
    prices[symbol] = {
      priceUsd: solPriceTrim(priceUsd),
      confUsd: null,
      publishTime: null,
      change24hPct: null,
      quoteVolume24h: null
    };
  }
  return prices;
}

async function solPriceFromCoinGecko(fetchImpl, base, symbols) {
  const ids = symbols.map((symbol) => SOL_PRICE_COINGECKO_IDS[symbol]);
  if (ids.some((id) => typeof id !== 'string' || !id)) {
    throw new Error('symbol mapping unavailable');
  }
  const url = `${base}/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true`;
  const res = await fetchJson(
    fetchImpl,
    url,
    { headers: solPriceRequestHeaders() },
    SOL_PRICE_PROVIDER_TIMEOUT_MS,
    0
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!res.json || typeof res.json !== 'object' || Array.isArray(res.json)) {
    throw new Error('unexpected response');
  }

  const prices = {};
  for (const symbol of symbols) {
    const row = res.json[SOL_PRICE_COINGECKO_IDS[symbol]];
    const priceUsd = solPriceFinite(row?.usd, { positive: true });
    if (priceUsd === null) throw new Error(`missing ${symbol}`);
    prices[symbol] = {
      priceUsd: solPriceTrim(priceUsd),
      confUsd: null,
      publishTime: solPriceUnixSeconds(row?.last_updated_at),
      change24hPct: solPriceTrimOrNull(solPriceFinite(row?.usd_24h_change)),
      quoteVolume24h: null
    };
  }
  return prices;
}

async function solPriceFromPyth(fetchImpl, base, symbols) {
  const res = await fetchJson(
    fetchImpl,
    solPricePythUrl(symbols, base),
    { headers: solPriceRequestHeaders() },
    SOL_PRICE_PROVIDER_TIMEOUT_MS,
    0
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const { prices, missing } = parsePythLatest(res.json, symbols);
  if (missing.length) throw new Error(`missing ${missing.join(',')}`);
  return prices;
}

function solPriceNormalizeSymbols(input) {
  const rawList =
    typeof input === 'string'
      ? input.split(',')
      : Array.isArray(input)
        ? input
        : null;
  if (!rawList) throw new Error('symbols must be a comma-separated string or array');

  const symbols = [];
  const seen = new Set();
  for (const raw of rawList) {
    const symbol = String(raw ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]+$/.test(symbol) || !Object.hasOwn(SOL_PRICE_FEEDS, symbol)) {
      throw new Error(`Unsupported symbol: ${symbol || '(empty)'}`);
    }
    if (!seen.has(symbol)) {
      seen.add(symbol);
      symbols.push(symbol);
    }
  }
  if (symbols.length < 1 || symbols.length > SOL_PRICE_MAX_SYMBOLS) {
    throw new Error(`symbols must contain 1..${SOL_PRICE_MAX_SYMBOLS} supported tickers`);
  }
  return symbols;
}

export async function computeSolPrice(params = {}, ctx = {}) {
  params = params && typeof params === 'object' ? params : {};
  ctx = ctx && typeof ctx === 'object' ? ctx : {};
  const fetchImpl = makeFetch(ctx.fetchImpl);
  const env = ctx.env && typeof ctx.env === 'object' ? ctx.env : {};
  const requested =
    params.symbols === undefined || params.symbols === null || params.symbols === ''
      ? SOL_PRICE_DEFAULT_SYMBOLS
      : params.symbols;
  const symbols = solPriceNormalizeSymbols(requested);
  const warnings = [];

  try {
    const prices = await solPriceFromKraken(fetchImpl, CONFIG.krakenApi, symbols);
    return solPriceResponse('kraken', prices, warnings);
  } catch (error) {
    warnings.push(solPriceWarning('KRAKEN_UNAVAILABLE', error));
  }

  try {
    const prices = await solPriceFromHyperliquid(fetchImpl, CONFIG.hyperliquidApi, symbols);
    return solPriceResponse('hyperliquid', prices, warnings);
  } catch (error) {
    warnings.push(solPriceWarning('HYPERLIQUID_UNAVAILABLE', error));
  }

  try {
    const prices = await solPriceFromCoinGecko(fetchImpl, CONFIG.coingeckoApi, symbols);
    return solPriceResponse('coingecko', prices, warnings);
  } catch (error) {
    warnings.push(solPriceWarning('COINGECKO_UNAVAILABLE', error));
  }

  const pythBase = solPriceHttpBase(env.PYTH_HERMES_BASE, CONFIG.pythHermes);
  try {
    const prices = await solPriceFromPyth(fetchImpl, pythBase, symbols);
    return solPriceResponse('pyth-hermes', prices, warnings);
  } catch (error) {
    warnings.push(solPriceWarning('PYTH_UNAVAILABLE', error));
  }

  throw new Error(`All price sources failed: ${warnings.join('; ')}`);
}
