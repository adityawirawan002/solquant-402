/**
 * Machine-readable discovery surfaces: .well-known/x402, llms.txt, OpenAPI.
 * Every surface advertises BOTH settlement chains (Base Mainnet USDC
 * eip155:8453 and Solana Mainnet USDC), all twelve paid endpoints, and the
 * MCP discovery endpoint.
 */

import { CONFIG } from './x402.mjs';
import { ROUTE_LIST } from './routes.mjs';

const DISCOVERY_PREVIEW_BY_ROUTE = Object.freeze({
  'perps-hedge': '/preview/perps-hedge',
  'pmamm-quote': '/preview/pmamm',
  'pq-audit': '/preview/pq-audit',
  'swap-route': '/preview/swap-route',
  'token-safety': '/preview/token-safety',
  'token-verdict': '/preview/token-verdict',
  'wallet-risk': '/preview/wallet-risk',
  'smart-money': '/preview/smart-money',
  'web-extract': '/preview/web-extract',
  'polymarket-intel': '/preview/polymarket-intel',
  'github-intel': '/preview/github-intel',
  'sol-price': '/preview/sol-price'
});

function fullUrl(path, base = CONFIG.publicBaseUrl) {
  return `${base}${path}`;
}

function minimumPriceRoute() {
  return ROUTE_LIST.reduce(
    (min, route) => (route.priceAtomic < min.priceAtomic ? route : min),
    ROUTE_LIST[0]
  );
}

export function buildNetworks(feePayer = CONFIG.fallbackFeePayer) {
  return [
    {
      chain: 'solana',
      name: 'Solana Mainnet',
      network: CONFIG.networkV2,
      networkV1: CONFIG.networkV1,
      asset: CONFIG.asset,
      assetSymbol: 'USDC',
      assetDecimals: CONFIG.assetDecimals,
      payTo: CONFIG.payTo,
      feePayer,
      scheme: 'exact'
    },
    {
      chain: 'base',
      name: 'Base Mainnet',
      network: CONFIG.baseNetworkV2,
      networkV1: CONFIG.baseNetworkV1,
      asset: CONFIG.baseAsset,
      assetSymbol: 'USDC',
      assetDecimals: CONFIG.assetDecimals,
      payTo: CONFIG.basePayTo,
      extra: { ...CONFIG.baseAssetExtra },
      scheme: 'exact'
    }
  ];
}

