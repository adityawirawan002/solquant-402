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
  fetchJson,
  resetFeePayerCache
} from '../src/lib/x402.mjs';
import { computePmammQuote, capitalPhi, phiInv, pmAmmState } from '../src/lib/pmamm.mjs';
import { isValidBase58Address, pqOverheadTable, resetAuditCache, resetRpcBlockMemo } from '../src/lib/solana-intel.mjs';
import { isValidMintAddress, scoreTokenSafety } from '../src/lib/token-safety.mjs';
import { extractWebPage, htmlToMarkdown, validatePublicHttpUrl } from '../src/lib/web-extract.mjs';
import { computeMarketSignals } from '../src/lib/polymarket-intel.mjs';
import { computeCommitCadence, computeMaintenanceScore, isValidRepoSlug } from '../src/lib/github-intel.mjs';
import {
  computeSolPrice,
  parsePythLatest,
  solPriceScale,
  SOL_PRICE_DEFAULT_SYMBOLS,
  SOL_PRICE_FEEDS
} from '../src/lib/sol-price.mjs';
import { swapTerminalUrlFor } from '../src/lib/routes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const BASE = 'https://x402.monis.dpdns.org';

const PAID_ROUTES = [
  '/x402/perps-hedge',
  '/x402/pmamm-quote',
  '/x402/pq-audit',
  '/x402/swap-route',
  '/x402/token-safety',
  '/x402/token-verdict',
  '/x402/wallet-risk',
  '/x402/smart-money',
  '/x402/web-extract',
  '/x402/polymarket-intel',
  '/x402/github-intel',
  '/x402/sol-price'
];
const LEGACY_ROUTES = ['/x402/perps-hedge', '/x402/pmamm-quote', '/x402/pq-audit', '/x402/swap-route', '/x402/token-safety'];
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const BASE_NETWORK = 'eip155:8453';
const SOLANA_NETWORK = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const BASE_AERO = '0x940181a94A35A4569E4529A3CDfB74e38FD98631';
const BASE_DUST = '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed';
const SOL_WALLET = 'AWLoj1kvKdq5BGWVa4BVhUyyp7RUpwYDBS6sfUdHa8DA';
const BASE_WALLET = '0x4818deE3BC53a7a77E66B33979274F4C1fc4F54a';

function dexPair({ chainId, base, symbol, liquidity, volume24h, buys, sells, volume1h, buys1h, sells1h, priceChange1h }) {
  return {
    chainId,
    dexId: chainId === 'base' ? 'aerodrome' : 'raydium',
    pairAddress: `Pair${symbol}1111111111111111111111111111111`,
    baseToken: { address: base, symbol, name: symbol },
    quoteToken: { address: chainId === 'base' ? CONFIG.baseAsset : CONFIG.asset, symbol: 'USDC' },
    priceUsd: '1.25',
    liquidity: { usd: liquidity },
    volume: { m5: 900, h1: volume1h, h6: volume1h * 6, h24: volume24h },
    fdv: 50_000_000,
    marketCap: 40_000_000,
    pairCreatedAt: 1700000000000,
    txns: {
      m5: { buys: 4, sells: 3 },
      h1: { buys: buys1h, sells: sells1h },
      h6: { buys: buys1h * 6, sells: sells1h * 6 },
      h24: { buys, sells }
    },
    priceChange: { m5: 0.2, h1: priceChange1h, h6: priceChange1h * 2, h24: 9.5 }
  };
}

