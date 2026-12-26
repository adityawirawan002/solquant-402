/**
 * x402 v2 + v1 protocol core for SOLQUANT-402.
 *
 * Pure Web/Worker APIs only. No Node built-ins, no npm dependencies, and no
 * dynamic import(). Outbound fetch is always invoked through a wrapper so a
 * bare global fetch is never bound to an object (which throws
 * "Illegal invocation" on Cloudflare Workers).
 */

export const CONFIG = Object.freeze({
  service: 'solquant-402',
  version: '1.3.0',
  name: 'SOLQUANT-402',
  publicBaseUrl: 'https://x402.monis.dpdns.org',
  // Solana Mainnet USDC (v2 CAIP-2 + v1 legacy identifier)
  networkV2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  networkV1: 'solana',
  asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  assetSymbol: 'USDC',
  assetDecimals: 6,
  payTo: 'AWLoj1kvKdq5BGWVa4BVhUyyp7RUpwYDBS6sfUdHa8DA',
  // Base Mainnet USDC (v2 CAIP-2 + v1 legacy identifier)
  baseNetworkV2: 'eip155:8453',
  baseNetworkV1: 'base',
  baseAsset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  basePayTo: '0x9FEBfE0faE405d8A150E4734bf65B02565B28D3C',
  baseAssetExtra: Object.freeze({ name: 'USD Coin', version: '2' }),
  facilitator: 'https://facilitator.payai.network',
  fallbackFeePayer: 'CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww',
  feePayerTtlMs: 5 * 60 * 1000,
  maxTimeoutSeconds: 120,
  solanaRpcPrimary: 'https://solana-rpc.publicnode.com',
  solanaRpcAlt: 'https://solana.publicnode.com',
  solanaRpcPocket: 'https://solana.api.pocket.network',
  solanaRpcFallback: 'https://api.mainnet-beta.solana.com',
  solanaRpcTertiary: 'https://solana-mainnet.gateway.tatum.io',
  jupiterHoldings: 'https://lite-api.jup.ag/ultra/v1/holdings',
  jupiterWalletTxs: 'https://lite-api.jup.ag/ultra/v1/transactions',
  jupiterSwap: 'https://lite-api.jup.ag/swap/v1',
  jupiterPerps: 'https://perps-api.jup.ag/v1',
  dexscreener: 'https://api.dexscreener.com/latest/dex/tokens',
  polymarketGamma: 'https://gamma-api.polymarket.com',
  polymarketClob: 'https://clob.polymarket.com',
  githubApi: 'https://api.github.com',
  krakenApi: 'https://api.kraken.com',
  hyperliquidApi: 'https://api.hyperliquid.xyz',
  coingeckoApi: 'https://api.coingecko.com',
  pythHermes: 'https://hermes.pyth.network',
  tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022Program: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
});

export const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, PAYMENT-SIGNATURE, X-PAYMENT, Authorization',
  'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE',
  'X-Content-Type-Options': 'nosniff'
});

let feePayerCache = { value: null, expiresAt: 0 };

/** Test hook: clear the module-level /supported cache. */
export function resetFeePayerCache() {
  feePayerCache = { value: null, expiresAt: 0 };
}

/** Always call fetch through a fresh wrapper; never bind the global. */
export function makeFetch(fetchImpl) {
  if (typeof fetchImpl === 'function') {
    return (...args) => fetchImpl(...args);
  }
  return (...args) => globalThis.fetch(...args);
}

/** UTF-8 -> base64 using Web btoa over bytes (Worker-safe, no Buffer). */
export function base64EncodeUtf8(text) {
  const bytes = new TextEncoder().encode(String(text));
  let binary = '';
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** base64 -> UTF-8 using Web atob (Worker-safe, no Buffer). */
export function base64DecodeUtf8(value) {
  const binary = atob(String(value).trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function base64Json(value) {
  return base64EncodeUtf8(JSON.stringify(value));
}

export function decodeJsonBase64(value) {
  const text = base64DecodeUtf8(value);
  return JSON.parse(text);
}

export function withCors(headers = {}) {
  return { ...CORS_HEADERS, ...headers };
}

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: withCors({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers
    })
  });
}

