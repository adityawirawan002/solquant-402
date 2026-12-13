/**
 * Public web page extraction for /x402/web-extract.
 *
 * Zero API keys, zero npm dependencies, Cloudflare Workers safe. The fetch
 * wrapper is always called as `(...args) => fetchImpl(...args)`; the global
 * fetch is never bound to an object.
 *
 * SSRF policy:
 *   - http/https only, no embedded credentials
 *   - no loopback, private, link-local, multicast or reserved IPv4
 *   - no loopback, ULA, link-local, multicast or documentation IPv6
 *   - no localhost, .local, .internal, .home.arpa, .lan, .intranet
 *   - no single-label hosts or numeric/hex/octal host encodings
 *   - redirects are followed manually (max 3) and every hop is revalidated
 *
 * Extraction is intentionally dependency-free: a small HTML tokenizer turns
 * the readable document into Markdown, and structured <table> / JSON-LD /
 * anchor data is captured separately.
 */

import { CONFIG, makeFetch } from './x402.mjs';

export const WE_MAX_CHARS_DEFAULT = 12000;
export const WE_MAX_CHARS_CAP = 30000;
export const WE_MAX_HTML_BYTES = 1_500_000;
export const WE_TIMEOUT_MS = 8000;
export const WE_MAX_REDIRECTS = 3;
export const WE_MAX_LINKS = 30;
export const WE_MAX_TABLES = 5;
export const WE_USER_AGENT =
  `Mozilla/5.0 (compatible; SOLQUANT-402/${CONFIG.version}; +${CONFIG.publicBaseUrl}) ` +
  'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export class WebExtractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WebExtractError';
    this.code = code;
  }
}

const WE_NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  middot: '·',
  bull: '•',
  euro: '€',
  pound: '£',
  yen: '¥'
});

export function weDecodeEntities(value) {
  return String(value).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return WE_NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function weStripTags(value) {
  return String(value).replace(/<[^>]*>/g, ' ');
}

function weInline(value) {
  return weDecodeEntities(weStripTags(value)).replace(/\s+/g, ' ').trim();
}

/** Read an HTML attribute without a DOM. Attribute names are internal constants. */
function weAttr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = re.exec(String(tag));
  if (!match) return null;
  return match[2] ?? match[3] ?? match[4] ?? '';
}

function weResolveUrl(value, baseUrl) {
  const raw = String(value || '').trim();
  if (!raw || raw.startsWith('#')) return null;
  let parsed;
  try {
    parsed = new URL(raw, baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed.toString();
}

function weParseIpv4(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const parts = match.slice(1).map((part) => Number(part));
  if (parts.some((part) => part > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function weIpv4Blocked(ip) {
  const ranges = [
    [0x00000000, 8],
    [0x0a000000, 8],
    [0x64400000, 10],
    [0x7f000000, 8],
    [0xa9fe0000, 16],
    [0xac100000, 12],
    [0xc0000000, 24],
    [0xc0000200, 24],
    [0xc0a80000, 16],
    [0xc6120000, 15],
    [0xc6336400, 24],
    [0xcb007100, 24],
    [0xe0000000, 4],
    [0xf0000000, 4]
  ];
  for (const [base, bits] of ranges) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((ip & mask) === (base & mask)) return true;
  }
  return false;
}

/** Return a human-readable reason when a host must never be fetched. */
export function weHostBlocked(hostname) {
  let host = String(hostname || '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host) return 'empty hostname';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'localhost is not public';
  if (
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host.endsWith('.lan') ||
    host.endsWith('.intranet')
  ) {
    return 'internal hostname suffix';
  }
  if (host.includes(':')) {
    if (host === '::1' || host === '::') return 'loopback IPv6';
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return 'unique-local IPv6';
    if (/^fe[89ab][0-9a-f]:/.test(host)) return 'link-local IPv6';
    if (/^ff[0-9a-f]{2}:/.test(host)) return 'multicast IPv6';
    if (/^::ffff:/.test(host)) return 'IPv4-mapped IPv6';
    if (/^(?:64:ff9b|2002|2001:0):/.test(host)) return 'IPv4-embedding IPv6';
    if (/^2001:db8:/.test(host)) return 'documentation IPv6';
    return null;
  }
  const ipv4 = weParseIpv4(host);
  if (ipv4 !== null) return weIpv4Blocked(ipv4) ? 'private or reserved IPv4' : null;
  if (/^\d+$/.test(host)) return 'numeric host encoding';
  if (/^0x[0-9a-f]+$/i.test(host)) return 'hex host encoding';
  if (/^(?:0[0-7]+)(?:\.|$)/.test(host)) return 'octal host encoding';
  if (/(?:^|\.)(?:\d{1,3}\.){3}\d{1,3}\.(?:nip|sslip|xip)\.io$/.test(host)) return 'IP-encoding DNS service';
  if (!host.includes('.')) return 'single-label hostname';
  return null;
}

/**
 * Strict public-URL validator. Returns `{ ok: true, url }` with a normalized
 * URL, or `{ ok: false, reason }`.
 */
export function validatePublicHttpUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || '').trim());
  } catch {
    return { ok: false, reason: 'is not a valid absolute URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'must use http:// or https://' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'must not contain credentials' };
  }
  const blocked = weHostBlocked(parsed.hostname);
  if (blocked) return { ok: false, reason: `targets a blocked host (${blocked})` };
  if (!parsed.hostname) return { ok: false, reason: 'has no hostname' };
  return { ok: true, url: parsed.toString() };
}

function weMeta(html, names) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const key = (weAttr(tag, 'name') || weAttr(tag, 'property') || '').toLowerCase();
    if (!names.includes(key)) continue;
    const content = weAttr(tag, 'content');
    if (content !== null && content.trim()) return weDecodeEntities(content).trim();
  }
  return null;
}