function makeMockFetch(overrides = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method || 'GET').toUpperCase();
    calls.push({
      url,
      method,
      headers: init.headers || null,
      body: init.body ? JSON.parse(init.body) : null,
      signal: init.signal || null
    });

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
      const parsed = new URL(url);
      const inputMint = parsed.searchParams.get('inputMint');
      const outputMint = parsed.searchParams.get('outputMint');
      const outAmount = outputMint === CONFIG.asset
        ? '99500000'
        : (inputMint === CONFIG.asset && outputMint === JUP_MINT ? '117647058823' : '6666666666');
      return new Response(
        JSON.stringify({
          inputMint,
          inAmount: '1000000000',
          outputMint,
          outAmount,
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
    if (url.includes('token-boosts/top')) {
      return new Response(
        JSON.stringify([
          { chainId: 'solana', tokenAddress: JUP_MINT, totalAmount: 500, icon: null, description: null },
          { chainId: 'solana', tokenAddress: 'So11111111111111111111111111111111111111112', totalAmount: 300 },
          { chainId: 'base', tokenAddress: BASE_AERO, totalAmount: 250 },
          { chainId: 'base', tokenAddress: BASE_DUST, totalAmount: 100 }
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('api.dexscreener.com')) {
      const lookup = decodeURIComponent(url.split('/tokens/')[1] || '');
      const wanted = lookup.split(',').map((v) => v.toLowerCase());
      const rows = [];
      if (wanted.some((w) => w === JUP_MINT.toLowerCase() || w === 'jup')) {
        rows.push(dexPair({
          chainId: 'solana',
          base: JUP_MINT,
          symbol: 'JUP',
          liquidity: 1200000,
          volume24h: 340000,
          buys: 1040,
          sells: 1000,
          volume1h: 42000,
          buys1h: 60,
          sells1h: 40,
          priceChange1h: 1.8
        }));
      }
      if (wanted.some((w) => w === BASE_AERO.toLowerCase())) {
        rows.push(dexPair({
          chainId: 'base',
          base: BASE_AERO,
          symbol: 'AERO',
          liquidity: 2400000,
          volume24h: 900000,
          buys: 2100,
          sells: 1700,
          volume1h: 120000,
          buys1h: 150,
          sells1h: 90,
          priceChange1h: 2.4
        }));
      }
      if (wanted.some((w) => w === BASE_DUST.toLowerCase())) {
        rows.push(dexPair({
          chainId: 'base',
          base: BASE_DUST,
          symbol: 'DUST',
          liquidity: 8000,
          volume24h: 500,
          buys: 2,
          sells: 3,
          volume1h: 5,
          buys1h: 1,
          sells1h: 1,
          priceChange1h: -0.4
        }));
      }
      if (rows.length) {
        return new Response(JSON.stringify({ schemaVersion: '1.0.0', pairs: rows }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(
        JSON.stringify({
          schemaVersion: '1.0.0',
          pairs: [
            {
              chainId: 'solana',
              dexId: 'raydium',
              pairAddress: 'MockPair1111111111111111111111111111111111',
              baseToken: { address: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP' },
              quoteToken: { address: CONFIG.asset, symbol: 'USDC' },
              priceUsd: '0.85',
              liquidity: { usd: 1200000 },
              volume: { h24: 340000 },
              fdv: 90000000,
              marketCap: 80000000,
              pairCreatedAt: 1700000000000,
              txns: { h24: { buys: 1040, sells: 1000 } }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('blockscout')) {
      return new Response(
        JSON.stringify({
          items: [
            { token: { address: '0xabc0000000000000000000000000000000000001', symbol: 'XYZ', decimals: 18 }, value: '1000000000000000000' }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('mainnet.base.org') || url.includes('base.publicnode.com') || url.includes('base.llamarpc.com')) {
      const body = init.body ? JSON.parse(init.body) : {};
      const slot = (v) => v.toString(16).padStart(64, '0');
      const stringAbi = (text) => '0x' + slot(32) + slot(text.length) + Buffer.from(text).toString('hex').padEnd(64, '0');
      const isUsdc = body?.params?.[0]?.to?.toLowerCase() === CONFIG.baseAsset.toLowerCase();
      const resultMap = {
        eth_getCode: '0x6080604052348015600f57600080fd5b50',
        eth_getBalance: '0x16345785d8a0000',
        eth_getTransactionCount: '0x2a',
        eth_call: isUsdc ? '0x' + slot(250_000_000) : '0x' + slot(0)
      };
      let result = resultMap[body.method] ?? '0x0';
      if (body.method === 'eth_call') {
        const data = body?.params?.[0]?.data || '';
        if (data.startsWith('0x313ce567')) result = '0x' + slot(18);
        else if (data.startsWith('0x18160ddd')) result = '0x' + slot(10n ** 27n);
        else if (data.startsWith('0x95d89b41')) result = stringAbi('AERO');
        else if (data.startsWith('0x70a08231')) result = '0x' + slot(isUsdc ? 250_000_000 : 0);
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (
      url.includes('solana-rpc') ||
      url.includes('solana.publicnode.com') ||
      url.includes('pocket.network') ||
      url.includes('gateway.tatum.io') ||
      url.includes('mainnet-beta')
    ) {
      const body = init.body ? JSON.parse(init.body) : {};
      const encoding = body?.params?.[1]?.encoding;
      if (body.method === 'getAccountInfo' && encoding === 'jsonParsed') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              context: { slot: 1 },
              value: {
                lamports: 1461600,
                owner: CONFIG.tokenProgram,
                executable: false,
                data: {
                  program: 'spl-token',
                  space: 82,
                  parsed: {
                    type: 'mint',
                    info: {
                      mintAuthority: null,
                      freezeAuthority: null,
                      supply: '1000000000000000',
                      decimals: 6,
                      isInitialized: true
                    }
                  }
                }
              }
            }
          }),
          { status: 200 }
        );
      }
      const resultMap = {
        getAccountInfo: { context: { slot: 1 }, value: { lamports: 15000000, owner: '11111111111111111111111111111111', executable: false, data: ['', 'base64'] } },
        getBalance: { context: { slot: 1 }, value: 250_000_000 },
        getTokenLargestAccounts: {
          context: { slot: 1 },
          value: [
            { address: 'Top1', uiAmount: 100000000000000, amount: '100000000000000', decimals: 6 },
            { address: 'Top2', uiAmount: 50000000000000, amount: '50000000000000', decimals: 6 }
          ]
        },
        getSignaturesForAddress: [
          { signature: 'Sig1', blockTime: 1700000000, err: null },
          { signature: 'Sig2', blockTime: 1700000001, err: { InstructionError: [0, 'Custom'] } }
        ],
        getTokenAccountsByOwner: {
          context: { slot: 1 },
          value: [
            { account: { data: { parsed: { info: { mint: CONFIG.asset, tokenAmount: { uiAmount: 4, decimals: 6 }, state: 'initialized' } } } } },
            { account: { data: { parsed: { info: { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', tokenAmount: { uiAmount: 1500000, decimals: 5 }, state: 'initialized' } } } } }
          ]
        },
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

test('all paid routes return 402 with dual-chain v2 PAYMENT-REQUIRED and v1 accepts', async () => {
  const fetchImpl = makeMockFetch();
  for (const path of PAID_ROUTES) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 402, path);
    const header = res.headers.get('PAYMENT-REQUIRED');
    assert.ok(header && header.length > 50, `${path} header`);
    const decoded = JSON.parse(base64DecodeUtf8(header));
    assert.equal(decoded.x402Version, 2);
    assert.equal(decoded.accepts.length, 2);
    assert.equal(decoded.accepts[0].network, CONFIG.networkV2);
    assert.equal(decoded.accepts[0].scheme, 'exact');
    assert.equal(decoded.accepts[0].asset, CONFIG.asset);
    assert.equal(decoded.accepts[0].payTo, CONFIG.payTo);
    assert.equal(decoded.accepts[0].extra.feePayer, 'MockFeePayer111111111111111111111111111111');
    assert.equal(decoded.accepts[1].network, BASE_NETWORK);
    assert.equal(decoded.accepts[1].asset, CONFIG.baseAsset);
    assert.equal(decoded.accepts[1].payTo, CONFIG.basePayTo);
    // v2 `extra` is free-form; Base keeps EIP-712 fields and adds the
    // Bazaar-visible resource/description/mimeType display trio.
    assert.equal(decoded.accepts[1].extra.name, 'USD Coin');
    assert.equal(decoded.accepts[1].extra.version, '2');
    assert.equal(decoded.accepts[1].extra.mimeType, 'application/json');
    assert.equal(decoded.accepts[1].extra.resource, `${BASE}${path}`);
    assert.ok(decoded.accepts[1].extra.description.length > 20);
    // Solana keeps the sponsored feePayer plus the same display trio.
    assert.equal(decoded.accepts[0].extra.mimeType, 'application/json');
    assert.equal(decoded.accepts[0].extra.resource, `${BASE}${path}`);
    assert.equal(decoded.accepts[0].extra.description, decoded.accepts[1].extra.description);
    assert.ok(decoded.extensions.bazaar.info.input.queryParams);
    assert.equal(decoded.extensions.bazaar.info.output.type, 'json');
    assert.ok(decoded.extensions.bazaar.info.output.example);
    const schema = decoded.extensions.bazaar.schema;
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.type, 'object');
    assert.equal(schema.properties.input.properties.type.const, 'http');
    assert.deepEqual(schema.properties.input.properties.method.enum, ['GET']);
    assert.equal(schema.properties.input.properties.queryParams.additionalProperties, false);
    assert.deepEqual(schema.properties.input.required, ['type', 'method']);
    assert.deepEqual(schema.required, ['input']);
    assert.equal(schema.properties.output.properties.type.const, 'json');
    assert.deepEqual(schema.properties.output.required, ['type']);
    assert.ok(decoded.resource.url.startsWith(BASE), 'challenge resource must be fetchable');

    const body = await json(res);
    assert.equal(body.x402Version, 2);
    assert.equal(body.accepts.length, 4);
    assert.equal(body.accepts[0].network, BASE_NETWORK);
    assert.equal(body.accepts[1].network, CONFIG.networkV2);
    assert.equal(body.accepts[2].network, 'base');
    assert.equal(body.accepts[3].network, 'solana');
    assert.equal(body.accepts[0].maxAmountRequired, body.accepts[0].amount);
    assert.equal(body.accepts[3].maxAmountRequired, body.accepts[0].amount);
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
    '/x402/swap-route': '5000',
    '/x402/token-safety': '4000',
    '/x402/token-verdict': '10000',
    '/x402/wallet-risk': '8000',
    '/x402/smart-money': '10000',
    '/x402/web-extract': '15000',
    '/x402/polymarket-intel': '20000',
    '/x402/github-intel': '15000',
    '/x402/sol-price': '1000'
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

test('discovery manifest is a complete dual-chain v2 resource-server document', async () => {
  const res = await handleRequest(request('/.well-known/x402'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  // x402scan compatibility: version 1 with resources as full URL strings.
  assert.equal(body.version, 1);
  assert.equal(body.x402Version, 2);
  assert.equal(body.kind, 'resource-server');
  assert.equal(body.name, 'SOLQUANT-402');
  assert.equal(body.network, CONFIG.networkV2);
  assert.equal(body.asset, CONFIG.asset);
  assert.equal(body.payTo, CONFIG.payTo);
  assert.equal(body.facilitator, CONFIG.facilitator);
  assert.equal(body.feePayer, 'MockFeePayer111111111111111111111111111111');
  assert.equal(body.resources.length, 12);
  for (const resource of body.resources) {
    assert.equal(typeof resource, 'string');
    assert.ok(resource.startsWith(`${BASE}/x402/`));
  }
  assert.deepEqual(body.resources, [
    `${BASE}/x402/perps-hedge`,
    `${BASE}/x402/pmamm-quote`,
    `${BASE}/x402/pq-audit`,
    `${BASE}/x402/swap-route`,
    `${BASE}/x402/token-safety`,
    `${BASE}/x402/token-verdict`,
    `${BASE}/x402/wallet-risk`,
    `${BASE}/x402/smart-money`,
    `${BASE}/x402/web-extract`,
    `${BASE}/x402/polymarket-intel`,
    `${BASE}/x402/github-intel`,
    `${BASE}/x402/sol-price`
  ]);
  assert.equal(body.endpoints.length, 12);
  for (const endpoint of body.endpoints) {
    assert.ok(endpoint.url.startsWith(BASE));
    assert.ok(endpoint.price.amountAtomic);
    assert.ok(endpoint.outputExample);
    assert.ok(endpoint.method === 'GET');
  }
  assert.ok(Array.isArray(body.ownershipProofs));
  assert.ok(body.instructions.includes('PAYMENT-SIGNATURE'));
});

test('favicon is served at /favicon.svg and the landing page links it', async () => {
  const fetchImpl = makeMockFetch();
  const icon = await handleRequest(request('/favicon.svg'), {}, { fetchImpl });
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get('Content-Type'), /image\/svg\+xml/);
  const svg = await icon.text();
  assert.ok(svg.startsWith('<svg'));
  const html = await (await handleRequest(request('/'), {}, { fetchImpl })).text();
  assert.ok(html.includes('href="/favicon.svg"'));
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

test('openapi.json is 3.1.0 with twelve paths plus /mcp and 402 headers', async () => {
  const res = await handleRequest(request('/openapi.json'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const spec = await json(res);
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.info.title, 'SOLQUANT-402');
  for (const path of PAID_ROUTES) {
    assert.ok(spec.paths[path], path);
    assert.ok(spec.paths[path].get.responses['402'].headers['PAYMENT-REQUIRED']);
    assert.ok(spec.paths[path].get.responses['400']);
    const op = spec.paths[path].get;
    assert.deepEqual(op.security, [], path);
    assert.ok(op['x-payment-info'], `${path} x-payment-info`);
    assert.equal(op['x-payment-info'].price.mode, 'fixed');
    assert.equal(op['x-payment-info'].price.currency, 'USD');
    assert.match(op['x-payment-info'].price.amount, /^0\.\d{6}$/);
    assert.deepEqual(op['x-payment-info'].protocols[0].x402.networks, [SOLANA_NETWORK, BASE_NETWORK]);
    assert.equal(op['x-payment-info'].protocols[0].x402.version, 2);
    assert.equal(op['x-payment-info'].protocols[0].x402.scheme, 'exact');
  }
  assert.ok(spec.info['x-guidance'].includes('PAYMENT-SIGNATURE'));
  assert.equal(spec.info.contact.email, 'tonicaeleana20071994@outlook.com');
  assert.equal(spec.info.contact.url, BASE);
  assert.equal(spec.paths['/mcp'].post.security.length, 0);
});

test('health reports 12 endpoints, both networks, payTo and live feePayer', async () => {
  const res = await handleRequest(request('/api/health'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.ok, true);
  assert.equal(body.service, 'solquant-402');
  assert.equal(body.version, '1.3.0');
  assert.equal(body.network, CONFIG.networkV2);
  assert.equal(body.payTo, CONFIG.payTo);
  assert.equal(body.facilitator, CONFIG.facilitator);
  assert.equal(body.feePayer, 'MockFeePayer111111111111111111111111111111');
  assert.equal(body.endpoints, 12);
  assert.equal(body.previews, 12);
});

test('landing page is HTML with all endpoints, both chains, prices, payTo and feePayer', async () => {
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

function postRequest(path, body) {
  return new Request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

test('Base v2 payment payload verifies and settles against eip155:8453 requirements', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({
    x402Version: 2,
    scheme: 'exact',
    network: BASE_NETWORK,
    payload: { signature: '0xabc' }
  });
  const res = await handleRequest(request('/x402/token-safety', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.payment.settled, true);
  assert.equal(body.payment.chain, 'base');
  assert.equal(body.payment.network, BASE_NETWORK);
  assert.equal(body.payment.amountAtomic, '4000');
  const verifyCall = fetchImpl.calls.find((c) => c.url.endsWith('/verify'));
  assert.equal(verifyCall.body.paymentRequirements.network, BASE_NETWORK);
  assert.equal(verifyCall.body.paymentRequirements.asset, CONFIG.baseAsset);
  assert.equal(verifyCall.body.paymentRequirements.payTo, CONFIG.basePayTo);
  assert.equal(verifyCall.body.paymentRequirements.extra.name, 'USD Coin');
  assert.equal(verifyCall.body.paymentRequirements.extra.version, '2');
  assert.equal(verifyCall.body.paymentRequirements.extra.resource, `${BASE}/x402/token-safety`);
  const settleCall = fetchImpl.calls.find((c) => c.url.endsWith('/settle'));
  assert.equal(settleCall.body.paymentRequirements.network, BASE_NETWORK);
  const receipt = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-RESPONSE')));
  assert.equal(receipt.network, BASE_NETWORK);
  assert.equal(receipt.asset, CONFIG.baseAsset);
  assert.equal(receipt.payTo, CONFIG.basePayTo);
});

test('Base selection also works from paymentPayload.accepted.network and legacy v1 base', async () => {
  const fetchImpl = makeMockFetch();
  const nested = base64Json({ x402Version: 2, accepted: { network: BASE_NETWORK }, payload: {} });
  const res = await handleRequest(request('/x402/pmamm-quote', { 'PAYMENT-SIGNATURE': nested }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const verifyCall = fetchImpl.calls.find((c) => c.url.endsWith('/verify'));
  assert.equal(verifyCall.body.paymentRequirements.network, BASE_NETWORK);

  resetFeePayerCache();
  const fetchImpl2 = makeMockFetch();
  const legacy = base64Json({ x402Version: 1, network: 'base', payload: {} });
  const res2 = await handleRequest(request('/x402/pmamm-quote', { 'X-PAYMENT': legacy }), {}, { fetchImpl: fetchImpl2 });
  assert.equal(res2.status, 200);
  const body2 = await json(res2);
  assert.equal(body2.payment.chain, 'base');
  assert.equal(body2.payment.network, 'base');
  const verify2 = fetchImpl2.calls.find((c) => c.url.endsWith('/verify'));
  assert.equal(verify2.body.paymentRequirements.network, 'base');
  assert.equal(verify2.body.paymentRequirements.maxAmountRequired, '5000');
  assert.equal(verify2.body.paymentRequirements.payTo, CONFIG.basePayTo);
});

test('Solana payload network still selects Solana requirements and receipt', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, network: SOLANA_NETWORK, payload: {} });
  const res = await handleRequest(request('/x402/perps-hedge', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.payment.chain, 'solana');
  assert.equal(body.payment.network, SOLANA_NETWORK);
  const verifyCall = fetchImpl.calls.find((c) => c.url.endsWith('/verify'));
  assert.equal(verifyCall.body.paymentRequirements.network, SOLANA_NETWORK);
  assert.equal(verifyCall.body.paymentRequirements.payTo, CONFIG.payTo);
});

test('preview/token-safety is free and scores the default JUP mint', async () => {
  const fetchImpl = makeMockFetch();
  const res = await handleRequest(request('/preview/token-safety'), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.preview, true);
  assert.equal(body.mint, JUP_MINT);
  assert.equal(body.token.exists, true);
  assert.equal(body.token.mintAuthority, null);
  assert.equal(body.token.freezeAuthority, null);
  assert.equal(body.token.decimals, 6);
  assert.equal(body.token.isInitialized, true);
  assert.equal(body.market.dexId, 'raydium');
  assert.equal(body.roundTrip.sellable, true);
  assert.ok(body.roundTrip.roundTripLossBps > 0);
  assert.equal(body.riskScore, 0);
  assert.equal(body.verdict, 'SAFE');
  assert.deepEqual(body.flags, []);
  assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith('/verify')));
});

test('invalid token-safety mint returns 400 before any fetch or charge', async () => {
  const fetchImpl = makeMockFetch();
  const bad = await handleRequest(request('/x402/token-safety?mint=not-a-mint', { 'PAYMENT-SIGNATURE': base64Json({ x402Version: 2, payload: {} }) }), {}, { fetchImpl });
  assert.equal(bad.status, 400);
  const body = await json(bad);
  assert.match(body.error, /base58/);
  assert.equal(body.field, 'mint');
  assert.equal(fetchImpl.calls.length, 0);

  const preview = await handleRequest(request('/preview/token-safety?mint=0OIl'), {}, { fetchImpl });
  assert.equal(preview.status, 400);
});

test('mint validator accepts real mints and rejects malformed values', () => {
  assert.equal(isValidMintAddress(JUP_MINT), true);
  assert.equal(isValidMintAddress(CONFIG.asset), true);
  assert.equal(isValidMintAddress('abc'), false);
  assert.equal(isValidMintAddress('0OIl'.repeat(10)), false);
  assert.equal(isValidMintAddress(''), false);
});

test('honeypot (no sell route) yields UNSELLABLE_HONEYPOT and HIGH_RISK', async () => {
  const fetchImpl = makeMockFetch({
    'lite-api.jup.ag': ({ url }) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('outputMint') === CONFIG.asset) {
        return { status: 404, body: { error: 'no route' } };
      }
      return {
        status: 200,
        body: { inputMint: CONFIG.asset, outputMint: parsed.searchParams.get('outputMint'), outAmount: '117647058823', routePlan: [{ swapInfo: { label: 'Raydium' }, percent: 100 }] }
      };
    }
  });
  const res = await handleRequest(request('/preview/token-safety'), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.roundTrip.sellable, false);
  assert.ok(body.flags.includes('UNSELLABLE_HONEYPOT'));
  assert.ok(body.riskScore > 60);
  assert.equal(body.verdict, 'HIGH_RISK');
});

test('active mint/freeze authorities raise flags and the deterministic score', () => {
  const account = {
    exists: true,
    owner: CONFIG.tokenProgram,
    info: {
      mintAuthority: CONFIG.payTo,
      freezeAuthority: CONFIG.payTo,
      supply: '1000',
      decimals: 6,
      isInitialized: true
    }
  };
  const dex = { liquidityUsd: 5_000, volume24hUsd: 10, fdvUsd: 1000, ageHours: 2, dexId: 'raydium', buySellRatio24h: 0.4 };
  const roundTrip = { available: true, sellable: true, roundTripLossBps: 650, routeHops: 3 };
  const scored = scoreTokenSafety({ mint: JUP_MINT, account, dex, roundTrip });
  assert.equal(scored.riskScore, 100);
  assert.equal(scored.verdict, 'HIGH_RISK');
  for (const flag of [
    'MINT_AUTHORITY_ACTIVE',
    'FREEZE_AUTHORITY_ACTIVE',
    'LOW_LIQUIDITY',
    'NEW_PAIR_UNDER_24H',
    'HIGH_ROUNDTRIP_SLIPPAGE',
    'SELL_PRESSURE_24H'
  ]) {
    assert.ok(scored.flags.includes(flag), flag);
  }
  const clean = scoreTokenSafety({
    mint: JUP_MINT,
    account: { exists: true, info: { mintAuthority: null, freezeAuthority: null, isInitialized: true } },
    dex: { liquidityUsd: 2_000_000, ageHours: 500, buySellRatio24h: 1.1 },
    roundTrip: { available: true, sellable: true, roundTripLossBps: 40 }
  });
  assert.equal(clean.riskScore, 0);
  assert.equal(clean.verdict, 'SAFE');
  assert.deepEqual(clean.flags, []);
});

test('token-safety paid path returns the scored payload and settles 4000 atomic', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, network: SOLANA_NETWORK, payload: {} });
  const res = await handleRequest(request(`/x402/token-safety?mint=${JUP_MINT}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.payment.amountAtomic, '4000');
  assert.equal(body.payment.amountUsd, '$0.004');
  assert.equal(body.verdict, 'SAFE');
  assert.ok(Array.isArray(body.flags));
});

test('POST /mcp initialize returns MCP 2025-03-26 server info', async () => {
  const res = await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.jsonrpc, '2.0');
  assert.equal(body.id, 1);
  assert.equal(body.result.protocolVersion, '2025-03-26');
  assert.equal(body.result.serverInfo.name, 'solquant-402');
  assert.ok(body.result.capabilities.tools);
});

test('POST /mcp tools/list advertises all twelve tools with x402 URLs, dual-chain prices and schemas', async () => {
  const res = await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' }), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 200);
  const body = await json(res);
  const tools = body.result.tools;
  assert.equal(tools.length, 12);
  assert.deepEqual(tools.map((t) => t.name), [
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
  ]);
  const safety = tools.find((t) => t.name === 'token_safety');
  assert.equal(safety._meta['solquant/x402Url'], `${BASE}/x402/token-safety`);
  assert.equal(safety._meta['solquant/previewUrl'], `${BASE}/preview/token-safety`);
  assert.equal(safety._meta['solquant/priceAtomic'], '4000');
  assert.equal(safety._meta['solquant/accepts'].base.network, BASE_NETWORK);
  assert.equal(safety._meta['solquant/accepts'].base.asset, CONFIG.baseAsset);
  assert.equal(safety._meta['solquant/accepts'].base.payTo, CONFIG.basePayTo);
  assert.equal(safety._meta['solquant/accepts'].solana.network, SOLANA_NETWORK);
  assert.equal(safety._meta['solquant/accepts'].solana.payTo, CONFIG.payTo);
  assert.equal(safety.inputSchema.properties.mint.type, 'string');
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.ok(tool._meta['solquant/priceUsd']);
  }
});

test('POST /mcp tools/call explains the paid and preview URLs; ping and errors are spec-shaped', async () => {
  const call = await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pq_audit', arguments: { address: CONFIG.payTo } } }), {}, { fetchImpl: makeMockFetch() });
  assert.equal(call.status, 200);
  const callBody = await json(call);
  assert.equal(callBody.result.isError, false);
  const text = JSON.parse(callBody.result.content[0].text);
  assert.equal(text.paid.url, `${BASE}/x402/pq-audit`);
  assert.equal(text.freePreview.url, `${BASE}/preview/pq-audit`);
  assert.match(text.paid.howTo, /PAYMENT-SIGNATURE/);

  const ping = await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 4, method: 'ping' }), {}, { fetchImpl: makeMockFetch() });
  assert.deepEqual(await json(ping), { jsonrpc: '2.0', id: 4, result: {} });

  const missing = await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 5, method: 'nope' }), {}, { fetchImpl: makeMockFetch() });
  assert.equal((await json(missing)).error.code, -32601);

  const badTool = await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'nope' } }), {}, { fetchImpl: makeMockFetch() });
  assert.equal((await json(badTool)).error.code, -32602);

  const parseError = await handleRequest(postRequest('/mcp', '{not json'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(parseError.status, 400);
  assert.equal((await json(parseError)).error.code, -32700);

  const del = await handleRequest(request('/mcp', {}, 'DELETE'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(del.status, 204);

  const method = await handleRequest(request('/mcp', {}, 'PUT'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(method.status, 405);
});

test('discovery manifest lists Base USDC alongside Solana USDC in alsoAccepts', async () => {
  const res = await handleRequest(request('/.well-known/x402'), {}, { fetchImpl: makeMockFetch() });
  const body = await json(res);
  assert.equal(body.endpointCount, 12);
  assert.ok(body.networks.includes(BASE_NETWORK));
  assert.ok(body.networks.includes(SOLANA_NETWORK));
  assert.equal(body.payToByChain.base, CONFIG.basePayTo);
  assert.equal(body.payToByChain.solana, CONFIG.payTo);
  const base = body.alsoAccepts.find((a) => a.network === BASE_NETWORK);
  const sol = body.alsoAccepts.find((a) => a.network === SOLANA_NETWORK);
  assert.equal(base.asset, CONFIG.baseAsset);
  assert.equal(base.payTo, CONFIG.basePayTo);
  assert.equal(base.extra.name, 'USD Coin');
  assert.equal(base.extra.version, '2');
  assert.equal(sol.asset, CONFIG.asset);
  assert.equal(sol.payTo, CONFIG.payTo);
  assert.equal(body.mcp.url, `${BASE}/mcp`);
  assert.equal(body.previews.length, 12);
});

test('openapi + landing + health surface token-safety, /mcp and both chains', async () => {
  const fetchImpl = makeMockFetch();
  const spec = await json(await handleRequest(request('/openapi.json'), {}, { fetchImpl }));
  assert.ok(spec.paths['/x402/token-safety']);
  assert.ok(spec.paths['/mcp'].post);
  assert.equal(spec.info.version, '1.3.0');
  assert.ok(spec['x-x402'].networks.includes(BASE_NETWORK));
  assert.equal(spec['x-x402'].alsoAccepts[0].payTo, CONFIG.basePayTo);

  const html = await (await handleRequest(request('/'), {}, { fetchImpl })).text();
  assert.ok(html.includes('/x402/token-safety'));
  assert.ok(html.includes('/preview/token-safety'));
  assert.ok(html.includes('/mcp'));
  assert.ok(html.includes(CONFIG.basePayTo));
  assert.ok(html.includes(CONFIG.payTo));
  assert.ok(html.includes(CONFIG.baseNetworkV2));
  assert.ok(html.includes(CONFIG.baseAsset));

  const health = await json(await handleRequest(request('/api/health'), {}, { fetchImpl }));
  assert.equal(health.endpoints, 12);
  assert.equal(health.base.payTo, CONFIG.basePayTo);
  assert.equal(health.base.network, BASE_NETWORK);
  assert.equal(health.solana.payTo, CONFIG.payTo);
});

test('bundled worker contains token-safety + MCP and still has no node builtins', async () => {
  const code = await readFile(resolve(root, 'dist/worker.mjs'), 'utf8');
  assert.ok(code.includes('/x402/token-safety'));
  assert.ok(code.includes('token_safety'));
  assert.ok(code.includes('tools/list'));
  assert.ok(code.includes(CONFIG.basePayTo));
  assert.ok(!/from\s+['"]node:/.test(code));
  assert.ok(!/\brequire\s*\(/.test(code));
});

/* ─────────────────── moni-swap referral deep links ─────────────────── */

test('Solana token endpoints expose the moni-swap referral deep link', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const expected = (mint) => `https://swap.monis.dpdns.org/token/${mint}`;
  const SOL_MINT = 'So11111111111111111111111111111111111111112';

  const safety = await json(
    await handleRequest(request(`/x402/token-safety?mint=${JUP_MINT}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl })
  );
  assert.equal(safety.swapTerminalUrl, expected(JUP_MINT));

  const safetyPreview = await json(await handleRequest(request('/preview/token-safety'), {}, { fetchImpl }));
  assert.equal(safetyPreview.swapTerminalUrl, expected(JUP_MINT));

  const swap = await json(
    await handleRequest(request('/x402/swap-route?output=SOL&amountUsd=1000', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl })
  );
  assert.equal(swap.output.symbol, 'SOL');
  assert.equal(swap.swapTerminalUrl, expected(SOL_MINT));

  const verdict = await json(
    await handleRequest(request('/x402/token-verdict?symbol=JUP', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl })
  );
  assert.equal(verdict.chain, 'solana');
  assert.equal(verdict.swapTerminalUrl, expected(JUP_MINT));

  const verdictPreview = await json(
    await handleRequest(request('/preview/token-verdict?symbol=JUP'), {}, { fetchImpl })
  );
  assert.equal(verdictPreview.swapTerminalUrl, expected(JUP_MINT));
});

test('Base token-verdict responses do not carry a Solana swap link', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const body = await json(
    await handleRequest(request(`/x402/token-verdict?address=${BASE_AERO}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl })
  );
  assert.equal(body.chain, 'base');
  assert.equal(body.swapTerminalUrl, undefined);
  assert.ok(!JSON.stringify(body).includes('swap.monis.dpdns.org'));
});

test('swapTerminalUrlFor only accepts a real 32-byte base58 Solana mint', () => {
  assert.equal(swapTerminalUrlFor(JUP_MINT), `https://swap.monis.dpdns.org/token/${JUP_MINT}`);
  assert.equal(swapTerminalUrlFor(CONFIG.asset), `https://swap.monis.dpdns.org/token/${CONFIG.asset}`);
  assert.equal(swapTerminalUrlFor('not-a-mint'), null);
  assert.equal(swapTerminalUrlFor('0OIl'.repeat(10)), null);
  assert.equal(swapTerminalUrlFor(BASE_AERO), null);
  assert.equal(swapTerminalUrlFor(''), null);
  assert.equal(swapTerminalUrlFor(null), null);
});

/* ───────────────────────── v1.2 token-verdict ───────────────────────── */

test('token-verdict Solana: mint/freeze authority, top-10 concentration, Jupiter round trip, PASS verdict', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/token-verdict?symbol=JUP', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.chain, 'solana');
  assert.equal(body.address, JUP_MINT);
  assert.equal(body.verdict, 'PASS');
  assert.equal(body.verdict_score, 100);
  assert.deepEqual(body.risk_flags, []);
  assert.equal(body.metrics.top10_holder_pct, 15);
  assert.equal(body.metrics.liquidity_usd, 1200000);
  assert.equal(body.metrics.volume_24h_usd, 340000);
  assert.equal(body.metrics.roundtrip_slippage_bps, 50);
  assert.equal(body.metrics.contract_verified_code, null);
  assert.equal(body.token.mint_authority, null);
  assert.equal(body.token.freeze_authority, null);
  assert.equal(body.roundtrip.sellable, true);
  assert.match(body.disclaimer, /not investment advice/);
  assert.equal(body.provenance.fetched_at.length > 10, true);
  assert.deepEqual(body.warnings, []);
  assert.equal(body.payment.amountAtomic, '10000');
  assert.ok(fetchImpl.calls.some((c) => c.body?.method === 'getTokenLargestAccounts'));
  assert.ok(fetchImpl.calls.some((c) => c.url.includes('/quote')));
});

test('token-verdict Base: eth_getCode + ABI decimals/supply/symbol decode, chainId filtered pairs', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request(`/x402/token-verdict?address=${BASE_AERO}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.chain, 'base');
  assert.equal(body.address, BASE_AERO);
  assert.equal(body.symbol, 'AERO');
  assert.equal(body.verdict, 'PASS');
  assert.equal(body.metrics.contract_verified_code, true);
  assert.equal(body.metrics.decimals, 18);
  assert.equal(body.metrics.supply, '1000000000000000000000000000');
  assert.equal(body.metrics.supply_ui, 1000000000);
  assert.equal(body.metrics.liquidity_usd, 2400000);
  assert.equal(body.metrics.roundtrip_slippage_bps, null);
  assert.equal(body.roundtrip, null);
  assert.equal(body.payment.amountAtomic, '10000');
  // Base path must never call Solana RPC or Jupiter.
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes('pocket.network')));
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes('lite-api.jup.ag')));
});

test('token-verdict accepts ?mint alias, symbol+chain, and auto-detects 0x addresses', async () => {
  const fetchImpl = makeMockFetch();
  for (const path of [
    `/x402/token-verdict?mint=${JUP_MINT}`,
    '/x402/token-verdict?symbol=JUP&chain=solana',
    `/x402/token-verdict?address=${BASE_AERO}&chain=base`
  ]) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 402, path);
    const decoded = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED')));
    assert.equal(decoded.accepts[0].amount, '10000');
  }
});

test('token-verdict bare URL returns 402 so indexers can price it (no 400)', async () => {
  const res = await handleRequest(request('/x402/token-verdict'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 402);
  assert.equal(JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED'))).accepts.length, 2);
});

test('token-verdict rejects malformed/mismatched input with 400 before any charge', async () => {
  const fetchImpl = makeMockFetch();
  const cases = [
    ['/x402/token-verdict?address=0xdeadbeef', /EVM address/],
    ['/x402/token-verdict?address=not-an-address', /base58/],
    ['/x402/token-verdict?symbol=NOTATOKEN', /Unknown symbol/],
    [`/x402/token-verdict?address=${BASE_AERO}&chain=solana`, /does not match/],
    [`/x402/token-verdict?address=${JUP_MINT}&chain=base`, /does not match/],
    ['/x402/token-verdict?symbol=JUP&chain=ethereum', /chain must be one of/]
  ];
  for (const [path, pattern] of cases) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 400, path);
    assert.match((await json(res)).error, pattern, path);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('token-verdict degrades gracefully with warnings when every upstream fails', async () => {
  const dead = () => ({ status: 503, body: { error: 'down' } });
  const fetchImpl = makeMockFetch({
    'pocket.network': dead,
    'solana.publicnode.com': dead,
    'solana-rpc.publicnode.com': dead,
    'gateway.tatum.io': dead,
    'mainnet-beta.solana.com': dead,
    'api.dexscreener.com': dead,
    'lite-api.jup.ag': dead
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/token-verdict?symbol=JUP', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200, 'partial data must still settle, never 502');
  const body = await json(res);
  assert.ok(body.warnings.length >= 3);
  assert.ok(body.warnings.some((w) => w.startsWith('SOLANA_RPC_UNAVAILABLE')));
  assert.ok(body.warnings.some((w) => w.startsWith('DEXSCREENER_UNAVAILABLE')));
  assert.ok(body.warnings.some((w) => w.startsWith('JUPITER_BUY_QUOTE_UNAVAILABLE')));
  assert.equal(body.metrics.liquidity_usd, null);
  assert.equal(body.metrics.roundtrip_slippage_bps, null);
  assert.ok(body.risk_flags.includes('MINT_NOT_FOUND'));
  assert.ok(body.risk_flags.includes('ROUNDTRIP_QUOTE_UNAVAILABLE'));
  assert.ok(body.risk_flags.includes('MARKET_DATA_UNAVAILABLE'));
  // A mint that cannot be read at all is hard-capped at 20 (CRITICAL); the
  // additive penalties alone would have said 30, which would overstate safety.
  assert.equal(body.verdict_score, 20);
  assert.equal(body.verdict, 'CRITICAL');
  assert.equal(body.symbol, null);
  // Partial provenance is explicit, not fabricated.
  assert.ok(body.provenance.sources.some((s) => s.status === 'unavailable'));
});

test('token-verdict flags active mint+freeze authority and extreme concentration', async () => {
  const authoritative = () => ({
      body: {
        jsonrpc: '2.0',
        id: 1,
        result: {
          value: {
            owner: CONFIG.tokenProgram,
            data: {
              parsed: {
                info: { mintAuthority: 'Auth111', freezeAuthority: 'Freeze111', supply: '1000000000', decimals: 6, isInitialized: true }
              }
            }
          }
        }
      }
    });
  const fetchImpl = makeMockFetch({
    'pocket.network': authoritative,
    'solana.publicnode.com': authoritative,
    'solana-rpc.publicnode.com': authoritative,
    'gateway.tatum.io': authoritative,
    'mainnet-beta.solana.com': authoritative
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/token-verdict?symbol=JUP', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  const body = await json(res);
  assert.ok(body.risk_flags.includes('MINT_AUTHORITY_ACTIVE'));
  assert.ok(body.risk_flags.includes('FREEZE_AUTHORITY_ACTIVE'));
  assert.equal(body.token.mint_authority, 'Auth111');
  assert.equal(body.token.freeze_authority, 'Freeze111');
  assert.equal(body.verdict_score, 55);
  assert.equal(body.verdict, 'CAUTION');
});

/* ───────────────────────── v1.2 wallet-risk ───────────────────────── */

test('wallet-risk Solana: balances, 25-sig failed rate, activity velocity, HHI, unpriced tokens', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request(`/x402/wallet-risk?address=${SOL_WALLET}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.chain, 'solana');
  assert.equal(body.address, SOL_WALLET);
  assert.equal(body.account_type, 'wallet');
  assert.equal(body.balances.native_symbol, 'SOL');
  assert.equal(body.balances.native, 0.25);
  assert.equal(body.balances.token_count, 2);
  assert.equal(body.balances.non_zero_token_count, 2);
  assert.equal(body.activity.signatures_sampled, 2);
  assert.equal(body.activity.failed_transactions, 1);
  assert.equal(body.activity.failed_tx_rate, 0.5);
  assert.ok(body.risk_flags.includes('HIGH_FAILED_TX_RATE'));
  assert.ok(body.risk_flags.includes('DORMANT_OVER_90D'));
  assert.ok(body.concentration.unpriced_tokens >= 1);
  assert.ok(body.risk_flags.includes('UNPRICED_TOKENS'));
  assert.ok(body.risk_score >= 0 && body.risk_score <= 100);
  assert.ok(['LOW', 'MODERATE', 'ELEVATED', 'HIGH'].includes(body.risk_tier));
  assert.ok(fetchImpl.calls.some((c) => c.body?.method === 'getTokenAccountsByOwner'));
  assert.equal(body.payment.amountAtomic, '8000');
});

test('wallet-risk Base: EOA-vs-contract, nonce tier, 6 canonical ERC-20 balanceOf calls, Blockscout', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request(`/x402/wallet-risk?address=${BASE_WALLET}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.chain, 'base');
  assert.equal(body.account_type, 'contract');
  assert.equal(body.balances.native, 0.1);
  assert.equal(body.balances.native_usd, null, 'native ETH is never priced without a source');
  assert.equal(body.balances.usdc_usd, 250);
  assert.equal(body.activity.nonce, 42);
  assert.equal(body.activity.activity_tier, 'normal');
  assert.equal(body.concentration.blockscout_tokens, 1);
  assert.ok(body.risk_flags.includes('CONTRACT_ACCOUNT'));
  assert.ok(body.warnings.some((w) => w.startsWith('NATIVE_ETH_PRICE_UNAVAILABLE')));
  const balanceOfCalls = fetchImpl.calls.filter((c) => c.body?.method === 'eth_call' && String(c.body?.params?.[0]?.data).startsWith('0x70a08231'));
  assert.equal(balanceOfCalls.length, 6);
  assert.equal(body.payment.amountAtomic, '8000');
});

test('wallet-risk Base falls back cleanly when Blockscout times out', async () => {
  const fetchImpl = makeMockFetch({
    blockscout: () => {
      throw new Error('aborted');
    }
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request(`/x402/wallet-risk?address=${BASE_WALLET}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.concentration.blockscout_tokens, null);
  assert.ok(body.warnings.some((w) => w.startsWith('BLOCKSCOUT_UNAVAILABLE')));
  assert.equal(body.balances.usdc_usd, 250, 'canonical balances still resolve');
});

test('wallet-risk bare URL returns 402 and paid call without address returns 400', async () => {
  const fetchImpl = makeMockFetch();
  const bare = await handleRequest(request('/x402/wallet-risk'), {}, { fetchImpl });
  assert.equal(bare.status, 402);
  const payload = base64Json({ x402Version: 2, payload: {} });
  const paid = await handleRequest(request('/x402/wallet-risk', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(paid.status, 400);
  assert.match((await json(paid)).error, /required/);
  assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith('/settle')));
});

test('wallet-risk rejects malformed addresses and chain mismatches with 400 before charging', async () => {
  const fetchImpl = makeMockFetch();
  const cases = [
    ['/x402/wallet-risk?address=0xdeadbeef', /EVM address/],
    ['/x402/wallet-risk?address=nope', /base58/],
    [`/x402/wallet-risk?address=${BASE_WALLET}&chain=solana`, /does not match/],
    [`/x402/wallet-risk?address=${SOL_WALLET}&chain=base`, /does not match/],
    [`/x402/wallet-risk?address=${SOL_WALLET}&chain=tron`, /chain must be one of/]
  ];
  for (const [path, pattern] of cases) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 400, path);
    assert.match((await json(res)).error, pattern, path);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('wallet-risk degrades gracefully with explicit warnings when RPC is fully shed', async () => {
  const dead = () => ({ status: 429, body: { error: { message: 'Rate limit exceeded' } } });
  const fetchImpl = makeMockFetch({
    'pocket.network': dead,
    'solana.publicnode.com': dead,
    'solana-rpc.publicnode.com': dead,
    'gateway.tatum.io': dead,
    'mainnet-beta.solana.com': dead
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request(`/x402/wallet-risk?address=${SOL_WALLET}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.ok(body.warnings.some((w) => w.startsWith('SOLANA_BALANCE_UNAVAILABLE')));
  assert.ok(body.warnings.some((w) => w.startsWith('SPL_ACCOUNTS_UNAVAILABLE')));
  assert.ok(body.risk_flags.includes('BALANCE_UNKNOWN'));
  assert.ok(body.risk_flags.includes('SPL_ACCOUNTS_UNKNOWN'));
  assert.equal(body.balances.native, 0);
  assert.ok(body.risk_score <= 100);
});

/* ───────────────────────── v1.2 smart-money ───────────────────────── */

test('smart-money token mode Solana: imbalance windows, volume accel, turnover, whale + depth spread', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/smart-money?symbol=JUP', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.mode, 'token');
  assert.equal(body.chain, 'solana');
  assert.equal(body.address, JUP_MINT);
  assert.ok(body.momentum_score >= 0 && body.momentum_score <= 100);
  assert.ok(['ACCUMULATION', 'NEUTRAL', 'DISTRIBUTION', 'THIN_BOOK'].includes(body.whale_pressure));
  assert.equal(body.metrics.imbalance_1h, Number(((60 - 40) / 100).toFixed(4)));
  assert.equal(body.metrics.buy_sell_ratio_1h, 1.5);
  assert.equal(body.metrics.volume_accel_1h, Number(((42000 * 24) / 340000).toFixed(4)));
  assert.equal(body.metrics.liquidity_turnover, Number((340000 / 1200000).toFixed(4)));
  assert.equal(body.metrics.depth_small_usd, 1000);
  assert.equal(body.metrics.depth_large_usd, 10000);
  assert.ok(body.metrics.depth_small_impact_bps !== null);
  assert.ok(body.flow_signals.includes('BUY_PRESSURE_1H'));
  assert.ok(body.top_pairs.length >= 1);
  assert.equal(body.payment.amountAtomic, '10000');
});

test('smart-money token mode Base uses only Base pairs and skips Jupiter/Solana RPC', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request(`/x402/smart-money?address=${BASE_AERO}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.mode, 'token');
  assert.equal(body.chain, 'base');
  assert.equal(body.symbol, 'AERO');
  assert.equal(body.metrics.liquidity_usd, 2400000);
  assert.equal(body.metrics.top10_holder_pct, null);
  assert.equal(body.metrics.depth_impact_spread_bps, null);
  assert.ok(body.momentum_score > 50);
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes('lite-api.jup.ag')));
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes('pocket.network')));
});

test('smart-money radar mode ranks boosted tokens and filters < $25k liquidity rugs', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/smart-money?limit=5', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.mode, 'radar');
  assert.equal(body.chain, 'solana');
  assert.equal(body.filter.min_liquidity_usd, 25000);
  assert.equal(body.radar.length, 1, 'only JUP passes the liquidity filter');
  assert.equal(body.radar[0].rank, 1);
  assert.equal(body.radar[0].symbol, 'JUP');
  assert.ok(body.radar[0].momentum_score >= 0);
  assert.ok(fetchImpl.calls.some((c) => c.url.includes('token-boosts/top')));
});

test('smart-money radar mode on Base filters out the sub-$25k token', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/smart-money?chain=base&limit=10', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  const body = await json(res);
  assert.equal(body.mode, 'radar');
  assert.equal(body.chain, 'base');
  assert.equal(body.radar.length, 1);
  assert.equal(body.radar[0].symbol, 'AERO');
  assert.ok(!body.radar.some((row) => row.symbol === 'DUST'));
});

test('smart-money rejects limit out of range and bad chain with 400 before charging', async () => {
  const fetchImpl = makeMockFetch();
  for (const [path, pattern] of [
    ['/x402/smart-money?limit=0', /between 1 and 10/],
    ['/x402/smart-money?limit=11', /between 1 and 10/],
    ['/x402/smart-money?limit=2.5', /integer/],
    ['/x402/smart-money?chain=arbitrum', /chain must be one of/],
    ['/x402/smart-money?symbol=NOTATOKEN', /Unknown symbol/],
    ['/x402/smart-money?address=0xzz', /EVM address/]
  ]) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 400, path);
    assert.match((await json(res)).error, pattern, path);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test('smart-money degrades gracefully: no boosts and no pairs yields warnings, never a 502', async () => {
  const dead = () => ({ status: 500, body: { error: 'down' } });
  const fetchImpl = makeMockFetch({ 'api.dexscreener.com': dead, 'lite-api.jup.ag': dead });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/smart-money?limit=3', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.mode, 'radar');
  assert.deepEqual(body.radar, []);
  assert.ok(body.warnings.some((w) => w.startsWith('BOOSTS_UNAVAILABLE')));
});

test('smart-money token mode with dead market data returns nulls plus warnings', async () => {
  const dead = () => ({ status: 500, body: { error: 'down' } });
  const fetchImpl = makeMockFetch({
    'api.dexscreener.com': dead,
    'lite-api.jup.ag': dead,
    'pocket.network': dead,
    'solana.publicnode.com': dead,
    'solana-rpc.publicnode.com': dead,
    'gateway.tatum.io': dead,
    'mainnet-beta.solana.com': dead
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request('/x402/smart-money?symbol=JUP', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.mode, 'token');
  assert.equal(body.momentum_score, 0);
  assert.equal(body.metrics.imbalance_1h, null);
  assert.equal(body.metrics.liquidity_usd, null);
  assert.equal(body.metrics.depth_impact_spread_bps, null);
  assert.ok(body.warnings.some((w) => w.startsWith('DEXSCREENER_UNAVAILABLE')));
  assert.ok(body.warnings.some((w) => w.startsWith('WHALE_CONCENTRATION_UNAVAILABLE')));
  assert.ok(body.warnings.some((w) => w.startsWith('DEPTH_QUOTE_UNAVAILABLE')));
});

/* ───────────────────────── v1.2 discovery + MCP + UI ───────────────────────── */

test('all twelve paid routes return 402 with dual-chain v2 challenge and Bazaar schema', async () => {
  const fetchImpl = makeMockFetch();
  for (const path of PAID_ROUTES) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 402, path);
    const decoded = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED')));
    assert.equal(decoded.x402Version, 2, path);
    assert.deepEqual(decoded.accepts.map((a) => a.network), [SOLANA_NETWORK, BASE_NETWORK], path);
    assert.equal(decoded.accepts[0].extra.feePayer, 'MockFeePayer111111111111111111111111111111');
    assert.equal(decoded.accepts[1].extra.name, 'USD Coin');
    assert.equal(decoded.extensions.bazaar.info.output.type, 'json', path);
    assert.equal(decoded.extensions.bazaar.schema.$schema, 'https://json-schema.org/draft/2020-12/schema', path);
    assert.ok(decoded.extensions.bazaar.schema.properties.input.properties.queryParams, path);
    assert.ok(decoded.resource.url.startsWith(BASE), path);
    assert.ok(decoded.resource.tags.includes('defi'), path);
  }
});

test('openapi covers all 12 paid paths with x-payment-info and correct 1.3.0 version', async () => {
  const spec = await json(await handleRequest(request('/openapi.json'), {}, { fetchImpl: makeMockFetch() }));
  assert.equal(spec.info.version, '1.3.0');
  assert.equal(Object.keys(spec.paths).length, 13, '12 paid + /mcp');
  for (const path of PAID_ROUTES) {
    const op = spec.paths[path].get;
    assert.ok(op, path);
    assert.deepEqual(op.security, [], path);
    assert.deepEqual(op['x-payment-info'].protocols[0].x402.networks, [SOLANA_NETWORK, BASE_NETWORK], path);
  }
  const verdictParams = spec.paths['/x402/token-verdict'].get.parameters.map((p) => p.name);
  assert.deepEqual(verdictParams, ['address', 'symbol', 'chain']);
  const walletParams = spec.paths['/x402/wallet-risk'].get.parameters.map((p) => p.name);
  assert.deepEqual(walletParams, ['address', 'chain']);
  const smartParams = spec.paths['/x402/smart-money'].get.parameters.map((p) => p.name);
  assert.deepEqual(smartParams, ['address', 'symbol', 'chain', 'limit']);
  const chainSchema = spec.paths['/x402/wallet-risk'].get.parameters.find((p) => p.name === 'chain').schema;
  assert.deepEqual(chainSchema.enum, ['solana', 'base']);
  assert.equal(spec.paths['/x402/token-verdict'].get['x-payment-info'].price.amount, '0.010000');
  assert.equal(spec.paths['/x402/wallet-risk'].get['x-payment-info'].price.amount, '0.008000');
});

test('discovery manifest lists all 12 endpoints, 12 previews and 12 MCP tools', async () => {
  const body = await json(await handleRequest(request('/.well-known/x402'), {}, { fetchImpl: makeMockFetch() }));
  assert.equal(body.endpointCount, 12);
  assert.equal(body.resources.length, 12);
  assert.equal(body.previews.length, 12);
  assert.deepEqual(body.mcp.tools, [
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
  ]);
  const ids = body.endpoints.map((e) => e.id);
  assert.ok(ids.includes('token-verdict'));
  assert.ok(ids.includes('wallet-risk'));
  assert.ok(ids.includes('smart-money'));
  for (const endpoint of body.endpoints) {
    assert.ok(endpoint.previewUrl.startsWith(`${BASE}/preview/`), endpoint.id);
    assert.equal(endpoint.accepts.length, 2);
  }
  const verdict = body.endpoints.find((e) => e.id === 'token-verdict');
  assert.equal(verdict.price.amountAtomic, '10000');
  assert.equal(body.endpoints.find((e) => e.id === 'wallet-risk').price.amountAtomic, '8000');
});

test('MCP tools/list advertises token_verdict, wallet_risk, smart_money with correct schemas and prices', async () => {
  const body = await json(await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }), {}, { fetchImpl: makeMockFetch() }));
  const tools = Object.fromEntries(body.result.tools.map((t) => [t.name, t]));
  assert.equal(body.result.tools.length, 12);

  assert.equal(tools.token_verdict._meta['solquant/x402Url'], `${BASE}/x402/token-verdict`);
  assert.equal(tools.token_verdict._meta['solquant/previewUrl'], `${BASE}/preview/token-verdict`);
  assert.equal(tools.token_verdict._meta['solquant/priceAtomic'], '10000');
  assert.deepEqual(Object.keys(tools.token_verdict.inputSchema.properties), ['address', 'mint', 'symbol', 'chain']);

  assert.equal(tools.wallet_risk._meta['solquant/x402Url'], `${BASE}/x402/wallet-risk`);
  assert.equal(tools.wallet_risk._meta['solquant/priceAtomic'], '8000');
  assert.deepEqual(tools.wallet_risk.inputSchema.required, ['address']);
  assert.deepEqual(tools.wallet_risk.inputSchema.properties.chain.enum, ['solana', 'base']);

  assert.equal(tools.smart_money._meta['solquant/x402Url'], `${BASE}/x402/smart-money`);
  assert.equal(tools.smart_money._meta['solquant/priceAtomic'], '10000');
  assert.equal(tools.smart_money.inputSchema.properties.limit.maximum, 10);
  assert.equal(tools.smart_money.inputSchema.properties.chain.default, 'solana');

  for (const name of ['token_verdict', 'wallet_risk', 'smart_money']) {
    assert.equal(tools[name]._meta['solquant/accepts'].base.network, BASE_NETWORK);
    assert.equal(tools[name]._meta['solquant/accepts'].base.payTo, CONFIG.basePayTo);
    assert.equal(tools[name]._meta['solquant/accepts'].solana.network, SOLANA_NETWORK);
    assert.equal(tools[name].annotations.readOnlyHint, true);
    assert.equal(tools[name].inputSchema.type, 'object');
  }
});

test('MCP tools/call resolves each new tool to its paid + preview URLs', async () => {
  for (const [name, route, preview] of [
    ['token_verdict', 'token-verdict', 'token-verdict'],
    ['wallet_risk', 'wallet-risk', 'wallet-risk'],
    ['smart_money', 'smart-money', 'smart-money']
  ]) {
    const res = await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name } }), {}, { fetchImpl: makeMockFetch() });
    const payload = JSON.parse((await json(res)).result.content[0].text);
    assert.equal(payload.paid.url, `${BASE}/x402/${route}`);
    assert.equal(payload.freePreview.url, `${BASE}/preview/${preview}`);
    assert.match(payload.paid.howTo, /PAYMENT-SIGNATURE/);
  }
});

test('landing page, llms.txt and health surface all 12 endpoints and both chains', async () => {
  const fetchImpl = makeMockFetch();
  const html = await (await handleRequest(request('/'), {}, { fetchImpl })).text();
  for (const path of PAID_ROUTES) assert.ok(html.includes(path), path);
  for (const preview of ['/preview/token-verdict', '/preview/wallet-risk', '/preview/smart-money']) {
    assert.ok(html.includes(preview), preview);
  }
  assert.ok(html.includes('$0.008'));
  assert.ok(html.includes('12 production endpoints'));

  const llms = await (await handleRequest(request('/llms.txt'), {}, { fetchImpl })).text();
  assert.match(llms, /## Paid endpoints \(12\)/);
  for (const path of PAID_ROUTES) assert.ok(llms.includes(path), path);
  for (const tool of ['token_verdict', 'wallet_risk', 'smart_money']) assert.ok(llms.includes(tool), tool);

  const health = await json(await handleRequest(request('/api/health'), {}, { fetchImpl }));
  assert.equal(health.version, '1.3.0');
  assert.equal(health.endpoints, 12);
  assert.equal(health.previews, 12);
});

test('the three new previews are free, marked preview:true and never call the facilitator', async () => {
  const fetchImpl = makeMockFetch();
  for (const [path, key] of [
    ['/preview/token-verdict', 'verdict'],
    ['/preview/wallet-risk', 'risk_tier'],
    ['/preview/smart-money', 'momentum_score']
  ]) {
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 200, path);
    const body = await json(res);
    assert.equal(body.preview, true, path);
    assert.ok(key in body, `${path} -> ${key}`);
    assert.ok(!fetchImpl.calls.some((c) => c.url.endsWith('/verify') || c.url.endsWith('/settle')), path);
  }
});

test('previews honour explicit query overrides and reject malformed values with 400', async () => {
  const fetchImpl = makeMockFetch();
  const ok = await handleRequest(request(`/preview/wallet-risk?address=${BASE_WALLET}`), {}, { fetchImpl });
  assert.equal(ok.status, 200);
  assert.equal((await json(ok)).chain, 'base');
  const bad = await handleRequest(request('/preview/token-verdict?symbol=NOPE'), {}, { fetchImpl });
  assert.equal(bad.status, 400);
  assert.match((await json(bad)).error, /Unknown symbol/);
});

test('bundled worker v1.3 contains the new routes, tools and stays Web-standard only', async () => {
  const code = await readFile(resolve(root, 'dist/worker.mjs'), 'utf8');
  for (const needle of ['/x402/token-verdict', '/x402/wallet-risk', '/x402/smart-money', 'token_verdict', 'wallet_risk', 'smart_money', 'eth_call', 'getTokenLargestAccounts']) {
    assert.ok(code.includes(needle), needle);
  }
  assert.ok(!/from\s+['"]node:/.test(code));
  assert.ok(!/\brequire\s*\(/.test(code));
  assert.ok(!/\bimport\s*\(\s*['"]/.test(code.replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.ok(!/\bBuffer\b/.test(code.replace(/\/\*[\s\S]*?\*\//g, '')), 'no Node Buffer in the Worker bundle');
});

test('new modules never invent numbers: ABI helpers decode real payloads or return null', async () => {
  const { cdDecodeString, cdDecodeUint, cdDetectChain, cdResolveSymbol } = await import('../src/lib/chain-data.mjs');
  const slot = (v) => v.toString(16).padStart(64, '0');
  assert.equal(cdDecodeUint('0x' + slot(255)), 255n);
  assert.equal(cdDecodeUint('0x'), null);
  assert.equal(cdDecodeUint('nonsense'), null);
  assert.equal(cdDecodeString('0x' + slot(32) + slot(4) + Buffer.from('AERO').toString('hex').padEnd(64, '0')), 'AERO');
  assert.equal(cdDecodeString('0x' + Buffer.from('WETH').toString('hex').padEnd(64, '0')), 'WETH');
  assert.equal(cdDecodeString('0x1234'), null);
  assert.equal(cdDetectChain('0x' + 'a'.repeat(40)), 'base');
  assert.equal(cdDetectChain(JUP_MINT), 'solana');
  assert.equal(cdDetectChain('nope'), null);
  assert.deepEqual(cdResolveSymbol('aero', 'base'), { chain: 'base', address: BASE_AERO, symbol: 'AERO' });
  assert.equal(cdResolveSymbol('NOPE'), null);
});

test('wallet-risk Solana prices at most 8 non-zero mints in a single batched DexScreener call', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(request(`/x402/wallet-risk?address=${SOL_WALLET}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const dexCalls = fetchImpl.calls.filter((c) => c.url.includes('api.dexscreener.com'));
  assert.equal(dexCalls.length, 1, 'exactly one batched lookup');
  const lookup = decodeURIComponent(dexCalls[0].url.split('/tokens/')[1] || '');
  const requested = lookup.split(',').filter(Boolean);
  // 2 non-zero SPL mints + wrapped SOL (the native balance) in one call.
  assert.equal(requested.length, 3, 'USDC + BONK + wrapped SOL are batched together');
  assert.equal(dexCalls[0].url.includes('/latest/dex/tokens/'), true);
});

test('wallet-risk Solana labels each holding with its price source (no silent fallback)', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  const body = await json(await handleRequest(request(`/x402/wallet-risk?address=${SOL_WALLET}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl }));
  const usdc = body.holdings.find((h) => h.mint === CONFIG.asset);
  const bonk = body.holdings.find((h) => h.mint === 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263');
  assert.equal(usdc.price_source, 'fallback-spot');
  assert.equal(usdc.usd, 4);
  assert.equal(bonk.price_source, 'unpriced');
  assert.equal(bonk.usd, null, 'an unpriced token is null, never zero or a guess');
});

test('smart-money radar respects limit and never exceeds it', async () => {
  const fetchImpl = makeMockFetch();
  const payload = base64Json({ x402Version: 2, payload: {} });
  for (const limit of [1, 3, 10]) {
    const body = await json(await handleRequest(request(`/x402/smart-money?limit=${limit}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl }));
    assert.equal(body.limit, limit);
    assert.ok(body.radar.length <= limit);
  }
});

test('token-verdict Base with no code returns CONTRACT_NOT_VERIFIED and a low score', async () => {
  const fetchImpl = makeMockFetch({
    'mainnet.base.org': () => ({ body: { jsonrpc: '2.0', id: 1, result: '0x' } })
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const body = await json(await handleRequest(request(`/x402/token-verdict?address=${BASE_AERO}`, { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl }));
  assert.equal(body.chain, 'base');
  assert.ok(body.risk_flags.includes('CONTRACT_NOT_VERIFIED'));
  assert.equal(body.metrics.contract_verified_code, false);
  assert.ok(body.verdict_score <= 55);
});

test('verdict thresholds map deterministically to PASS/CAUTION/HIGH_RISK/CRITICAL', async () => {
  const { scoreTokenVerdict } = await import('../src/lib/token-verdict.mjs');
  const clean = { chain: 'base', contract: { hasCode: true, symbol: 'X', decimals: 18 }, dex: { liquidityUsd: 5_000_000, ageHours: 1000, buySellRatio24h: 1 }, dexStatus: 'live', supply: 1 };
  assert.equal(scoreTokenVerdict(clean).verdict, 'PASS');
  // $20k liquidity hits only the <$50k branch (-15) => 85, still PASS.
  const thin = { ...clean, dex: { liquidityUsd: 20_000, ageHours: 1000, buySellRatio24h: 1 } };
  assert.equal(scoreTokenVerdict(thin).verdictScore, 85);
  // Adding sub-24h age (-10) and sell pressure (-5) crosses into CAUTION.
  const thinner = { ...clean, dex: { liquidityUsd: 20_000, ageHours: 2, buySellRatio24h: 0.4 } };
  assert.equal(scoreTokenVerdict(thinner).verdictScore, 70);
  assert.equal(scoreTokenVerdict(thinner).verdict, 'CAUTION');
  const noPair = { ...clean, dex: null, dexStatus: 'no-pair', supply: 0 };
  assert.equal(scoreTokenVerdict(noPair).verdict, 'HIGH_RISK');
  const honeypot = {
    chain: 'solana',
    mintInfo: { exists: true, mintAuthority: 'A', freezeAuthority: 'F', isInitialized: true },
    dex: { liquidityUsd: 5_000, ageHours: 2, buySellRatio24h: 0.3 },
    dexStatus: 'live',
    roundTrip: { available: true, sellable: false },
    top10Pct: 95,
    supply: 1000
  };
  const scored = scoreTokenVerdict(honeypot);
  assert.equal(scored.verdict, 'CRITICAL');
  assert.equal(scored.verdictScore, 0);
  assert.ok(scored.flags.includes('UNSELLABLE_HONEYPOT'));
});

test('wallet-risk HHI helper is normalized and ignores non-positive values', async () => {
  const { hhi } = await import('../src/lib/wallet-risk.mjs');
  assert.equal(hhi([100]), 1);
  assert.equal(hhi([50, 50]), 0.5);
  assert.equal(hhi([1, 1, 1, 1]), 0.25);
  assert.equal(hhi([0, 0]), 0);
  assert.equal(hhi([-5, 10]), 1);
});

test('smart-money flow helpers match the documented formulas', async () => {
  const { flowImbalance, volumeAcceleration, liquidityTurnover, whalePressure } = await import('../src/lib/smart-money.mjs');
  assert.equal(flowImbalance({ buys: 75, sells: 25 }), 0.5);
  assert.equal(flowImbalance({ buys: 0, sells: 0 }), null);
  assert.equal(volumeAcceleration({ h1: 100, h24: 2400 }), 1);
  assert.equal(volumeAcceleration({ h1: 0, h24: 0 }), 0);
  assert.equal(volumeAcceleration({ h1: 10, h24: null }), null, 'missing h24 is unknown, never a guessed 240x');
  assert.equal(volumeAcceleration({ h1: 100, h24: 0 }), 2400);
  assert.equal(volumeAcceleration({ h1: null, h24: 5 }), null);
  assert.equal(liquidityTurnover({ h24: 1000 }, 0), 1000);
  assert.equal(liquidityTurnover({ h24: null }, 1000), null);
  assert.equal(liquidityTurnover({ h24: 500 }, 1000), 0.5);
  assert.equal(whalePressure({ top10Pct: 95 }), 'THIN_BOOK');
  assert.equal(whalePressure({ top10Pct: 40, imbalance24h: 0.3 }), 'ACCUMULATION');
  assert.equal(whalePressure({ top10Pct: 40, imbalance24h: -0.3 }), 'DISTRIBUTION');
  assert.equal(whalePressure({ top10Pct: 40, imbalance24h: 0 }), 'NEUTRAL');
});

/* ───────────── v1.3 agent-utility endpoints: web / Polymarket / GitHub ───────────── */

const WEB_HTML_FIXTURE = `<!doctype html>
<html><head>
  <title>  Test &amp; Page </title>
  <meta name="description" content="A test page for extraction.">
  <link rel="canonical" href="/canonical">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"Test"}</script>
  <style>body{color:red}</style>
</head><body>
  <nav><a href="/nav">Nav junk</a></nav>
  <h1>Welcome <em>Agent</em></h1>
  <p>This is <strong>bold</strong> and <a href="/docs">docs</a>.</p>
  <ul><li>One</li><li>Two</li></ul>
  <pre><code>const x = 1;</code></pre>
  <table><tr><th>Name</th><th>Value</th></tr><tr><td>A</td><td>1</td></tr></table>
  <a href="https://example.com/docs">docs</a>
  <footer>Footer junk</footer>
  <script>alert('x')</script>
</body></html>`;

const PM_NOW = Date.parse('2026-12-13T00:00:00.000Z');

function pmRows() {
  const now = Date.now();
  return [
    {
      id: '1',
      slug: 'fed-cut',
      question: 'Will the Fed cut rates?',
      outcomes: '["Yes","No"]',
      outcomePrices: '["0.40","0.63"]',
      bestBid: 0.41,
      bestAsk: 0.43,
      liquidityNum: 500000,
      volume24hr: 900000,
      closed: false,
      endDate: new Date(now + 2 * 86400000).toISOString(),
      clobTokenIds: '["tok-fed"]'
    },
    {
      id: '2',
      slug: 'sol-1000',
      question: 'Will SOL hit $1000?',
      outcomes: '["Yes","No"]',
      outcomePrices: '["0.02","0.98"]',
      liquidityNum: 100000,
      volume24hr: 50000,
      closed: false,
      endDate: new Date(now + 86400000).toISOString(),
      clobTokenIds: '["tok-sol"]'
    },
    {
      id: '3',
      slug: 'illiquid',
      question: 'Illiquid market',
      outcomes: '["Yes","No"]',
      outcomePrices: '["0.50","0.50"]',
      liquidityNum: 100,
      volume24hr: 5,
      closed: false,
      endDate: new Date(now + 5 * 86400000).toISOString()
    },
    {
      id: '4',
      slug: 'election',
      question: 'Election winner?',
      outcomes: '["Yes","No"]',
      outcomePrices: '["0.55","0.45"]',
      bestBid: 0.54,
      bestAsk: 0.56,
      liquidityNum: 300000,
      volume24hr: 100000,
      closed: false,
      endDate: new Date(now + 20 * 86400000).toISOString()
    }
  ];
}

function ghRepoFixture() {
  const now = Date.now();
  return {
    description: 'Cloudflare Workers SDK.',
    stargazers_count: 3200,
    forks_count: 780,
    open_issues_count: 410,
    subscribers_count: 45,
    license: { spdx_id: 'MIT' },
    default_branch: 'main',
    created_at: '2021-11-01T00:00:00.000Z',
    pushed_at: new Date(now - 2 * 86400000).toISOString(),
    updated_at: new Date(now - 86400000).toISOString(),
    language: 'TypeScript',
    topics: ['cloudflare', 'workers', 'serverless'],
    archived: false,
    fork: false,
    size: 120000
  };
}

function ghCommitsFixture() {
  const now = Date.now();
  return Array.from({ length: 10 }, (_, index) => ({
    commit: { author: { date: new Date(now - (index + 1) * 0.5 * 86400000).toISOString() } }
  }));
}

function ghReleasesFixture() {
  return [
    {
      tag_name: 'v4.0.0',
      name: 'v4.0.0',
      published_at: new Date(Date.now() - 20 * 86400000).toISOString(),
      prerelease: false,
      draft: false,
      html_url: 'https://github.com/cloudflare/workers-sdk/releases/tag/v4.0.0'
    }
  ];
}

test('web-extract 402 advertises 15000 atomic and a required url in the Bazaar schema', async () => {
  const res = await handleRequest(request('/x402/web-extract'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 402);
  const body = await json(res);
  assert.equal(body.accepts[0].amount, '15000');
  const decoded = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED')));
  assert.equal(decoded.extensions.bazaar.info.input.queryParams.url, 'https://example.com/');
  assert.equal(decoded.extensions.bazaar.info.output.type, 'json');
});

test('web-extract rejects SSRF targets, credentials and non-http schemes with 400 before any fetch', async () => {
  const blocked = [
    'http://127.0.0.1/',
    'http://127.1/',
    'http://localhost/',
    'http://10.0.0.5/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/',
    'http://[fc00::1]/',
    'http://printer.local/',
    'http://service.internal/',
    'http://2130706433/',
    'http://0x7f000001/',
    'ftp://example.com/file',
    'https://user:pass@example.com/',
    'javascript:alert(1)'
  ];
  for (const target of blocked) {
    const fetchImpl = makeMockFetch();
    const res = await handleRequest(request(`/x402/web-extract?url=${encodeURIComponent(target)}`), {}, { fetchImpl });
    assert.equal(res.status, 400, target);
    assert.equal((await json(res)).field, 'url', target);
    assert.equal(fetchImpl.calls.length, 0, `${target} must not reach the network`);
  }
  const bare = await handleRequest(request('/x402/web-extract'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(bare.status, 402, 'a bare discovery probe still gets the challenge');
});

test('web-extract happy path returns clean Markdown, tables, JSON-LD, links and provenance', async () => {
  const fetchImpl = makeMockFetch({
    'example.com/page': () =>
      new Response(WEB_HTML_FIXTURE, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(
    request(`/x402/web-extract?url=${encodeURIComponent('https://example.com/page')}`, { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl }
  );
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.ok, true);
  assert.equal(body.title, 'Test & Page');
  assert.equal(body.description, 'A test page for extraction.');
  assert.equal(body.canonicalUrl, 'https://example.com/canonical');
  assert.ok(body.markdown.includes('# Welcome Agent'));
  assert.ok(body.markdown.includes('**bold**'));
  assert.ok(body.markdown.includes('[docs](https://example.com/docs)'));
  assert.ok(body.markdown.includes('- One'));
  assert.ok(body.markdown.includes('```\nconst x = 1;\n```'));
  assert.ok(!body.markdown.includes('Nav junk'));
  assert.ok(!body.markdown.includes('Footer junk'));
  assert.ok(!body.markdown.includes('alert'));
  assert.equal(body.links.filter((link) => link === 'https://example.com/docs').length, 1, 'links are deduped');
  assert.deepEqual(body.tables, [[['Name', 'Value'], ['A', '1']]]);
  assert.equal(body.jsonLd.length, 1);
  assert.equal(body.jsonLd[0].headline, 'Test');
  assert.ok(body.wordCount > 0);
  assert.equal(body.provenance.source, 'live-fetch');
  assert.equal(body.provenance.http_status, 200);
  assert.ok(body.warnings.includes('FOLLOWED_0_REDIRECTS') === false);
  assert.ok(fetchImpl.calls.some((call) => call.url === 'https://example.com/page'));
});

test('web-extract caps maxChars at 30000 and rejects values below 100', async () => {
  const longHtml = `<html><head><title>Long</title></head><body><p>${'word '.repeat(10000)}</p></body></html>`;
  const fetchImpl = makeMockFetch({
    'example.com/long': () => new Response(longHtml, { status: 200, headers: { 'content-type': 'text/html' } })
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const body = await json(
    await handleRequest(
      request(`/x402/web-extract?url=${encodeURIComponent('https://example.com/long')}&maxChars=999999`, {
        'PAYMENT-SIGNATURE': payload
      }),
      {},
      { fetchImpl }
    )
  );
  assert.equal(body.maxChars, 30000);
  assert.equal(body.markdown.length, 30000);
  assert.equal(body.truncated, true);
  assert.ok(body.warnings.some((warning) => warning.startsWith('MARKDOWN_TRUNCATED_AT_30000_CHARS')));

  const bad = await handleRequest(
    request(`/x402/web-extract?url=${encodeURIComponent('https://example.com/long')}&maxChars=50`),
    {},
    { fetchImpl: makeMockFetch() }
  );
  assert.equal(bad.status, 400);
});

test('web-extract hard upstream failures return 502 charged:false and never settle', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });
  for (const [pattern, response] of [
    ['example.com/boom', () => ({ status: 500, body: { error: 'boom' } })],
    ['example.com/private-redirect', () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } })],
    ['example.com/pdf', () => new Response('%PDF-1.7', { status: 200, headers: { 'content-type': 'application/pdf' } })]
  ]) {
    const fetchImpl = makeMockFetch({ [pattern]: response });
    const target = `https://${pattern}`;
    const res = await handleRequest(
      request(`/x402/web-extract?url=${encodeURIComponent(target)}`, { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl }
    );
    assert.equal(res.status, 502, pattern);
    const body = await json(res);
    assert.equal(body.charged, false, pattern);
    assert.ok(!fetchImpl.calls.some((call) => call.url.endsWith('/settle')), `${pattern} must not settle`);
  }
});

test('web-extract preview is deterministic, free and validates explicit overrides', async () => {
  const fetchImpl = makeMockFetch();
  const res = await handleRequest(request('/preview/web-extract'), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.preview, true);
  assert.equal(body.title, 'Example Domain');
  assert.ok(Array.isArray(body.tables));
  assert.equal(fetchImpl.calls.length, 0, 'deterministic preview never fetches');

  const override = await json(await handleRequest(request('/preview/web-extract?maxChars=20000'), {}, { fetchImpl }));
  assert.equal(override.maxChars, 20000);
  const bad = await handleRequest(
    request(`/preview/web-extract?url=${encodeURIComponent('http://127.0.0.1/')}`),
    {},
    { fetchImpl }
  );
  assert.equal(bad.status, 400);
});

test('polymarket-intel 402 advertises 20000 atomic and market signals', async () => {
  const res = await handleRequest(request('/x402/polymarket-intel'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 402);
  const body = await json(res);
  assert.equal(body.accepts[0].amount, '20000');
  const decoded = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED')));
  assert.equal(decoded.extensions.bazaar.info.input.queryParams.limit, '10');
});

test('polymarket-intel computes implied probabilities, overround, spread and opportunity flags', async () => {
  const fetchImpl = makeMockFetch({
    'gamma-api.polymarket.com': () => ({ body: pmRows() }),
    'clob.polymarket.com': () => ({ body: { spread: '0.05' } })
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const body = await json(
    await handleRequest(request('/x402/polymarket-intel', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl })
  );
  assert.equal(body.count, 3, 'the $100-liquidity market is filtered by the default $5k floor');
  assert.deepEqual(body.markets.map((market) => market.slug), ['fed-cut', 'election', 'sol-1000']);

  const fed = body.markets.find((market) => market.slug === 'fed-cut');
  assert.deepEqual(fed.outcomeLabels, ['Yes', 'No']);
  assert.equal(fed.binary, true);
  assert.equal(fed.impliedYes, 0.4);
  assert.equal(fed.impliedNo, 0.63);
  assert.equal(fed.overroundBps, 300);
  assert.equal(fed.spreadBps, 200);
  assert.equal(fed.spreadSource, 'gamma-best-bid-ask');
  assert.equal(fed.volumeToLiquidityRatio, 1.8);
  assert.equal(fed.daysToEnd, 2);
  assert.ok(fed.opportunityFlags.includes('HIGH_TURNOVER'));
  assert.ok(fed.opportunityFlags.includes('NEAR_RESOLUTION'));
  assert.ok(fed.opportunityFlags.includes('MISPRICED_OVERROUND'));

  const sol = body.markets.find((market) => market.slug === 'sol-1000');
  assert.equal(sol.spreadBps, 500);
  assert.equal(sol.spreadSource, 'clob-spread');
  assert.ok(sol.opportunityFlags.includes('WIDE_SPREAD_MM'));
  assert.ok(sol.opportunityFlags.includes('NEAR_RESOLUTION'));
});

test('polymarket-intel honours query, limit and minLiquidity filters', async () => {
  const fetchImpl = makeMockFetch({ 'gamma-api.polymarket.com': () => ({ body: pmRows() }) });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const filtered = await json(
    await handleRequest(
      request('/x402/polymarket-intel?query=fed&limit=1&minLiquidity=200000', { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl }
    )
  );
  assert.equal(filtered.count, 1);
  assert.equal(filtered.markets[0].slug, 'fed-cut');

  const noMatch = await json(
    await handleRequest(
      request('/x402/polymarket-intel?query=zzzz', { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl }
    )
  );
  assert.equal(noMatch.count, 0);
  assert.ok(noMatch.warnings.includes('NO_MARKETS_MATCHED_QUERY'));

  for (const query of ['limit=26', 'limit=0', 'minLiquidity=-1', 'query=' + 'x'.repeat(201)]) {
    const bad = await handleRequest(request(`/x402/polymarket-intel?${query}`), {}, { fetchImpl: makeMockFetch() });
    assert.equal(bad.status, 400, query);
  }
});

test('polymarket-intel never fabricates numbers when Gamma or CLOB fails', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });
  const dead = makeMockFetch({ 'gamma-api.polymarket.com': () => ({ status: 500, body: { error: 'down' } }) });
  const deadBody = await json(
    await handleRequest(request('/x402/polymarket-intel', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl: dead })
  );
  assert.equal(deadBody.count, 0);
  assert.deepEqual(deadBody.markets, []);
  assert.ok(deadBody.warnings.some((warning) => warning.startsWith('POLYMARKET_UNAVAILABLE')));
  assert.equal(deadBody.provenance.sources.find((source) => source.source === 'polymarket-gamma').status, 'unavailable');

  const clobDead = makeMockFetch({
    'gamma-api.polymarket.com': () => ({ body: pmRows() }),
    'clob.polymarket.com': () => ({ status: 500, body: { error: 'down' } })
  });
  const clobBody = await json(
    await handleRequest(request('/x402/polymarket-intel', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl: clobDead })
  );
  const sol = clobBody.markets.find((market) => market.slug === 'sol-1000');
  assert.equal(sol.spreadBps, null, 'a missing CLOB spread stays null');
  assert.ok(clobBody.warnings.some((warning) => warning.startsWith('CLOB_SPREAD_UNAVAILABLE')));
});

test('polymarket-intel flags partial outcome prices instead of inventing a complement', async () => {
  const fetchImpl = makeMockFetch({
    'gamma-api.polymarket.com': () => ({
      body: [
        {
          id: 'partial',
          slug: 'partial',
          question: 'Partial prices?',
          outcomes: '["Yes","No"]',
          outcomePrices: '["0.42"]',
          liquidityNum: 100000,
          volume24hr: 10000,
          endDate: new Date(PM_NOW + 86400000).toISOString()
        }
      ]
    })
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const body = await json(
    await handleRequest(request('/x402/polymarket-intel', { 'PAYMENT-SIGNATURE': payload }), {}, { fetchImpl })
  );
  assert.equal(body.markets[0].impliedYes, 0.42);
  assert.equal(body.markets[0].impliedNo, null);
  assert.equal(body.markets[0].overroundBps, null);
  assert.ok(body.warnings.some((warning) => warning.startsWith('OUTCOME_PRICES_PARTIAL')));
});

test('polymarket-intel preview is deterministic and free', async () => {
  const fetchImpl = makeMockFetch();
  const res = await handleRequest(request('/preview/polymarket-intel?limit=25'), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.preview, true);
  assert.equal(body.limit, 25);
  assert.equal(body.markets.length, 2);
  assert.ok(body.markets[0].opportunityFlags.length > 0);
  assert.equal(fetchImpl.calls.length, 0);
});

test('github-intel 402 advertises 15000 atomic and a required repo in the Bazaar schema', async () => {
  const res = await handleRequest(request('/x402/github-intel'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(res.status, 402);
  const body = await json(res);
  assert.equal(body.accepts[0].amount, '15000');
  const decoded = JSON.parse(base64DecodeUtf8(res.headers.get('PAYMENT-REQUIRED')));
  assert.equal(decoded.extensions.bazaar.info.input.queryParams.repo, 'cloudflare/workers-sdk');
});

test('github-intel happy path returns due diligence, cadence, release and maintenance score', async () => {
  const repo = ghRepoFixture();
  const releases = ghReleasesFixture();
  const commits = ghCommitsFixture();
  const seenAgents = [];
  const fetchImpl = makeMockFetch({
    'api.github.com/repos/cloudflare/workers-sdk/releases': ({ init }) => {
      seenAgents.push(init.headers['User-Agent']);
      return { body: releases };
    },
    'api.github.com/repos/cloudflare/workers-sdk/commits': ({ init }) => {
      seenAgents.push(init.headers['User-Agent']);
      return { body: commits };
    },
    'api.github.com/repos/cloudflare/workers-sdk': ({ init }) => {
      seenAgents.push(init.headers['User-Agent']);
      return { body: repo };
    }
  });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const res = await handleRequest(
    request(`/x402/github-intel?repo=${encodeURIComponent('cloudflare/workers-sdk')}`, { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl }
  );
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.repo, 'cloudflare/workers-sdk');
  assert.equal(body.stars, 3200);
  assert.equal(body.forks, 780);
  assert.equal(body.openIssues, 410);
  assert.equal(body.license, 'MIT');
  assert.equal(body.defaultBranch, 'main');
  assert.equal(body.language, 'TypeScript');
  assert.deepEqual(body.topics, ['cloudflare', 'workers', 'serverless']);
  assert.equal(body.archived, false);
  assert.equal(body.fork, false);
  assert.ok(body.daysSinceLastCommit > 0 && body.daysSinceLastCommit < 3);
  assert.ok(body.commitCadencePerWeek > 5);
  assert.equal(body.latestRelease.tagName, 'v4.0.0');
  assert.equal(body.latestRelease.prerelease, false);
  assert.ok(body.maintenanceScore >= 80 && body.maintenanceScore <= 100);
  assert.ok(body.signals.includes('RECENT_COMMITS'));
  assert.ok(body.signals.includes('HIGH_COMMIT_CADENCE'));
  assert.ok(body.signals.includes('ELEVATED_OPEN_ISSUES'));
  assert.ok(body.signals.includes('POPULAR'));
  assert.equal(body.provenance.sources.length, 3);
  assert.ok(body.provenance.sources.every((source) => source.status === 'live'));
  assert.deepEqual(body.warnings, []);
  assert.deepEqual(seenAgents, ['solquant-402/1.3.0', 'solquant-402/1.3.0', 'solquant-402/1.3.0']);
});

test('github-intel rejects malformed or path-traversing repo slugs with 400 before any fetch', async () => {
  const bad = ['no-slash', 'a/b/c', 'owner/..', '../x', 'owner/', '/name', 'owner/na me', 'owner/name?x=1', 'owner/.'];
  for (const repo of bad) {
    const fetchImpl = makeMockFetch();
    const res = await handleRequest(request(`/x402/github-intel?repo=${encodeURIComponent(repo)}`), {}, { fetchImpl });
    assert.equal(res.status, 400, repo);
    assert.equal((await json(res)).field, 'repo', repo);
    assert.equal(fetchImpl.calls.length, 0, repo);
  }
  const bare = await handleRequest(request('/x402/github-intel'), {}, { fetchImpl: makeMockFetch() });
  assert.equal(bare.status, 402);
});

test('github-intel handles anonymous rate limits and 404s gracefully', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });
  const limited = makeMockFetch({
    'api.github.com/repos/cloudflare/workers-sdk': () =>
      new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
        status: 403,
        headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '0' }
      }),
    'api.github.com/repos/cloudflare/workers-sdk/releases': () => ({ body: [] }),
    'api.github.com/repos/cloudflare/workers-sdk/commits': () => ({ body: [] })
  });
  const limitedBody = await json(
    await handleRequest(
      request(`/x402/github-intel?repo=${encodeURIComponent('cloudflare/workers-sdk')}`, { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl: limited }
    )
  );
  assert.equal(limitedBody.maintenanceScore, null);
  assert.equal(limitedBody.stars, null);
  assert.ok(limitedBody.warnings.includes('GITHUB_RATE_LIMITED: repository metadata unavailable'));
  assert.equal(limitedBody.provenance.sources.find((source) => source.source === 'github-repo').status, 'rate-limited');

  const missing = makeMockFetch({
    'api.github.com/repos/cloudflare/workers-sdk': () => ({ status: 404, body: { message: 'Not Found' } }),
    'api.github.com/repos/cloudflare/workers-sdk/releases': () => ({ status: 404, body: { message: 'Not Found' } }),
    'api.github.com/repos/cloudflare/workers-sdk/commits': () => ({ status: 404, body: { message: 'Not Found' } })
  });
  const missingBody = await json(
    await handleRequest(
      request(`/x402/github-intel?repo=${encodeURIComponent('cloudflare/workers-sdk')}`, { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl: missing }
    )
  );
  assert.equal(missingBody.maintenanceScore, null);
  assert.ok(missingBody.warnings.includes('GITHUB_REPO_NOT_FOUND'));
});

test('github-intel preview is deterministic and free', async () => {
  const fetchImpl = makeMockFetch();
  const res = await handleRequest(request('/preview/github-intel'), {}, { fetchImpl });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.preview, true);
  assert.equal(body.repo, 'cloudflare/workers-sdk');
  assert.ok(body.maintenanceScore > 0);
  assert.equal(fetchImpl.calls.length, 0);
});

test('v1.3 discovery, OpenAPI, llms.txt and landing surface the three new endpoints', async () => {
  const fetchImpl = makeMockFetch();
  const manifest = await json(await handleRequest(request('/.well-known/x402'), {}, { fetchImpl }));
  for (const [id, price, preview] of [
    ['web-extract', '15000', '/preview/web-extract'],
    ['polymarket-intel', '20000', '/preview/polymarket-intel'],
    ['github-intel', '15000', '/preview/github-intel']
  ]) {
    const endpoint = manifest.endpoints.find((entry) => entry.id === id);
    assert.ok(endpoint, id);
    assert.equal(endpoint.price.amountAtomic, price, id);
    assert.equal(endpoint.previewUrl, `${BASE}${preview}`, id);
  }

  const spec = await json(await handleRequest(request('/openapi.json'), {}, { fetchImpl }));
  assert.equal(spec.info.version, '1.3.0');
  assert.equal(spec.paths['/x402/web-extract'].get['x-payment-info'].price.amount, '0.015000');
  assert.equal(spec.paths['/x402/polymarket-intel'].get['x-payment-info'].price.amount, '0.020000');
  assert.equal(spec.paths['/x402/github-intel'].get['x-payment-info'].price.amount, '0.015000');
  assert.deepEqual(
    spec.paths['/x402/web-extract'].get.parameters.map((parameter) => parameter.name),
    ['url', 'maxChars']
  );
  assert.equal(spec.paths['/x402/web-extract'].get.parameters[0].required, true);
  assert.equal(spec.paths['/x402/web-extract'].get.parameters[1].schema.maximum, 30000);
  assert.deepEqual(
    spec.paths['/x402/polymarket-intel'].get.parameters.map((parameter) => parameter.name),
    ['query', 'limit', 'minLiquidity']
  );
  assert.equal(spec.paths['/x402/polymarket-intel'].get.parameters[1].schema.maximum, 25);
  assert.deepEqual(
    spec.paths['/x402/github-intel'].get.parameters.map((parameter) => parameter.name),
    ['repo']
  );
  assert.equal(spec.paths['/x402/github-intel'].get.parameters[0].required, true);
  assert.equal(spec.paths['/x402/smart-money'].get.parameters.find((parameter) => parameter.name === 'limit').schema.maximum, 10);

  const llms = await (await handleRequest(request('/llms.txt'), {}, { fetchImpl })).text();
  for (const needle of ['/x402/web-extract', '/x402/polymarket-intel', '/x402/github-intel', 'web_extract', 'polymarket_intel', 'github_intel']) {
    assert.ok(llms.includes(needle), needle);
  }
  assert.match(llms, /## Paid endpoints \(12\)/);

  const html = await (await handleRequest(request('/'), {}, { fetchImpl })).text();
  for (const needle of ['/x402/web-extract', '/x402/polymarket-intel', '/x402/github-intel', '/preview/web-extract', '/preview/polymarket-intel', '/preview/github-intel']) {
    assert.ok(html.includes(needle), needle);
  }
  assert.ok(html.includes('12 production endpoints'));
});

test('MCP advertises and resolves the three new agent-utility tools', async () => {
  const list = await json(
    await handleRequest(postRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }), {}, { fetchImpl: makeMockFetch() })
  );
  const tools = Object.fromEntries(list.result.tools.map((tool) => [tool.name, tool]));
  assert.equal(list.result.tools.length, 12);
  for (const [name, route, price] of [
    ['web_extract', 'web-extract', '15000'],
    ['polymarket_intel', 'polymarket-intel', '20000'],
    ['github_intel', 'github-intel', '15000']
  ]) {
    assert.equal(tools[name]._meta['solquant/x402Url'], `${BASE}/x402/${route}`, name);
    assert.equal(tools[name]._meta['solquant/previewUrl'], `${BASE}/preview/${route}`, name);
    assert.equal(tools[name]._meta['solquant/priceAtomic'], price, name);
    assert.equal(tools[name].inputSchema.type, 'object', name);
  }
  assert.deepEqual(tools.web_extract.inputSchema.required, ['url']);
  assert.equal(tools.web_extract.inputSchema.properties.maxChars.maximum, 30000);
  assert.deepEqual(tools.github_intel.inputSchema.required, ['repo']);
  assert.equal(tools.polymarket_intel.inputSchema.properties.limit.maximum, 25);

  for (const [name, route] of [
    ['web_extract', 'web-extract'],
    ['polymarket_intel', 'polymarket-intel'],
    ['github_intel', 'github-intel']
  ]) {
    const res = await handleRequest(
      postRequest('/mcp', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name } }),
      {},
      { fetchImpl: makeMockFetch() }
    );
    const payload = JSON.parse((await json(res)).result.content[0].text);
    assert.equal(payload.paid.url, `${BASE}/x402/${route}`);
    assert.equal(payload.freePreview.url, `${BASE}/preview/${route}`);
  }
});

/* ───────────── v1.3 live crypto price oracle: /x402/sol-price ───────────── */

function pythFixtureHandler({ url }) {
  const ids = new URL(url).searchParams.getAll('ids[]');
  const byId = {
    [SOL_PRICE_FEEDS.SOL]: { price: '15025000000', conf: '5000000', expo: -8, publish_time: 1797465600 },
    [SOL_PRICE_FEEDS.BTC]: { price: '9500050000000', conf: '1250000000', expo: -8, publish_time: 1797465601 },
    [SOL_PRICE_FEEDS.ETH]: { price: '300125000000', conf: '100000000', expo: -8, publish_time: 1797465602 },
    [SOL_PRICE_FEEDS.JUP]: { price: '20162900', conf: '50000', expo: -8, publish_time: 1797465603 },
    [SOL_PRICE_FEEDS.BONK]: { price: '197', conf: '2', expo: -8, publish_time: 1797465604 },
    [SOL_PRICE_FEEDS.WIF]: { price: '11761400', conf: '30000', expo: -8, publish_time: 1797465605 },
    [SOL_PRICE_FEEDS.USDC]: { price: '99962500', conf: '1000', expo: -8, publish_time: 1797465606 },
    [SOL_PRICE_FEEDS.LINK]: { price: '763000000', conf: '1000000', expo: -8, publish_time: 1797465607 },
    [SOL_PRICE_FEEDS.ARB]: { price: '10667400', conf: '50000', expo: -8, publish_time: 1797465608 },
    [SOL_PRICE_FEEDS.AVAX]: { price: '605000000', conf: '1000000', expo: -8, publish_time: 1797465609 }
  };
  return {
    body: {
      parsed: ids
        .map((id) => ({ id, price: byId[id.toLowerCase()] }))
        .filter((row) => row.price)
    }
  };
}

const KRAKEN_TICKER = {
  SOLUSD: {
    a: ['150.30', '1', '1.00000000'],
    b: ['150.20', '1', '1.00000000'],
    c: ['150.25', '1.00000000'],
    v: ['1000000.0', '5000000.0'],
    p: ['149.0', '149.0'],
    o: '144.19'
  },
  XXBTZUSD: {
    a: ['95001.0', '1', '1.00000000'],
    b: ['95000.0', '1', '1.00000000'],
    c: ['95000.5', '1.00000000'],
    v: ['20000.0', '20000.0'],
    p: ['94000.0', '94000.0'],
    o: '93000.0'
  },
  XETHZUSD: {
    a: ['3001.5', '1', '1.00000000'],
    b: ['3001.0', '1', '1.00000000'],
    c: ['3001.25', '1.00000000'],
    v: ['100000.0', '100000.0'],
    p: ['3010.0', '3010.0'],
    o: '3037.5'
  },
  JUPUSD: {
    a: ['0.202', '1', '1.00000000'],
    b: ['0.201', '1', '1.00000000'],
    c: ['0.201629', '1.00000000'],
    v: ['1000000.0', '1000000.0'],
    p: ['0.2', '0.2'],
    o: '0.195'
  },
  BONKUSD: {
    a: ['0.00000198', '1', '1.00000000'],
    b: ['0.00000196', '1', '1.00000000'],
    c: ['0.00000197', '1.00000000'],
    v: ['1000000000.0', '1000000000.0'],
    p: ['0.00000195', '0.00000195'],
    o: '0.0000018'
  },
  WIFUSD: {
    a: ['0.1177', '1', '1.00000000'],
    b: ['0.1175', '1', '1.00000000'],
    c: ['0.117614', '1.00000000'],
    v: ['500000.0', '500000.0'],
    p: ['0.116', '0.116'],
    o: '0.12'
  },
  USDCUSD: {
    a: ['0.9997', '1', '1.00000000'],
    b: ['0.9995', '1', '1.00000000'],
    c: ['0.999625', '1.00000000'],
    v: ['1000000.0', '1000000.0'],
    p: ['0.9996', '0.9996'],
    o: '0.9995'
  },
  LINKUSD: {
    a: ['7.64', '1', '1.00000000'],
    b: ['7.62', '1', '1.00000000'],
    c: ['7.63', '1.00000000'],
    v: ['100000.0', '100000.0'],
    p: ['7.5', '7.5'],
    o: '7.4'
  },
  ARBUSD: {
    a: ['0.107', '1', '1.00000000'],
    b: ['0.106', '1', '1.00000000'],
    c: ['0.106674', '1.00000000'],
    v: ['200000.0', '200000.0'],
    p: ['0.105', '0.105'],
    o: '0.103'
  },
  AVAXUSD: {
    a: ['6.06', '1', '1.00000000'],
    b: ['6.04', '1', '1.00000000'],
    c: ['6.05', '1.00000000'],
    v: ['300000.0', '300000.0'],
    p: ['6.0', '6.0'],
    o: '6.1'
  }
};

const KRAKEN_REQUEST_TO_RESULT = {
  SOLUSD: 'SOLUSD',
  XBTUSD: 'XXBTZUSD',
  ETHUSD: 'XETHZUSD',
  JUPUSD: 'JUPUSD',
  BONKUSD: 'BONKUSD',
  WIFUSD: 'WIFUSD',
  USDCUSD: 'USDCUSD',
  LINKUSD: 'LINKUSD',
  ARBUSD: 'ARBUSD',
  AVAXUSD: 'AVAXUSD'
};

function krakenFixtureHandler({ url }) {
  const parsed = new URL(url);
  const rawPairs = parsed.searchParams.get('pair');
  const pairs = rawPairs ? rawPairs.split(',').map((pair) => pair.trim()).filter(Boolean) : [];
  const result = {};
  for (const pair of pairs) {
    const key = KRAKEN_REQUEST_TO_RESULT[pair];
    if (key && KRAKEN_TICKER[key]) result[key] = KRAKEN_TICKER[key];
  }
  return { body: { error: [], result } };
}

function krakenAliasFixtureHandler() {
  return {
    body: {
      error: [],
      result: {
        SOLUSD: KRAKEN_TICKER.SOLUSD,
        XBTUSD: KRAKEN_TICKER.XXBTZUSD,
        ETHUSD: KRAKEN_TICKER.XETHZUSD
      }
    }
  };
}

const HYPERLIQUID_ALL_MIDS = {
  SOL: '150.25',
  BTC: '95000.5',
  ETH: '3001.25',
  JUP: '0.201629',
  kBONK: '0.00197',
  WIF: '0.117614',
  LINK: '7.63',
  ARB: '0.106674',
  AVAX: '6.05'
};

function hyperliquidFixtureHandler() {
  return { body: HYPERLIQUID_ALL_MIDS };
}

function coingeckoFixtureHandler() {
  return {
    body: {
      solana: { usd: 58.14, usd_24h_change: 9.19, last_updated_at: 1797528534 },
      bitcoin: { usd: 46223, usd_24h_change: 7.89, last_updated_at: 1797528523 },
      ethereum: { usd: 1497.22, usd_24h_change: -1.24, last_updated_at: 1797528523 },
      'jupiter-exchange-solana': { usd: 0.2, usd_24h_change: 3.5, last_updated_at: 1797528530 },
      bonk: { usd: 0.00000197, usd_24h_change: 8.1, last_updated_at: 1797528531 },
      dogwifcoin: { usd: 0.117614, usd_24h_change: -2.4, last_updated_at: 1797528532 },
      'usd-coin': { usd: 0.999625, usd_24h_change: 0.01, last_updated_at: 1797528533 },
      chainlink: { usd: 7.63, usd_24h_change: 1.9, last_updated_at: 1797528534 },
      arbitrum: { usd: 0.106674, usd_24h_change: 2.8, last_updated_at: 1797528535 },
      'avalanche-2': { usd: 6.05, usd_24h_change: -0.7, last_updated_at: 1797528536 }
    }
  };
}

test('sol-price GET and HEAD return 402 with 1000 atomic on both chains and the Bazaar symbols schema', async () => {
  for (const method of ['GET', 'HEAD']) {
    const fetchImpl = makeMockFetch();
    const res = await handleRequest(request('/x402/sol-price', {}, method), {}, { fetchImpl });
    assert.equal(res.status, 402, method);
    const header = res.headers.get('PAYMENT-REQUIRED');
    assert.ok(header && header.length > 50, `${method} PAYMENT-REQUIRED header`);
    const decoded = JSON.parse(base64DecodeUtf8(header));
    assert.equal(decoded.accepts[0].network, SOLANA_NETWORK, method);
    assert.equal(decoded.accepts[0].amount, '1000', method);
    assert.equal(decoded.accepts[1].network, BASE_NETWORK, method);
    assert.equal(decoded.accepts[1].amount, '1000', method);
    assert.equal(decoded.extensions.bazaar.info.input.queryParams.symbols, 'SOL,BTC,ETH,JUP,BONK,WIF');

    const raw = await res.text();
    if (method === 'HEAD') {
      assert.equal(raw, '', 'HEAD must not carry a response body');
    } else {
      const body = JSON.parse(raw);
      assert.equal(body.accepts[0].network, BASE_NETWORK);
      assert.equal(body.accepts[0].amount, '1000');
      assert.equal(body.accepts[1].network, SOLANA_NETWORK);
      assert.equal(body.accepts[1].amount, '1000');
      assert.equal(body.accepts[2].maxAmountRequired, '1000');
      assert.equal(body.accepts[3].maxAmountRequired, '1000');
    }
    assert.ok(!fetchImpl.calls.some((call) => call.url.endsWith('/verify') || call.url.endsWith('/settle')));
  }
});

test('sol-price appears in discovery, OpenAPI, llms.txt and the landing page with 12 routes/tools and $0.001 min price', async () => {
  const fetchImpl = makeMockFetch();
  const manifest = await json(await handleRequest(request('/.well-known/x402'), {}, { fetchImpl }));
  assert.equal(manifest.endpointCount, 12);
  assert.equal(manifest.resources.length, 12);
  assert.equal(manifest.previews.length, 12);
  assert.equal(manifest.mcp.tools.length, 12);
  assert.equal(manifest.minPrice.amountAtomic, '1000');
  assert.equal(manifest.minPrice.amountUsd, '$0.001');
  const endpoint = manifest.endpoints.find((entry) => entry.id === 'sol-price');
  assert.ok(endpoint);
  assert.equal(endpoint.price.amountAtomic, '1000');
  assert.equal(endpoint.price.amountUsd, '$0.001');
  assert.equal(endpoint.previewUrl, `${BASE}/preview/sol-price`);
  assert.ok(manifest.mcp.tools.includes('sol_price'));

  const spec = await json(await handleRequest(request('/openapi.json'), {}, { fetchImpl }));
  assert.equal(spec.paths['/x402/sol-price'].get['x-payment-info'].price.amount, '0.001000');
  assert.equal(spec['x-x402'].minPrice.amountAtomic, '1000');
  assert.equal(spec['x-x402'].minPrice.amountUsd, '$0.001');
  assert.deepEqual(
    spec.paths['/x402/sol-price'].get.parameters.map((parameter) => parameter.name),
    ['symbols']
  );

  const llms = await (await handleRequest(request('/llms.txt'), {}, { fetchImpl })).text();
  for (const needle of [
    '/x402/sol-price',
    'sol_price',
    '/preview/sol-price',
    '## Paid endpoints (12)',
    'Minimum price: $0.001 USDC (1000 atomic).',
    'Kraken Spot',
    'Hyperliquid Info'
  ]) {
    assert.ok(llms.includes(needle), needle);
  }
  const html = await (await handleRequest(request('/'), {}, { fetchImpl })).text();
  for (const needle of [
    '/x402/sol-price',
    '/preview/sol-price',
    '12 production endpoints from $0.001 USDC',
    '12 MCP tools',
    '$0.001 USDC (1000 atomic)',
    'Kraken Spot/Hyperliquid/CoinGecko/Pyth'
  ]) {
    assert.ok(html.includes(needle), needle);
  }
});

test('sol-price validates symbols before payment and rejects malformed or unsupported tickers', async () => {
  const fetchImpl = makeMockFetch();
  const tooMany = Array.from({ length: 11 }, (_, index) => (index % 2 ? 'BTC' : 'SOL')).join(',');
  for (const query of [
    `symbols=${tooMany}`,
    'symbols=SOL,BTC-USD',
    'symbols=SOL,,BTC',
    'symbols=SOL,DOGE',
    'symbols=SOL,__proto__',
    'symbols=SOL,constructor',
    'symbols=%20'
  ]) {
    const res = await handleRequest(request(`/x402/sol-price?${query}`), {}, { fetchImpl });
    assert.equal(res.status, 400, query);
    assert.equal((await json(res)).field, 'symbols', query);
  }
  assert.equal(fetchImpl.calls.length, 0, 'invalid symbols never touch a provider or facilitator');

  const directFetch = makeMockFetch();
  await assert.rejects(
    computeSolPrice({ symbols: 'SOL,DOGE' }, { fetchImpl: directFetch }),
    /Unsupported symbol: DOGE/
  );
  assert.equal(directFetch.calls.length, 0, 'direct handler validation runs before any provider fetch');

  const allTen = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC,ETH,JUP,BONK,WIF,USDC,LINK,ARB,AVAX'),
    {},
    { fetchImpl: makeMockFetch() }
  );
  assert.equal(allTen.status, 402);

  const payload = base64Json({ x402Version: 2, payload: {} });
  const normalizedFetch = makeMockFetch({ 'api.kraken.com': krakenFixtureHandler });
  const normalized = await handleRequest(
    request('/x402/sol-price?symbols=sol,%20btc,SOL', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl: normalizedFetch }
  );
  assert.equal(normalized.status, 200);
  assert.deepEqual(Object.keys((await json(normalized)).prices), ['SOL', 'BTC']);
});

test('sol-price primary Kraken Spot Ticker returns price, confidence, 24h change, quote volume and publish time', async () => {
  const fetchImpl = makeMockFetch({ 'api.kraken.com': krakenFixtureHandler });
  const payload = base64Json({ x402Version: 2, payload: {} });
  const before = Math.floor(Date.now() / 1000);
  const res = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC,ETH', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl }
  );
  const after = Math.floor(Date.now() / 1000);
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.ok, true);
  assert.equal(body.x402Ping, true);
  assert.equal(body.source, 'kraken');
  assert.equal(body.prices.SOL.priceUsd, 150.25);
  assert.equal(body.prices.SOL.confUsd, 0.05);
  assert.ok(Number.isInteger(body.prices.SOL.publishTime));
  assert.ok(body.prices.SOL.publishTime >= before && body.prices.SOL.publishTime <= after);
  assert.equal(body.prices.SOL.change24hPct, 4.20279);
  assert.equal(body.prices.SOL.quoteVolume24h, 745000000);
  assert.equal(body.prices.BTC.priceUsd, 95000.5);
  assert.equal(body.prices.BTC.confUsd, 0.5);
  assert.equal(body.prices.BTC.change24hPct, 2.15108);
  assert.equal(body.prices.BTC.quoteVolume24h, 1880000000);
  assert.equal(body.prices.ETH.priceUsd, 3001.25);
  assert.equal(body.prices.ETH.confUsd, 0.25);
  assert.equal(body.prices.ETH.change24hPct, -1.19342);
  assert.equal(body.prices.ETH.quoteVolume24h, 301000000);
  assert.deepEqual(body.warnings, []);
  assert.equal(body.payment.amountAtomic, '1000');
  const krakenCall = fetchImpl.calls.find((call) => call.url.includes('api.kraken.com'));
  assert.equal(krakenCall.method, 'GET');
  assert.equal(new URL(krakenCall.url).pathname, '/0/public/Ticker');
  assert.equal(new URL(krakenCall.url).searchParams.get('pair'), 'SOLUSD,XBTUSD,ETHUSD');
  assert.ok(krakenCall.signal instanceof AbortSignal);
  assert.ok(
    !fetchImpl.calls.some(
      (call) =>
        call.url.includes('api.hyperliquid.xyz') ||
        call.url.includes('api.coingecko.com') ||
        call.url.includes('hermes.pyth.network')
    )
  );

  const sparseFetch = makeMockFetch({
    'api.kraken.com': () => ({
      body: { error: [], result: { SOLUSD: { c: ['150.25'] } } }
    })
  });
  const sparse = await json(
    await handleRequest(
      request('/x402/sol-price?symbols=SOL', { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl: sparseFetch }
    )
  );
  assert.equal(sparse.source, 'kraken');
  assert.equal(sparse.prices.SOL.priceUsd, 150.25);
  assert.ok(Number.isInteger(sparse.prices.SOL.publishTime));
  assert.equal(sparse.prices.SOL.confUsd, null);
  assert.equal(sparse.prices.SOL.change24hPct, null);
  assert.equal(sparse.prices.SOL.quoteVolume24h, null);
});

test('sol-price Kraken maps all ten symbols and accepts XBTUSD/ETHUSD response aliases', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });
  const allFetch = makeMockFetch({ 'api.kraken.com': krakenFixtureHandler });
  const allRes = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC,ETH,JUP,BONK,WIF,USDC,LINK,ARB,AVAX', {
      'PAYMENT-SIGNATURE': payload
    }),
    {},
    { fetchImpl: allFetch }
  );
  assert.equal(allRes.status, 200);
  const allBody = await json(allRes);
  assert.equal(allBody.source, 'kraken');
  assert.deepEqual(Object.keys(allBody.prices), [
    'SOL',
    'BTC',
    'ETH',
    'JUP',
    'BONK',
    'WIF',
    'USDC',
    'LINK',
    'ARB',
    'AVAX'
  ]);
  assert.equal(allBody.prices.JUP.priceUsd, 0.201629);
  assert.equal(allBody.prices.BONK.priceUsd, 0.00000197);
  assert.equal(allBody.prices.WIF.priceUsd, 0.117614);
  assert.equal(allBody.prices.USDC.priceUsd, 0.999625);
  assert.equal(allBody.prices.LINK.priceUsd, 7.63);
  assert.equal(allBody.prices.ARB.priceUsd, 0.106674);
  assert.equal(allBody.prices.AVAX.priceUsd, 6.05);
  const krakenCall = allFetch.calls.find((call) => call.url.includes('api.kraken.com'));
  assert.equal(
    new URL(krakenCall.url).searchParams.get('pair'),
    'SOLUSD,XBTUSD,ETHUSD,JUPUSD,BONKUSD,WIFUSD,USDCUSD,LINKUSD,ARBUSD,AVAXUSD'
  );

  const aliasFetch = makeMockFetch({ 'api.kraken.com': krakenAliasFixtureHandler });
  const aliasRes = await handleRequest(
    request('/x402/sol-price?symbols=BTC,ETH', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl: aliasFetch }
  );
  assert.equal(aliasRes.status, 200);
  const aliasBody = await json(aliasRes);
  assert.equal(aliasBody.source, 'kraken');
  assert.equal(aliasBody.prices.BTC.priceUsd, 95000.5);
  assert.equal(aliasBody.prices.ETH.priceUsd, 3001.25);
});

test('sol-price rounds Kraken bid/ask confidence to avoid binary float drift', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });
  const fetchImpl = makeMockFetch({
    'api.kraken.com': () => ({
      body: {
        error: [],
        result: {
          XXBTZUSD: {
            a: ['46147.0'],
            b: ['46146.9'],
            c: ['46146.95'],
            v: ['1', '2'],
            p: ['1', '2'],
            o: '46146.9'
          }
        }
      }
    })
  });
  const res = await handleRequest(
    request('/x402/sol-price?symbols=BTC', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl }
  );
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.source, 'kraken');
  assert.equal(body.prices.BTC.priceUsd, 46146.95);
  assert.equal(body.prices.BTC.confUsd, 0.05);
});

test('sol-price Kraken rejects provider errors, partial results and inverted bid/ask without mixing sources', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });

  const errorFetch = makeMockFetch({
    'api.kraken.com': () => ({
      body: { error: ['EQuery:Unknown asset pair'], result: {} }
    }),
    'api.hyperliquid.xyz': hyperliquidFixtureHandler
  });
  const errorBody = await json(
    await handleRequest(
      request('/x402/sol-price?symbols=SOL,BTC', { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl: errorFetch }
    )
  );
  assert.equal(errorBody.source, 'hyperliquid');
  assert.ok(
    errorBody.warnings.some((warning) =>
      warning.includes('KRAKEN_UNAVAILABLE: EQuery:Unknown asset pair')
    )
  );
  assert.equal(errorBody.prices.SOL.confUsd, null);

  const partialFetch = makeMockFetch({
    'api.kraken.com': () => ({
      body: { error: [], result: { SOLUSD: KRAKEN_TICKER.SOLUSD } }
    }),
    'api.hyperliquid.xyz': hyperliquidFixtureHandler
  });
  const partialBody = await json(
    await handleRequest(
      request('/x402/sol-price?symbols=SOL,BTC', { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl: partialFetch }
    )
  );
  assert.equal(partialBody.source, 'hyperliquid');
  assert.ok(
    partialBody.warnings.some((warning) => warning.includes('KRAKEN_UNAVAILABLE: missing BTC'))
  );

  const invertedFetch = makeMockFetch({
    'api.kraken.com': () => ({
      body: {
        error: [],
        result: {
          SOLUSD: {
            a: ['149.0'],
            b: ['150.0'],
            c: ['150.25'],
            v: ['1', '2'],
            p: ['3', '4'],
            o: '150.0'
          }
        }
      }
    })
  });
  const invertedBody = await json(
    await handleRequest(
      request('/x402/sol-price?symbols=SOL', { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl: invertedFetch }
    )
  );
  assert.equal(invertedBody.source, 'kraken');
  assert.equal(invertedBody.prices.SOL.priceUsd, 150.25);
  assert.equal(invertedBody.prices.SOL.confUsd, null);
  assert.equal(invertedBody.prices.SOL.quoteVolume24h, 8);
  assert.equal(invertedBody.prices.SOL.change24hPct, 0.166667);
});

test('sol-price Hyperliquid secondary serves non-USDC symbols and converts kBONK / 1000', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });
  const fetchImpl = makeMockFetch({
    'api.kraken.com': () => ({ status: 403, body: { error: ['restricted'] } }),
    'api.hyperliquid.xyz': hyperliquidFixtureHandler
  });
  const res = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC,ETH,JUP,BONK,WIF,LINK,ARB,AVAX', {
      'PAYMENT-SIGNATURE': payload
    }),
    {},
    { fetchImpl }
  );
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.ok, true);
  assert.equal(body.x402Ping, true);
  assert.equal(body.source, 'hyperliquid');
  assert.deepEqual(Object.keys(body.prices), [
    'SOL',
    'BTC',
    'ETH',
    'JUP',
    'BONK',
    'WIF',
    'LINK',
    'ARB',
    'AVAX'
  ]);
  assert.equal(body.prices.SOL.priceUsd, 150.25);
  assert.equal(body.prices.BTC.priceUsd, 95000.5);
  assert.equal(body.prices.BONK.priceUsd, 0.00000197);
  assert.equal(body.prices.BONK.confUsd, null);
  assert.equal(body.prices.BONK.publishTime, null);
  assert.equal(body.prices.BONK.change24hPct, null);
  assert.equal(body.prices.BONK.quoteVolume24h, null);
  assert.ok(body.warnings.some((warning) => warning.startsWith('KRAKEN_UNAVAILABLE')));
  assert.ok(!body.warnings.some((warning) => warning.startsWith('HYPERLIQUID_UNAVAILABLE')));
  const hlCall = fetchImpl.calls.find((call) => call.url.includes('api.hyperliquid.xyz'));
  assert.equal(hlCall.url, 'https://api.hyperliquid.xyz/info');
  assert.equal(hlCall.method, 'POST');
  assert.deepEqual(hlCall.body, { type: 'allMids' });
  assert.equal(new Headers(hlCall.headers).get('content-type'), 'application/json');
  assert.ok(hlCall.signal instanceof AbortSignal);
  assert.ok(
    !fetchImpl.calls.some(
      (call) =>
        call.url.includes('api.coingecko.com') || call.url.includes('hermes.pyth.network')
    )
  );
});

test('sol-price Hyperliquid never fabricates USDC and falls through to CoinGecko', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });
  const fetchImpl = makeMockFetch({
    'api.kraken.com': () => ({ status: 403, body: { error: ['restricted'] } }),
    'api.hyperliquid.xyz': hyperliquidFixtureHandler,
    'api.coingecko.com/api/v3/simple/price': coingeckoFixtureHandler
  });
  const res = await handleRequest(
    request('/x402/sol-price?symbols=SOL,USDC', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl }
  );
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.source, 'coingecko');
  assert.equal(body.prices.SOL.priceUsd, 58.14);
  assert.equal(body.prices.USDC.priceUsd, 0.999625);
  assert.ok(body.warnings.some((warning) => warning.startsWith('KRAKEN_UNAVAILABLE')));
  assert.ok(
    body.warnings.some((warning) => warning.includes('HYPERLIQUID_UNAVAILABLE: missing USDC'))
  );
  assert.ok(!body.warnings.some((warning) => warning.startsWith('COINGECKO_UNAVAILABLE')));
  const coingeckoCall = fetchImpl.calls.find((call) => call.url.includes('api.coingecko.com'));
  assert.ok(coingeckoCall.url.includes('ids=solana,usd-coin'));
  assert.ok(!fetchImpl.calls.some((call) => call.url.includes('hermes.pyth.network')));
});

