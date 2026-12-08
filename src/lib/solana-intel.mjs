/**
 * Solana Mainnet read-only intelligence for /x402/pq-audit.
 *
 * Data sources, all keyless:
 *   1. Solana JSON-RPC (publicnode primary, Tatum anonymous gateway, then
 *      api.mainnet-beta) for account existence, lamports, owner, executable
 *      flag, and signature history.
 *   2. Jupiter Ultra holdings for the complete SPL token account list. Public
 *      RPC providers routinely block getTokenAccountsByOwner for anonymous
 *      callers, so this is the primary SPL path with RPC as a fallback.
 *   3. getTransaction on up to 2 recent signatures to prove signer exposure.
 *
 * At most 5 outbound calls run per wave.
 */

import { CONFIG, fetchJson } from './x402.mjs';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map([...BASE58_ALPHABET].map((c, i) => [c, BigInt(i)]));

export function isValidBase58Address(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  for (const char of value) {
    if (!BASE58_MAP.has(char)) return false;
  }
  let num = 0n;
  for (const char of value) num = num * 58n + BASE58_MAP.get(char);
  let bytes = 0;
  let probe = num;
  while (probe > 0n) {
    bytes += 1;
    probe >>= 8n;
  }
  for (const char of value) {
    if (char !== '1') break;
    bytes += 1;
  }
  return bytes === 32;
}

export const PQ_TABLE = Object.freeze([
  {
    scheme: 'Ed25519',
    status: 'classical-baseline',
    signatureBytes: 64,
    publicKeyBytes: 32,
    quantumSafe: false,
    note: 'Breaks under Shor; current Solana transaction signature format.'
  },
  {
    scheme: 'Falcon-512',
    status: 'NIST selected (FN-DSA)',
    signatureBytes: 666,
    publicKeyBytes: 897,
    quantumSafe: true,
    note: 'Smallest post-quantum signature; compact tx-friendly, floating-point keygen risk.'
  },
  {
    scheme: 'ML-DSA-44',
    status: 'NIST FIPS 204',
    signatureBytes: 2420,
    publicKeyBytes: 1312,
    quantumSafe: true,
    note: 'Module-lattice, standardized, deterministic verification.'
  },
  {
    scheme: 'SLH-DSA-128s',
    status: 'NIST FIPS 205',
    signatureBytes: 7856,
    publicKeyBytes: 32,
    quantumSafe: true,
    note: 'Hash-based, smallest public key, largest signature; slow signing.'
  }
]);

export function pqOverheadTable() {
  const base = PQ_TABLE[0];
  return PQ_TABLE.map((row) => {
    const signatureDelta = row.signatureBytes - base.signatureBytes;
    const publicKeyDelta = row.publicKeyBytes - base.publicKeyBytes;
    const txPayloadDelta = signatureDelta + publicKeyDelta;
    return {
      ...row,
      signatureOverheadBytes: signatureDelta,
      publicKeyOverheadBytes: publicKeyDelta,
      txPayloadDeltaBytes: txPayloadDelta,
      // Solana packet budget is 1232 bytes; 64 B of that is already Ed25519.
      fitsSingleLegacyTx: 1232 - (row.signatureBytes + row.publicKeyBytes) >= 0,
      signatureMultiplierVsEd25519: Number((row.signatureBytes / base.signatureBytes).toFixed(2))
    };
  });
}

function rpcRequest(fetchImpl, rpcUrl, method, params, timeoutMs = 4500) {
  return fetchJson(
    fetchImpl,
    rpcUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'solquant-402/1.0' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    },
    timeoutMs
  );
}

/** Run a wave of at most `limit` concurrent promises. */
export async function runWave(tasks, limit = 5) {
  const results = [];
  for (let i = 0; i < tasks.length; i += limit) {
    results.push(...(await Promise.all(tasks.slice(i, i + limit).map((task) => task()))));
  }
  return results;
}

