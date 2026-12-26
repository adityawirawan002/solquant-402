/**
 * SOLQUANT-402 request router. Pure Request -> Response, so the exact same
 * module powers `node src/server.mjs` and the Cloudflare Worker bundle.
 */

import { CONFIG, getFeePayer, handlePaidRequest, jsonResponse, makeFetch, preflightResponse, textResponse, withCors } from './lib/x402.mjs';
import { ROUTES, PREVIEWS } from './lib/routes.mjs';
import { buildDiscoveryManifest, buildLlmsTxt, buildOpenApi } from './lib/discovery.mjs';
import { renderLanding, renderOgDefaultSvg, FAVICON_SVG } from './lib/render.mjs';
import { handleMcpRequest, MCP_TOOLS } from './lib/mcp.mjs';

function requestUrl(request) {
  return new URL(request.url);
}

function publicUrl(url, env) {
  const configured = env?.PUBLIC_BASE_URL;
  if (typeof configured === 'string' && /^https?:\/\//.test(configured)) return configured.replace(/\/$/, '');
  // Serve the request on the host the caller actually reached, so the
  // challenge `resource` URL is fetchable (workers.dev and the custom domain
  // both front the same Worker). Local dev keeps the production canonical URL
  // so tests and previews are byte-stable.
  const host = url.hostname;
  if (host === '127.0.0.1' || host === 'localhost' || host === '0.0.0.0' || host === '[::1]') {
    return CONFIG.publicBaseUrl;
  }
  return `${url.protocol}//${url.host}`;
}

function absolute(url, path, env) {
  return `${publicUrl(url, env)}${path}`;
}

function encodeX402MetaPayment(raw) {
  if (typeof raw === 'string') return raw.trim();
  if (raw && typeof raw === 'object') {
    const bytes = new TextEncoder().encode(JSON.stringify(raw));
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  return '';
}

async function tryHandleInbandPaidMcpCall(bodyText, request, url, env, options) {
  let msg;
  try {
    msg = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (!msg || Array.isArray(msg) || msg.jsonrpc !== '2.0' || msg.method !== 'tools/call') return null;
  const metaPay = msg.params?._meta?.['x402/payment'];
  const hdrPaySig = request.headers.get('PAYMENT-SIGNATURE');
  const hdrXPay = request.headers.get('X-PAYMENT');
  const payValue = metaPay !== undefined && metaPay !== null ? encodeX402MetaPayment(metaPay) : (hdrPaySig || hdrXPay || '').trim();
  if (!payValue) return null;

  const tool = MCP_TOOLS.find((t) => t.name === msg.params?.name);
  if (!tool) return null;

  const x402Url = tool._meta?.['solquant/x402Url'];
  if (!x402Url) return null;
  const routePath = new URL(x402Url).pathname;
  const qs = new URLSearchParams();
  const toolArgs = msg.params?.arguments;
  if (toolArgs && typeof toolArgs === 'object' && !Array.isArray(toolArgs)) {
    for (const [k, v] of Object.entries(toolArgs)) {
      if (v !== undefined && v !== null) qs.set(k, String(v));
    }
  }
  const targetUrl = `${url.origin}${routePath}${qs.toString() ? `?${qs.toString()}` : ''}`;
  const payHeaderName = metaPay !== undefined && metaPay !== null ? 'PAYMENT-SIGNATURE' : (hdrPaySig ? 'PAYMENT-SIGNATURE' : 'X-PAYMENT');
  const syntheticReq = new Request(targetUrl, {
    method: 'GET',
    headers: { [payHeaderName]: payValue, Accept: 'application/json' }
  });

  const paidRes = await handleRequest(syntheticReq, env, options);
  const resText = await paidRes.text();
  let resJson;
  try {
    resJson = JSON.parse(resText);
  } catch {
    resJson = { raw: resText };
  }

  const payResp = paidRes.headers.get('PAYMENT-RESPONSE') || paidRes.headers.get('X-PAYMENT-RESPONSE');
  const extraHeaders = {};
  if (payResp) {
    extraHeaders['PAYMENT-RESPONSE'] = payResp;
    extraHeaders['X-PAYMENT-RESPONSE'] = payResp;
  }

  if (paidRes.status === 200) {
    return jsonResponse(
      {
        jsonrpc: '2.0',
        id: msg.id ?? null,
        result: {
          isError: false,
          content: [{ type: 'text', text: JSON.stringify(resJson, null, 2) }],
          structuredContent: resJson,
          ...(payResp ? { _meta: { 'x402/payment-response': payResp } } : {})
        }
      },
      200,
      extraHeaders
    );
  }

  return jsonResponse(
    {
      jsonrpc: '2.0',
      id: msg.id ?? null,
      result: {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify(resJson, null, 2) }],
        _meta: { 'x402/payment-required': resJson, httpStatus: paidRes.status }
      }
    },
    200,
    extraHeaders
  );
}

const MCP_CORS_PREFLIGHT_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, Authorization, X-Payment, Payment-Signature'
});