test('sol-price Pyth parser converts mantissa/exponent and flags missing feeds', () => {
  assert.equal(solPriceScale('15025000000', -8), 150.25);
  assert.equal(solPriceScale('1250000000', -8), 12.5);
  assert.equal(solPriceScale('12345', 2), 1234500);
  assert.equal(solPriceScale('12345', -4), 1.2345);
  assert.equal(solPriceScale(true, -8), null);
  assert.equal(solPriceScale('not-a-number', -8), null);
  assert.equal(solPriceScale('12345', 1.5), null);
  assert.equal(solPriceScale('12345', 19), null);

  const { prices, missing } = parsePythLatest(
    {
      parsed: [
        {
          id: `0x${SOL_PRICE_FEEDS.SOL}`,
          price: { price: '15025000000', conf: '5000000', expo: -8, publish_time: 1797465600 }
        },
        {
          id: SOL_PRICE_FEEDS.BTC,
          price: { price: '0', conf: '1', expo: -8, publish_time: 1797465601 }
        },
        {
          id: SOL_PRICE_FEEDS.ETH,
          price: { price: '300125000000', conf: '-1', expo: -8, publish_time: 1797465602000 }
        }
      ]
    },
    ['SOL', 'BTC', 'ETH', 'USDC', '__proto__']
  );
  assert.equal(prices.SOL.priceUsd, 150.25);
  assert.equal(prices.SOL.confUsd, 0.05);
  assert.equal(prices.SOL.publishTime, 1797465600);
  assert.equal(prices.ETH.priceUsd, 3001.25);
  assert.equal(prices.ETH.confUsd, null);
  assert.equal(prices.ETH.publishTime, 1797465602);
  assert.equal(prices.BTC, undefined, 'zero prices are never returned');
  assert.deepEqual(missing, ['BTC', 'USDC', '__PROTO__']);
  assert.equal(Object.hasOwn(prices, '__PROTO__'), false);
  assert.deepEqual(SOL_PRICE_DEFAULT_SYMBOLS, ['SOL', 'BTC', 'ETH', 'JUP', 'BONK', 'WIF']);
});