export function buildDiscoveryManifest(baseUrl = CONFIG.publicBaseUrl, feePayer = CONFIG.fallbackFeePayer) {
  const minPrice = minimumPriceRoute();
  const endpoints = ROUTE_LIST.map((route) => ({
    id: route.id,
    name: route.title,
    method: route.method,
    url: fullUrl(route.path, baseUrl),
    previewUrl: fullUrl(DISCOVERY_PREVIEW_BY_ROUTE[route.id], baseUrl),
    description: route.description,
    price: { amountAtomic: String(route.priceAtomic), amountUsd: route.priceUsd, asset: CONFIG.asset },
    accepts: [
      {
        network: CONFIG.baseNetworkV2,
        asset: CONFIG.baseAsset,
        payTo: CONFIG.basePayTo,
        amountAtomic: String(route.priceAtomic)
      },
      {
        network: CONFIG.networkV2,
        asset: CONFIG.asset,
        payTo: CONFIG.payTo,
        amountAtomic: String(route.priceAtomic)
      }
    ],
    queryParams: route.query,
    outputExample: route.outputExample
  }));
  return {
    // x402scan /.well-known/x402 compatibility profile: version is 1 and
    // `resources` is a flat array of full endpoint URL strings.
    version: 1,
    x402Version: 2,
    kind: 'resource-server',
    name: 'SOLQUANT-402',
    description:
      'Dual-chain pay-per-call quantitative intelligence for Solana and Base: Jupiter Perps hedge sizing, exact Paradigm pm-AMM quotes, post-quantum account audits, live swap routing, SPL token safety, token verdicts, wallet risk, smart-money orderflow, SSRF-guarded web extraction, Polymarket signals, GitHub due diligence, and a live Kraken Spot/Hyperliquid/CoinGecko/Pyth crypto price oracle with x402 payment-flow health. 12 paid endpoints and 12 MCP tools; USDC on Base Mainnet and Solana Mainnet.',
    network: CONFIG.networkV2,
    networks: [CONFIG.networkV2, CONFIG.networkV1, CONFIG.baseNetworkV2, CONFIG.baseNetworkV1],
    networkDetails: buildNetworks(feePayer),
    asset: CONFIG.asset,
    assetSymbol: 'USDC',
    assetDecimals: CONFIG.assetDecimals,
    payTo: CONFIG.payTo,
    // Dual-chain payout identities. `alsoAccepts` mirrors the same information
    // in a flat list so Base USDC is discoverable next to Solana USDC.
    payToByChain: { solana: CONFIG.payTo, base: CONFIG.basePayTo },
    alsoAccepts: [
      {
        chain: 'base',
        network: CONFIG.baseNetworkV2,
        networkV1: CONFIG.baseNetworkV1,
        asset: CONFIG.baseAsset,
        assetSymbol: 'USDC',
        assetDecimals: CONFIG.assetDecimals,
        payTo: CONFIG.basePayTo,
        extra: { ...CONFIG.baseAssetExtra },
        scheme: 'exact'
      },
      {
        chain: 'solana',
        network: CONFIG.networkV2,
        networkV1: CONFIG.networkV1,
        asset: CONFIG.asset,
        assetSymbol: 'USDC',
        assetDecimals: CONFIG.assetDecimals,
        payTo: CONFIG.payTo,
        feePayer,
        scheme: 'exact'
      }
    ],
    facilitator: CONFIG.facilitator,
    feePayer,
    scheme: 'exact',
    maxTimeoutSeconds: CONFIG.maxTimeoutSeconds,
    endpointCount: ROUTE_LIST.length,
    minPrice: {
      amountAtomic: String(minPrice.priceAtomic),
      amountUsd: minPrice.priceUsd,
      asset: 'USDC'
    },
    headers: {
      paymentSignature: 'PAYMENT-SIGNATURE',
      legacyPayment: 'X-PAYMENT',
      paymentRequired: 'PAYMENT-REQUIRED',
      paymentResponse: 'PAYMENT-RESPONSE'
    },
    resources: endpoints.map((endpoint) => endpoint.url),
    endpoints,
    ownershipProofs: [],
    instructions:
      'GET any /x402/* URL without a PAYMENT-SIGNATURE header to receive HTTP 402 plus a base64 PAYMENT-REQUIRED challenge. Sign the exact x402 v2 requirement for Solana Mainnet USDC (solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp) or Base Mainnet USDC (eip155:8453), retry with PAYMENT-SIGNATURE, and read the JSON body. Free samples live under /preview/*; /mcp exposes tools/list and tools/call.',
    previews: [
      { url: fullUrl('/preview/pmamm', baseUrl), description: 'Free pm-AMM sample with preview:true' },
      { url: fullUrl('/preview/pq-audit', baseUrl), description: 'Free PQ audit sample' },
      { url: fullUrl('/preview/perps-hedge', baseUrl), description: 'Free perps hedge sample' },
      { url: fullUrl('/preview/swap-route', baseUrl), description: 'Free swap route sample' },
      { url: fullUrl('/preview/token-safety', baseUrl), description: 'Free token safety sample (JUP by default)' },
      { url: fullUrl('/preview/token-verdict', baseUrl), description: 'Free token verdict sample (JUP by default)' },
      { url: fullUrl('/preview/wallet-risk', baseUrl), description: 'Free wallet risk sample (merchant payTo)' },
      { url: fullUrl('/preview/smart-money', baseUrl), description: 'Free smart-money sample (JUP token mode)' },
      { url: fullUrl('/preview/web-extract', baseUrl), description: 'Deterministic web-extract sample (no network)' },
      { url: fullUrl('/preview/polymarket-intel', baseUrl), description: 'Deterministic Polymarket signal sample' },
      { url: fullUrl('/preview/github-intel', baseUrl), description: 'Deterministic GitHub due-diligence sample' },
      { url: fullUrl('/preview/sol-price', baseUrl), description: 'Free live 2-symbol spot price preview (SOL/BTC); /api/preview/sol-price is an alias' }
    ],
    mcp: {
      transport: 'http',
      method: 'POST',
      url: fullUrl('/mcp', baseUrl),
      protocolVersion: '2025-03-26',
      jsonrpc: '2.0',
      tools: [
        'perps_hedge',
        'pmamm_quote',
        'pq_audit',
        'swap_route',
        'token_safety',
        'token_verdict',
        'wallet_risk',
        'smart_money',
        'web_extract',
        'polymarket_intel',
        'github_intel',
        'sol_price'
      ],
      supports: ['initialize', 'tools/list', 'tools/call', 'ping']
    },
    discovery: {
      wellKnown: fullUrl('/.well-known/x402', baseUrl),
      llmsTxt: fullUrl('/llms.txt', baseUrl),
      openapi: fullUrl('/openapi.json', baseUrl),
      health: fullUrl('/api/health', baseUrl),
      mcp: fullUrl('/mcp', baseUrl)
    }
  };
}

