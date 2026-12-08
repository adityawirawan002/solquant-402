#!/usr/bin/env node
/**
 * Reproducible pm-AMM latency benchmark. Cloudflare Workers freeze
 * performance.now() during synchronous CPU, so the sub-2ms claim is verified
 * here on the same pure module, with a warm-up and a median of batches.
 */

import { computePmammQuote } from '../src/lib/pmamm.mjs';

const params = { p: 0.35, L: 100000, tradeUsd: 2500, tauDays: 7, totalDays: 30 };
const RUNS = 2000;

for (let i = 0; i < 200; i += 1) computePmammQuote(params); // warm-up

const batches = [];
for (let batch = 0; batch < 9; batch += 1) {
  const start = performance.now();
  for (let i = 0; i < RUNS; i += 1) computePmammQuote(params);
  batches.push((performance.now() - start) / RUNS);
}

batches.sort((a, b) => a - b);
const median = batches[Math.floor(batches.length / 2)];
const sample = computePmammQuote(params);

console.log(
  JSON.stringify(
    {
      runsPerBatch: RUNS,
      batches: batches.length,
      medianMsPerQuote: Number(median.toFixed(4)),
      minMsPerQuote: Number(batches[0].toFixed(4)),
      maxMsPerQuote: Number(batches[batches.length - 1].toFixed(4)),
      underTwoMs: median < 2,
      mathOps: sample.mathOps,
      matrixTrades: sample.matrix.length,
      lvrPoints: sample.lvr.points.length
    },
    null,
    2
  )
);

if (!(median < 2)) {
  console.error('pm-AMM median quote exceeded the 2 ms budget');
  process.exitCode = 1;
}