export function textResponse(body, status = 200, contentType = 'text/plain; charset=utf-8', headers = {}) {
  return new Response(body, {
    status,
    headers: withCors({ 'Content-Type': contentType, ...headers })
  });
}

export function preflightResponse(headers = {}) {
  return new Response(null, { status: 204, headers: withCors({ 'Cache-Control': 'no-store', ...headers }) });
}

async function fetchTextWithTimeout(fetchImpl, url, init = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    // Keep the timeout armed through body consumption as well as headers.
    const text = await response.text();
    return { response, text };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(fetchImpl, url, init = {}, timeoutMs = 8000, retries = 1) {
  let response;
  let text = '';
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    ({ response, text } = await fetchTextWithTimeout(fetchImpl, url, init, timeoutMs));
    // One short retry for transient rate limits / upstream 5xx.
    if ((response.status === 429 || response.status >= 500) && attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, 220));
      continue;
    }
    break;
  }
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, status: response.status, ok: response.ok, json, text };
}

export async function fetchText(fetchImpl, url, init = {}, timeoutMs = 8000) {
  const { response, text } = await fetchTextWithTimeout(fetchImpl, url, init, timeoutMs);
  return { response, status: response.status, ok: response.ok, text };
}

function extractFeePayer(supported) {
  const kinds = Array.isArray(supported?.kinds) ? supported.kinds : [];
  const exactV2 = kinds.find(
    (kind) =>
      kind &&
      kind.x402Version === 2 &&
      kind.scheme === 'exact' &&
      kind.network === CONFIG.networkV2 &&
      typeof kind.extra?.feePayer === 'string'
  );
  if (exactV2) return exactV2.extra.feePayer;
  const exactV1 = kinds.find(
    (kind) =>
      kind &&
      kind.x402Version === 1 &&
      kind.scheme === 'exact' &&
      kind.network === CONFIG.networkV1 &&
      typeof kind.extra?.feePayer === 'string'
  );
  if (exactV1) return exactV1.extra.feePayer;
  return null;
}

/**
 * Query PayAI /supported with a 5-minute TTL cache. Any network or parse
 * failure falls back to the known-good fee payer rather than failing a sale.
 */
export async function getFeePayer(fetchImpl, options = {}) {
  const now = Date.now();
  if (!options.force && feePayerCache.value && feePayerCache.expiresAt > now) {
    return { feePayer: feePayerCache.value, source: 'cache', stale: false };
  }
  const doFetch = makeFetch(fetchImpl);
  try {
    const { ok, json } = await fetchJson(doFetch, `${CONFIG.facilitator}/supported`, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': `solquant-402/${CONFIG.version}` }
    }, 5000);
    const feePayer = ok ? extractFeePayer(json) : null;
    if (feePayer) {
      feePayerCache = { value: feePayer, expiresAt: now + CONFIG.feePayerTtlMs };
      return { feePayer, source: 'live', stale: false };
    }
  } catch {
    // Fall through to the static fallback.
  }
  return {
    feePayer: feePayerCache.value || CONFIG.fallbackFeePayer,
    source: feePayerCache.value ? 'stale-cache' : 'fallback',
    stale: true
  };
}

/** Fields live Bazaar entries carry inside `accepts[].extra`. `extra` is a
 * free-form map in x402 v2, so strict v2 clients ignore these v1-style display
 * fields while v1-style indexers can still read resource/description/mimeType. */
function v2Extra(route, url, base = {}) {
  return {
    ...base,
    mimeType: 'application/json',
    resource: String(url),
    description: route.description
  };
}