function weCanonical(html, baseUrl) {
  const tags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const rel = (weAttr(tag, 'rel') || '').toLowerCase().split(/\s+/);
    if (!rel.includes('canonical')) continue;
    const href = weAttr(tag, 'href');
    const resolved = href ? weResolveUrl(href, baseUrl) : null;
    if (resolved) return resolved;
  }
  return null;
}

function weTitle(html) {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = match ? weInline(match[1]) : '';
  if (title) return title;
  return weMeta(html, ['og:title', 'twitter:title']);
}

function weJsonLd(html, warnings) {
  const blocks = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(scriptRe)) {
    const type = (weAttr(`<script ${match[1]}>`, 'type') || '').toLowerCase().trim();
    if (type !== 'application/ld+json') continue;
    const raw = weDecodeEntities(match[2].trim());
    if (!raw) continue;
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      warnings.push('JSON_LD_PARSE_FAILED');
    }
  }
  return blocks;
}

function weTables(html) {
  const tables = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  for (const tableMatch of html.matchAll(tableRe)) {
    if (tables.length >= WE_MAX_TABLES) break;
    const rows = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    for (const rowMatch of tableMatch[1].matchAll(rowRe)) {
      const cells = [];
      const cellRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
      for (const cellMatch of rowMatch[1].matchAll(cellRe)) cells.push(weInline(cellMatch[1]));
      if (cells.length) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

function weLinks(html, baseUrl) {
  const links = [];
  const seen = new Set();
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(anchorRe)) {
    const href = weAttr(`<a ${match[1]}>`, 'href');
    const resolved = href ? weResolveUrl(href, baseUrl) : null;
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    links.push(resolved);
    if (links.length >= WE_MAX_LINKS) break;
  }
  return links;
}

/**
 * Convert readable HTML to Markdown without external dependencies.
 * Script/style/nav/footer/noscript/svg/iframe/form are removed.
 */
export function htmlToMarkdown(html, baseUrl = CONFIG.publicBaseUrl) {
  let source = String(html || '');
  source = source.replace(/<!--[\s\S]*?-->/g, '');

  const preBlocks = [];
  source = source.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (match, inner) => {
    const code = weDecodeEntities(String(inner).replace(/<[^>]*>/g, '')).replace(/^\n+|\n+$/g, '');
    preBlocks.push(`\`\`\`\n${code}\n\`\`\``);
    return `\n\n@@WE_PRE_${preBlocks.length - 1}@@\n\n`;
  });

  source = source.replace(/<(script|style|noscript|svg|iframe|form|nav|footer|head)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  source = source.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (match, level, inner) => {
    return `\n\n${'#'.repeat(Number(level))} ${weInline(inner)}\n\n`;
  });

  source = source.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (match, attrs, inner) => {
    const text = weInline(inner);
    const href = weAttr(`<a ${attrs}>`, 'href');
    const resolved = href ? weResolveUrl(href, baseUrl) : null;
    if (!resolved) return text;
    return `[${text || resolved}](${resolved})`;
  });

  source = source.replace(/<img\b([^>]*)>/gi, (match, attrs) => {
    const alt = weAttr(`<img ${attrs}>`, 'alt');
    return alt ? `![${weInline(alt)}]` : '';
  });

  source = source.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (match, tag, inner) => `**${weInline(inner)}**`);
  source = source.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (match, tag, inner) => `*${weInline(inner)}*`);
  source = source.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (match, inner) => `\`${weInline(inner)}\``);

  source = source.replace(/<li\b[^>]*>/gi, '\n- ');
  source = source.replace(/<\/li>/gi, '');
  source = source.replace(/<blockquote\b[^>]*>/gi, '\n\n> ');
  source = source.replace(/<\/blockquote>/gi, '\n\n');

  source = source.replace(
    /<(?:p|div|section|article|main|header|tr|ul|ol|table|thead|tbody|tfoot|figure|figcaption|details|summary)\b[^>]*>/gi,
    '\n\n'
  );
  source = source.replace(
    /<\/(?:p|div|section|article|main|header|tr|ul|ol|table|thead|tbody|tfoot|figure|figcaption|details|summary)>/gi,
    '\n\n'
  );
  source = source.replace(/<br\s*\/?>/gi, '\n');
  source = source.replace(/<hr\b[^>]*>/gi, '\n\n---\n\n');

  source = source.replace(/<[^>]*>/g, ' ');
  source = weDecodeEntities(source);
  source = source.replace(/@@WE_PRE_(\d+)@@/g, (match, index) => preBlocks[Number(index)] || '');
  source = source
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return source;
}