test('sol-price uses canonical mainnet Pyth price feed IDs for all ten symbols', () => {
  assert.deepEqual(SOL_PRICE_FEEDS, {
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
});

test('sol-price waterfall is Kraken Spot -> Hyperliquid -> CoinGecko -> Pyth Hermes', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });

  const coingeckoFetch = makeMockFetch({
    'api.kraken.com': () => ({ status: 403, body: { error: ['restricted'] } }),
    'api.hyperliquid.xyz': () => ({ status: 500, body: { error: 'down' } }),
    'api.coingecko.com/api/v3/simple/price': coingeckoFixtureHandler
  });
  const coingeckoBody = await json(
    await handleRequest(
      request('/x402/sol-price?symbols=SOL,BTC', { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl: coingeckoFetch }
    )
  );
  assert.equal(coingeckoBody.source, 'coingecko');
  assert.equal(coingeckoBody.prices.SOL.priceUsd, 58.14);
  assert.equal(coingeckoBody.prices.SOL.confUsd, null);
  assert.equal(coingeckoBody.prices.SOL.publishTime, 1797528534);
  assert.equal(coingeckoBody.prices.SOL.change24hPct, 9.19);
  assert.equal(coingeckoBody.prices.SOL.quoteVolume24h, null);
  assert.equal(coingeckoBody.prices.BTC.priceUsd, 46223);
  assert.ok(coingeckoBody.warnings.some((warning) => warning.startsWith('KRAKEN_UNAVAILABLE')));
  assert.ok(
    coingeckoBody.warnings.some((warning) => warning.startsWith('HYPERLIQUID_UNAVAILABLE'))
  );
  assert.ok(!coingeckoBody.warnings.some((warning) => warning.startsWith('PYTH_UNAVAILABLE')));
  const coingeckoCall = coingeckoFetch.calls.find((call) => call.url.includes('api.coingecko.com'));
  assert.ok(coingeckoCall.url.includes('include_24hr_change=true'));
  assert.ok(coingeckoCall.url.includes('include_last_updated_at=true'));
  assert.ok(!coingeckoFetch.calls.some((call) => call.url.includes('hermes.pyth.network')));

  const pythFetch = makeMockFetch({
    'api.kraken.com': () => ({ status: 403, body: { error: ['restricted'] } }),
    'api.hyperliquid.xyz': () => ({ status: 500, body: { error: 'down' } }),
    'api.coingecko.com/api/v3/simple/price': () => ({ status: 429, body: { error: 'rate limited' } }),
    'hermes.pyth.network': pythFixtureHandler
  });
  const pythBody = await json(
    await handleRequest(
      request('/x402/sol-price?symbols=SOL,BTC,ETH,USDC', { 'PAYMENT-SIGNATURE': payload }),
      {},
      { fetchImpl: pythFetch }
    )
  );
  assert.equal(pythBody.ok, true);
  assert.equal(pythBody.x402Ping, true);
  assert.equal(pythBody.source, 'pyth-hermes');
  assert.equal(pythBody.prices.SOL.priceUsd, 150.25);
  assert.equal(pythBody.prices.SOL.confUsd, 0.05);
  assert.equal(pythBody.prices.SOL.publishTime, 1797465600);
  assert.equal(pythBody.prices.BTC.priceUsd, 95000.5);
  assert.equal(pythBody.prices.BTC.confUsd, 12.5);
  assert.equal(pythBody.prices.ETH.priceUsd, 3001.25);
  assert.equal(pythBody.prices.ETH.confUsd, 1);
  assert.equal(pythBody.prices.USDC.priceUsd, 0.999625);
  assert.equal(pythBody.prices.USDC.confUsd, 0.00001);
  assert.equal(pythBody.prices.SOL.change24hPct, null);
  assert.equal(pythBody.prices.SOL.quoteVolume24h, null);
  assert.ok(pythBody.warnings.some((warning) => warning.startsWith('KRAKEN_UNAVAILABLE')));
  assert.ok(pythBody.warnings.some((warning) => warning.startsWith('HYPERLIQUID_UNAVAILABLE')));
  assert.ok(pythBody.warnings.some((warning) => warning.startsWith('COINGECKO_UNAVAILABLE')));
  assert.ok(!pythBody.warnings.some((warning) => warning.startsWith('PYTH_UNAVAILABLE')));
  assert.equal(pythBody.payment.amountAtomic, '1000');

  const pythCall = pythFetch.calls.find((call) => call.url.includes('hermes.pyth.network'));
  assert.ok(pythCall.url.startsWith('https://hermes.pyth.network/v2/updates/price/latest?ids[]='));
  assert.ok(pythCall.url.includes(encodeURIComponent(SOL_PRICE_FEEDS.SOL)));
  assert.ok(pythCall.url.includes(encodeURIComponent(SOL_PRICE_FEEDS.BTC)));
  assert.ok(pythCall.url.includes(encodeURIComponent(SOL_PRICE_FEEDS.ETH)));
  assert.ok(pythCall.url.includes(encodeURIComponent(SOL_PRICE_FEEDS.USDC)));
  assert.ok(pythCall.url.includes('parsed=true'));
});

