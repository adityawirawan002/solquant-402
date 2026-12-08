/**
 * Machine-readable discovery surfaces: .well-known/x402, llms.txt, OpenAPI.
 */

import { CONFIG } from './x402.mjs';
import { ROUTE_LIST } from './routes.mjs';

function fullUrl(path, base = CONFIG.publicBaseUrl) {
  return `${base}${path}`;
}

export function buildDiscoveryManifest(baseUrl = CONFIG.publicBaseUrl, feePayer = CONFIG.fallbackFeePayer) {
  return {
    version: 2,
    x402Version: 2,
    kind: 'resource-server',
    name: 'SOLQUANT-402',
    description:
      'Pay-per-call quantitative intelligence for Solana: Jupiter Perps hedge sizing, exact Paradigm pm-AMM quotes, post-quantum account audits, and live swap routing. USDC on Solana Mainnet.',
    network: CONFIG.networkV2,
    networks: [CONFIG.networkV2, CONFIG.networkV1],
    asset: CONFIG.asset,
    assetSymbol: 'USDC',
    assetDecimals: 6,
    payTo: CONFIG.payTo,
    facilitator: CONFIG.facilitator,
    feePayer,
    scheme: 'exact',
    maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
    headers: {
      paymentSignature: 'PAYMENT-SIGNATURE',
      legacyPayment: 'X-PAYMENT',
      paymentRequired: 'PAYMENT-REQUIRED',
      paymentResponse: 'PAYMENT-RESPONSE'
    },
    resources: ROUTE_LIST.map((route) => ({
      id: route.id,
      name: route.title,
      method: route.method,
      url: fullUrl(route.path, baseUrl),
      description: route.description,
      price: { amountAtomic: String(route.priceAtomic), amountUsd: route.priceUsd, asset: CONFIG.asset },
      queryParams: route.query,
      outputExample: route.outputExample
    })),
    previews: [
      { url: fullUrl('/preview/pmamm', baseUrl), description: 'Free pm-AMM sample with preview:true' },
      { url: fullUrl('/preview/pq-audit', baseUrl), description: 'Free PQ audit sample' },
      { url: fullUrl('/preview/perps-hedge', baseUrl), description: 'Free perps hedge sample' }
    ],
    discovery: {
      wellKnown: fullUrl('/.well-known/x402', baseUrl),
      llmsTxt: fullUrl('/llms.txt', baseUrl),
      openapi: fullUrl('/openapi.json', baseUrl),
      health: fullUrl('/api/health', baseUrl)
    }
  };
}

export function buildLlmsTxt(baseUrl = CONFIG.publicBaseUrl) {
  const lines = [
    '# SOLQUANT-402',
    '',
    '> Pay-per-call quantitative intelligence API for Solana Mainnet, priced in USDC via x402 v2 (v1 compatible).',
    '',
    '## Payment',
    `- Network (v2): ${CONFIG.networkV2}`,
    `- Network (v1): ${CONFIG.networkV1}`,
    `- Asset: USDC ${CONFIG.asset} (6 decimals)`,
    `- payTo: ${CONFIG.payTo}`,
    `- Facilitator: ${CONFIG.facilitator}`,
    '- Send GET with header `PAYMENT-SIGNATURE: <base64 x402 payload>` (or legacy `X-PAYMENT`).',
    '- No header returns HTTP 402 with a base64 `PAYMENT-REQUIRED` header and a v1+v2 `accepts` body.',
    '- The gateway verifies, runs the handler, then settles. Upstream failures are never charged.',
    '',
    '## Paid endpoints',
    ...ROUTE_LIST.map((route) => `- GET ${fullUrl(route.path, baseUrl)} — ${route.priceUsd} — ${route.description}`),
    '',
    '## Free discovery',
    `- GET ${fullUrl('/', baseUrl)} — HTML landing page`,
    `- GET ${fullUrl('/.well-known/x402', baseUrl)} — x402 v2 discovery manifest`,
    `- GET ${fullUrl('/openapi.json', baseUrl)} — OpenAPI 3.1.0`,
    `- GET ${fullUrl('/api/health', baseUrl)} — health + live feePayer`,
    `- GET ${fullUrl('/preview/pmamm', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/pq-audit', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/perps-hedge', baseUrl)} — free sample`,
    '',
    '## Client example',
    '```js',
    "import { wrapFetchWithPayment } from '@x402/fetch';",
    "const paidFetch = wrapFetchWithPayment(fetch, wallet);",
    `const res = await paidFetch('${fullUrl('/x402/pmamm-quote?p=0.35&L=100000', baseUrl)}');`,
    '```',
    '```sh',
    `curl -s '${fullUrl('/x402/pmamm-quote?p=0.35', baseUrl)}' | jq .`,
    '```',
    '',
    'Zero API keys. Read-only data sources: Jupiter Perps, Jupiter Lite Swap, Polymarket Gamma, Solana public RPC.',
    ''
  ];
  return lines.join('\n');
}

