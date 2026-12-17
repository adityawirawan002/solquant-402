import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, CONFIG } from '../src/app.mjs';

function b64(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

function makeMockFetch({ valid = true } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, body: init.body ? JSON.parse(init.body) : null });
    if (u.endsWith('/supported')) {
      return new Response(
        JSON.stringify({
          kinds: [
            { x402Version: 2, scheme: 'exact', network: CONFIG.networkV2, extra: { feePayer: 'MockFeePayer111111111111111111111111111111' } },
            { x402Version: 2, scheme: 'exact', network: CONFIG.baseNetworkV2 }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.endsWith('/verify')) {
      return new Response(
        JSON.stringify(valid ? { isValid: true, payer: '0x1111111111111111111111111111111111111111' } : { isValid: false, invalidReason: 'bad_sig' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.endsWith('/settle')) {
      return new Response(
        JSON.stringify({ success: true, transaction: '0xMockTxHash123', payer: '0x1111111111111111111111111111111111111111', network: CONFIG.baseNetworkV2 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected upstream fetch: ${u}`);
  };
  fn.calls = calls;
  return fn;
}

test('MCP tools/call with params._meta["x402/payment"] verifies, runs pmamm_quote, and settles in-band', async () => {
  const fetchImpl = makeMockFetch({ valid: true });
  const payPayload = {
    x402Version: 2,
    accepted: { scheme: 'exact', network: CONFIG.baseNetworkV2, amount: '5000', asset: CONFIG.baseAsset, payTo: CONFIG.basePayTo },
    payload: { signature: '0xmock' }
  };
  const req = new Request('https://x402.monis.dpdns.org/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'pmamm_quote',
        arguments: { p0: 0.5, l: 10000, t: 0.5 },
        _meta: { 'x402/payment': payPayload }
      }
    })
  });
  const res = await handleRequest(req, {}, { fetchImpl });
  assert.equal(res.status, 200);
  assert.ok(res.headers.get('PAYMENT-RESPONSE'));
  const body = await res.json();
  assert.equal(body.id, 7);
  assert.equal(body.result.isError, false);
  assert.ok(body.result.structuredContent.payment.transaction === '0xMockTxHash123');
  assert.ok(body.result._meta['x402/payment-response']);
  assert.ok(fetchImpl.calls.some((c) => c.url.endsWith('/verify')));
  assert.ok(fetchImpl.calls.some((c) => c.url.endsWith('/settle')));
});

test('MCP tools/call with HTTP PAYMENT-SIGNATURE header verifies and settles in-band', async () => {
  const fetchImpl = makeMockFetch({ valid: true });
  const paySig = b64({
    x402Version: 2,
    accepted: { scheme: 'exact', network: CONFIG.baseNetworkV2, amount: '5000', asset: CONFIG.baseAsset, payTo: CONFIG.basePayTo },
    payload: { signature: '0xmock' }
  });
  const req = new Request('https://x402.monis.dpdns.org/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'PAYMENT-SIGNATURE': paySig },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'pmamm_quote', arguments: { p0: 0.5, l: 10000, t: 0.5 } }
    })
  });
  const res = await handleRequest(req, {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.isError, false);
  assert.equal(body.result.structuredContent.payment.transaction, '0xMockTxHash123');
});

test('MCP tools/call with invalid in-band x402 payment returns isError=true and NEVER settles', async () => {
  const fetchImpl = makeMockFetch({ valid: false });
  const req = new Request('https://x402.monis.dpdns.org/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'pmamm_quote',
        arguments: { p0: 0.5, l: 10000, t: 0.5 },
        _meta: {
          'x402/payment': {
            x402Version: 2,
            accepted: { scheme: 'exact', network: CONFIG.baseNetworkV2, amount: '5000', asset: CONFIG.baseAsset, payTo: CONFIG.basePayTo },
            payload: { signature: '0xbad' }
          }
        }
      }
    })
  });
  const res = await handleRequest(req, {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.isError, true);
  assert.equal(body.result._meta.httpStatus, 402);
  assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith('/settle')));
});
