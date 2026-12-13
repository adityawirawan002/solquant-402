/**
 * MCP 2025-03-26 JSON-RPC 2.0 discovery endpoint for POST /mcp.
 *
 * This is a stateless discovery surface: it advertises every SOLQUANT-402
 * tool with its exact x402 URL, price and input schema, and explains how to
 * call it. It never proxies a paid call, so it needs no session state and
 * no extra dependencies.
 */

import { CONFIG } from './x402.mjs';
import { ROUTE_LIST } from './routes.mjs';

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
  'github-intel': '/preview/github-intel'
});

const TOOL_SCHEMAS = Object.freeze({
  perps_hedge: {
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
  pmamm_quote: {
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
  pq_audit: {
    type: 'object',
    properties: {
      address: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$', description: 'Base58 Solana public key; defaults to the merchant payTo' }
    },
    additionalProperties: false
  },
  swap_route: {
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
  token_safety: {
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
  token_verdict: {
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
  wallet_risk: {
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
  smart_money: {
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
  web_extract: {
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
  polymarket_intel: {
    type: 'object',
    properties: {
      query: { type: 'string', maxLength: 200, description: 'Optional keyword filter over question, slug and description' },
      limit: { type: 'integer', minimum: 1, maximum: 25, default: 10 },
      minLiquidity: { type: 'number', minimum: 0, maximum: 1000000000, default: 5000, description: 'USD liquidity floor' }
    },
    additionalProperties: false
  },
  github_intel: {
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
  }
});

const TOOL_NAMES = Object.freeze({
  'perps-hedge': 'perps_hedge',
  'pmamm-quote': 'pmamm_quote',
  'pq-audit': 'pq_audit',
  'swap-route': 'swap_route',
  'token-safety': 'token_safety',
  'token-verdict': 'token_verdict',
  'wallet-risk': 'wallet_risk',
  'smart-money': 'smart_money',
  'web-extract': 'web_extract',
  'polymarket-intel': 'polymarket_intel',
  'github-intel': 'github_intel'
});

export const MCP_TOOLS = Object.freeze(
  ROUTE_LIST.map((route) => {
    const name = TOOL_NAMES[route.id];
    const preview = MCP_PREVIEW_BY_ROUTE[route.id];
    return Object.freeze({
      name,
      title: route.title,
      description: `${route.description} Paid x402 endpoint: ${route.path} (${route.priceUsd} USDC). Free preview: ${preview}.`,
      inputSchema: TOOL_SCHEMAS[name],
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true
      },
      _meta: {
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
      }
    });
  })
);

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
        `SOLQUANT-402 advertises ${MCP_TOOLS.length} read-only x402 tools. Use tools/list for schemas, then call each tool over HTTP with an x402 USDC payment on Base Mainnet (eip155:8453) or Solana Mainnet.`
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