/**
 * Per-(host, method) memo of endpoints that answered with a policy block, a
 * "method not available" error, or a hard transport failure. Public providers
 * vary wildly by method; remembering the negative result keeps the hot path
 * fast without hiding a genuine retryable error forever (the TTL expires).
 */
const BLOCK_TTL_MS = 10 * 60 * 1000;
const blockedEndpoints = new Map();

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function isBlocked(url, method) {
  const key = `${hostOf(url)}|${method}`;
  const until = blockedEndpoints.get(key);
  if (until && until > Date.now()) return true;
  if (until) blockedEndpoints.delete(key);
  return false;
}

function markBlocked(url, method) {
  blockedEndpoints.set(`${hostOf(url)}|${method}`, Date.now() + BLOCK_TTL_MS);
}

/** Test hook: forget endpoint capability memo. */
export function resetRpcBlockMemo() {
  blockedEndpoints.clear();
}

const POLICY_BLOCK = /blocked|forbidden|unauthori[sz]ed|not allowed|not available|paid plans|api key|apikey|upgrade/i;

/**
 * Try every capable endpoint, retrying the primary on anonymous rate limits
 * (publicnode returns HTTP 429 with a JSON error body, not a transport error).
 * A method that a provider genuinely does not serve is memoized as blocked so
 * later requests skip straight to a provider that does.
 */
/**
 * Public RPC budgets are per-hostname. The two publicnode hostnames share an
 * operator but have independent limits, and Tatum's anonymous gateway serves
 * getAccountInfo/getMultipleAccounts reliably. Each method therefore starts on
 * the host proven best for it and fans out across all four on a 429. A single
 * 429 on one host is normal load shedding, not a capability block, so we hop
 * hosts immediately and only back off after every host has been tried.
 */
const RPC_POOL = [CONFIG.solanaRpcPocket, CONFIG.solanaRpcPrimary, CONFIG.solanaRpcAlt, CONFIG.solanaRpcTertiary, CONFIG.solanaRpcFallback];

const METHOD_PREFERENCE = Object.freeze({
  getAccountInfo: [CONFIG.solanaRpcPocket, CONFIG.solanaRpcTertiary, CONFIG.solanaRpcPrimary, CONFIG.solanaRpcAlt, CONFIG.solanaRpcFallback],
  getSignaturesForAddress: [CONFIG.solanaRpcPocket, CONFIG.solanaRpcPrimary, CONFIG.solanaRpcAlt, CONFIG.solanaRpcFallback, CONFIG.solanaRpcTertiary],
  getTransaction: [CONFIG.solanaRpcPocket, CONFIG.solanaRpcPrimary, CONFIG.solanaRpcAlt, CONFIG.solanaRpcFallback, CONFIG.solanaRpcTertiary],
  getTokenAccountsByOwner: [CONFIG.solanaRpcPocket, CONFIG.solanaRpcAlt, CONFIG.solanaRpcPrimary, CONFIG.solanaRpcFallback]
});

const RATE_LIMIT_BACKOFF_MS = 900;