function weWordCount(markdown) {
  return markdown.split(/\s+/).filter((token) => /[A-Za-z0-9]/.test(token)).length;
}

/**
 * Pure extraction over an already-fetched HTML document.
 */
export function extractWebPage(html, baseUrl, maxChars = WE_MAX_CHARS_DEFAULT) {
  const warnings = [];
  const source = String(html || '');
  const title = weTitle(source);
  const description = weMeta(source, ['description', 'og:description', 'twitter:description']);
  const canonicalUrl = weCanonical(source, baseUrl);
  const jsonLd = weJsonLd(source, warnings);
  const tables = weTables(source);
  const links = weLinks(source, baseUrl);
  const fullMarkdown = htmlToMarkdown(source, baseUrl);
  const truncated = fullMarkdown.length > maxChars;
  const markdown = truncated ? fullMarkdown.slice(0, maxChars) : fullMarkdown;
  if (!title) warnings.push('TITLE_NOT_FOUND');
  if (!description) warnings.push('DESCRIPTION_NOT_FOUND');
  return {
    title,
    description,
    canonicalUrl,
    markdown,
    links,
    tables,
    jsonLd,
    wordCount: weWordCount(fullMarkdown),
    truncated,
    warnings
  };
}

async function weReadTextCapped(response, cap) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    const bytes = weUtf8ByteLength(text);
    return { text: text.slice(0, cap), bytes: Math.min(bytes, cap), truncated: bytes > cap };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || !value.byteLength) continue;
    const remaining = cap - total;
    if (value.byteLength >= remaining) {
      chunks.push(value.subarray(0, remaining));
      total += remaining;
      truncated = true;
      try {
        await reader.cancel();
      } catch {
        // The stream is already finished or cancelled.
      }
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes), bytes: total, truncated };
}

/** UTF-8 byte length without Node Buffer (Workers-safe). */
function weUtf8ByteLength(value) {
  return new TextEncoder().encode(String(value)).byteLength;
}

async function weFetchWithRedirects(fetchImpl, startUrl) {
  let current = startUrl;
  let redirects = 0;
  for (;;) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), WE_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent': WE_USER_AGENT
        },
        signal: controller.signal
      });
    } catch (error) {
      clearTimeout(timer);
      throw new WebExtractError('FETCH_FAILED', `fetch failed: ${error?.message || String(error)}`);
    }
    const status = Number(response?.status);
    if ([301, 302, 303, 307, 308].includes(status)) {
      clearTimeout(timer);
      const location = response.headers.get('location');
      if (!location) throw new WebExtractError('BAD_REDIRECT', `upstream ${status} without Location`);
      if (redirects >= WE_MAX_REDIRECTS) throw new WebExtractError('TOO_MANY_REDIRECTS', `more than ${WE_MAX_REDIRECTS} redirects`);
      let next;
      try {
        next = new URL(location, current).toString();
      } catch {
        throw new WebExtractError('BAD_REDIRECT', 'redirect Location is not a valid URL');
      }
      const check = validatePublicHttpUrl(next);
      if (!check.ok) throw new WebExtractError('SSRF_BLOCKED_REDIRECT', `redirect ${check.reason}`);
      current = check.url;
      redirects += 1;
      continue;
    }
    return { response, finalUrl: current, redirects, cleanup: () => clearTimeout(timer) };
  }
}