export function buildLlmsTxt(baseUrl = CONFIG.publicBaseUrl) {
  const minPrice = minimumPriceRoute();
  const lines = [
    '# SOLQUANT-402',
    '',
    '> Dual-chain pay-per-call quantitative intelligence API for Solana and Base, priced in USDC via x402 v2 (v1 compatible) on Base Mainnet and Solana Mainnet.',
    '',
    '## Payment',
    `- Base network (v2): ${CONFIG.baseNetworkV2} · v1: ${CONFIG.baseNetworkV1}`,
    `- Base asset: USDC ${CONFIG.baseAsset} (6 decimals)`,
    `- Base payTo: ${CONFIG.basePayTo}`,
    `- Solana network (v2): ${CONFIG.networkV2} · v1: ${CONFIG.networkV1}`,
    `- Solana asset: USDC ${CONFIG.asset} (6 decimals)`,
    `- Solana payTo: ${CONFIG.payTo}`,
    `- Facilitator: ${CONFIG.facilitator}`,
    '- Send GET with header `PAYMENT-SIGNATURE: <base64 x402 payload>` (or legacy `X-PAYMENT`).',
    '- The payload network (`paymentPayload.network` or `paymentPayload.accepted.network`) selects Base or Solana verification and settlement.',
    '- No header returns HTTP 402 with a base64 `PAYMENT-REQUIRED` header (v2 Base + v2 Solana) and a body with v2 Base, v2 Solana, v1 Base and v1 Solana accepts.',
    '- The gateway verifies, runs the handler, then settles. Upstream failures are never charged.',
    '',
    `## Paid endpoints (${ROUTE_LIST.length})`,
    `- Minimum price: ${minPrice.priceUsd} USDC (${minPrice.priceAtomic} atomic).`,
    ...ROUTE_LIST.map((route) => `- GET ${fullUrl(route.path, baseUrl)} — ${route.priceUsd} — ${route.description}`),
    '',
    '## MCP discovery',
    `- POST ${fullUrl('/mcp', baseUrl)} — MCP 2025-03-26 JSON-RPC 2.0 (\`initialize\`, \`tools/list\`, \`tools/call\`, \`ping\`)`,
    '- Official MCP Registry: `org.dpdns.monis/solquant-402` · npm stdio bridge: `npx -y solquant-402-mcp`',
    `- A2A Protocol 0.3.0 Agent Card: GET ${fullUrl('/.well-known/agent-card.json', baseUrl)}`,
    '- Execution Rails (Zero-KYC, Non-Custodial):',
    '  - Solana Rug-Shield + Jupiter Ultra V2 (40 bps net): https://swap.monis.dpdns.org · MCP `https://swap.monis.dpdns.org/mcp` (`io.github.adityawirawan002/solana-rug-swap`) · CLI `npx @moni73/solana-rug-swap-mcp`',
    '  - AgentRoute 59-Chain Swap & Bridge (10 rails, 20-40 bps): https://route.monis.dpdns.org · MCP `https://route.monis.dpdns.org/mcp` (`io.github.adityawirawan002/agentroute`) · CLI `npx @moni73/swap-widget`',
    '  - Sharp Polymarket CLOB V2 & UMA OracleWatch (15/5 bps): https://sharp.monis.dpdns.org · MCP `https://sharp.monis.dpdns.org/mcp` (`io.github.adityawirawan002/sharp-polymarket`) · CLI `npx @moni73/sharp-poly-cli`',
    '- Tools: `perps_hedge`, `pmamm_quote`, `pq_audit`, `swap_route`, `token_safety`, `token_verdict`, `wallet_risk`, `smart_money`, `web_extract`, `polymarket_intel`, `github_intel`, `sol_price`',
    '',
    '## Free discovery',
    `- GET ${fullUrl('/', baseUrl)} — HTML landing page`,
    `- GET ${fullUrl('/.well-known/x402', baseUrl)} — x402 v2 discovery manifest`,
    `- GET ${fullUrl('/openapi.json', baseUrl)} — OpenAPI 3.1.0`,
    `- GET ${fullUrl('/api/health', baseUrl)} — health + live feePayer`,
    `- GET ${fullUrl('/preview/pmamm', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/pq-audit', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/perps-hedge', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/swap-route', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/token-safety', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/token-verdict', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/wallet-risk', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/smart-money', baseUrl)} — free sample`,
    `- GET ${fullUrl('/preview/web-extract', baseUrl)} — deterministic sample, no network`,
    `- GET ${fullUrl('/preview/polymarket-intel', baseUrl)} — deterministic sample`,
    `- GET ${fullUrl('/preview/github-intel', baseUrl)} — deterministic sample`,
    `- GET ${fullUrl('/preview/sol-price', baseUrl)} — live 2-symbol spot price preview (SOL/BTC); alias: ${fullUrl('/api/preview/sol-price', baseUrl)}`,
    '',
    '## Client example',
    '```js',
    "import { wrapFetchWithPayment } from '@x402/fetch';",
    "const paidFetch = wrapFetchWithPayment(fetch, wallet);",
    `const res = await paidFetch('${fullUrl('/x402/token-safety?mint=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', baseUrl)}');`,
    '```',
    '```sh',
    `curl -s '${fullUrl('/preview/token-safety', baseUrl)}' | jq '{riskScore, verdict, flags}'`,
    `curl -s -X POST '${fullUrl('/mcp', baseUrl)}' -H 'Content-Type: application/json' \\`,
    '  -d \'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\'',
    '```',
    '',
    'Zero API keys. Read-only data sources: Jupiter Perps, Jupiter Lite Swap, DexScreener, Polymarket Gamma/CLOB, GitHub REST, Kraken Spot, Hyperliquid Info, CoinGecko, Pyth Hermes, Solana public RPC, public web pages.',
    ''
  ];
  return lines.join('\n');
}