export function buildV2Accept(route, url, feePayer, chain = 'solana') {
  if (chain === 'base') {
    return {
      scheme: 'exact',
      network: CONFIG.baseNetworkV2,
      amount: String(route.priceAtomic),
      asset: CONFIG.baseAsset,
      payTo: CONFIG.basePayTo,
      maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
      extra: v2Extra(route, url, { ...CONFIG.baseAssetExtra })
    };
  }
  return {
    scheme: 'exact',
    network: CONFIG.networkV2,
    amount: String(route.priceAtomic),
    asset: CONFIG.asset,
    payTo: CONFIG.payTo,
    maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
    extra: v2Extra(route, url, { feePayer })
  };
}

export function buildV1Accept(route, url, feePayer, chain = 'solana') {
  if (chain === 'base') {
    return {
      scheme: 'exact',
      network: CONFIG.baseNetworkV1,
      maxAmountRequired: String(route.priceAtomic),
      resource: String(url),
      description: route.description,
      mimeType: 'application/json',
      payTo: CONFIG.basePayTo,
      maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
      asset: CONFIG.baseAsset,
      extra: { ...CONFIG.baseAssetExtra }
    };
  }
  return {
    scheme: 'exact',
    network: CONFIG.networkV1,
    maxAmountRequired: String(route.priceAtomic),
    resource: String(url),
    description: route.description,
    mimeType: 'application/json',
    payTo: CONFIG.payTo,
    maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
    asset: CONFIG.asset,
    extra: { feePayer }
  };
}

/**
 * Body order is explicit: v2 Base, v2 Solana, v1 Base, v1 Solana. The v2
 * entries also carry v1-style display fields so older indexers can read them.
 */
export function buildPaymentRequiredBody(route, url, feePayer) {
  const baseV2 = buildV2Accept(route, url, feePayer, 'base');
  const solV2 = buildV2Accept(route, url, feePayer, 'solana');
  return {
    x402Version: 2,
    error: 'PAYMENT-SIGNATURE header is required',
    accepts: [
      {
        ...baseV2,
        maxAmountRequired: String(route.priceAtomic),
        resource: String(url),
        description: route.description,
        mimeType: 'application/json'
      },
      {
        ...solV2,
        maxAmountRequired: String(route.priceAtomic),
        resource: String(url),
        description: route.description,
        mimeType: 'application/json'
      },
      buildV1Accept(route, url, feePayer, 'base'),
      buildV1Accept(route, url, feePayer, 'solana')
    ]
  };
}

/**
 * The base64 PAYMENT-REQUIRED header advertises both v2 networks. Solana stays
 * first for existing Solana-only clients; Base is additive.
 */
export function buildPaymentRequiredHeader(route, url, feePayer, queryParams = {}) {
  // Bazaar schema is generated from the route's declared query params so the
  // advertised JSON Schema and the echoed example stay in lockstep.
  const queryParamSchema = {};
  for (const [name, value] of Object.entries(route.bazaar?.queryParams || {})) {
    queryParamSchema[name] = {
      type: 'string',
      description: route.query?.[name] || `Example: ${value}`
    };
  }
  return {
    x402Version: 2,
    error: 'PAYMENT-SIGNATURE header is required',
    resource: {
      url: String(url),
      description: route.description,
      mimeType: 'application/json',
      serviceName: 'SOLQUANT-402',
      tags: ['solana', 'quant', 'defi', 'x402']
    },
    accepts: [buildV2Accept(route, url, feePayer, 'solana'), buildV2Accept(route, url, feePayer, 'base')],
    extensions: {
      bazaar: {
        info: {
          input: {
            type: 'http',
            method: 'GET',
            queryParams
          },
          output: {
            type: 'json',
            example: route.outputExample || { ok: true }
          }
        },
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: {
            input: {
              type: 'object',
              properties: {
                type: { type: 'string', const: 'http' },
                method: { type: 'string', enum: ['GET'] },
                queryParams: {
                  type: 'object',
                  properties: queryParamSchema,
                  additionalProperties: false
                }
              },
              required: ['type', 'method'],
              additionalProperties: false
            },
            output: {
              type: 'object',
              properties: {
                type: { type: 'string', const: 'json' },
                example: { type: 'object' }
              },
              required: ['type']
            }
          },
          required: ['input']
        }
      }
    }
  };
}