test('sol-price honours PYTH_HERMES_BASE for the quaternary Pyth source', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });
  const fetchImpl = makeMockFetch({
    'api.kraken.com': () => ({ status: 403, body: { error: ['restricted'] } }),
    'api.hyperliquid.xyz': () => ({ status: 500, body: { error: 'down' } }),
    'api.coingecko.com/api/v3/simple/price': () => ({ status: 429, body: { error: 'rate limited' } }),
    'pyth-custom.example': pythFixtureHandler
  });
  const res = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC', { 'PAYMENT-SIGNATURE': payload }),
    { PYTH_HERMES_BASE: 'https://pyth-custom.example/' },
    { fetchImpl }
  );
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.source, 'pyth-hermes');
  assert.equal(body.prices.SOL.priceUsd, 150.25);
  const pythCall = fetchImpl.calls.find((call) => call.url.includes('pyth-custom.example'));
  assert.ok(pythCall.url.startsWith('https://pyth-custom.example/v2/updates/price/latest?ids[]='));
});

test('sol-price fails closed on invalid verification, failed settlement and dead providers', async () => {
  const payload = base64Json({ x402Version: 2, payload: {} });

  const verifyFail = makeMockFetch({
    'api.kraken.com': krakenFixtureHandler,
    '/verify': () => ({ status: 200, body: { isValid: false, invalidReason: 'bad_signature' } })
  });
  const verifyRes = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl: verifyFail }
  );
  assert.equal(verifyRes.status, 402);
  assert.equal((await json(verifyRes)).invalidReason, 'bad_signature');
  assert.ok(!verifyFail.calls.some((call) => call.url.includes('api.kraken.com')));
  assert.ok(!verifyFail.calls.some((call) => call.url.includes('hermes.pyth.network')));
  assert.ok(!verifyFail.calls.some((call) => call.url.endsWith('/settle')));

  const settleFail = makeMockFetch({
    'api.kraken.com': krakenFixtureHandler,
    '/settle': () => ({ status: 500, body: { success: false, errorReason: 'settlement_unavailable' } })
  });
  const settleRes = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl: settleFail }
  );
  assert.equal(settleRes.status, 402);
  const settleBody = await json(settleRes);
  assert.equal(settleBody.charged, false);
  assert.match(settleBody.error, /Settlement failed/);
  assert.equal(settleBody.prices, undefined);

  const dead = makeMockFetch({
    'api.kraken.com': () => ({ status: 500, body: { error: ['down'] } }),
    'api.hyperliquid.xyz': () => ({ status: 500, body: { error: 'down' } }),
    'api.coingecko.com/api/v3/simple/price': () => ({ status: 500, body: { error: 'down' } }),
    'hermes.pyth.network': () => ({ status: 401, body: { error: 'unauthorized' } })
  });
  const deadRes = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl: dead }
  );
  assert.equal(deadRes.status, 502);
  const deadBody = await json(deadRes);
  assert.equal(deadBody.charged, false);
  assert.equal(deadBody.ok, false);
  assert.equal(deadBody.prices, undefined, 'failed oracle must never fabricate prices');
  assert.match(deadBody.detail, /KRAKEN_UNAVAILABLE/);
  assert.match(deadBody.detail, /HYPERLIQUID_UNAVAILABLE/);
  assert.match(deadBody.detail, /COINGECKO_UNAVAILABLE/);
  assert.match(deadBody.detail, /PYTH_UNAVAILABLE/);
  assert.ok(!dead.calls.some((call) => call.url.endsWith('/settle')));

  const invalid = makeMockFetch({
    'api.kraken.com': () => ({
      status: 200,
      body: { error: [], result: { SOLUSD: { c: ['not-a-number'] } } }
    }),
    'api.hyperliquid.xyz': () => ({ status: 200, body: { SOL: 'not-a-number' } }),
    'api.coingecko.com/api/v3/simple/price': () => ({ status: 200, body: { solana: { usd: 'not-a-number' } } }),
    'hermes.pyth.network': () => ({ status: 200, body: { parsed: [] } })
  });
  const invalidRes = await handleRequest(
    request('/x402/sol-price?symbols=SOL,BTC', { 'PAYMENT-SIGNATURE': payload }),
    {},
    { fetchImpl: invalid }
  );
  assert.equal(invalidRes.status, 502);
  const invalidBody = await json(invalidRes);
  assert.equal(invalidBody.charged, false);
  assert.equal(invalidBody.prices, undefined);
  assert.ok(!invalid.calls.some((call) => call.url.endsWith('/settle')));
});