const REQUIRED_QUERY_PARAMS = Object.freeze({
  'wallet-risk': ['address'],
  'web-extract': ['url'],
  'github-intel': ['repo']
});

// `limit` has a different domain on the radar and prediction-market routes.
const ROUTE_SCHEMA_OVERRIDES = Object.freeze({
  'smart-money': {
    limit: { type: 'integer', minimum: 1, maximum: 10, default: 5 }
  },
  'polymarket-intel': {
    limit: { type: 'integer', minimum: 1, maximum: 25, default: 10 }
  }
});

function queryParameters(route) {
  const required = REQUIRED_QUERY_PARAMS[route.id] || [];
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
    address: {
      type: 'string',
      description: 'Base58 Solana public key or 0x EVM address',
      default: CONFIG.payTo
    },
    input: { type: 'string', enum: ['USDC'], default: 'USDC' },
    output: { type: 'string', enum: ['SOL', 'BTC', 'ETH'], default: 'SOL' },
    amountUsd: { type: 'number', minimum: 1, maximum: 1000000, default: 1000 },
    slippageBps: { type: 'integer', minimum: 1, maximum: 5000, default: 50 },
    wallet: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$' },
    mint: {
      type: 'string',
      pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$',
      default: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
    },
    symbol: {
      type: 'string',
      description: 'Ticker alternative to address: SOL, JUP, BONK, WIF, USDC, WETH, AERO, VIRTUAL, DEGEN'
    },
    chain: { type: 'string', enum: ['solana', 'base'] },
    limit: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
    url: {
      type: 'string',
      format: 'uri',
      description: 'Public http:// or https:// URL; private, loopback, link-local and .internal/.local targets are rejected'
    },
    maxChars: { type: 'integer', minimum: 100, maximum: 30000, default: 12000 },
    query: { type: 'string', maxLength: 200, description: 'Optional keyword filter' },
    minLiquidity: { type: 'number', minimum: 0, maximum: 1000000000, default: 5000 },
    repo: {
      type: 'string',
      pattern: '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$',
      description: 'Public GitHub repository in owner/name form'
    },
    symbols: {
      type: 'string',
      pattern: '^[A-Za-z0-9]+(?:,[A-Za-z0-9]+){0,9}$',
      default: 'SOL,BTC,ETH,JUP,BONK,WIF',
      description: 'Comma-separated tickers (max 10): SOL, BTC, ETH, JUP, BONK, WIF, USDC, LINK, ARB, AVAX'
    }
  };
  return Object.keys(route.query).map((name) => ({
    name,
    in: 'query',
    required: required.includes(name),
    description: route.query[name],
    schema: ROUTE_SCHEMA_OVERRIDES[route.id]?.[name] || schemaMap[name] || { type: 'string' }
  }));
}