function queryParameters(route) {
  const schemaMap = {
    asset: { type: 'string', enum: ['SOL', 'BTC', 'ETH'], default: 'SOL' },
    side: { type: 'string', enum: ['long', 'short'], default: 'long' },
    collateral: { type: 'number', minimum: 50, maximum: 10000000, default: 2500 },
    leverage: { type: 'number', minimum: 1.1, maximum: 20, default: 10 },
    holdDays: { type: 'number', minimum: 0.25, maximum: 90, default: 7 },
    hedgePct: { type: 'number', minimum: 0, maximum: 50, default: 12 },
    p: { type: 'number', minimum: 0.01, maximum: 0.99, default: 0.35 },
    L: { type: 'number', minimum: 100, maximum: 1000000000, default: 100000 },
    tradeUsd: { type: 'number', minimum: 1, maximum: 1000000, default: 2500 },
    tauDays: { type: 'number', minimum: 0.01, maximum: 365, default: 7 },
    totalDays: { type: 'number', minimum: 0.01, maximum: 3650, default: 30 },
    address: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$', default: CONFIG.payTo },
    input: { type: 'string', enum: ['USDC'], default: 'USDC' },
    output: { type: 'string', enum: ['SOL', 'BTC', 'ETH'], default: 'SOL' },
    amountUsd: { type: 'number', minimum: 1, maximum: 1000000, default: 1000 },
    slippageBps: { type: 'integer', minimum: 1, maximum: 5000, default: 50 },
    wallet: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$' }
  };
  return Object.keys(route.query).map((name) => ({
    name,
    in: 'query',
    required: false,
    description: route.query[name],
    schema: schemaMap[name] || { type: 'string' }
  }));
}

export function buildOpenApi(baseUrl = CONFIG.publicBaseUrl) {
  const paths = {};
  for (const route of ROUTE_LIST) {
    paths[route.path] = {
      get: {
        operationId: route.id.replace(/-/g, '_'),
        summary: route.title,
        description: `${route.description} Price: ${route.priceUsd} USDC (${route.priceAtomic} atomic).`,
        parameters: queryParameters(route),
        responses: {
          200: {
            description: 'Settled response with a base64 PAYMENT-RESPONSE settlement receipt',
            headers: {
              'PAYMENT-RESPONSE': { schema: { type: 'string' }, description: 'Base64 settlement receipt' },
              'X-PAYMENT-RESPONSE': { schema: { type: 'string' }, description: 'Legacy settlement receipt' }
            },
            content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } }
          },
          400: {
            description: 'Invalid query parameters — rejected before any charge',
            content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string' } } } } }
          },
          402: {
            description: 'Payment required or payment rejected',
            headers: {
              'PAYMENT-REQUIRED': { schema: { type: 'string' }, description: 'Base64 x402 v2 challenge' },
              'Access-Control-Expose-Headers': { schema: { type: 'string' } }
            },
            content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } }
          },
          502: {
            description: 'Upstream data provider failed before settlement — caller was not charged'
          }
        }
      }
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'SOLQUANT-402',
      version: CONFIG.version,
      description:
        'x402 v2 + v1 Solana Mainnet USDC pay-per-call quantitative intelligence gateway. Zero API keys.',
      license: { name: 'MIT' }
    },
    servers: [{ url: baseUrl, description: 'Cloudflare Workers production' }],
    paths,
    components: {
      securitySchemes: {
        x402: {
          type: 'apiKey',
          in: 'header',
          name: 'PAYMENT-SIGNATURE',
          description: 'Base64-encoded x402 payment payload. Legacy clients may use X-PAYMENT.'
        }
      }
    },
    'x-x402': {
      x402Version: 2,
      network: CONFIG.networkV2,
      legacyNetwork: CONFIG.networkV1,
      asset: CONFIG.asset,
      payTo: CONFIG.payTo,
      facilitator: CONFIG.facilitator,
      scheme: 'exact'
    }
  };
}
