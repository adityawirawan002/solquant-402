/**
 * Shared fetch plumbing. Importing CONFIG here keeps a single source of truth
 * while avoiding a cycle: http.mjs -> x402.mjs, never the reverse.
 */

import { CONFIG, fetchJson, fetchText, makeFetch } from './x402.mjs';

export { CONFIG, fetchJson, fetchText, makeFetch };

/** Run up to `limit` promises concurrently and tolerate individual failures. */
export async function runWaveSafe(tasks, limit = 5) {
  const results = [];
  for (let i = 0; i < tasks.length; i += limit) {
    const slice = tasks.slice(i, i + limit);
    const settled = await Promise.all(
      slice.map(async (task) => {
        try {
          return await task();
        } catch {
          return null;
        }
      })
    );
    results.push(...settled);
  }
  return results;
}

/** JSON GET helper returning parsed data or throwing a compact error. */
export async function getJson(fetchImpl, url, timeoutMs = 8000) {
  const res = await fetchJson(fetchImpl, url, { headers: { Accept: 'application/json' } }, timeoutMs);
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json;
}