async function rpcWithFallback(fetchImpl, method, params, timeoutMs = 4500) {
  const preferred = METHOD_PREFERENCE[method] || RPC_POOL;
  const urls = [...preferred, ...RPC_POOL.filter((url) => !preferred.includes(url))];
  const ordered = [
    ...urls.filter((url) => !isBlocked(url, method)),
    ...urls.filter((url) => isBlocked(url, method))
  ];
  let lastError = null;
  let sawRateLimit = false;
  for (const url of ordered) {
    try {
      const res = await rpcRequest(fetchImpl, url, method, params, timeoutMs);
      if (res.ok && res.json && !res.json.error) {
        return { result: res.json.result, rpcUrl: url };
      }
      lastError = res.json?.error?.message || `HTTP ${res.status}`;
      if (res.status === 429 || /rate limit|too many requests/i.test(String(lastError))) {
        sawRateLimit = true; // hop to the next host immediately
        continue;
      }
      // Only an explicit policy/capability refusal is permanent. A timeout is
      // transient (publicnode delays its 429 body past our deadline) and must
      // never poison the memo, or one slow burst disables every host.
      if (res.status === 403 || POLICY_BLOCK.test(String(lastError))) markBlocked(url, method);
    } catch (error) {
      lastError = error?.message || String(error);
    }
  }

  // Every host was shed: wait once, then do one more pass, bounded so a
  // degraded public endpoint can never stall the paid request indefinitely.
  if (sawRateLimit) {
    await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_BACKOFF_MS));
    for (const url of ordered) {
      try {
        const res = await rpcRequest(fetchImpl, url, method, params, timeoutMs);
        if (res.ok && res.json && !res.json.error) {
          return { result: res.json.result, rpcUrl: url };
        }
        lastError = res.json?.error?.message || `HTTP ${res.status}`;
      } catch (error) {
        lastError = error?.message || String(error);
      }
    }
  }
  throw new Error(`Solana RPC ${method} failed: ${lastError}`);
}

/**
 * Race the same read against several independent hosts and take the first
 * success. Public RPCs shed load unpredictably; racing two or three hosts
 * collapses the p95 instead of paying each host's 429 timeout in sequence.
 * Total concurrent calls stay at or below the 5-per-wave budget.
 */
async function rpcRaceOnce(fetchImpl, method, params, hostCount, timeoutMs) {
  const hosts = (METHOD_PREFERENCE[method] || RPC_POOL)
    .filter((url) => !isBlocked(url, method))
    .slice(0, hostCount);
  const fallbackHosts = hosts.length ? hosts : (METHOD_PREFERENCE[method] || RPC_POOL).slice(0, hostCount);
  const attempts = fallbackHosts.map(async (url) => {
    const res = await rpcRequest(fetchImpl, url, method, params, timeoutMs);
    if (res.ok && res.json && !res.json.error) {
      return { result: res.json.result, rpcUrl: url };
    }
    const message = res.json?.error?.message || `HTTP ${res.status}`;
    if (res.status === 403 || POLICY_BLOCK.test(String(message))) markBlocked(url, method);
    throw new Error(message);
  });
  try {
    return await Promise.any(attempts);
  } catch (error) {
    const reasons = error?.errors?.map((e) => e?.message).filter(Boolean) || [error?.message];
    const failure = new Error(reasons.join(' | ') || 'all hosts failed');
    failure.reasons = reasons;
    throw failure;
  }
}

/**
 * Anonymous public RPC hosts shed load in short bursts. Racing alone still
 * fails when every host is in the same burst, so retry the race a few times
 * with a widening gap. Signature reads are idempotent, so this is safe.
 */
async function rpcRace(fetchImpl, method, params, hostCount = 3, timeoutMs = 3500, rounds = 2) {
  let lastMessage = 'all hosts failed';
  for (let round = 0; round < rounds; round += 1) {
    if (round > 0) await new Promise((resolve) => setTimeout(resolve, 650 * round));
    try {
      return await rpcRaceOnce(fetchImpl, method, params, hostCount, timeoutMs);
    } catch (error) {
      lastMessage = error?.message || String(error);
    }
  }
  throw new Error(`Solana RPC ${method} failed: ${lastMessage}`);
}

/**
 * Signature history is immutable in the direction that matters here: once an
 * address has signed, its Ed25519 public key is permanently on-chain and the
 * exposure verdict can never revert to "unexposed". Cache only positive
 * histories (60 s) so repeated audits of an active wallet are instant while a
 * genuinely new key is always checked live.
 */
const SIGNATURE_CACHE_TTL_MS = 60 * 1000;
const signatureHistoryCache = new Map();

function cachedSignatures(address) {
  const hit = signatureHistoryCache.get(address);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    signatureHistoryCache.delete(address);
    return null;
  }
  return hit.signatures;
}

