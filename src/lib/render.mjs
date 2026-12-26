/**
 * Dark-terminal landing page. Inline CSS, no external assets, no client JS
 * required for the core content.
 */

import { CONFIG } from './x402.mjs';
import { ROUTE_LIST } from './routes.mjs';

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escHtml(value) {
  return esc(value ?? '');
}

const PREVIEW_BY_ROUTE = Object.freeze({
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

export function renderLanding({ feePayer, feePayerSource, baseUrl = CONFIG.publicBaseUrl }) {
  const minPrice = ROUTE_LIST.reduce(
    (min, route) => (route.priceAtomic < min.priceAtomic ? route : min),
    ROUTE_LIST[0]
  );
  const cards = ROUTE_LIST.map((route, index) => `
      <article class="card" id="${esc(route.id)}">
        <div class="card-head">
          <span class="idx">${String(index + 1).padStart(2, '0')}</span>
          <h3>${esc(route.title)}</h3>
          <span class="price">${esc(route.priceUsd)}</span>
        </div>
        <code class="path">GET ${esc(route.path)}</code>
        <p>${esc(route.description)}</p>
        <dl class="params">
          ${Object.entries(route.query).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('\n          ')}
        </dl>
        <div class="actions">
          <a class="try" href="${esc(PREVIEW_BY_ROUTE[route.id])}">Try Free Preview →</a>
          <a class="try ghost" href="${esc(route.path)}?${new URLSearchParams(route.bazaar.queryParams).toString()}">Live 402 challenge</a>
        </div>
      </article>`).join('');

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebAPI',
    name: 'SOLQUANT-402',
    description: 'Dual-chain x402 USDC (Base + Solana) pay-per-call quantitative intelligence API: token verdicts, wallet risk, smart-money orderflow, web extraction, Polymarket signals, GitHub due diligence and live Kraken Spot/Hyperliquid/CoinGecko/Pyth crypto spot prices',
    provider: { '@type': 'Organization', name: 'SOLQUANT-402' },
    documentation: `${baseUrl}/llms.txt`
  });
  const cleanBase = String(baseUrl || CONFIG.publicBaseUrl).replace(/\/+$/, '');
  const ogTitle = 'SOLQUANT-402 — Dual-Chain x402 Quant Intelligence';
  const ogDesc = `Pay-per-call quantitative intelligence for Solana and Base. ${ROUTE_LIST.length} x402 v2 + v1 USDC endpoints from ${minPrice.priceUsd} USDC plus Official Streamable HTTP MCP.`;
  const ogImage = `${cleanBase}/og/default.svg`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SOLQUANT-402 — Dual-Chain x402 Quant Intelligence</title>
<meta name="description" content="Pay-per-call quantitative intelligence for Solana and Base. Jupiter Perps hedge sizing, exact Paradigm pm-AMM quotes, PQ account audits, live swap routing, SPL token safety, token verdicts, wallet risk, smart-money orderflow, SSRF-guarded web extraction, Polymarket signals, GitHub due diligence and a live Kraken Spot/Hyperliquid/CoinGecko/Pyth crypto price oracle with x402 payment-flow health. ${ROUTE_LIST.length} endpoints from ${esc(minPrice.priceUsd)} USDC. USDC on Base Mainnet + Solana Mainnet via x402 v2 + v1, plus an MCP JSON-RPC endpoint.">
<link rel="canonical" href="${esc(cleanBase)}/">
<meta property="og:title" content="${esc(ogTitle)}">
<meta property="og:description" content="${esc(ogDesc)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${esc(cleanBase)}/">
<meta property="og:site_name" content="SOLQUANT-402">
<meta property="og:image" content="${esc(ogImage)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(ogTitle)}">
<meta name="twitter:description" content="${esc(ogDesc)}">
<meta name="twitter:image" content="${esc(ogImage)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link rel="apple-touch-icon" href="/favicon.svg">
<style>
:root{--bg:#070b0a;--panel:#0c1210;--line:#1b2a24;--ink:#d7e4de;--dim:#7c958a;--acc:#34e6a0;--amber:#f5c56b;--mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:radial-gradient(1200px 600px at 70% -10%,#0f2b22 0%,transparent 60%),var(--bg);color:var(--ink);font-family:var(--mono);font-size:14px;line-height:1.65;-webkit-font-smoothing:antialiased}
body::before{content:"";position:fixed;inset:0;pointer-events:none;background-image:linear-gradient(rgba(52,230,160,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(52,230,160,.035) 1px,transparent 1px);background-size:44px 44px;mask-image:linear-gradient(to bottom,#000,transparent 75%)}
.wrap{max-width:1120px;margin:0 auto;padding:28px 22px 72px;position:relative}
header.top{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:16px}
.brand{display:flex;align-items:center;gap:12px}
.glyph{width:38px;height:38px;border:1px solid var(--acc);border-radius:9px;display:grid;place-items:center;color:var(--acc);font-size:19px;box-shadow:0 0 24px rgba(52,230,160,.22) inset}
.brand b{letter-spacing:.14em;font-size:16px}
.brand small{display:block;color:var(--dim);letter-spacing:.06em;font-size:10.5px;text-transform:uppercase}
nav a{color:var(--dim);text-decoration:none;margin-left:18px;font-size:12px}
nav a:hover{color:var(--acc)}
.hero{padding:54px 0 26px}
.tag{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--line);background:rgba(52,230,160,.06);color:var(--acc);padding:5px 11px;border-radius:999px;font-size:11px;letter-spacing:.08em}
.dot{width:6px;height:6px;border-radius:50%;background:var(--acc);box-shadow:0 0 8px var(--acc)}
h1{font-size:clamp(30px,5.4vw,54px);line-height:1.08;margin:20px 0 14px;letter-spacing:-.03em;font-weight:650}
h1 em{font-style:normal;color:var(--acc)}
.lede{max-width:760px;color:var(--dim);font-size:15px}
.meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;margin:26px 0 0}
.meta div{border:1px solid var(--line);background:var(--panel);padding:12px 14px;border-radius:8px;overflow:hidden}
.meta span{display:block;color:var(--dim);font-size:10px;letter-spacing:.12em;text-transform:uppercase;margin-bottom:5px}
.meta code{color:var(--ink);font-size:11.5px;word-break:break-all}
h2{font-size:13px;letter-spacing:.18em;text-transform:uppercase;color:var(--dim);margin:48px 0 16px;display:flex;align-items:center;gap:12px}
h2::after{content:"";flex:1;height:1px;background:var(--line)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:14px}
.card{background:linear-gradient(180deg,rgba(18,28,24,.9),rgba(10,16,14,.9));border:1px solid var(--line);border-radius:10px;padding:18px;display:flex;flex-direction:column}
.card:hover{border-color:#2a4a3d}
.card-head{display:flex;align-items:baseline;gap:10px}
.idx{color:var(--dim);font-size:11px}
.card h3{margin:0;font-size:15px;letter-spacing:.02em;flex:1}
.price{color:var(--amber);font-size:12px;border:1px solid rgba(245,197,107,.28);padding:2px 7px;border-radius:5px}
.path{display:block;color:var(--acc);font-size:11.5px;margin:10px 0 8px;word-break:break-all}
.card p{color:var(--dim);font-size:12px;margin:0 0 10px}
.params{margin:0 0 12px;font-size:11px;border-top:1px dashed var(--line);padding-top:9px}
.params div{display:flex;gap:8px;margin:3px 0;min-width:0}
.params dt{color:var(--ink);min-width:84px;flex-shrink:0}
.params dd{margin:0;color:var(--dim);min-width:0;overflow-wrap:anywhere}
.actions{margin-top:auto;display:flex;justify-content:space-between;gap:10px;border-top:1px solid var(--line);padding-top:10px;flex-wrap:wrap}
.try{color:var(--acc);text-decoration:none;font-size:11.5px}
.try.ghost{color:var(--dim)}
.try:hover{text-decoration:underline}
pre{background:#050807;border:1px solid var(--line);border-radius:8px;padding:15px;overflow-x:auto;font-size:12px;color:#bfe9d8;margin:0}
pre .c{color:#54705f}
.panes{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:14px}
footer{margin-top:52px;border-top:1px solid var(--line);padding-top:18px;color:var(--dim);font-size:11px;display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap}
footer a{color:var(--dim)}
@media(max-width:560px){nav a{margin:0 14px 0 0}.hero{padding-top:36px}pre{font-size:10.5px}}
</style>
<script type="application/ld+json">${jsonLd}</script>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div class="brand">
      <div class="glyph">⏩</div>
      <div><b>SOLQUANT-402</b><small>quant intelligence · solana + base</small></div>
    </div>
    <nav>
      <a href="#endpoints">endpoints</a>
      <a href="/mcp">mcp</a>
      <a href="/.well-known/x402">manifest</a>
      <a href="/openapi.json">openapi</a>
      <a href="/llms.txt">llms.txt</a>
      <a href="/api/health">health</a>
    </nav>
  </header>

  <section class="hero">
    <span class="tag"><span class="dot"></span>x402 v2 + v1 · USDC on Base + Solana</span>
    <h1>Quant intelligence,<br><em>metered per call.</em></h1>
    <p class="lede">${ROUTE_LIST.length} production endpoints from ${esc(minPrice.priceUsd)} USDC for perps hedging, pm-AMM microstructure, post-quantum account exposure, swap routing, SPL token safety, dual-chain token verdicts, wallet risk, smart-money orderflow, web extraction, Polymarket signals, GitHub due diligence, and live Kraken Spot/Hyperliquid/CoinGecko/Pyth crypto prices with x402 payment-flow health. Pay in USDC on Base Mainnet or Solana Mainnet. No API keys, no accounts, no subscriptions — a signed payment header and a 200 response. Agents can discover all ${ROUTE_LIST.length} MCP tools at <code>POST /mcp</code>.</p>
    <div class="meta">
      <div><span>min price</span><code>${esc(minPrice.priceUsd)} USDC (${esc(minPrice.priceAtomic)} atomic)</code></div>
      <div><span>MCP tools</span><code>${ROUTE_LIST.length} tools · POST /mcp</code></div>
      <div><span>Base · payTo</span><code>${esc(CONFIG.basePayTo)}</code></div>
      <div><span>Solana · payTo</span><code>${esc(CONFIG.payTo)}</code></div>
      <div><span>Base · network</span><code>${esc(CONFIG.baseNetworkV2)} · ${esc(CONFIG.baseNetworkV1)}</code></div>
      <div><span>Solana · network</span><code>${esc(CONFIG.networkV2)} · ${esc(CONFIG.networkV1)}</code></div>
      <div><span>Base USDC</span><code>${esc(CONFIG.baseAsset)}</code></div>
      <div><span>Solana USDC</span><code>${esc(CONFIG.asset)}</code></div>
      <div><span>feePayer (live)</span><code>${esc(feePayer)}</code> <small style="color:var(--dim)">${esc(feePayerSource)}</small></div>
      <div><span>facilitator</span><code>${esc(CONFIG.facilitator)}</code></div>
      <div><span>base url</span><code>${esc(baseUrl)}</code></div>
    </div>
  </section>

  <h2 id="endpoints">Paid endpoints</h2>
  <div class="grid">${cards}
  </div>

  <h2>Free previews</h2>
  <div class="panes">
    <pre><span class="c"># inspect exact schemas before paying</span>
curl -s ${esc(baseUrl)}/preview/pmamm | jq .targetTrade
curl -s ${esc(baseUrl)}/preview/pq-audit | jq .quantumRiskTier
curl -s ${esc(baseUrl)}/preview/perps-hedge | jq .hedge
curl -s ${esc(baseUrl)}/preview/swap-route | jq .routeHops
curl -s ${esc(baseUrl)}/preview/token-safety | jq '{riskScore,verdict,flags}'
curl -s '${esc(baseUrl)}/preview/token-verdict?symbol=JUP' | jq '{verdict,verdict_score,warnings}'
curl -s '${esc(baseUrl)}/preview/wallet-risk?address=${esc(CONFIG.payTo)}' | jq '{risk_score,risk_tier}'
curl -s '${esc(baseUrl)}/preview/smart-money?symbol=JUP' | jq '{momentum_score,whale_pressure}'
curl -s '${esc(baseUrl)}/preview/web-extract' | jq '{title,wordCount,warnings}'
curl -s '${esc(baseUrl)}/preview/polymarket-intel' | jq '.markets[0] | {impliedYes,overroundBps,opportunityFlags}'
curl -s '${esc(baseUrl)}/preview/github-intel' | jq '{repo,maintenanceScore,signals}'
curl -s '${esc(baseUrl)}/preview/sol-price' | jq '{source,x402Ping,prices}'</pre>
    <pre><span class="c"># unpaid request returns the dual-chain challenge</span>
curl -si ${esc(baseUrl)}/x402/token-safety \\
  | grep -i '^payment-required'

<span class="c"># decode both v2 networks</span>
curl -s ${esc(baseUrl)}/x402/token-safety \\
  | jq -r '.accepts[] | {network, amount, payTo}'

<span class="c"># MCP discovery</span>
curl -s -X POST ${esc(baseUrl)}/mcp \\
  -H 'content-type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools[].name'</pre>
  </div>

  <h2>Pay with @x402/fetch</h2>
  <div class="panes">
    <pre>import { wrapFetchWithPayment } from '@x402/fetch';
import { createSigner } from '@x402/svm';

const signer = await createSigner('solana', process.env.SVM_PRIVATE_KEY);
const paidFetch = wrapFetchWithPayment(fetch, signer);

const res = await paidFetch(
  '${esc(baseUrl)}/x402/token-safety?mint=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
);
console.log(await res.json());</pre>
    <pre><span class="c"># raw protocol, any HTTP client</span>
GET /x402/pq-audit?address=${esc(CONFIG.payTo)}
PAYMENT-SIGNATURE: &lt;base64 x402 payload&gt;

<span class="c"># payload network selects the chain</span>
network: "eip155:8453"   <span class="c"># Base USDC</span>
network: "${esc(CONFIG.networkV2)}"  <span class="c"># Solana USDC</span>

<span class="c"># 200 response headers</span>
PAYMENT-RESPONSE: &lt;base64 settlement receipt&gt;
X-PAYMENT-RESPONSE: &lt;same receipt, v1 clients&gt;</pre>
  </div>

  <footer>
    <span>SOLQUANT-402 v${esc(CONFIG.version)} · MIT · zero npm runtime dependencies</span>
    <span><a href="/.well-known/x402">/.well-known/x402</a> · <a href="/.well-known/mcp.json">MCP</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/llms.txt">/llms.txt</a> · <a href="https://glama.ai/mcp/connectors/org.dpdns.monis/solquant-402" rel="noopener">Glama MCP</a> · <a href="https://swap.monis.dpdns.org" rel="noopener">Moni-Swap</a> · <a href="https://route.monis.dpdns.org" rel="noopener">AgentRoute</a> · <a href="https://sharp.monis.dpdns.org" rel="noopener">Sharp</a></span>
  </footer>
  <section style="margin-top:18px;padding:14px 16px;border:1px solid var(--line);border-radius:10px;background:var(--panel);font-size:12.5px">
    <div style="color:var(--acc);text-transform:uppercase;letter-spacing:.06em;margin-bottom:8px">Non-Custodial Execution Rails &amp; Official MCPs (Zero KYC)</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px">
      <div><a href="https://swap.monis.dpdns.org" rel="noopener"><b>Moni-Swap (Solana Rug-Shield + Jupiter Ultra V2)</b></a> — 40 bps net non-custodial swap &amp; SPL safety · <code>npx @moni73/solana-rug-swap-mcp</code></div>
      <div><a href="https://route.monis.dpdns.org" rel="noopener"><b>AgentRoute (59-Chain Swap &amp; Bridge)</b></a> — 10 live DEX/bridge rails (20–40 bps) · <code>npx @moni73/swap-widget</code></div>
      <div><a href="https://sharp.monis.dpdns.org" rel="noopener"><b>Sharp (Polymarket CLOB V2 &amp; UMA Radar)</b></a> — 15/5 bps non-custodial quick-trade &amp; whales · <code>npx @moni73/sharp-poly-cli</code></div>
    </div>
  </section>
</div>
</body>
</html>`;
}

export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="18" fill="#070b0a"/><text x="50" y="68" font-size="54" font-family="monospace" fill="#34e6a0" text-anchor="middle">\u29f9</text></svg>`;

export function renderOgDefaultSvg() {
  const minPrice = ROUTE_LIST.reduce((best, r) => (BigInt(r.priceAtomic) < BigInt(best.priceAtomic) ? r : best), ROUTE_LIST[0]);
  const brand = escHtml('SOLQUANT-402');
  const brandSub = escHtml('DUAL-CHAIN X402 QUANT INTELLIGENCE');
  const badge = escHtml('BASE + SOLANA USDC · X402');
  const title1 = escHtml('Dual-Chain x402 Quant');
  const title2Prefix = escHtml('Intelligence & ');
  const title2Accent = escHtml('Official MCPs');
  const subhead = escHtml('Pay-Per-Call Token Verdicts · Wallet Risk · Smart-Money Flow · pm-AMM · Live Oracles');
  const m1Title = escHtml('X402 V2 + V1 API');
  const m1Val = escHtml(`${ROUTE_LIST.length} Endpoints`);
  const m1Sub = escHtml(`From $${minPrice.priceUsd} USDC · Zero API keys`);
  const m2Title = escHtml('SETTLEMENT RAILS');
  const m2Val = escHtml('Base + Solana');
  const m2Sub = escHtml('Native USDC · In-band MCP payments');
  const m3Title = escHtml('AGENT DISCOVERY');
  const m3Val = escHtml('Streamable MCP');
  const m3Sub = escHtml('npx solquant-402-mcp · OpenAPI + llms.txt');
  const domain = escHtml('x402.monis.dpdns.org');
  const footRight = escHtml('SOLANA · BASE · OFFICIAL MCP REGISTRY');
  const ariaLabel = escHtml('SOLQUANT-402 Dual-Chain x402 Quant Intelligence and Official MCPs');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${ariaLabel}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#070b0a"/>
      <stop offset="58%" stop-color="#0b1512"/>
      <stop offset="100%" stop-color="#0c1d18"/>
    </linearGradient>
    <radialGradient id="glow" cx="85%" cy="16%" r="54%">
      <stop offset="0%" stop-color="#34e6a0" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#34e6a0" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glow2" cx="12%" cy="88%" r="44%">
      <stop offset="0%" stop-color="#f5c56b" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#f5c56b" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse">
      <path d="M 48 0 L 0 0 0 48" fill="none" stroke="#1b2a24" stroke-width="1" opacity="0.65"/>
    </pattern>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#grid)"/>
  <rect width="1200" height="630" fill="url(#glow)"/>
  <rect width="1200" height="630" fill="url(#glow2)"/>
  <rect x="36" y="36" width="1128" height="558" rx="22" fill="#0c1210" fill-opacity="0.93" stroke="#1b2a24" stroke-width="1.5"/>

  <!-- Header -->
  <g transform="translate(76, 72)">
    <rect width="54" height="54" rx="14" fill="#070b0a" stroke="#34e6a0" stroke-width="2.2"/>
    <path d="M16 16l22 22M16 38l9-9M29 25l9-9" stroke="#34e6a0" stroke-width="4" stroke-linecap="round"/>
    <circle cx="38" cy="38" r="4" fill="#f5c56b"/>
    <text x="72" y="25" fill="#d7e4de" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="26" font-weight="800" letter-spacing="0.02em">${brand}</text>
    <text x="72" y="47" fill="#7c958a" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="13" letter-spacing="0.12em">${brandSub}</text>
  </g>
  <g transform="translate(806, 80)">
    <rect width="318" height="38" rx="19" fill="#0d1f19" stroke="#34e6a0" stroke-opacity="0.55" stroke-width="1.5"/>
    <circle cx="22" cy="19" r="5" fill="#34e6a0"/>
    <text x="38" y="24" fill="#34e6a0" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="13" font-weight="700" letter-spacing="0.08em">${badge}</text>
  </g>

  <!-- Hero -->
  <text x="76" y="226" fill="#d7e4de" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="58" font-weight="800" letter-spacing="-0.03em">${title1}</text>
  <text x="76" y="296" fill="#d7e4de" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="58" font-weight="800" letter-spacing="-0.03em">${title2Prefix}<tspan fill="#34e6a0">${title2Accent}</tspan></text>
  <text x="76" y="348" fill="#7c958a" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="21" font-weight="500">${subhead}</text>

  <!-- Metric Cards -->
  <g transform="translate(76, 390)">
    <rect width="336" height="118" rx="14" fill="#101916" stroke="#1b2a24" stroke-width="1.5"/>
    <text x="22" y="32" fill="#7c958a" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="12" letter-spacing="0.1em">${m1Title}</text>
    <text x="22" y="70" fill="#34e6a0" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="28" font-weight="800">${m1Val}</text>
    <text x="22" y="98" fill="#7c958a" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="14">${m1Sub}</text>
  </g>
  <g transform="translate(432, 390)">
    <rect width="336" height="118" rx="14" fill="#101916" stroke="#1b2a24" stroke-width="1.5"/>
    <text x="22" y="32" fill="#7c958a" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="12" letter-spacing="0.1em">${m2Title}</text>
    <text x="22" y="70" fill="#38bdf8" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="28" font-weight="800">${m2Val}</text>
    <text x="22" y="98" fill="#7c958a" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="14">${m2Sub}</text>
  </g>
  <g transform="translate(788, 390)">
    <rect width="336" height="118" rx="14" fill="#101916" stroke="#1b2a24" stroke-width="1.5"/>
    <text x="22" y="32" fill="#7c958a" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="12" letter-spacing="0.1em">${m3Title}</text>
    <text x="22" y="70" fill="#f5c56b" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="28" font-weight="800">${m3Val}</text>
    <text x="22" y="98" fill="#7c958a" font-family="ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif" font-size="14">${m3Sub}</text>
  </g>

  <!-- Footer -->
  <line x1="76" y1="538" x2="1124" y2="538" stroke="#1b2a24" stroke-width="1"/>
  <text x="76" y="568" fill="#34e6a0" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="16" font-weight="700">${domain}</text>
  <text x="1124" y="568" text-anchor="end" fill="#7c958a" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="14" letter-spacing="0.06em">${footRight}</text>
</svg>`;
}
