/**
 * Public GitHub repository due-diligence for /x402/github-intel.
 *
 * Zero API keys, zero npm dependencies, Cloudflare Workers safe. Reads three
 * unauthenticated public endpoints (repo, releases, commits) with an explicit
 * User-Agent, then derives a deterministic 0-100 maintenance score. A missing
 * or rate-limited upstream yields null metrics plus a machine-readable warning;
 * no number is invented.
 */

import { CONFIG, fetchJson, makeFetch } from './x402.mjs';

export const GH_USER_AGENT = `solquant-402/${CONFIG.version}`;
export const GH_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const GH_MAX_REPO_LENGTH = 140;

export function ghNum(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function ghRound(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Strict owner/name validation. The documented regex is applied first, then
 * `.`/`..` and alphanumeric-free segments are rejected so a repo slug can never
 * escape the `/repos/{owner}/{name}` API path.
 */
export function isValidRepoSlug(value) {
  if (typeof value !== 'string') return false;
  const slug = value.trim();
  if (!slug || slug.length > GH_MAX_REPO_LENGTH) return false;
  if (!GH_REPO_RE.test(slug)) return false;
  const parts = slug.split('/');
  if (parts.length !== 2) return false;
  for (const part of parts) {
    if (part === '.' || part === '..') return false;
    if (!/[A-Za-z0-9]/.test(part)) return false;
  }
  return true;
}

/** Commits per week over the window covered by the newest 10 commits. */
export function computeCommitCadence(commits) {
  const dates = (Array.isArray(commits) ? commits : [])
    .map((commit) => Date.parse(commit?.commit?.author?.date ?? commit?.commit?.committer?.date))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (dates.length < 2) return { cadence: null, windowDays: null };
  const spanDays = (dates[dates.length - 1] - dates[0]) / 86400000;
  if (!(spanDays > 0)) return { cadence: null, windowDays: 0 };
  // Extrapolating from a sub-week burst produces absurd values; use at least
  // a one-week observation window for the cadence estimate.
  const cadenceWindowDays = Math.max(spanDays, 7);
  const cadence = (dates.length - 1) / (cadenceWindowDays / 7);
  return { cadence: Math.min(200, ghRound(cadence, 2)), windowDays: ghRound(spanDays, 2) };
}

/**
 * Deterministic maintenance score. Inputs are raw GitHub fields plus the
 * already-computed commit recency and cadence.
 */
export function computeMaintenanceScore({ repo, latestCommitDate, commitsPerWeek, latestRelease, now = Date.now() }) {
  if (!repo || typeof repo !== 'object') return { score: null, signals: [] };
  const signals = [];
  let score = 100;

  if (repo.archived) {
    score -= 40;
    signals.push('ARCHIVED_REPO');
  }
  if (repo.fork) signals.push('FORK');

  const pushedMs = repo.pushed_at ? Date.parse(repo.pushed_at) : NaN;
  const lastMs = Number.isFinite(latestCommitDate) ? latestCommitDate : pushedMs;
  const days = Number.isFinite(lastMs) ? (now - lastMs) / 86400000 : null;
  if (days == null) {
    score -= 10;
    signals.push('COMMIT_DATE_UNKNOWN');
  } else if (days > 365) {
    score -= 30;
    signals.push('STALE_OVER_1Y');
  } else if (days > 180) {
    score -= 20;
    signals.push('STALE_OVER_180D');
  } else if (days > 90) {
    score -= 10;
    signals.push('STALE_OVER_90D');
  } else if (days > 30) {
    score -= 5;
    signals.push('STALE_OVER_30D');
  } else {
    signals.push('RECENT_COMMITS');
  }

  if (commitsPerWeek != null) {
    if (commitsPerWeek >= 3) signals.push('HIGH_COMMIT_CADENCE');
    else if (commitsPerWeek < 0.25) {
      score -= 5;
      signals.push('LOW_COMMIT_CADENCE');
    }
  }

  const openIssues = ghNum(repo.open_issues_count);
  if (openIssues != null) {
    if (openIssues > 1000) {
      score -= 10;
      signals.push('HIGH_OPEN_ISSUES');
    } else if (openIssues > 200) {
      score -= 5;
      signals.push('ELEVATED_OPEN_ISSUES');
    }
  }

  const license = repo.license?.spdx_id ?? null;
  if (!license || license === 'NOASSERTION') {
    score -= 5;
    signals.push('NO_LICENSE');
  }
  if (!latestRelease) {
    score -= 5;
    signals.push('NO_RELEASES');
  }
  if (ghNum(repo.stargazers_count, 0) >= 1000) signals.push('POPULAR');
  if (Array.isArray(repo.topics) && repo.topics.length > 0) signals.push('TOPICS_PRESENT');

  return { score: Math.max(0, Math.min(100, Math.round(score))), signals };
}

async function ghGet(fetchImpl, url, headers) {
  try {
    const res = await fetchJson(fetchImpl, url, { method: 'GET', headers }, 8000);
    return { ...res, error: null };
  } catch (error) {
    return { ok: false, status: 0, json: null, text: '', response: null, error: error?.message || String(error) };
  }
}

function ghRateLimited(res) {
  if (!res || res.ok) return false;
  const remaining = res.response?.headers?.get?.('x-ratelimit-remaining');
  const text = String(res.text || '');
  if (res.status === 429) return true;
  return res.status === 403 && (remaining === '0' || /rate limit/i.test(text));
}

function ghSourceStatus(res, rateLimited = false) {
  if (res?.ok) return 'live';
  if (rateLimited) return 'rate-limited';
  if (res?.status === 404) return 'not-found';
  return 'unavailable';
}

function ghLatestRelease(releases, now) {
  const rows = Array.isArray(releases) ? releases : [];
  const release = rows.find((row) => !row?.draft) || rows[0] || null;
  if (!release) return null;
  const publishedMs = Date.parse(release.published_at || release.created_at);
  return {
    tagName: release.tag_name ?? null,
    name: release.name ?? null,
    publishedAt: release.published_at ?? release.created_at ?? null,
    prerelease: Boolean(release.prerelease),
    draft: Boolean(release.draft),
    daysSincePublished: Number.isFinite(publishedMs) ? ghRound((now - publishedMs) / 86400000, 1) : null,
    url: release.html_url ?? null
  };
}

const GH_PREVIEW = Object.freeze({
  repo: 'cloudflare/workers-sdk',
  url: 'https://github.com/cloudflare/workers-sdk',
  apiUrl: 'https://api.github.com/repos/cloudflare/workers-sdk',
  description: 'Preview fixture for the SOLQUANT-402 GitHub due-diligence endpoint.',
  stars: 3200,
  forks: 780,
  watchers: 45,
  openIssues: 410,
  license: 'MIT',
  defaultBranch: 'main',
  createdAt: '2021-11-01T00:00:00.000Z',
  pushedAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
  daysSinceLastCommit: 1,
  commitCadencePerWeek: 12.5,
  commitWindowDays: 4.5,
  latestRelease: {
    tagName: 'v4.0.0',
    name: 'v4.0.0',
    publishedAt: '2026-11-20T00:00:00.000Z',
    prerelease: false,
    draft: false,
    daysSincePublished: 23,
    url: 'https://github.com/cloudflare/workers-sdk/releases/tag/v4.0.0'
  },
  language: 'TypeScript',
  topics: ['cloudflare', 'workers', 'serverless'],
  archived: false,
  fork: false,
  sizeKb: 120000,
  maintenanceScore: 95,
  signals: ['RECENT_COMMITS', 'HIGH_COMMIT_CADENCE', 'ELEVATED_OPEN_ISSUES', 'POPULAR', 'TOPICS_PRESENT'],
  provenance: {
    source: 'deterministic-preview',
    fetched_at: '2026-12-13T00:00:00.000Z',
    sources: [{ source: 'preview-fixture', status: 'sample' }]
  },
  warnings: []
});

export function githubPreview(params = {}) {
  return {
    ...GH_PREVIEW,
    repo: params.repo || GH_PREVIEW.repo,
    url: `https://github.com/${params.repo || GH_PREVIEW.repo}`,
    apiUrl: `${CONFIG.githubApi}/repos/${params.repo || GH_PREVIEW.repo}`,
    preview: true
  };
}

/**
 * Paid handler for /x402/github-intel. A public-repo 404 or an anonymous rate
 * limit degrades to null metrics plus warnings instead of throwing away the
 * caller's context; no telemetry is guessed.
 */
export async function computeGithubIntel(params, ctx = {}) {
  if (ctx.preview) return githubPreview(params);
  const fetchImpl = makeFetch(ctx.fetchImpl);
  const warnings = [];
  const sources = [];
  const now = Date.now();
  const repoUrl = `${CONFIG.githubApi}/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.name)}`;
  const releasesUrl = `${repoUrl}/releases?per_page=5`;
  const commitsUrl = `${repoUrl}/commits?per_page=10`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': GH_USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28'
  };

  const [repoRes, releasesRes, commitsRes] = await Promise.all([
    ghGet(fetchImpl, repoUrl, headers),
    ghGet(fetchImpl, releasesUrl, headers),
    ghGet(fetchImpl, commitsUrl, headers)
  ]);

  const repoRateLimited = ghRateLimited(repoRes);
  const releasesRateLimited = ghRateLimited(releasesRes);
  const commitsRateLimited = ghRateLimited(commitsRes);
  sources.push({ source: 'github-repo', url: repoUrl, status: ghSourceStatus(repoRes, repoRateLimited), httpStatus: repoRes.status || null });
  sources.push({
    source: 'github-releases',
    url: releasesUrl,
    status: ghSourceStatus(releasesRes, releasesRateLimited),
    httpStatus: releasesRes.status || null
  });
  sources.push({
    source: 'github-commits',
    url: commitsUrl,
    status: ghSourceStatus(commitsRes, commitsRateLimited),
    httpStatus: commitsRes.status || null
  });

  let repo = null;
  if (repoRes.ok && repoRes.json && typeof repoRes.json === 'object' && !Array.isArray(repoRes.json)) {
    repo = repoRes.json;
  } else if (repoRateLimited) {
    warnings.push('GITHUB_RATE_LIMITED: repository metadata unavailable');
  } else if (repoRes.status === 404) {
    warnings.push('GITHUB_REPO_NOT_FOUND');
  } else {
    warnings.push(`GITHUB_UNAVAILABLE: ${repoRes.error || `HTTP ${repoRes.status}`}`);
  }

  let releases = [];
  if (releasesRes.ok && Array.isArray(releasesRes.json)) {
    releases = releasesRes.json;
  } else if (releasesRateLimited) {
    warnings.push('GITHUB_RELEASES_RATE_LIMITED');
  } else if (releasesRes.status !== 404) {
    warnings.push(`GITHUB_RELEASES_UNAVAILABLE: ${releasesRes.error || `HTTP ${releasesRes.status}`}`);
  }

  let commits = [];
  if (commitsRes.ok && Array.isArray(commitsRes.json)) {
    commits = commitsRes.json;
  } else if (commitsRateLimited) {
    warnings.push('GITHUB_COMMITS_RATE_LIMITED');
  } else if (commitsRes.status !== 404) {
    warnings.push(`GITHUB_COMMITS_UNAVAILABLE: ${commitsRes.error || `HTTP ${commitsRes.status}`}`);
  }

  const commitDates = commits
    .map((commit) => Date.parse(commit?.commit?.author?.date ?? commit?.commit?.committer?.date))
    .filter(Number.isFinite);
  const latestCommitDate = commitDates.length ? Math.max(...commitDates) : NaN;
  const pushedDate = repo?.pushed_at ? Date.parse(repo.pushed_at) : NaN;
  const lastCommitMs = Number.isFinite(latestCommitDate) ? latestCommitDate : pushedDate;
  const daysSinceLastCommit = Number.isFinite(lastCommitMs) ? ghRound((now - lastCommitMs) / 86400000, 1) : null;
  const { cadence, windowDays } = computeCommitCadence(commits);
  const latestRelease = ghLatestRelease(releases, now);
  const { score, signals } = computeMaintenanceScore({
    repo,
    latestCommitDate: lastCommitMs,
    commitsPerWeek: cadence,
    latestRelease,
    now
  });

  return {
    repo: params.repo,
    url: `https://github.com/${params.repo}`,
    apiUrl: repoUrl,
    description: repo?.description ?? null,
    stars: ghNum(repo?.stargazers_count),
    forks: ghNum(repo?.forks_count),
    watchers: ghNum(repo?.subscribers_count),
    openIssues: ghNum(repo?.open_issues_count),
    license: repo?.license?.spdx_id ?? null,
    defaultBranch: repo?.default_branch ?? null,
    createdAt: repo?.created_at ?? null,
    pushedAt: repo?.pushed_at ?? null,
    updatedAt: repo?.updated_at ?? null,
    daysSinceLastCommit,
    commitCadencePerWeek: cadence,
    commitWindowDays: windowDays,
    latestRelease,
    language: repo?.language ?? null,
    topics: Array.isArray(repo?.topics) ? repo.topics : [],
    archived: repo?.archived ?? null,
    fork: repo?.fork ?? null,
    sizeKb: ghNum(repo?.size),
    maintenanceScore: score,
    signals,
    provenance: {
      fetched_at: new Date().toISOString(),
      user_agent: GH_USER_AGENT,
      sources
    },
    warnings
  };
}