function cacheSignatures(address, signatures) {
  if (!signatures.length) return;
  if (signatureHistoryCache.size > 500) signatureHistoryCache.clear();
  signatureHistoryCache.set(address, { signatures, expiresAt: Date.now() + SIGNATURE_CACHE_TTL_MS });
}

/** Test hook: drop cached signature histories. */
export function resetAuditCache() {
  signatureHistoryCache.clear();
}

function tokenAccountsFromHoldings(json) {
  const tokens = json?.tokens;
  if (!tokens || typeof tokens !== 'object') return [];
  const rows = [];
  for (const [mint, entries] of Object.entries(tokens)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      rows.push({
        mint,
        amount: Number(entry?.uiAmount || 0),
        isFrozen: Boolean(entry?.isFrozen),
        isAssociatedTokenAccount: Boolean(entry?.isAssociatedTokenAccount),
        programId: entry?.programId || CONFIG.tokenProgram
      });
    }
  }
  return rows;
}

function tokenAccountsFromRpc(json) {
  const list = Array.isArray(json?.value) ? json.value : [];
  const rows = [];
  for (const entry of list) {
    const info = entry?.account?.data?.parsed?.info;
    if (!info) continue;
    rows.push({
      mint: info?.mint || null,
      amount: Number(info?.tokenAmount?.uiAmount || 0),
      isFrozen: Boolean(info?.state && String(info.state).toLowerCase() === 'frozen'),
      isAssociatedTokenAccount: false,
      programId: CONFIG.tokenProgram
    });
  }
  return rows;
}