test('sol-price preview is free, returns two symbols and supports /api/preview alias', async () => {
  for (const path of ['/preview/sol-price', '/api/preview/sol-price']) {
    const fetchImpl = makeMockFetch({ 'api.kraken.com': krakenFixtureHandler });
    const res = await handleRequest(request(path), {}, { fetchImpl });
    assert.equal(res.status, 200, path);
    const body = await json(res);
    assert.equal(body.preview, true, path);
    assert.equal(body.x402Ping, true, path);
    assert.equal(body.source, 'kraken', path);
    assert.deepEqual(Object.keys(body.prices), ['SOL', 'BTC'], path);
    assert.equal(body.prices.SOL.priceUsd, 150.25, path);
    assert.ok(
      !fetchImpl.calls.some((call) => call.url.endsWith('/verify') || call.url.endsWith('/settle')),
      `${path} must not touch the facilitator`
    );
  }

  const overrideFetch = makeMockFetch({ 'api.kraken.com': krakenFixtureHandler });
  const override = await json(await handleRequest(request('/api/preview/sol-price?symbols=eth'), {}, { fetchImpl: overrideFetch }));
  assert.equal(override.preview, true);
  assert.deepEqual(Object.keys(override.prices), ['ETH']);
  assert.equal(override.prices.ETH.priceUsd, 3001.25);

  const invalidFetch = makeMockFetch();
  const invalid = await handleRequest(request('/preview/sol-price?symbols=DOGE'), {}, { fetchImpl: invalidFetch });
  assert.equal(invalid.status, 400);
  assert.equal((await json(invalid)).field, 'symbols');
  assert.equal(invalidFetch.calls.length, 0);
});

