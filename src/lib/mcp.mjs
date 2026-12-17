/**
 * MCP 2025-03-26 JSON-RPC 2.0 discovery endpoint for POST /mcp.
 *
 * This is a stateless discovery surface: it advertises every SOLQUANT-402
 * tool with its exact x402 URL, price and input schema, and explains how to
 * call it. It never proxies a paid call, so it needs no session state and
 * no extra dependencies.
 */

import { CONFIG } from './x402.mjs';
import { ROUTES } from './routes.mjs';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_INFO = Object.freeze({ name: 'solquant-402', version: CONFIG.version });

const MCP_PREVIEW_BY_ROUTE = Object.freeze({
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

function buildToolMeta(routePath) {
  const route = ROUTES[routePath];
  const preview = MCP_PREVIEW_BY_ROUTE[route.id];
  return {
    'solquant/priceAtomic': String(route.priceAtomic),
    'solquant/priceUsd': route.priceUsd,
    'solquant/x402Url': `${CONFIG.publicBaseUrl}${route.path}`,
    'solquant/previewUrl': `${CONFIG.publicBaseUrl}${preview}`,
    'solquant/method': 'GET',
    'solquant/accepts': {
      base: {
        network: CONFIG.baseNetworkV2,
        networkV1: CONFIG.baseNetworkV1,
        asset: CONFIG.baseAsset,
        payTo: CONFIG.basePayTo,
        amountAtomic: String(route.priceAtomic),
        priceUsd: route.priceUsd
      },
      solana: {
        network: CONFIG.networkV2,
        networkV1: CONFIG.networkV1,
        asset: CONFIG.asset,
        payTo: CONFIG.payTo,
        amountAtomic: String(route.priceAtomic),
        priceUsd: route.priceUsd
      }
    }
  };
}

export const MCP_TOOLS = Object.freeze([
  Object.freeze({
    name: "perps_hedge",
    title: "Perps Hedge",
    description: "Optimal binary catalyst hedge for a Jupiter Perps SOL/BTC/ETH position, with exact liquidation rail and JLP carry. Paid x402 endpoint: /x402/perps-hedge ($0.01 USDC). Free preview: /preview/perps-hedge.",
    inputSchema: {
      type: 'object',
      properties: {
        asset: { type: 'string', enum: ['SOL', 'BTC', 'ETH'], default: 'SOL' },
        side: { type: 'string', enum: ['long', 'short'], default: 'long' },
        collateral: { type: 'number', minimum: 50, maximum: 10000000, default: 2500 },
        leverage: { type: 'number', minimum: 1.1, maximum: 20, default: 10 },
        holdDays: { type: 'number', minimum: 0.25, maximum: 90, default: 7 },
        hedgePct: { type: 'number', minimum: 0, maximum: 50, default: 12 }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/perps-hedge')
  }),
  Object.freeze({
    name: "pmamm_quote",
    title: "pm-AMM Quote",
    description: "Exact Paradigm static + dynamic pm-AMM quotes across 8 trade sizes versus pool-value-matched CPMM and LMSR, plus normalized LVR. Paid x402 endpoint: /x402/pmamm-quote ($0.005 USDC). Free preview: /preview/pmamm.",
    inputSchema: {
      type: 'object',
      properties: {
        p: { type: 'number', minimum: 0.01, maximum: 0.99, default: 0.35 },
        L: { type: 'number', minimum: 100, maximum: 1000000000, default: 100000 },
        tradeUsd: { type: 'number', minimum: 1, maximum: 1000000, default: 2500 },
        tauDays: { type: 'number', minimum: 0.01, maximum: 365, default: 7 },
        totalDays: { type: 'number', minimum: 0.01, maximum: 3650, default: 30 }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/pmamm-quote')
  }),
  Object.freeze({
    name: "pq_audit",
    title: "PQ Audit",
    description: "Live Solana Mainnet account audit: Ed25519 signature exposure, quantum risk tier, readiness score, and Solana v1 PQ migration payload overhead. Paid x402 endpoint: /x402/pq-audit ($0.01 USDC). Free preview: /preview/pq-audit.",
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$', description: 'Base58 Solana public key; defaults to the merchant payTo' }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/pq-audit')
  }),
  Object.freeze({
    name: "swap_route",
    title: "Swap Route",
    description: "Live Jupiter Lite Swap route for USDC -> SOL/BTC/ETH with exact decimals, price impact, and optional unsigned versioned transaction. Paid x402 endpoint: /x402/swap-route ($0.005 USDC). Free preview: /preview/swap-route.",
    inputSchema: {
      type: 'object',
      properties: {
        input: { type: 'string', enum: ['USDC'], default: 'USDC' },
        output: { type: 'string', enum: ['SOL', 'BTC', 'ETH'], default: 'SOL' },
        amountUsd: { type: 'number', minimum: 1, maximum: 1000000, default: 1000 },
        slippageBps: { type: 'integer', minimum: 1, maximum: 5000, default: 50 },
        wallet: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$' }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/swap-route')
  }),
  Object.freeze({
    name: "token_safety",
    title: "Token Safety",
    description: "Solana SPL mint safety audit: mint/freeze authority, supply, DexScreener liquidity and pair age, Jupiter $100 USDC round-trip quote for honeypot and slippage detection, deterministic 0-100 risk score and verdict. Paid x402 endpoint: /x402/token-safety ($0.004 USDC). Free preview: /preview/token-safety.",
    inputSchema: {
      type: 'object',
      properties: {
        mint: {
          type: 'string',
          pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$',
          default: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
          description: 'Base58 Solana SPL mint to audit'
        }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/token-safety')
  }),
  Object.freeze({
    name: "token_verdict",
    title: "Token Verdict",
    description: "Dual-chain token verdict: Solana mint/freeze authority, top-10 concentration and Jupiter $100 round trip, or Base ERC-20 code/decimals/supply plus DexScreener telemetry, scored deterministically 0-100 as PASS/CAUTION/HIGH_RISK/CRITICAL with explicit provenance and warnings. Paid x402 endpoint: /x402/token-verdict ($0.01 USDC). Free preview: /preview/token-verdict.",
    inputSchema: {
      type: 'object',
      properties: {
        address: {
          type: 'string',
          description: 'Base58 Solana mint or 0x EVM token address; omit when using symbol'
        },
        mint: { type: 'string', description: 'Alias for address' },
        symbol: {
          type: 'string',
          description: 'Ticker alternative: SOL, JUP, BONK, WIF, USDC, WETH, AERO, VIRTUAL, DEGEN'
        },
        chain: { type: 'string', enum: ['solana', 'base'], description: 'Optional; auto-detected from address' }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/token-verdict')
  }),
  Object.freeze({
    name: "wallet_risk",
    title: "Wallet Risk",
    description: "Dual-chain wallet exposure: Solana SOL/SPL balances, 25-signature failed-tx rate, activity velocity and HHI concentration, or Base ETH/nonce/EOA-vs-contract plus six canonical ERC-20 balances and an optional Blockscout token list. Deterministic 0-100 risk score with LOW/MODERATE/ELEVATED/HIGH tier, provenance and warnings. Paid x402 endpoint: /x402/wallet-risk ($0.008 USDC). Free preview: /preview/wallet-risk.",
    inputSchema: {
      type: 'object',
      properties: {
        address: {
          type: 'string',
          description: 'Base58 Solana wallet or 0x EVM address (required)'
        },
        chain: { type: 'string', enum: ['solana', 'base'], description: 'Optional; auto-detected from address' }
      },
      required: ['address'],
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/wallet-risk')
  }),
  Object.freeze({
    name: "smart_money",
    title: "Smart Money",
    description: "Orderflow momentum and whale pressure: token mode scores 5m/1h/6h/24h buy-vs-sell imbalance, volume acceleration, liquidity turnover, Solana whale concentration and Jupiter $1k-vs-$10k depth spread; radar mode ranks DexScreener boosted tokens by flow-adjusted momentum with a $25k liquidity rug filter. Paid x402 endpoint: /x402/smart-money ($0.01 USDC). Free preview: /preview/smart-money.",
    inputSchema: {
      type: 'object',
      properties: {
        address: {
          type: 'string',
          description: 'Base58 Solana mint or 0x EVM token address; omit for radar discovery mode'
        },
        mint: { type: 'string', description: 'Alias for address' },
        symbol: {
          type: 'string',
          description: 'Ticker alternative: SOL, JUP, BONK, WIF, USDC, WETH, AERO, VIRTUAL, DEGEN'
        },
        chain: { type: 'string', enum: ['solana', 'base'], default: 'solana' },
        limit: { type: 'integer', minimum: 1, maximum: 10, default: 5, description: 'Radar size' }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/smart-money')
  }),
  Object.freeze({
    name: "web_extract",
    title: "Web Extract",
    description: "SSRF-guarded public web page extraction: clean readable Markdown (headings, lists, links, code), title/description/canonical URL, up to 30 deduped links, up to 5 structured tables, parsed JSON-LD, word count and explicit provenance. No API key, no browser. Paid x402 endpoint: /x402/web-extract ($0.015 USDC). Free preview: /preview/web-extract.",
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          description: 'Public http:// or https:// URL (private, loopback, link-local and .internal/.local targets are rejected)'
        },
        maxChars: {
          type: 'integer',
          minimum: 100,
          maximum: 30000,
          default: 12000,
          description: 'Maximum Markdown characters; values above 30000 are capped'
        }
      },
      required: ['url'],
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/web-extract')
  }),
  Object.freeze({
    name: "polymarket_intel",
    title: "Polymarket Intel",
    description: "Live Polymarket Gamma market intelligence: implied YES/NO probabilities, overround bps, best bid/ask or CLOB spread bps, 24h volume, liquidity, volume/liquidity turnover, days to resolution and deterministic opportunity flags (WIDE_SPREAD_MM, HIGH_TURNOVER, NEAR_RESOLUTION, MISPRICED_OVERROUND) with provenance and warnings. Paid x402 endpoint: /x402/polymarket-intel ($0.02 USDC). Free preview: /preview/polymarket-intel.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 200, description: 'Optional keyword filter over question, slug and description' },
        limit: { type: 'integer', minimum: 1, maximum: 25, default: 10 },
        minLiquidity: { type: 'number', minimum: 0, maximum: 1000000000, default: 5000, description: 'USD liquidity floor' }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/polymarket-intel')
  }),
  Object.freeze({
    name: "github_intel",
    title: "GitHub Intel",
    description: "Public GitHub repository due diligence: stars, forks, open issues, license, default branch, last push, days since last commit, commit cadence per week, latest release, language, topics, archived/fork flags and a deterministic 0-100 maintenance score with signals. Zero auth for public repos. Paid x402 endpoint: /x402/github-intel ($0.015 USDC). Free preview: /preview/github-intel.",
    inputSchema: {
      type: 'object',
      properties: {
        repo: {
          type: 'string',
          pattern: '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$',
          description: 'Public GitHub repository in owner/name form'
        }
      },
      required: ['repo'],
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/github-intel')
  }),
  Object.freeze({
    name: "sol_price",
    title: "Live Crypto Price Oracle",
    description: "Live spot crypto prices in USD with Kraken Spot -> Hyperliquid -> CoinGecko -> Pyth Hermes fallback for up to 10 symbols, including publish times, 24h change and quote volume where available, plus Pyth confidence intervals. Also returns x402Ping for payment-flow health. Paid x402 endpoint: /x402/sol-price ($0.001 USDC). Free preview: /preview/sol-price.",
    inputSchema: {
      type: 'object',
      properties: {
        symbols: {
          type: 'string',
          pattern: '^[A-Za-z0-9]+(?:,[A-Za-z0-9]+){0,9}$',
          default: 'SOL,BTC,ETH,JUP,BONK,WIF',
          description: 'Comma-separated tickers (max 10): SOL, BTC, ETH, JUP, BONK, WIF, USDC, LINK, ARB, AVAX'
        }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    _meta: buildToolMeta('/x402/sol-price')
  })
]);

function toolByName(name) {
  return MCP_TOOLS.find((tool) => tool.name === name) || null;
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id, code, message, data = undefined) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error };
}

function toolCallContent(tool) {
  const paid = tool._meta['solquant/x402Url'];
  const preview = tool._meta['solquant/previewUrl'];
  const payload = {
    tool: tool.name,
    paid: {
      method: 'GET',
      url: paid,
      priceUsd: tool._meta['solquant/priceUsd'],
      amountAtomic: tool._meta['solquant/priceAtomic'],
      accepts: tool._meta['solquant/accepts'],
      howTo: 'Send GET with PAYMENT-SIGNATURE (base64 x402 payload) or X-PAYMENT. Without a payment header the gateway returns HTTP 402 with a PAYMENT-REQUIRED challenge.'
    },
    freePreview: { method: 'GET', url: preview },
    inputSchema: tool.inputSchema
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: false
  };
}

/** Handle one JSON-RPC message. Returns the response object (or null for notifications). */
export function handleMcpMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return rpcError(null, -32600, 'Invalid Request: expected a JSON-RPC 2.0 object');
  }
  const { id, method, params } = message;
  if (message.jsonrpc !== '2.0' || typeof method !== 'string') {
    return rpcError(id, -32600, 'Invalid Request: jsonrpc must be "2.0" and method must be a string');
  }

  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    // Echo only a version we actually implement; otherwise advertise ours.
    const protocolVersion = requested === MCP_PROTOCOL_VERSION ? requested : MCP_PROTOCOL_VERSION;
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: false }, logging: {} },
      serverInfo: MCP_SERVER_INFO,
      instructions:
        `SOLQUANT-402 exposes ${MCP_TOOLS.length} read-only x402 tools. Use tools/list for schemas, then settle USDC on Base Mainnet (eip155:8453) or Solana Mainnet either in-band via MCP tools/call (params._meta["x402/payment"] or PAYMENT-SIGNATURE header) or directly over HTTP GET /x402/<tool>.`
    });
  }

  if (method === 'ping') {
    return rpcResult(id, {});
  }

  if (method === 'tools/list') {
    return rpcResult(id, { tools: MCP_TOOLS });
  }

  if (method === 'tools/call') {
    const name = params?.name;
    const tool = toolByName(name);
    if (!tool) {
      return rpcError(id, -32602, `Unknown tool: ${String(name)}`, { available: MCP_TOOLS.map((t) => t.name) });
    }
    return rpcResult(id, toolCallContent(tool));
  }

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
}

/** POST /mcp body handler: accepts one message or a JSON-RPC batch. */
export function handleMcpRequest(body) {
  let parsed = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return { status: 400, payload: rpcError(null, -32700, 'Parse error: body is not valid JSON') };
    }
  }
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return { status: 400, payload: rpcError(null, -32600, 'Invalid Request: empty batch') };
    }
    const responses = parsed.map(handleMcpMessage).filter(Boolean);
    if (!responses.length) return { status: 202, payload: null };
    return { status: 200, payload: responses };
  }
  const response = handleMcpMessage(parsed);
  if (!response) return { status: 202, payload: null };
  return { status: 200, payload: response };
}