export function buildOpenApi(baseUrl = CONFIG.publicBaseUrl) {
  const minPrice = minimumPriceRoute();
  const paths = {};
  for (const route of ROUTE_LIST) {
    paths[route.path] = {
      get: {
        operationId: route.id.replace(/-/g, '_'),
        summary: route.title,
        description: `${route.description} Price: ${route.priceUsd} USDC (${route.priceAtomic} atomic) on Base Mainnet or Solana Mainnet.`,
        security: [],
        'x-payment-info': {
          protocols: [
            {
              x402: {
                version: 2,
                scheme: 'exact',
                networks: [CONFIG.networkV2, CONFIG.baseNetworkV2]
              }
            }
          ],
          price: {
            mode: 'fixed',
            currency: 'USD',
            amount: (route.priceAtomic / 1e6).toFixed(6)
          }
        },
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
  paths['/mcp'] = {
    post: {
      operationId: 'mcp_jsonrpc',
      summary: 'MCP JSON-RPC 2.0 discovery endpoint',
      security: [],
      description:
        `MCP 2025-03-26 JSON-RPC 2.0 endpoint. Supports initialize, tools/list, tools/call and ping for all ${ROUTE_LIST.length} SOLQUANT-402 tools.`,
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } }
      },
      responses: {
        200: {
          description: 'JSON-RPC response (single object or batch array)',
          content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } }
        },
        400: { description: 'JSON-RPC parse or invalid-request error' },
        405: { description: 'Method not allowed; POST only' }
      }
    }
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'SOLQUANT-402',
      version: CONFIG.version,
      description:
        'Dual-chain x402 v2 + v1 USDC pay-per-call quantitative intelligence gateway (Base Mainnet eip155:8453 + Solana Mainnet) with token verdicts, wallet risk, smart-money orderflow, web extraction, Polymarket signals, GitHub due diligence, a live Kraken Spot/Hyperliquid/CoinGecko/Pyth crypto price oracle and an MCP JSON-RPC discovery endpoint. Zero API keys. Companion non-custodial execution rails: Solana Rug-Shield + Jupiter Ultra V2 (https://swap.monis.dpdns.org, npx @moni73/solana-rug-swap-mcp), 59-chain AgentRoute swap/bridge (https://route.monis.dpdns.org, npx @moni73/swap-widget), and Polymarket CLOB V2 Sharp terminal (https://sharp.monis.dpdns.org, npx @moni73/sharp-poly-cli).',
      'x-guidance':
        'GET any /x402/* path without PAYMENT-SIGNATURE to receive HTTP 402 with a base64 PAYMENT-REQUIRED challenge advertising exact USDC payment on Solana Mainnet (solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp) and Base Mainnet (eip155:8453). Pay, then retry the same URL with PAYMENT-SIGNATURE. Every route accepts optional query parameters shown in the operation. Free previews: /preview/perps-hedge, /preview/pmamm, /preview/pq-audit, /preview/swap-route, /preview/token-safety, /preview/token-verdict, /preview/wallet-risk, /preview/smart-money, /preview/web-extract, /preview/polymarket-intel, /preview/github-intel, /preview/sol-price. MCP tools are listed at POST /mcp with tools/list.',
      contact: {
        name: 'SOLQUANT-402',
        url: 'https://x402.monis.dpdns.org',
        email: 'tonicaeleana20071994@outlook.com'
      },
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
      networks: [CONFIG.networkV2, CONFIG.baseNetworkV2],
      alsoAccepts: [
        {
          network: CONFIG.baseNetworkV2,
          legacyNetwork: CONFIG.baseNetworkV1,
          asset: CONFIG.baseAsset,
          payTo: CONFIG.basePayTo,
          extra: { ...CONFIG.baseAssetExtra }
        }
      ],
      facilitator: CONFIG.facilitator,
      minPrice: {
        amountAtomic: String(minPrice.priceAtomic),
        amountUsd: minPrice.priceUsd,
        asset: 'USDC'
      },
      scheme: 'exact'
    }
  };
}