async function handleMcpPostRequest(request, url, env, options) {
  let body;
  try {
    body = await request.text();
  } catch {
    return jsonResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: unreadable body' } }, 400);
  }
  const inbandRes = await tryHandleInbandPaidMcpCall(body, request, url, env, options);
  if (inbandRes) return inbandRes;
  const { status, payload } = handleMcpRequest(body);
  if (payload === null) return new Response(null, { status, headers: withCors({ 'Cache-Control': 'no-store' }) });
  return jsonResponse(payload, status);
}

async function handleRequestInternal(request, env = {}, options = {}) {
  const fetchImpl = makeFetch(options.fetchImpl);
  const method = request.method.toUpperCase();

  let url;
  try {
    url = requestUrl(request);
  } catch {
    if (method === 'OPTIONS') return preflightResponse();
    return jsonResponse({ ok: false, error: 'Invalid request URL' }, 400);
  }

  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (method === 'OPTIONS') {
    if (path === '/' || path === '/mcp') {
      return preflightResponse(MCP_CORS_PREFLIGHT_HEADERS);
    }
    return preflightResponse();
  }

  // Root JSON-RPC 2.0 capture: external MCP clients that POST / route cleanly to MCP.
  if (path === '/' && method === 'POST') {
    return handleMcpPostRequest(request, url, env, options);
  }

  // MCP is the only JSON-RPC surface: POST only, handled before the GET guard.
  if (path === '/mcp') {
    if (method === 'DELETE') {
      return new Response(null, { status: 204, headers: withCors({ 'Cache-Control': 'no-store' }) });
    }
    if (method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: withCors({
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          Allow: 'GET, POST, HEAD, OPTIONS'
        })
      });
    }
    if (method === 'GET') {
      const origin = publicUrl(url, env);
      return jsonResponse(
        {
          ok: true,
          service: 'solquant-402',
          protocol: 'mcp-jsonrpc-2.0',
          protocolVersion: '2025-03-26',
          transport: 'streamable-http',
          endpoint: `${origin}/mcp`,
          method: 'POST',
          discovery: `${origin}/.well-known/mcp.json`,
          serverInfo: { name: 'solquant-402', version: CONFIG.version },
          auth: 'none',
          toolsCount: MCP_TOOLS.length,
          tools: MCP_TOOLS.map((tool) => tool.name),
          example: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
          usage: `Send JSON-RPC 2.0 POST requests to ${origin}/mcp (initialize, tools/list, tools/call).`
        },
        200,
        { 'Cache-Control': 'public, max-age=300', Allow: 'GET, POST, HEAD, OPTIONS' }
      );
    }
    if (method !== 'POST') {
      return jsonResponse({ ok: false, error: 'Method not allowed. Use GET, POST, HEAD or OPTIONS.' }, 405, { Allow: 'GET, POST, HEAD, OPTIONS' });
    }
    return handleMcpPostRequest(request, url, env, options);
  }

  if (method !== 'GET' && method !== 'HEAD') {
    return jsonResponse({ ok: false, error: 'Method not allowed. Use GET, HEAD or OPTIONS.' }, 405, { Allow: 'GET, HEAD, OPTIONS' });
  }

  const paidRoute = ROUTES[path];
  if (paidRoute) {
    const absoluteUrl = absolute(url, path + (url.search || ''), env);
    // Validate query BEFORE touching payment so bad input never costs USDC.
    let params;
    try {
      params = paidRoute.parseQuery(url.searchParams);
    } catch (error) {
      // A bare discovery probe (no params, no payment header) still gets the
      // 402 challenge so Bazaar/x402scan indexers can price the route. Only a
      // malformed value, or a paid call with missing input, is a 400.
      const hasPayment = Boolean(request.headers.get('PAYMENT-SIGNATURE') || request.headers.get('X-PAYMENT'));
      if (error?.missing === true && !hasPayment) {
        return handlePaidRequest(request, paidRoute, absoluteUrl, env, { ...options, fetchImpl });
      }
      return jsonResponse(
        { ok: false, error: error?.message || 'Invalid query parameters', field: error?.field || null },
        400
      );
    }
    return handlePaidRequest(request, paidRoute, absoluteUrl, env, { ...options, fetchImpl, params });
  }

  const previewPath = path === '/api/preview/sol-price' ? '/preview/sol-price' : path;
  const preview = PREVIEWS[previewPath];
  if (preview) {
    // Previews use the canonical sample parameters but still honour explicit
    // query overrides (e.g. /preview/token-safety?mint=...), and reject bad
    // input with 400 exactly like the paid route.
    let previewParams;
    try {
      previewParams = { ...preview.params, ...preview.route.parseQuery(url.searchParams, preview.params), preview: true };
    } catch (error) {
      return jsonResponse(
        { ok: false, preview: true, error: error?.message || 'Invalid query parameters', field: error?.field || null },
        400
      );
    }
    try {
      const result = await preview.route.handler(previewParams, { env, url, request, fetchImpl, preview: true });
      return jsonResponse({ ...result, preview: true }, 200);
    } catch (error) {
      return jsonResponse({ ok: false, preview: true, error: error?.message || 'Preview failed' }, 502);
    }
  }

  if (path === '/') {
    const fee = await getFeePayer(fetchImpl);
    const html = renderLanding({ feePayer: fee.feePayer, feePayerSource: fee.source, baseUrl: publicUrl(url, env) });
    return new Response(html, {
      status: 200,
      headers: withCors({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=60',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; img-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      })
    });
  }

  if (path === '/og/default.svg') {
    return new Response(renderOgDefaultSvg(), {
      status: 200,
      headers: withCors({
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Content-Security-Policy': "default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Cross-Origin-Opener-Policy': 'same-origin'
      })
    });
  }

  if (path === '/.well-known/x402list.txt') {
    return textResponse('x402list-verify-aZYhgbMoqigSJy_7-qIpEFgs47WXDMIjuIp45WIh_70\n', 200, 'text/plain; charset=utf-8', {
      'Cache-Control': 'public, max-age=60'
    });
  }

  if (path === '/a94e7c3f8b214d609e5f1a3c7d82b4e6.txt') {
    return textResponse('a94e7c3f8b214d609e5f1a3c7d82b4e6', 200, 'text/plain; charset=utf-8', {
      'Cache-Control': 'public, max-age=3600'
    });
  }

  if (path === '/.well-known/x402' || path === '/.well-known/x402.json') {
    const fee = await getFeePayer(fetchImpl);
    return jsonResponse(buildDiscoveryManifest(publicUrl(url, env), fee.feePayer), 200, {
      'Cache-Control': 'public, max-age=60'
    });
  }

  if (path === '/favicon.svg' || path === '/favicon.ico') {
    return new Response(FAVICON_SVG, {
      status: 200,
      headers: withCors({
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
        'Content-Security-Policy': "default-src 'none'",
        'X-Content-Type-Options': 'nosniff'
      })
    });
  }

  if (path === '/llms.txt') {
    return textResponse(buildLlmsTxt(publicUrl(url, env)), 200, 'text/plain; charset=utf-8', {
      'Cache-Control': 'public, max-age=300'
    });
  }

  if (path === '/.well-known/security.txt' || path === '/security.txt') {
    const origin = publicUrl(url, env);
    return textResponse(
      `Contact: https://github.com/adityawirawan002/solquant-402/security\nPreferred-Languages: en\nCanonical: ${origin}/.well-known/security.txt\nPolicy: ${origin}/llms.txt\nExpires: 2027-12-31T23:59:59Z\n`,
      200,
      'text/plain; charset=utf-8',
      { 'Cache-Control': 'public, max-age=3600' }
    );
  }

  if (path === '/sitemap.xml') {
    const origin = publicUrl(url, env);
    return textResponse(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${origin}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>\n  <url><loc>${origin}/openapi.json</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>\n  <url><loc>${origin}/llms.txt</loc><changefreq>weekly</changefreq><priority>0.7</priority></url>\n</urlset>\n`,
      200,
      'application/xml; charset=utf-8',
      { 'Cache-Control': 'public, max-age=3600' }
    );
  }

  if (path === '/.well-known/mcp.json') {
    const origin = publicUrl(url, env);
    return jsonResponse({
      name: 'org.dpdns.monis/solquant-402',
      title: 'SOLQUANT-402 Dual-Chain x402 Quant Intelligence MCP',
      version: CONFIG.version,
      transport: 'streamable-http',
      protocolVersion: '2025-03-26',
      endpoint: `${origin}/mcp`,
      auth: 'none',
      registry: 'https://registry.modelcontextprotocol.io/v0.1/servers/org.dpdns.monis%2Fsolquant-402/versions/latest',
      glama: 'https://glama.ai/mcp/connectors/org.dpdns.monis/solquant-402',
      x402: `${origin}/.well-known/x402`
    }, 200, { 'Cache-Control': 'public, max-age=300' });
  }

  if (path === '/.well-known/402index-verify.txt') {
    return new Response('32609db4f617983d92cce302132a1c785f4fc42610f4df574e2698be2f9cb04b', {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' }
    });
  }
  if (path === '/.well-known/glama.json') {
    return jsonResponse({ $schema: 'https://glama.ai/mcp/schemas/connector.json', maintainers: ['adityawirawan002'] }, 200, { 'cache-control': 'public, max-age=3600' });
  }
  if (path === '/.well-known/agent-card.json' || path === '/.well-known/agent.json') {
    const origin = publicUrl(url, env);
    return jsonResponse({
      protocolVersion: '0.3.0',
      name: 'SOLQUANT-402',
      description: 'Dual-chain x402 v2 quantitative intelligence & MCP server on Base Mainnet (eip155:8453) and Solana Mainnet.',
      url: origin,
      version: CONFIG.version,
      provider: { organization: 'Moni', url: 'https://monis.dpdns.org' },
      documentationUrl: `${origin}/llms.txt`,
      capabilities: { streaming: false, pushNotifications: false, x402: true, mcp: true },
      defaultInputModes: ['application/json', 'text/plain'],
      defaultOutputModes: ['application/json'],
      endpoints: { mcp: `${origin}/mcp`, openapi: `${origin}/openapi.json`, x402: `${origin}/.well-known/x402` },
      skills: [
        { id: 'perps-hedge', name: 'Jupiter Perps Hedge Sizing', description: 'Binary catalyst hedge and liquidation rail sizing ($0.01 USDC via x402).' },
        { id: 'pmamm-quote', name: 'Paradigm pm-AMM Quote', description: 'Exact static/dynamic pm-AMM quote vs CPMM/LMSR and LVR ($0.005 USDC via x402).' },
        { id: 'token-safety', name: 'SPL Token Safety & Verdict', description: 'On-chain mint/freeze/liquidity/orderflow risk scoring via x402.' }
      ]
    }, 200, { 'Cache-Control': 'public, max-age=300' });
  }

  if (path === '/openapi.json') {
    return jsonResponse(buildOpenApi(publicUrl(url, env)), 200, { 'Cache-Control': 'public, max-age=300' });
  }

  if (path === '/api/health' || path === '/health') {
    const fee = await getFeePayer(fetchImpl);
    return jsonResponse(
      {
        ok: true,
        service: 'solquant-402',
        version: CONFIG.version,
        network: CONFIG.networkV2,
        networkV1: CONFIG.networkV1,
        payTo: CONFIG.payTo,
        asset: CONFIG.asset,
        networks: [
          {
            chain: 'base',
            network: CONFIG.baseNetworkV2,
            networkV1: CONFIG.baseNetworkV1,
            asset: CONFIG.baseAsset,
            payTo: CONFIG.basePayTo
          },
          {
            chain: 'solana',
            network: CONFIG.networkV2,
            networkV1: CONFIG.networkV1,
            asset: CONFIG.asset,
            payTo: CONFIG.payTo
          }
        ],
        base: {
          network: CONFIG.baseNetworkV2,
          networkV1: CONFIG.baseNetworkV1,
          asset: CONFIG.baseAsset,
          payTo: CONFIG.basePayTo
        },
        solana: {
          network: CONFIG.networkV2,
          networkV1: CONFIG.networkV1,
          asset: CONFIG.asset,
          payTo: CONFIG.payTo,
          feePayer: fee.feePayer
        },
        facilitator: CONFIG.facilitator,
        feePayer: fee.feePayer,
        feePayerSource: fee.source,
        endpoints: Object.keys(ROUTES).length,
        previews: Object.keys(PREVIEWS).length,
        mcp: '/mcp',
        uptimeCheck: new Date().toISOString()
      },
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  return jsonResponse(
    {
      ok: false,
      error: 'Not found',
      service: 'solquant-402',
      try: [
        '/',
        '/.well-known/x402',
        '/llms.txt',
        '/openapi.json',
        '/api/health',
        '/mcp',
        ...Object.keys(PREVIEWS)
      ]
    },
    404
  );
}

export async function handleRequest(request, env = {}, options = {}) {
  const response = await handleRequestInternal(request, env, options);
  if (request.method.toUpperCase() !== 'HEAD') return response;
  // HTTP HEAD must carry the same status and headers as GET, with no body.
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
}

export { CONFIG, ROUTES, PREVIEWS };