export async function auditAddress(address, fetchImpl) {
  const started = performance.now();

  // Wave 1: account + signatures on one RPC host back-to-back would trip the
  // anonymous rate limiter, so those two are sequenced; Jupiter holdings runs
  // alongside them (2 concurrent calls, well under the wave limit of 5).
  const cached = cachedSignatures(address);
  // Concurrency budget: 2 raced hosts + 2 raced hosts + 1 holdings call = 5.
  const [accountInfo, signatures, holdings] = await Promise.all([
    rpcRace(fetchImpl, 'getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }], 2, 3500, 3),
    cached
      ? Promise.resolve({ result: cached, rpcUrl: 'cache' })
      : rpcRace(fetchImpl, 'getSignaturesForAddress', [address, { limit: 10, commitment: 'confirmed' }], 2, 3500, 3),
    fetchJson(
      fetchImpl,
      `${CONFIG.jupiterHoldings}/${encodeURIComponent(address)}`,
      { headers: { Accept: 'application/json' } },
      4000
    ).catch(() => null)
  ]);

  const account = accountInfo.result?.value || null;
  const sigs = Array.isArray(signatures.result) ? signatures.result : [];
  cacheSignatures(address, sigs);
  let tokenRows = holdings?.ok ? tokenAccountsFromHoldings(holdings.json) : [];
  let tokenSource = holdings?.ok ? 'jupiter-ultra-holdings' : null;

  // Fallback only when Jupiter returned nothing usable.
  if (!tokenRows.length) {
    try {
      const viaRpc = await rpcWithFallback(fetchImpl, 'getTokenAccountsByOwner', [
        address,
        { programId: CONFIG.tokenProgram },
        { encoding: 'jsonParsed', commitment: 'confirmed' }
      ]);
      tokenRows = tokenAccountsFromRpc(viaRpc.result);
      tokenSource = 'solana-rpc-getTokenAccountsByOwner';
    } catch {
      tokenSource = tokenSource || 'unavailable';
    }
  }

  const lamports = Number(account?.lamports || 0);
  const solBalance = lamports / 1e9;
  const executable = Boolean(account?.executable);
  const owner = account?.owner || null;
  const splTokenAccounts = tokenRows.length;
  const splNonZero = tokenRows.filter((t) => t.amount > 0).length;
  const usdcBalance = tokenRows
    .filter((t) => t.mint === CONFIG.asset)
    .reduce((sum, t) => sum + t.amount, 0);

  // Wave 2: inspect up to 2 recent transactions one at a time. Public RPC
  // prunes older history, so a null result is expected and is NOT treated as
  // "never signed". Signature-history presence alone already proves exposure:
  // Solana records the fee payer / signer key for every landed transaction.
  const recent = sigs.slice(0, 2);
  let signedOutgoing = 0;
  let inspectedTransactions = 0;
  for (const sig of recent) {
    try {
      const tx = await rpcRace(fetchImpl, 'getTransaction', [
        sig.signature,
        { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }
      ], 2, 2500, 1);
      const value = tx?.result;
      if (!value) continue;
      inspectedTransactions += 1;
      const keys = value.transaction?.message?.accountKeys || [];
      for (const key of keys) {
        const pubkey = typeof key === 'string' ? key : key?.pubkey;
        const isSigner = typeof key === 'string' ? true : Boolean(key?.signer);
        if (pubkey === address && isSigner) signedOutgoing += 1;
      }
    } catch {
      // Signature history is still authoritative; continue.
    }
  }

  const hasSignatureHistory = sigs.length > 0;
  const exposed = hasSignatureHistory || signedOutgoing > 0;
  let quantumRiskTier;
  if (executable) quantumRiskTier = 'PROGRAM_ACCOUNT';
  else if (!exposed) quantumRiskTier = 'LOW_UNEXPOSED';
  else if (solBalance >= 10 || usdcBalance >= 1000) quantumRiskTier = 'ELEVATED_HIGH_BALANCE_EXPOSED';
  else quantumRiskTier = 'MODERATE_ACTIVE_SIGNER';

  let score = 100;
  if (exposed) score -= 35;
  if (signedOutgoing > 0) score -= 15;
  if (solBalance >= 1) score -= 10;
  if (solBalance >= 10) score -= 10;
  if (usdcBalance >= 1000) score -= 10;
  if (executable) score = Math.min(score, 35);
  if (!account) score = Math.max(score, 80);
  score = Math.max(0, Math.min(100, score));

  return {
    address,
    network: CONFIG.networkV2,
    exists: Boolean(account),
    lamports,
    solBalance: Number(solBalance.toFixed(9)),
    owner,
    executable,
    programAccount: executable,
    signatureHistoryCount: sigs.length,
    signaturesTruncated: sigs.length === 10,
    latestSignature: sigs[0]?.signature || null,
    lastActivityAt: sigs[0]?.blockTime ? new Date(sigs[0].blockTime * 1000).toISOString() : null,
    splTokenAccounts,
    splNonZeroAccounts: splNonZero,
    usdcBalance: Number(usdcBalance.toFixed(6)),
    tokenAccountsSource: tokenSource,
    signedOutgoingTransactions: signedOutgoing,
    inspectedTransactions,
    ed25519Exposure: {
      exposed,
      reason: exposed
        ? 'Address appears in on-chain signature history; its 32-byte Ed25519 public key is permanently recorded and harvestable.'
        : 'No signature history found in the sampled window; the key may still be unexposed.',
      harvestNowDecryptLater: exposed
    },
    quantumRiskTier,
    readinessScore: score,
    pqMigration: {
      targetTransactionVersion: 'Solana Transaction v1 (SIMD-0385)',
      table: pqOverheadTable(),
      recommendation:
        quantumRiskTier === 'LOW_UNEXPOSED'
          ? 'Migrate to a Falcon-512 signer before the first outgoing signature; 666 B signatures fit one tx.'
          : 'Rotate to a fresh Falcon-512 or ML-DSA-44 account and move value; the existing Ed25519 key is already public.'
    },
    sources: {
      rpc: [CONFIG.solanaRpcPrimary, CONFIG.solanaRpcTertiary, CONFIG.solanaRpcFallback],
      tokenAccounts: tokenSource,
      tokenProgram: CONFIG.tokenProgram
    },
    computeMs: Number((performance.now() - started).toFixed(2))
  };
}