test('MCP sol_price is a literal tool with $0.001 metadata and in-band payment support', async () => {
  const fetchImpl = makeMockFetch();
  const list = await json(
    await handleRequest(
      postRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      {},
      { fetchImpl }
    )
  );
  assert.equal(list.result.tools.length, 12);
  const tool = list.result.tools.find((entry) => entry.name === 'sol_price');
  assert.ok(tool);
  assert.equal(tool.title, 'Live Crypto Price Oracle');
  assert.match(tool.description, /Kraken Spot -> Hyperliquid -> CoinGecko -> Pyth Hermes/);
  assert.equal(tool._meta['solquant/x402Url'], `${BASE}/x402/sol-price`);
  assert.equal(tool._meta['solquant/previewUrl'], `${BASE}/preview/sol-price`);
  assert.equal(tool._meta['solquant/priceAtomic'], '1000');
  assert.equal(tool._meta['solquant/priceUsd'], '$0.001');
  assert.equal(tool._meta['solquant/accepts'].base.amountAtomic, '1000');
  assert.equal(tool._meta['solquant/accepts'].solana.amountAtomic, '1000');
  assert.deepEqual(tool.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true
  });
  assert.equal(tool.inputSchema.properties.symbols.default, 'SOL,BTC,ETH,JUP,BONK,WIF');

  const call = await json(
    await handleRequest(
      postRequest('/mcp', {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'sol_price', arguments: { symbols: 'SOL,BTC' } }
      }),
      {},
      { fetchImpl }
    )
  );
  const payload = JSON.parse(call.result.content[0].text);
  assert.equal(payload.paid.url, `${BASE}/x402/sol-price`);
  assert.equal(payload.paid.amountAtomic, '1000');
  assert.equal(payload.freePreview.url, `${BASE}/preview/sol-price`);

  const paidFetch = makeMockFetch({ 'api.kraken.com': krakenFixtureHandler });
  const payPayload = {
    x402Version: 2,
    accepted: {
      scheme: 'exact',
      network: CONFIG.networkV2,
      amount: '1000',
      asset: CONFIG.asset,
      payTo: CONFIG.payTo
    },
    payload: { signature: 'mock' }
  };
  const paidReq = new Request(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'sol_price',
        arguments: { symbols: 'SOL,BTC' },
        _meta: { 'x402/payment': payPayload }
      }
    })
  });
  const paidRes = await handleRequest(paidReq, {}, { fetchImpl: paidFetch });
  assert.equal(paidRes.status, 200);
  assert.ok(paidRes.headers.get('PAYMENT-RESPONSE'));
  const paidBody = await json(paidRes);
  assert.equal(paidBody.result.isError, false);
  assert.equal(paidBody.result.structuredContent.source, 'kraken');
  assert.equal(paidBody.result.structuredContent.prices.SOL.priceUsd, 150.25);
  assert.equal(paidBody.result.structuredContent.prices.SOL.change24hPct, 4.20279);
  assert.equal(paidBody.result.structuredContent.payment.amountAtomic, '1000');
  assert.ok(paidFetch.calls.some((entry) => entry.url.endsWith('/verify')));
  assert.ok(paidFetch.calls.some((entry) => entry.url.endsWith('/settle')));

  const mcpSource = await readFile(resolve(root, 'src/lib/mcp.mjs'), 'utf8');
  assert.match(mcpSource, /Object\.freeze\(\{\s*name: "sol_price",/);
});

