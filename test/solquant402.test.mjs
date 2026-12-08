import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { handleRequest } from '../src/app.mjs';
import {
  CONFIG,
  base64DecodeUtf8,
  base64EncodeUtf8,
  base64Json,
  resetFeePayerCache
} from '../src/lib/x402.mjs';
import { computePmammQuote, capitalPhi, phiInv, pmAmmState } from '../src/lib/pmamm.mjs';
import { isValidBase58Address, pqOverheadTable, resetAuditCache, resetRpcBlockMemo } from '../src/lib/solana-intel.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const BASE = 'https://x402.monis.dpdns.org';

const PAID_ROUTES = ['/x402/perps-hedge', '/x402/pmamm-quote', '/x402/pq-audit', '/x402/swap-route'];

function makeMockFetch(overrides = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });

    for (const [pattern, handler] of Object.entries(overrides)) {
      if (url.includes(pattern)) {
        const out = await handler({ url, method, init, body: init.body ? JSON.parse(init.body) : null, calls });
        if (out instanceof Response) return out;
        return new Response(JSON.stringify(out.body ?? out), {
          status: out.status ?? 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    if (url.endsWith('/supported')) {
      return new Response(
        JSON.stringify({
          kinds: [
            { x402Version: 2, scheme: 'exact', network: CONFIG.networkV2, extra: { feePayer: 'MockFeePayer111111111111111111111111111111' } },
            { x402Version: 1, scheme: 'exact', network: 'solana', extra: { feePayer: 'MockFeePayer111111111111111111111111111111' } }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/verify')) {
      return new Response(JSON.stringify({ isValid: true, payer: 'PayerMock1111111111111111111111111111111111' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (url.endsWith('/settle')) {
      return new Response(
        JSON.stringify({ success: true, transaction: 'MockSig111', payer: 'PayerMock1111111111111111111111111111111111', network: CONFIG.networkV2 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('perps-api.jup.ag') && url.includes('market-stats')) {
      return new Response(JSON.stringify({ price: '150.25', priceChange24H: '1.5', priceHigh24H: '155', priceLow24H: '145', volume: '1000000' }), { status: 200 });
    }
    if (url.includes('perps-api.jup.ag') && url.includes('pool-info')) {
      return new Response(
        JSON.stringify({
          longAvailableLiquidity: '10000000', shortAvailableLiquidity: '10000000',
          longBorrowRatePercent: '0.0014', shortBorrowRatePercent: '0.0005',
          longUtilizationPercent: '7.39', shortUtilizationPercent: '50.5',
          openFeePercent: '0.06', maxPriceImpactFeePercent: '0.94', maxRequestExecutionSec: '45'
        }),
        { status: 200 }
      );
    }
    if (url.includes('gamma-api.polymarket.com')) {
      return new Response(
        JSON.stringify([
          { id: '1', slug: 'fed-cut', question: 'Will the Fed cut rates?', outcomes: '["Yes","No"]', outcomePrices: '["0.42","0.58"]', liquidityNum: 500000, volume24hr: 900000, closed: false, endDate: '2027-01-01T00:00:00Z' },
          { id: '2', slug: 'illiquid', question: 'Will SOL hit $1000?', outcomes: '["Yes","No"]', outcomePrices: '["0.02","0.98"]', liquidityNum: 100, volume24hr: 5, closed: false }
        ]),
        { status: 200 }
      );
    }
    if (url.includes('lite-api.jup.ag') && url.includes('/quote')) {
      return new Response(
        JSON.stringify({
          inputMint: CONFIG.asset,
          inAmount: '1000000000',
          outputMint: 'So11111111111111111111111111111111111111112',
          outAmount: '6666666666',
          otherAmountThreshold: '6600000000',
          slippageBps: 50,
          priceImpactPct: '0.0012',
          routePlan: [{ swapInfo: { ammKey: 'MockAmm', label: 'MockDEX', inAmount: '1000000000', outAmount: '6666666666' }, percent: 100 }],
          contextSlot: 123
        }),
        { status: 200 }
      );
    }
    if (url.includes('/ultra/v1/holdings/')) {
      return new Response(
        JSON.stringify({
          amount: '15000000',
          uiAmount: 0.015,
          tokens: {
            [CONFIG.asset]: [
              {
                account: 'MockAta111111111111111111111111111111111111',
                amount: '4000000',
                uiAmount: 4,
                uiAmountString: '4',
                isFrozen: false,
                isAssociatedTokenAccount: true,
                decimals: 6,
                programId: CONFIG.tokenProgram
              }
            ]
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (
      url.includes('solana-rpc') ||
      url.includes('solana.publicnode.com') ||
      url.includes('pocket.network') ||
      url.includes('gateway.tatum.io') ||
      url.includes('mainnet-beta')
    ) {
      const body = init.body ? JSON.parse(init.body) : {};
      const resultMap = {
        getAccountInfo: { context: { slot: 1 }, value: { lamports: 15000000, owner: '11111111111111111111111111111111', executable: false, data: ['', 'base64'] } },
        getSignaturesForAddress: [{ signature: 'Sig1', blockTime: 1700000000, err: null }],
        getTokenAccountsByOwner: { context: { slot: 1 }, value: [{ account: { data: { parsed: { info: { mint: CONFIG.asset, tokenAmount: { uiAmount: 4 } } } } } }] },
        getTransaction: { slot: 1, transaction: { message: { accountKeys: [{ pubkey: CONFIG.payTo, signer: true }] } } }
      };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: resultMap[body.method] ?? null }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: `unmocked ${url}` }), { status: 404 });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function request(path, headers = {}, method = 'GET') {
  return new Request(`${BASE}${path}`, { method, headers });
}

async function json(res) {
  return JSON.parse(await res.text());
}

beforeEach(() => {
  resetFeePayerCache();
  resetRpcBlockMemo();
  resetAuditCache();
});

test('all four paid routes return 402 with v2 base64 PAYMENT-REQUIRED and v1 accepts', async () => {
  const fetchImpl = makeMockFetch();
  for (const path of PAID_ROUTES) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 402, path);
    const header = res.headers.get('PAYMENT-REQUIRED');
    assert.ok(header && header.length > 50, `${path} header`);
    const decoded = JSON.parse(base64DecodeUtf8(header));
    assert.equal(decoded.x402Version, 2);
    assert.equal(decoded.accepts[0].network, CONFIG.networkV2);
    assert.equal(decoded.accepts[0].scheme, 'exact');
    assert.equal(decoded.accepts[0].asset, CONFIG.asset);
    assert.equal(decoded.accepts[0].payTo, CONFIG.payTo);
    assert.equal(decoded.accepts[0].extra.feePayer, 'MockFeePayer111111111111111111111111111111');
    assert.ok(decoded.extensions.bazaar.info.input.queryParams);
  assert.ok(decoded.resource.url.startsWith(BASE), 'challenge resource must be fetchable');

    const body = await json(res);
    assert.equal(body.x402Version, 2);
    assert.equal(body.accepts.length, 2);
    assert.equal(body.accepts[0].network, CONFIG.networkV2);
    assert.equal(body.accepts[0].maxAmountRequired, body.accepts[0].amount);
    assert.equal(body.accepts[1].network, 'solana');
    assert.equal(body.accepts[1].maxAmountRequired, body.accepts[0].amount);
  }
});

test('every 402 carries CORS + security headers', async () => {
  const res = await handleRequest(request('/x402/pmamm-quote'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(res.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  assert.equal(res.headers.get('Access-Control-Allow-Headers'), 'Content-Type, PAYMENT-SIGNATURE, X-PAYMENT, Authorization');
  assert.equal(res.headers.get('Access-Control-Expose-Headers'), 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
});

test('exact prices per endpoint', async () => {
  const fetchImpl = makeMockFetch();
  const prices = {};
  for (const path of PAID_ROUTES) {
    const body = await json(await handleRequest(request(path), {}, { fetchImpl }));
    prices[path] = body.accepts[0].amount;
  }
  assert.deepEqual(prices, {
    '/x402/perps-hedge': '10000',
    '/x402/pmamm-quote': '5000',
    '/x402/pq-audit': '10000',
    '/x402/swap-route': '5000'
  });
});

test('valid v2 PAYMENT-SIGNATURE verifies, executes, settles, returns 200', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, scheme: 'exact', network: CONFIG.networkV2, payload: { signature: 'abc' } });
  const res = await handleRequest(request('/x402/pmamm-quote?p=0.4&L=50000&tradeUsd=1000', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.preview, false);
  assert.equal(body.payment.settled, true);
  assert.equal(body.payment.x402Version, 2);
  assert.equal(body.payment.transaction, 'MockSig111');
  assert.equal(body.payment.amountAtomic, '5000');
  assert.equal(body.targetTrade.tradeUsd, 1000);
  assert.equal(body.params.p, 0.4);
  const receipt = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-RESPONSE')));
  assert.equal(receipt.success, true);
  assert.equal(receipt.transaction, 'MockSig111');
  assert.equal(res.headers.get('X-PAYMENT-RESPONSE'), res.headers.get('PAYMENT-RESPONSE'));
  const order = fetchImpl.calls.map((c) => c.url.split('/').pop());
  assert.ok(order.indexOf('verify') < order.indexOf('settle'));
});

test('valid v1 X-PAYMENT verifies and settles with version 1 requirements', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 1, scheme: 'exact', network: 'solana', payload: { signature: 'legacy' } });
  const res = await handleRequest(request('/x402/perps-hedge', { 'X-PAYMENT': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.payment.x402Version, 1);
  assert.equal(body.payment.network, 'solana');
  const verifyCall = fetchImpl.calls.find((c) => c.url.endsWith('/verify'));
  assert.equal(verifyCall.body.x402Version, 1);
  assert.equal(verifyCall.body.paymentRequirements.network, 'solana');
  assert.equal(verifyCall.body.paymentRequirements.maxAmountRequired, '10000');
  assert.equal(verifyCall.body.paymentRequirements.amount, undefined);
});

test('v2 paymentRequirements sent to facilitator is strict v2 shape', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: { signature: 'abc' } });
  const res = await handleRequest(request('/x402/pmq'), {}, { fetchImpl }).catch(() => null);
  assert.equal(res.status, 404);
  const paid = await handleRequest(request('/x402/pmamm-quote', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(paid.status, 200);
  const call = fetchImpl.calls.find((c) => c.url.endsWith('/verify'));
  assert.deepEqual(Object.keys(call.body.paymentRequirements).sort(), [
    'amount', 'asset', 'extra', 'maxTimeoutSeconds', 'network', 'payTo', 'scheme'
  ]);
  assert.equal(call.body.paymentRequirements.amount, '5000');
  assert.equal(call.body.paymentRequirements.resource, undefined);
  assert.equal(call.body.paymentRequirements.maxAmountRequired, undefined);
});

test('402 bazaar extension echoes the actual request query', async () => {
  const res = await handleRequest(request('/x402/perps-hedge?asset=ETH&leverage=5&hedgePct=20'), {}, { fetchImpl: makeMockFetch() });
  const decoded = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED')));
  assert.deepEqual(decoded.extensions.bazaar.info.input.queryParams, { asset: 'ETH', leverage: '5', hedgePct: '20' });
  assert.equal(decoded.resource.url, `${BASE}/x402/perps-hedge?asset=ETH&leverage=5&hedgePct=20`);
});

test('pq-audit paid path returns live-shaped audit and PQ table', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: { signature: 'abc' } });
  const res = await handleRequest(request('/x402/pq-audit', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.address, CONFIG.payTo);
  assert.equal(body.quantumRiskTier, 'MODERATE_ACTIVE_SIGNER');
  assert.equal(body.ed25519Exposure.exposed, true);
  assert.equal(body.pqMigration.table.length, 4);
  assert.equal(body.pqMigration.table[1].scheme, 'Falcon-512');
  assert.equal(body.pqMigration.table[1].signatureBytes, 666);
});

test('swap-route paid path returns exact decimals and hops', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: { signature: 'abc' } });
  const res = await handleRequest(request('/x402/swap-route?output=SOL&amountUsd=1000', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.output.symbol, 'SOL');
  assert.equal(body.output.decimals, 9);
  assert.equal(body.output.amount, 6.666666666);
  assert.equal(body.output.amountAtomic, '6666666666');
  assert.equal(body.routeHops.length, 1);
});

test('swap-route with a wallet returns an unsigned versioned transaction', async () => {
  const fetchImpl = makeMockFetch({
    'lite-api.jup.ag/swap/v1/swap': () => ({
      swapTransaction: 'AQAAAABtb2NrLXR4',
      lastValidBlockHeight: 999999
    })
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const wallet = 'So11111111111111111111111111111111111111112';
  const res = await handleRequest(
    request(`/x402/swap-route?output=SOL&amountUsd=250&wallet=${wallet}`, { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl }
  );
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.swapTransaction, 'AQAAAABtb2NrLXR4');
  assert.equal(body.swapTransactionEncoding, 'base64');
  assert.equal(body.lastValidBlockHeight, 999999);
  const swapCall = fetchImpl.calls.find((c) => c.url.endsWith('/swap'));
  assert.equal(swapCall.body.userPublicKey, wallet);
  assert.ok(swapCall.body.quoteResponse.outAmount);
  assert.ok(!/privateKey|secretKey/i.test(JSON.stringify(swapCall.body)));
});

test('rejected verify returns 402 and never calls settle', async () => {
  const fetchImpl = makeMockFetch({
    '/verify': () => ({ isValid: false, invalidReason: 'insufficient funds' })
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/perps-hedge', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 402);
  const body = await json(res);
  assert.match(body.error, /insufficient funds/);
  assert.equal(body.invalidReason, 'insufficient funds');
  assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith('/settle')));
});

test('failed settle returns 402 with charged:false', async () => {
  const fetchImpl = makeMockFetch({ '/settle': () => ({ success: false, errorReason: 'blockhash expired' }) });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/pmamm-quote', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 402);
  const body = await json(res);
  assert.match(body.error, /blockhash expired/);
  assert.equal(body.charged, false);
});

test('upstream handler failure returns 502 before settlement (caller never charged)', async () => {
  const fetchImpl = makeMockFetch({
    'lite-api.jup.ag': () => ({ error: 'jupiter down' })
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/swap-route', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 502);
  const body = await json(res);
  assert.equal(body.charged, false);
  assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith('/settle')));
});

test('malformed base64 payment returns clean 402', async () => {
  const fetchImpl = makeMockFetch();
  const res = await handleRequest(request('/x402/pmamm-quote', { 'PAYMENT-SIGNATURE': '!!!not-base64!!!' }), {}, { fetchImpl });
  assert.equal(res.status, 402);
  const body = await json(res);
  assert.match(body.error, /Malformed payment payload/);
});

test('valid base64 but non-JSON payload returns 402', async () => {
  const fetchImpl = makeMockFetch();
  const res = await handleRequest(request('/x402/pmamm-quote', { 'PAYMENT-SIGNATURE': base64EncodeUtf8('hello') }), {}, { fetchImpl });
  assert.equal(res.status, 402);
  assert.match((await json(res)).error, /Malformed payment payload/);
});

test('invalid base58 address returns 400 BEFORE any facilitator call', async () => {
  const fetchImpl = makeMockFetch();
  const res = await handleRequest(request('/x402/pq-audit?address=not-a-solana-address'), {}, { fetchImpl });
  assert.equal(res.status, 400);
  const body = await json(res);
  assert.match(body.error, /base58/);
  assert.equal(fetchImpl.calls.length, 0);
});

test('invalid numeric and enum params return 400 before charging', async () => {
  const fetchImpl = makeMockFetch();
  for (const path of [
    '/x402/pmamm-quote?p=1.5',
    '/x402/pmamm-quote?L=-5',
    '/x402/perps-hedge?asset=DOGE',
    '/x402/perps-hedge?leverage=100',
    '/x402/swap-route?output=DOGE',
    '/x402/swap-route?wallet=nope'
  ]) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 400, path);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('base58 validator accepts 32-byte keys and rejects short/long/bad chars', () => {
  assert.equal(isValidBase58Address(CONFIG.payTo), true);
  assert.equal(isValidBase58Address('So11111111111111111111111111111111111111112'), true);
  assert.equal(isValidBase58Address('abc'), false);
  assert.equal(isValidBase58Address('0OIl'.repeat(10)), false);
  assert.equal(isValidBase58Address(''), false);
});

test('pq-audit recovers from a primary RPC rate-limit burst by racing other hosts', async () => {
  let primaryCalls = 0;
  const fetchImpl = makeMockFetch({
    'publicnode.com': () => {
      primaryCalls += 1;
      return { status: 429, body: { jsonrpc: '2.0', error: { code: -32429, message: 'Rate limit exceeded' } } };
    }
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/pq-audit', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.quantumRiskTier, 'MODERATE_ACTIVE_SIGNER');
  assert.ok(primaryCalls >= 1);
  assert.ok(fetchImpl.calls.some((c) => c.url.endsWith('/settle')));
});

test('pq-audit never settles when every RPC host is shed', async () => {
  const shed = () => ({ status: 429, body: { error: { message: 'Rate limit exceeded' } } });
  const fetchImpl = makeMockFetch({
    'pocket.network': shed,
    'publicnode.com': shed,
    'gateway.tatum.io': shed,
    'mainnet-beta.solana.com': shed
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/pq-audit', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 502);
  const body = await json(res);
  assert.equal(body.charged, false);
  assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith('/settle')));
});

test('SPL holdings come from Jupiter when RPC token accounts are blocked', async () => {
  const fetchImpl = makeMockFetch();
  const res = await handleRequest(request('/preview/pq-audit'), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.tokenAccountsSource, 'jupiter-ultra-holdings');
  assert.equal(body.splTokenAccounts, 1);
  assert.equal(body.usdcBalance, 4);
});

test('pq overhead table matches exact NIST sizes', () => {
  const table = pqOverheadTable();
  const by = Object.fromEntries(table.map((r) => [r.scheme, r]));
  assert.deepEqual(
    [by['Falcon-512'].signatureBytes, by['Falcon-512'].publicKeyBytes],
    [666, 897]
  );
  assert.deepEqual([by['ML-DSA-44'].signatureBytes, by['ML-DSA-44'].publicKeyBytes], [2420, 1312]);
  assert.deepEqual([by['SLH-DSA-128s'].signatureBytes, by['SLH-DSA-128s'].publicKeyBytes], [7856, 32]);
  assert.deepEqual([by.Ed25519.signatureBytes, by.Ed25519.publicKeyBytes], [64, 32]);
  assert.equal(by['Falcon-512'].txPayloadDeltaBytes, 1467);
  assert.equal(by['SLH-DSA-128s'].fitsSingleLegacyTx, false);
});

test('pm-AMM invariant holds and quotes are monotone in size', () => {
  const state = pmAmmState(0.35, 100000);
  assert.ok(Math.abs(state.invariant) < 1e-6);
  const q = computePmammQuote({ p: 0.35, L: 100000, tradeUsd: 2500, tauDays: 7, totalDays: 30 });
  assert.equal(q.matrix.length, 8);
  assert.equal(q.lvr.points.length, 19);
  for (let i = 1; i < q.matrix.length; i += 1) {
    assert.ok(q.matrix[i].pmAmm.yesOut > q.matrix[i - 1].pmAmm.yesOut);
    assert.ok(q.matrix[i].pmAmm.avgPrice > q.matrix[i - 1].pmAmm.avgPrice);
  }
  assert.ok(q.targetTrade.invariantResidual < 1e-4);
  assert.equal(q.mathOps, 9 * 80 + 19);
  assert.ok(q.computeMs < 50);
});

test('pm-AMM normal CDF inverse round-trips', () => {
  for (const p of [0.01, 0.05, 0.35, 0.5, 0.8, 0.95, 0.99]) {
    assert.ok(Math.abs(capitalPhi(phiInv(p)) - p) < 1e-9, `p=${p}`);
  }
});

test('OPTIONS preflight returns 204 with CORS', async () => {
  const res = await handleRequest(request('/x402/perps-hedge', {}, 'OPTIONS'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(res.headers.get('Access-Control-Allow-Headers'), 'Content-Type, PAYMENT-SIGNATURE, X-PAYMENT, Authorization');
});

test('discovery manifest is a complete v2 resource-server document', async () => {
  const res = await handleRequest(request('/.well-known/x402'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.version, 2);
  assert.equal(body.kind, 'resource-server');
  assert.equal(body.name, 'SOLQUANT-402');
  assert.equal(body.network, CONFIG.networkV2);
  assert.equal(body.asset, CONFIG.asset);
  assert.equal(body.payTo, CONFIG.payTo);
  assert.equal(body.facilitator, CONFIG.facilitator);
  assert.equal(body.feePayer, 'MockFeePayer111111111111111111111111111111');
  assert.equal(body.resources.length, 4);
  for (const resource of body.resources) {
    assert.ok(resource.url.startsWith(BASE));
    assert.ok(resource.price.amountAtomic);
    assert.ok(resource.outputExample);
  }
});

test('llms.txt is plain text with all endpoints and payment instructions', async () => {
  const res = await handleRequest(request('/llms.txt'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /text\/plain/);
  const text = await res.text();
  assert.match(text, /SOLQUANT-402/);
  assert.match(text, /PAYMENT-SIGNATURE/);
  for (const path of PAID_ROUTES) assert.ok(text.includes(path), path);
});

test('openapi.json is 3.1.0 with four paths and 402 headers', async () => {
  const res = await handleRequest(request('/openapi.json'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const spec = await json(res);
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.info.title, 'SOLQUANT-402');
  for (const path of PAID_ROUTES) {
    assert.ok(spec.paths[path], path);
    assert.ok(spec.paths[path].get.responses['402'].headers['PAYMENT-REQUIRED']);
    assert.ok(spec.paths[path].get.responses['400']);
  }
});

test('health reports 4 endpoints, network, payTo and live feePayer', async () => {
  const res = await handleRequest(request('/api/health'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.ok, true);
  assert.equal(body.service, 'solquant-402');
  assert.equal(body.version, '1.0.0');
  assert.equal(body.network, CONFIG.networkV2);
  assert.equal(body.payTo, CONFIG.payTo);
  assert.equal(body.facilitator, CONFIG.facilitator);
  assert.equal(body.feePayer, 'MockFeePayer111111111111111111111111111111');
  assert.equal(body.endpoints, 4);
});

test('landing page is HTML with all endpoints, prices, payTo and feePayer', async () => {
  const res = await handleRequest(request('/'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /text\/html/);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  const html = await res.text();
  assert.match(html, /SOLQUANT-402/);
  for (const path of PAID_ROUTES) assert.ok(html.includes(path), path);
  assert.ok(html.includes('$0.01'));
  assert.ok(html.includes('$0.005'));
  assert.ok(html.includes(CONFIG.payTo));
  assert.ok(html.includes('MockFeePayer111111111111111111111111111111'));
  assert.ok(html.includes('@x402/fetch'));
});

test('preview/pmamm is free, fast, and marked preview:true', async () => {
  const res = await handleRequest(request('/preview/pmamm'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.preview, true);
  assert.equal(body.matrix.length, 8);
  assert.ok(body.computeMs < 50);
});

test('preview/pq-audit is free and returns the PQ migration table', async () => {
  const res = await handleRequest(request('/preview/pq-audit'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.preview, true);
  assert.equal(body.pqMigration.table.length, 4);
  assert.equal(body.quantumRiskTier, 'MODERATE_ACTIVE_SIGNER');
});

test('preview/perps-hedge is free and returns hedge sizing', async () => {
  const res = await handleRequest(request('/preview/perps-hedge'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.preview, true);
  assert.equal(body.asset, 'SOL');
  assert.equal(body.position.notionalUsd, 25000);
  assert.ok(body.hedge.hedgeBudgetUsd > 0);
  assert.ok(body.catalysts.length >= 1);
});

test('unknown route returns 404 and POST returns 405', async () => {
  const fetchImpl = makeMockFetch();
  const notFound = await handleRequest(request('/nope'), {}, { fetchImpl });
  assert.equal(notFound.status, 404);
  const method = await handleRequest(request('/x402/pmamm-quote', {}, 'POST'), {}, { fetchImpl });
  assert.equal(method.status, 405);
});

test('bundled worker exports fetch and has no node:fs or dynamic import', async () => {
  const outPath = resolve(root, 'dist/worker.mjs');
  await stat(outPath);
  const code = await readFile(outPath, 'utf8');
  assert.ok(code.length > 20000);
  assert.ok(!/node:fs/.test(code));
  assert.ok(!/\bimport\s*\(\s*['"]/.test(code.replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.ok(!/from\s+['"]node:/.test(code));
  const mod = await import(outPath);
  assert.equal(typeof mod.default.fetch, 'function');
  const res = await mod.default.fetch(request('/api/health'), {}, {});
  assert.equal(res.status, 200);
  const body = JSON.parse(await res.text());
  assert.equal(body.service, 'solquant-402');
});

test('bundled worker serves the 402 challenge with live feePayer fallback', async () => {
  const mod = await import(resolve(root, 'dist/worker.mjs'));
  const res = await mod.default.fetch(request('/x402/pmamm-quote'), {}, {});
  assert.equal(res.status, 402);
  const decoded = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED')));
  assert.equal(decoded.x402Version, 2);
  assert.ok(decoded.accepts[0].extra.feePayer.length >= 32);
});

test('feePayer falls back safely when /supported is unreachable', async () => {
  const fetchImpl = async () => {
    throw new Error('network down');
  };
  const res = await handleRequest(request('/x402/pmamm-quote'), {}, { fetchImpl });
  assert.equal(res.status, 402);
  const decoded = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED')));
  assert.equal(decoded.accepts[0].extra.feePayer, CONFIG.fallbackFeePayer);
});

test('feePayer is cached for 5 minutes across requests', async () => {
  const fetchImpl = makeMockFetch();
  await handleRequest(request('/api/health'), {}, { fetchImpl });
  await handleRequest(request('/api/health'), {}, { fetchImpl });
  const supportedCalls = fetchImpl.calls.filter((c) => c.url.endsWith('/supported'));
  assert.equal(supportedCalls.length, 1);
});
