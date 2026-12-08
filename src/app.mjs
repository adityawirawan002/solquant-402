/**
 * SOLQUANT-402 request router. Pure Request -> Response, so the exact same
 * module powers `node src/server.mjs` and the Cloudflare Worker bundle.
 */

import { CONFIG, getFeePayer, handlePaidRequest, jsonResponse, makeFetch, preflightResponse, textResponse, withCors } from './lib/x402.mjs';
import { ROUTES, PREVIEWS } from './lib/routes.mjs';
import { buildDiscoveryManifest, buildLlmsTxt, buildOpenApi } from './lib/discovery.mjs';
import { renderLanding } from './lib/render.mjs';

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

export async function handleRequest(request, env = {}, options = {}) {
  const fetchImpl = makeFetch(options.fetchImpl);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') return preflightResponse();

  let url;
  try {
    url = requestUrl(request);
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid request URL' }, 400);
  }

  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (method !== 'GET' && method !== 'HEAD') {
    return jsonResponse({ ok: false, error: 'Method not allowed. Use GET or OPTIONS.' }, 405, { Allow: 'GET, OPTIONS' });
  }

  const paidRoute = ROUTES[path];
  if (paidRoute) {
    // Validate query BEFORE touching payment so bad input never costs USDC.
    let params;
    try {
      params = paidRoute.parseQuery(url.searchParams);
    } catch (error) {
      return jsonResponse(
        { ok: false, error: error?.message || 'Invalid query parameters', field: error?.field || null },
        400
      );
    }
    const absoluteUrl = absolute(url, path + (url.search || ''), env);
    return handlePaidRequest(request, paidRoute, absoluteUrl, env, { ...options, fetchImpl, params });
  }

  const preview = PREVIEWS[path];
  if (preview) {
    try {
      const result = await preview.route.handler({ ...preview.params, preview: true }, { env, url, request, fetchImpl, preview: true });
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
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"
      })
    });
  }

  if (path === '/.well-known/x402') {
    const fee = await getFeePayer(fetchImpl);
    return jsonResponse(buildDiscoveryManifest(publicUrl(url, env), fee.feePayer), 200, {
      'Cache-Control': 'public, max-age=60'
    });
  }

  if (path === '/llms.txt') {
    return textResponse(buildLlmsTxt(publicUrl(url, env)), 200, 'text/plain; charset=utf-8', {
      'Cache-Control': 'public, max-age=300'
    });
  }

  if (path === '/openapi.json') {
    return jsonResponse(buildOpenApi(publicUrl(url, env)), 200, { 'Cache-Control': 'public, max-age=300' });
  }

  if (path === '/api/health') {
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
        facilitator: CONFIG.facilitator,
        feePayer: fee.feePayer,
        feePayerSource: fee.source,
        endpoints: 4,
        previews: 4,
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
      try: ['/', '/.well-known/x402', '/llms.txt', '/openapi.json', '/api/health', '/preview/pmamm', '/preview/pq-audit', '/preview/perps-hedge', '/preview/swap-route']
    },
    404
  );
}

export { CONFIG, ROUTES, PREVIEWS };