test('fetchJson timeout stays armed while reading the response body', async () => {
  const fetchImpl = async (url, init) => ({
    status: 200,
    ok: true,
    text: () =>
      new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('body aborted')), { once: true });
      })
  });
  await assert.rejects(fetchJson(fetchImpl, 'https://example.com/slow-body', {}, 20, 0), /body aborted/);
});

test('v1.3 bundled worker contains the new routes and remains Web-standard only', async () => {
  const code = await readFile(resolve(root, 'dist/worker.mjs'), 'utf8');
  for (const needle of [
    '/x402/web-extract',
    '/x402/polymarket-intel',
    '/x402/github-intel',
    '/x402/sol-price',
    'web_extract',
    'polymarket_intel',
    'github_intel',
    'sol_price',
    'WE_MAX_HTML_BYTES',
    'clob.polymarket.com',
    'api.github.com',
    'api.kraken.com',
    'api.hyperliquid.xyz',
    'api.coingecko.com',
    'hermes.pyth.network',
  ]) {
    assert.ok(code.includes(needle), needle);
  }
  assert.ok(!code.includes('data-api.binance.vision'), 'Binance must be removed from the worker bundle');
  assert.ok(code.includes('name: "sol_price"'), 'bundled worker must keep the static literal MCP tool name');
  assert.equal(code.split('__PAGE_HTML__').length - 1, 0, 'no unresolved page placeholder in the bundle');
  assert.ok(!/from\s+['"]node:/.test(code));
  assert.ok(!/\brequire\s*\(/.test(code));
  assert.ok(!/\bimport\s*\(\s*['"]/.test(code.replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.ok(!/\bBuffer\b/.test(code.replace(/\/\*[\s\S]*?\*\//g, '')), 'no Node Buffer in the Worker bundle');
});

test('v1.3 pure helpers are deterministic and reject unsafe inputs', async () => {
  assert.equal(validatePublicHttpUrl('https://example.com/a').ok, true);
  assert.equal(validatePublicHttpUrl('http://127.0.0.1/').ok, false);
  assert.equal(validatePublicHttpUrl('http://169.254.169.254/').ok, false);
  assert.equal(validatePublicHttpUrl('https://user:pass@example.com/').ok, false);
  assert.equal(validatePublicHttpUrl('ftp://example.com/').ok, false);

  const markdown = htmlToMarkdown('<h2>Hi</h2><p>A <a href="/x">link</a></p>', 'https://example.com/');
  assert.ok(markdown.includes('## Hi'));
  assert.ok(markdown.includes('[link](https://example.com/x)'));
  const extracted = extractWebPage('<html><head><title>T</title></head><body><p>one two three</p></body></html>', 'https://example.com/');
  assert.equal(extracted.title, 'T');
  assert.equal(extracted.wordCount, 3);

  const signals = computeMarketSignals(
    {
      outcomes: '["Yes","No"]',
      outcomePrices: '["0.40","0.63"]',
      bestBid: 0.41,
      bestAsk: 0.43,
      liquidityNum: 500000,
      volume24hr: 900000,
      endDate: '2026-12-15T00:00:00.000Z'
    },
    PM_NOW
  );
  assert.equal(signals.impliedYes, 0.4);
  assert.equal(signals.impliedNo, 0.63);
  assert.equal(signals.overroundBps, 300);
  assert.equal(signals.spreadBps, 200);
  assert.equal(signals.daysToEnd, 2);
  assert.ok(signals.opportunityFlags.includes('MISPRICED_OVERROUND'));
  const multi = computeMarketSignals({
    outcomes: '["A","B","C"]',
    outcomePrices: '["0.4","0.35","0.25"]',
    liquidityNum: 100000,
    volume24hr: 10000
  });
  assert.equal(multi.binary, false);
  assert.equal(multi.impliedYes, null);
  assert.equal(multi.impliedNo, null);
  assert.equal(multi.overroundBps, null);
  assert.ok(multi.opportunityFlags.includes('MULTI_OUTCOME_MARKET'));

  assert.equal(isValidRepoSlug('owner/name'), true);
  assert.equal(isValidRepoSlug('owner/..'), false);
  assert.equal(isValidRepoSlug('a/b/c'), false);
  const cadence = computeCommitCadence([
    { commit: { author: { date: '2026-12-01T00:00:00.000Z' } } },
    { commit: { author: { date: '2026-12-04T00:00:00.000Z' } } },
    { commit: { author: { date: '2026-12-08T00:00:00.000Z' } } }
  ]);
  assert.equal(cadence.cadence, 2);
  const stale = computeMaintenanceScore({
    repo: {
      archived: true,
      pushed_at: '2024-01-01T00:00:00.000Z',
      open_issues_count: 0,
      license: { spdx_id: 'MIT' },
      topics: [],
      stargazers_count: 0
    },
    latestCommitDate: NaN,
    commitsPerWeek: null,
    latestRelease: null,
    now: PM_NOW
  });
  assert.ok(stale.score < 60);
  assert.ok(stale.signals.includes('ARCHIVED_REPO'));
  assert.ok(stale.signals.includes('STALE_OVER_1Y'));
});

test('landing page, llms.txt and openapi.json surface non-custodial execution rail funnel links', async () => {
  const fetchImpl = makeMockFetch();
  const html = await (await handleRequest(request('/'), {}, { fetchImpl })).text();
  const llms = await (await handleRequest(request('/llms.txt'), {}, { fetchImpl })).text();
  const spec = await json(await handleRequest(request('/openapi.json'), {}, { fetchImpl }));

  for (const surface of [html, llms, spec.info.description]) {
    assert.ok(surface.includes('https://swap.monis.dpdns.org'), 'Missing Moni-Swap link');
    assert.ok(surface.includes('npx @moni73/solana-rug-swap-mcp'), 'Missing solana-rug-swap-mcp CLI');
    assert.ok(surface.includes('https://route.monis.dpdns.org'), 'Missing AgentRoute link');
    assert.ok(surface.includes('npx @moni73/swap-widget'), 'Missing swap-widget CLI');
    assert.ok(surface.includes('https://sharp.monis.dpdns.org'), 'Missing Sharp link');
    assert.ok(surface.includes('npx @moni73/sharp-poly-cli'), 'Missing sharp-poly-cli CLI');
  }
});

test('IndexNow verification key and favicon routes respond 200 for GET and HEAD', async () => {
  const fetchImpl = makeMockFetch();
  const getKey = await handleRequest(request('/a94e7c3f8b214d609e5f1a3c7d82b4e6.txt'), {}, { fetchImpl });
  assert.equal(getKey.status, 200);
  assert.match(getKey.headers.get('content-type') || '', /^text\/plain; charset=utf-8/i);
  assert.equal(await getKey.text(), 'a94e7c3f8b214d609e5f1a3c7d82b4e6');

  const headKey = await handleRequest(request('/a94e7c3f8b214d609e5f1a3c7d82b4e6.txt', {}, 'HEAD'), {}, { fetchImpl });
  assert.equal(headKey.status, 200);
  assert.match(headKey.headers.get('content-type') || '', /^text\/plain; charset=utf-8/i);
  assert.equal(await headKey.text(), '');

  const getFav = await handleRequest(request('/favicon.ico'), {}, { fetchImpl });
  assert.equal(getFav.status, 200);
  assert.match(getFav.headers.get('content-type') || '', /^image\/svg\+xml/i);
  const headFav = await handleRequest(request('/favicon.ico', {}, 'HEAD'), {}, { fetchImpl });
  assert.equal(headFav.status, 200);
  assert.match(headFav.headers.get('content-type') || '', /^image\/svg\+xml/i);
  assert.equal(await headFav.text(), '');
});

test('OG default SVG card, landing OG/Twitter meta tags, and Cloudflare Web Analytics CSP work cleanly', async () => {
  const fetchImpl = makeMockFetch();
  const getOg = await handleRequest(request('/og/default.svg'), {}, { fetchImpl });
  assert.equal(getOg.status, 200);
  assert.equal(getOg.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(getOg.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(getOg.headers.get('content-security-policy'), "default-src 'none'");
  const svg = await getOg.text();
  assert.ok(svg.includes('width="1200" height="630"'), 'SVG missing 1200x630 dimensions');
  assert.ok(svg.includes('SOLQUANT-402'), 'SVG missing SOLQUANT-402 title');
  assert.ok(svg.includes('x402.monis.dpdns.org'), 'SVG missing canonical domain');

  const headOg = await handleRequest(request('/og/default.svg', {}, 'HEAD'), {}, { fetchImpl });
  assert.equal(headOg.status, 200);
  assert.equal(headOg.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.equal(headOg.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(await headOg.text(), '');

  const postOg = await handleRequest(request('/og/default.svg', {}, 'POST'), {}, { fetchImpl });
  assert.equal(postOg.status, 405);

  const home = await handleRequest(request('/'), {}, { fetchImpl });
  assert.equal(home.status, 200);
  const csp = home.headers.get('content-security-policy') || '';
  assert.ok(csp.includes('https://static.cloudflareinsights.com'), 'CSP missing CF analytics script-src');
  assert.ok(csp.includes('https://cloudflareinsights.com'), 'CSP missing CF analytics connect-src');
  const html = await home.text();
  assert.ok(html.includes('<meta property="og:image" content="https://x402.monis.dpdns.org/og/default.svg">'), 'Missing og:image');
  assert.ok(html.includes('<meta property="og:image:width" content="1200">'), 'Missing og:image:width');
  assert.ok(html.includes('<meta property="og:image:height" content="630">'), 'Missing og:image:height');
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'), 'Missing twitter:card');
  assert.ok(html.includes('<meta name="twitter:image" content="https://x402.monis.dpdns.org/og/default.svg">'), 'Missing twitter:image');
});

test('Root POST / JSON-RPC capture, HEAD /mcp, and OPTIONS / + /mcp CORS headers work cleanly', async () => {
  const fetchImpl = makeMockFetch();

  const initRes = await handleRequest(
    postRequest('/', {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'verify', version: '1.0' } }
    }),
    {},
    { fetchImpl }
  );
  assert.equal(initRes.status, 200);
  assert.equal(initRes.headers.get('Access-Control-Allow-Origin'), '*');
  const initBody = await json(initRes);
  assert.equal(initBody.jsonrpc, '2.0');
  assert.equal(initBody.id, 1);
  assert.equal(initBody.result.serverInfo.name, 'solquant-402');

  const listRes = await handleRequest(
    postRequest('/', { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    {},
    { fetchImpl }
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.headers.get('Access-Control-Allow-Origin'), '*');
  const listBody = await json(listRes);
  assert.equal(listBody.jsonrpc, '2.0');
  assert.equal(listBody.id, 2);
  assert.equal(listBody.result.tools.length, 12);

  const badJsonRes = await handleRequest(postRequest('/', '{not-valid-json'), {}, { fetchImpl });
  assert.equal(badJsonRes.status, 400);
  assert.equal((await json(badJsonRes)).error.code, -32700);

  const nonRpcRes = await handleRequest(postRequest('/', { hello: 'world' }), {}, { fetchImpl });
  assert.equal(nonRpcRes.status, 200);
  assert.equal((await json(nonRpcRes)).error.code, -32600);

  const headMcp = await handleRequest(request('/mcp', {}, 'HEAD'), {}, { fetchImpl });
  assert.equal(headMcp.status, 200);
  assert.equal(headMcp.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(headMcp.headers.get('Content-Type'), 'application/json');
  assert.equal(headMcp.headers.get('Allow'), 'GET, POST, HEAD, OPTIONS');
  assert.equal(await headMcp.text(), '');

  for (const path of ['/', '/mcp']) {
    const opt = await handleRequest(request(path, {}, 'OPTIONS'), {}, { fetchImpl });
    assert.equal(opt.status, 204);
    assert.equal(opt.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(opt.headers.get('Access-Control-Allow-Methods'), 'GET, POST, HEAD, OPTIONS');
    assert.equal(
      opt.headers.get('Access-Control-Allow-Headers'),
      'Content-Type, Accept, Mcp-Session-Id, Authorization, X-Payment, Payment-Signature'
    );
  }
});

test('GET/HEAD /health alias, GET /mcp discovery parity, GET/HEAD /.well-known/glama.json, and /x402/sol-price 402 gate', async () => {
  const fetchImpl = makeMockFetch();

  const getHealth = await handleRequest(request('/health'), {}, { fetchImpl });
  assert.equal(getHealth.status, 200);
  assert.equal(getHealth.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(getHealth.headers.get('X-Content-Type-Options'), 'nosniff');
  const healthBody = await json(getHealth);
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.service, 'solquant-402');
  assert.equal(healthBody.endpoints, 12);

  const headHealth = await handleRequest(request('/health', {}, 'HEAD'), {}, { fetchImpl });
  assert.equal(headHealth.status, 200);
  assert.equal(headHealth.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(await headHealth.text(), '');

  const getMcp = await handleRequest(request('/mcp'), {}, { fetchImpl });
  assert.equal(getMcp.status, 200);
  assert.equal(getMcp.headers.get('Access-Control-Allow-Origin'), '*');
  const mcpMeta = await json(getMcp);
  assert.equal(mcpMeta.ok, true);
  assert.equal(mcpMeta.protocol, 'mcp-jsonrpc-2.0');
  assert.equal(mcpMeta.transport, 'streamable-http');
  assert.equal(mcpMeta.endpoint, `${BASE}/mcp`);
  assert.equal(mcpMeta.method, 'POST');
  assert.equal(mcpMeta.serverInfo?.name, 'solquant-402');
  assert.equal(mcpMeta.toolsCount, 12);
  assert.equal(mcpMeta.tools?.length, 12);

  const getGlama = await handleRequest(request('/.well-known/glama.json'), {}, { fetchImpl });
  assert.equal(getGlama.status, 200);
  assert.equal(getGlama.headers.get('Access-Control-Allow-Origin'), '*');
  const glamaBody = await json(getGlama);
  assert.deepEqual(glamaBody.maintainers, ['adityawirawan002']);

  const headGlama = await handleRequest(request('/.well-known/glama.json', {}, 'HEAD'), {}, { fetchImpl });
  assert.equal(headGlama.status, 200);
  assert.equal(headGlama.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(await headGlama.text(), '');

  const payGate = await handleRequest(request('/x402/sol-price'), {}, { fetchImpl });
  assert.equal(payGate.status, 402);
  assert.ok(payGate.headers.get('PAYMENT-REQUIRED'));
  assert.equal(payGate.headers.get('X-Content-Type-Options'), 'nosniff');
});
