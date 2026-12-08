/**
 * Solana Mainnet read-only intelligence for /x402/pq-audit.
 *
 * Uses public JSON-RPC with a primary/fallback pair. Zero API keys. All
 * outbound calls go through an injected fetch wrapper and at most 5 run
 * concurrently per wave.
 */

import { CONFIG, fetchJson } from './x402.mjs';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map([...BASE58_ALPHABET].map((c, i) => [c, BigInt(i)]));

export function isValidBase58Address(value) {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false;
  for (const char of value) {
    if (!BASE58_MAP.has(char)) return false;
  }
  // Reject values that decode to something other than exactly 32 bytes.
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
    return {
      ...row,
      signatureOverheadBytes: signatureDelta,
      publicKeyOverheadBytes: publicKeyDelta,
      txPayloadDeltaBytes: signatureDelta + publicKeyDelta,
      // Solana tx size budget is 1232 bytes total for legacy/v0.
      fitsSingleLegacyTx: 1232 - (signatureDelta + publicKeyDelta) >= 0,
      signatureMultiplierVsEd25519: Number((row.signatureBytes / base.signatureBytes).toFixed(2))
    };
  });
}

function rpcRequest(fetchImpl, rpcUrl, method, params, timeoutMs = 2500) {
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

/** Run a wave of at most 5 concurrent promises; callers keep waves explicit. */
export async function runWave(tasks, limit = 5) {
  const results = [];
  for (let i = 0; i < tasks.length; i += limit) {
    const slice = tasks.slice(i, i + limit);
    results.push(...(await Promise.all(slice.map((task) => task()))));
  }
  return results;
}

/**
 * Per-(host, method) memo of endpoints that answered with a policy block or a
 * hard transport error. Public RPC providers block some methods for anonymous
 * callers; remembering that avoids paying the same multi-second timeout on
 * every request while the primary stays first for everything else.
 */
const blockedEndpoints = new Set();

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function rpcWithFallback(fetchImpl, method, params, timeoutMs = 2500) {
  const urls = [CONFIG.solanaRpcPrimary, CONFIG.solanaRpcFallback];
  const ordered = [
    ...urls.filter((url) => !blockedEndpoints.has(`${hostOf(url)}|${method}`)),
    ...urls.filter((url) => blockedEndpoints.has(`${hostOf(url)}|${method}`))
  ];
  let lastError = null;
  for (const url of ordered) {
    try {
      const res = await rpcRequest(fetchImpl, url, method, params, timeoutMs);
      if (res.ok && res.json && !res.json.error) {
        return { result: res.json.result, rpcUrl: url };
      }
      lastError = res.json?.error?.message || `HTTP ${res.status}`;
      if (/blocked|forbidden|unauthori[sz]ed|not allowed/i.test(String(lastError)) || res.status === 403) {
        blockedEndpoints.add(`${hostOf(url)}|${method}`);
      }
    } catch (error) {
      lastError = error?.message || String(error);
      if (/timeout|abort/i.test(lastError)) blockedEndpoints.add(`${hostOf(url)}|${method}`);
    }
  }
  throw new Error(`Solana RPC ${method} failed: ${lastError}`);
}

/** Test hook: forget which endpoints were blocked. */
export function resetRpcBlockMemo() {
  blockedEndpoints.clear();
}

export async function auditAddress(address, fetchImpl) {
  const started = performance.now();
  // Wave 1: account info (required); signatures & token accounts degrade gracefully on restricted edge RPCs.
  const [accountInfo, signatures, tokenAccounts] = await runWave([
    () => rpcWithFallback(fetchImpl, 'getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }]),
    () =>
      rpcWithFallback(fetchImpl, 'getSignaturesForAddress', [address, { limit: 10, commitment: 'confirmed' }]).catch(
        () => ({ result: [], rpc: null })
      ),
    () =>
      rpcWithFallback(fetchImpl, 'getTokenAccountsByOwner', [
        address,
        { programId: CONFIG.tokenProgram },
        { encoding: 'jsonParsed', commitment: 'confirmed' }
      ]).catch(() => ({ result: { value: [] }, rpc: null }))
  ]);

  const account = accountInfo.result?.value || null;
  const sigs = Array.isArray(signatures.result) ? signatures.result : [];
  const tokenList = Array.isArray(tokenAccounts.result?.value) ? tokenAccounts.result.value : [];
  const lamports = Number(account?.lamports || 0);
  const solBalance = lamports / 1e9;
  const executable = Boolean(account?.executable);
  const owner = account?.owner || null;

  let splTokenAccounts = 0;
  let splNonZero = 0;
  let tokenUsdHint = 0;
  for (const entry of tokenList) {
    const info = entry?.account?.data?.parsed?.info;
    if (!info) continue;
    splTokenAccounts += 1;
    const amount = Number(info?.tokenAmount?.uiAmount || 0);
    if (amount > 0) splNonZero += 1;
    if (info?.mint === CONFIG.asset) tokenUsdHint += amount;
  }

  // Wave 2: inspect up to 2 recent signatures for signer exposure (2 calls).
  const recent = sigs.slice(0, 2);
  const txResults = await runWave(
    recent.map((sig) => () => rpcWithFallback(fetchImpl, 'getTransaction', [
      sig.signature,
      { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }
    ])),
    5
  );
  let signedOutgoing = 0;
  let inspectedTransactions = 0;
  for (const tx of txResults) {
    const value = tx.result;
    if (!value) continue;
    inspectedTransactions += 1;
    const keys = value.transaction?.message?.accountKeys || [];
    for (const key of keys) {
      const pubkey = typeof key === 'string' ? key : key?.pubkey;
      const isSigner = typeof key === 'string' ? true : Boolean(key?.signer);
      if (pubkey === address && isSigner) signedOutgoing += 1;
    }
  }

  const hasSignatureHistory = sigs.length > 0;
  const exposed = hasSignatureHistory || signedOutgoing > 0;
  let quantumRiskTier;
  if (executable) quantumRiskTier = 'PROGRAM_ACCOUNT';
  else if (!exposed) quantumRiskTier = 'LOW_UNEXPOSED';
  else if (solBalance >= 10 || tokenUsdHint >= 1000) quantumRiskTier = 'ELEVATED_HIGH_BALANCE_EXPOSED';
  else quantumRiskTier = 'MODERATE_ACTIVE_SIGNER';

  let score = 100;
  if (exposed) score -= 35;
  if (signedOutgoing > 0) score -= 15;
  if (solBalance >= 1) score -= 10;
  if (solBalance >= 10) score -= 10;
  if (tokenUsdHint >= 1000) score -= 10;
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
    usdcBalanceHint: Number(tokenUsdHint.toFixed(6)),
    signedOutgoingTransactions: signedOutgoing,
    inspectedTransactions,
    ed25519Exposure: {
      exposed,
      reason: exposed
        ? 'Address appears in on-chain signature history; its 32-byte Ed25519 public key is permanently recorded and harvestable.'
        : 'No signature history found in the sampled window; key may still be unexposed.',
      harvestNowDecryptLater: exposed
    },
    quantumRiskTier,
    readinessScore: score,
    pqMigration: {
      targetTransactionVersion: 'Solana Transaction v1 (SIMD-0385)',
      table: pqOverheadTable(),
      recommendation:
        quantumRiskTier === 'LOW_UNEXPOSED'
          ? 'Migrate to a Falcon-512 signer before first outgoing signature; 666 B signatures fit one tx.'
          : 'Rotate to a fresh Falcon-512 or ML-DSA-44 account and move value; the existing Ed25519 key is already public.'
    },
    sources: {
      rpc: [CONFIG.solanaRpcPrimary, CONFIG.solanaRpcFallback],
      tokenProgram: CONFIG.tokenProgram
    },
    computeMs: Number((performance.now() - started).toFixed(2))
  };
}