/** Normalize a payment payload network to the chain we must verify against. */
export function normalizePaymentNetwork(paymentPayload) {
  const raw = paymentPayload?.network ?? paymentPayload?.accepted?.network ?? null;
  if (raw === null || raw === undefined) return null;
  const value = String(raw).trim().toLowerCase();
  if (value === 'base' || value === CONFIG.baseNetworkV2) return 'base';
  if (value === 'solana' || value.startsWith('solana:')) return 'solana';
  return null;
}

export function paymentRequirementsFor(route, url, version, feePayer, chain = 'solana') {
  if (chain === 'base') {
    if (version === 1) {
      return {
        scheme: 'exact',
        network: CONFIG.baseNetworkV1,
        maxAmountRequired: String(route.priceAtomic),
        resource: String(url),
        description: route.description,
        mimeType: 'application/json',
        payTo: CONFIG.basePayTo,
        maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
        asset: CONFIG.baseAsset,
        extra: { ...CONFIG.baseAssetExtra }
      };
    }
    // Strict v2 shape: no v1-only resource/description/maxAmountRequired.
    return {
      scheme: 'exact',
      network: CONFIG.baseNetworkV2,
      amount: String(route.priceAtomic),
      asset: CONFIG.baseAsset,
      payTo: CONFIG.basePayTo,
      maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
      extra: v2Extra(route, url, { ...CONFIG.baseAssetExtra })
    };
  }
  if (version === 1) {
    return {
      scheme: 'exact',
      network: CONFIG.networkV1,
      maxAmountRequired: String(route.priceAtomic),
      resource: String(url),
      description: route.description,
      mimeType: 'application/json',
      payTo: CONFIG.payTo,
      maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
      asset: CONFIG.asset,
      extra: { feePayer }
    };
  }
  // x402 v2 PaymentRequirements is exactly the challenge accept shape. Extra
  // v1-only fields here would fail strict facilitator schema validation.
  return {
    scheme: 'exact',
    network: CONFIG.networkV2,
    amount: String(route.priceAtomic),
    asset: CONFIG.asset,
    payTo: CONFIG.payTo,
    maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
    extra: v2Extra(route, url, { feePayer })
  };
}

export function challengeResponse(route, url, feePayer, queryParams = {}) {
  const header = base64Json(buildPaymentRequiredHeader(route, url, feePayer, queryParams));
  const body = buildPaymentRequiredBody(route, url, feePayer);
  return jsonResponse(body, 402, {
    'PAYMENT-REQUIRED': header,
    'Cache-Control': 'no-store'
  });
}

function paymentErrorResponse(message, extra = {}) {
  return jsonResponse(
    {
      x402Version: 2,
      error: message,
      ...extra
    },
    402
  );
}

function paymentVersionFromHeader(headerName, payload) {
  if (headerName === 'X-PAYMENT') return 1;
  if (payload && Number(payload.x402Version) === 1) return 1;
  return 2;
}

/**
 * Full paid lifecycle: verify -> execute handler -> settle. The handler runs
 * before settlement so an upstream failure never charges the caller.
 */