const WE_PREVIEW = Object.freeze({
  ok: true,
  url: 'https://example.com/',
  requestedUrl: 'https://example.com/',
  title: 'Example Domain',
  description: 'Illustrative domain used for the deterministic SOLQUANT-402 preview.',
  canonicalUrl: 'https://example.com/',
  markdown:
    '# Example Domain\n\n' +
    'This domain is for use in illustrative examples in documents. You may use it in literature without prior coordination or asking for permission.\n\n' +
    '- Deterministic preview output\n' +
    '- No network request is made\n\n' +
    '[More information](https://www.iana.org/domains/example)',
  links: ['https://www.iana.org/domains/example'],
  tables: [[['Field', 'Value'], ['priceAtomic', '15000'], ['maxChars', '12000']]],
  jsonLd: [{ '@context': 'https://schema.org', '@type': 'WebPage', name: 'Example Domain' }],
  wordCount: 42,
  maxChars: WE_MAX_CHARS_DEFAULT,
  truncated: false,
  provenance: {
    source: 'deterministic-preview',
    fetched_at: '2026-12-13T00:00:00.000Z',
    sources: [{ source: 'preview-fixture', status: 'sample' }]
  },
  warnings: []
});

export function webExtractPreview(params = {}) {
  return {
    ...WE_PREVIEW,
    requestedUrl: params.url || WE_PREVIEW.requestedUrl,
    maxChars: params.maxChars || WE_MAX_CHARS_DEFAULT,
    preview: true
  };
}

/**
 * Paid handler for /x402/web-extract. Throws on a hard fetch/extraction
 * failure so the gateway returns 502 with `charged:false` before settlement.
 */
export async function computeWebExtract(params, ctx = {}) {
  if (ctx.preview) return webExtractPreview(params);
  const fetchImpl = makeFetch(ctx.fetchImpl);
  const maxChars = Math.min(Math.max(Number(params.maxChars) || WE_MAX_CHARS_DEFAULT, 100), WE_MAX_CHARS_CAP);
  const { response, finalUrl, redirects, cleanup } = await weFetchWithRedirects(fetchImpl, params.url);
  let contentType;
  let capped;
  try {
    if (!response.ok) {
      throw new WebExtractError('UPSTREAM_HTTP_ERROR', `upstream returned HTTP ${response.status}`);
    }
    contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (contentType && !/^(?:text\/|application\/(?:xhtml\+xml|xml))/.test(contentType)) {
      throw new WebExtractError('UNSUPPORTED_CONTENT_TYPE', `unsupported content-type: ${contentType}`);
    }
    capped = await weReadTextCapped(response, WE_MAX_HTML_BYTES);
  } finally {
    cleanup();
  }
  const extracted = extractWebPage(capped.text, finalUrl, maxChars);
  const warnings = [...extracted.warnings];
  if (capped.truncated) warnings.push(`HTML_TRUNCATED_AT_${WE_MAX_HTML_BYTES}_BYTES`);
  if (extracted.truncated) warnings.push(`MARKDOWN_TRUNCATED_AT_${maxChars}_CHARS`);
  if (redirects > 0) warnings.push(`FOLLOWED_${redirects}_REDIRECTS`);
  return {
    ok: true,
    url: finalUrl,
    requestedUrl: params.url,
    title: extracted.title,
    description: extracted.description,
    canonicalUrl: extracted.canonicalUrl,
    markdown: extracted.markdown,
    links: extracted.links,
    tables: extracted.tables,
    jsonLd: extracted.jsonLd,
    wordCount: extracted.wordCount,
    maxChars,
    truncated: extracted.truncated || capped.truncated,
    provenance: {
      fetched_at: new Date().toISOString(),
      source: 'live-fetch',
      requested_url: params.url,
      final_url: finalUrl,
      http_status: response.status,
      content_type: contentType || null,
      bytes_read: capped.bytes,
      redirects,
      user_agent: WE_USER_AGENT,
      sources: [{ source: 'public-web', url: finalUrl, status: 'live', httpStatus: response.status }]
    },
    warnings
  };
}