export async function handlePaidRequest(request, route, url, env, opts = {}) {
  const fetchImpl = makeFetch(opts.fetchImpl);
  const signatureHeader = request.headers.get('PAYMENT-SIGNATURE');
  const legacyHeader = request.headers.get('X-PAYMENT');
  const rawPayment = signatureHeader || legacyHeader;

  if (!rawPayment) {
    const fee = await getFeePayer(fetchImpl);
    const actual = Object.fromEntries(new URL(url).searchParams.entries());
    const queryParams = Object.keys(actual).length ? actual : route.bazaar?.queryParams || {};
    return challengeResponse(route, url, fee.feePayer, queryParams);
  }

  let paymentPayload;
  try {
    paymentPayload = decodeJsonBase64(rawPayment);
  } catch {
    return paymentErrorResponse('Malformed payment payload: expected base64-encoded JSON');
  }
  if (!paymentPayload || typeof paymentPayload !== 'object') {
    return paymentErrorResponse('Malformed payment payload: expected a JSON object');
  }

  const version = paymentVersionFromHeader(signatureHeader ? 'PAYMENT-SIGNATURE' : 'X-PAYMENT', paymentPayload);
  // Select the chain from the signed payload itself. Missing/unknown networks
  // keep the historical Solana default so existing clients do not regress.
  const chain = normalizePaymentNetwork(paymentPayload) || 'solana';
  const fee = await getFeePayer(fetchImpl);
  const requirements = paymentRequirementsFor(route, url, version, fee.feePayer, chain);

  let verify;
  try {
    verify = await fetchJson(
      fetchImpl,
      `${CONFIG.facilitator}/verify`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': `solquant-402/${CONFIG.version}` },
        body: JSON.stringify({ x402Version: version, paymentPayload, paymentRequirements: requirements })
      },
      10000
    );
  } catch (error) {
    return paymentErrorResponse(`Facilitator verify failed: ${error?.message || 'network error'}`);
  }
  if (!verify.ok || !verify.json || verify.json.isValid !== true) {
    const reason = verify.json?.invalidReason || verify.json?.error || `facilitator verify returned HTTP ${verify.status}`;
    return paymentErrorResponse(`Payment rejected: ${reason}`, {
      invalidReason: reason,
      accepts: buildPaymentRequiredBody(route, url, fee.feePayer).accepts
    });
  }

  let params;
  try {
    params = opts.params || route.parseQuery(url.searchParams);
  } catch (error) {
    return jsonResponse({ ok: false, error: error?.message || 'Invalid query parameters' }, 400);
  }

  let result;
  try {
    result = await route.handler(params, {
      env,
      url,
      request,
      fetchImpl,
      preview: false
    });
  } catch (error) {
    return jsonResponse(
      {
        ok: false,
        error: 'Upstream data provider failed before settlement; caller was not charged',
        detail: error?.message || String(error),
        charged: false
      },
      502
    );
  }

  let settle;
  try {
    settle = await fetchJson(
      fetchImpl,
      `${CONFIG.facilitator}/settle`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': `solquant-402/${CONFIG.version}` },
        body: JSON.stringify({ x402Version: version, paymentPayload, paymentRequirements: requirements })
      },
      12000
    );
  } catch (error) {
    return paymentErrorResponse(`Facilitator settle failed: ${error?.message || 'network error'}`, {
      charged: false
    });
  }
  if (!settle.ok || !settle.json || settle.json.success !== true) {
    const reason = settle.json?.errorReason || settle.json?.error || `facilitator settle returned HTTP ${settle.status}`;
    return paymentErrorResponse(`Settlement failed: ${reason}`, {
      settlementFailure: reason,
      charged: false
    });
  }

  const receiptNetwork = chain === 'base'
    ? (version === 1 ? CONFIG.baseNetworkV1 : CONFIG.baseNetworkV2)
    : (version === 1 ? CONFIG.networkV1 : CONFIG.networkV2);
  const receipt = {
    success: true,
    x402Version: version,
    network: receiptNetwork,
    transaction: settle.json.transaction || null,
    payer: settle.json.payer || paymentPayload?.payload?.payer || null,
    amount: String(route.priceAtomic),
    asset: chain === 'base' ? CONFIG.baseAsset : CONFIG.asset,
    payTo: chain === 'base' ? CONFIG.basePayTo : CONFIG.payTo,
    settledAt: new Date().toISOString()
  };
  const receiptHeader = base64Json(receipt);

  return jsonResponse(
    {
      ...result,
      payment: {
        settled: true,
        x402Version: version,
        network: receipt.network,
        chain,
        transaction: receipt.transaction,
        payer: receipt.payer,
        amountAtomic: String(route.priceAtomic),
        amountUsd: route.priceUsd
      }
    },
    200,
    {
      'PAYMENT-RESPONSE': receiptHeader,
      'X-PAYMENT-RESPONSE': receiptHeader,
      'Cache-Control': 'no-store'
    }
  );
}
