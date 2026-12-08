/**
 * Exact Paradigm static + dynamic pm-AMM math (Moallemi & Robinson).
 *
 * Invariant: (y - x) * Phi((y - x) / L) + L * phi((y - x) / L) - y = 0
 *
 * Reserves at price P (u = Phi^-1(P), L = effective liquidity):
 *   x*(P) = L * (u*P + phi(u) - u)
 *   y*(P) = L * (u*P + phi(u))
 *   V(P)  = L * phi(u)
 * Buying YES with `a` USDC: y' = y + a, solve u' from y*(u') = y', then
 * YES out = a + (x - x'). The invariant residual is reported for audit.
 */

const SQRT2 = Math.SQRT2;
const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);

export function phi(z) {
  return INV_SQRT_2PI * Math.exp(-0.5 * z * z);
}

/** erfc via Numerical Recipes erfcc (fractional error < 1.2e-7). */
const ERFC_COEF = [
  1.00002368, 0.37409196, 0.09678418, -0.18628806, 0.27886807,
  -1.13520398, 1.48851587, -0.82215223, 0.17087277
];

function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  let poly = ERFC_COEF[ERFC_COEF.length - 1];
  for (let i = ERFC_COEF.length - 2; i >= 0; i -= 1) poly = ERFC_COEF[i] + t * poly;
  const ans = t * Math.exp(-z * z - 1.26551223 + t * poly);
  return x >= 0 ? ans : 2 - ans;
}

export function capitalPhi(z) {
  return 0.5 * erfc(-z / SQRT2);
}

/** Acklam inverse normal CDF with one Halley refinement. */
export function phiInv(p) {
  if (!(p > 0 && p < 1)) throw new RangeError('phiInv requires 0 < p < 1');
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const plow = 0.02425;
  const phigh = 1 - plow;
  let q;
  let r;
  let x;
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= phigh) {
    q = p - 0.5;
    r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  // Halley refinement.
  const e = capitalPhi(x) - p;
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp(0.5 * x * x);
  return x - u / (1 + 0.5 * x * u);
}

export function pmAmmState(price, liquidity) {
  const p = Math.min(1 - 1e-12, Math.max(1e-12, price));
  const u = phiInv(p);
  const pu = phi(u);
  const x = liquidity * (u * p + pu - u);
  const y = liquidity * (u * p + pu);
  const poolValue = liquidity * pu;
  const invariant = (y - x) * capitalPhi((y - x) / liquidity) + liquidity * phi((y - x) / liquidity) - y;
  return { price: p, u, x, y, poolValue, invariant, liquidity };
}

function solveUForY(yTarget, liquidity) {
  let lo = -14;
  let hi = 14;
  for (let i = 0; i < 80; i += 1) {
    const mid = 0.5 * (lo + hi);
    const yMid = liquidity * (mid * capitalPhi(mid) + phi(mid));
    if (yMid < yTarget) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** Buy YES with `amount` USDC (same units as liquidity). */
export function buyYes(price, liquidity, amount) {
  const before = pmAmmState(price, liquidity);
  const yNew = before.y + amount;
  const uNew = solveUForY(yNew, liquidity);
  const xNew = liquidity * (uNew * capitalPhi(uNew) + phi(uNew) - uNew);
  const output = Math.max(0, amount + (before.x - xNew));
  const priceAfter = capitalPhi(uNew);
  const invariantResidual = (yNew - xNew) * capitalPhi((yNew - xNew) / liquidity) + liquidity * phi((yNew - xNew) / liquidity) - yNew;
  return {
    yesOut: output,
    avgPrice: output > 0 ? amount / output : null,
    priceBefore: before.price,
    priceAfter,
    priceImpactPct: before.price > 0 ? ((priceAfter - before.price) / before.price) * 100 : 0,
    invariantResidual,
    uAfter: uNew
  };
}

export function cpmmState(price, poolValue) {
  const p = Math.min(1 - 1e-12, Math.max(1e-12, price));
  const rYes = poolValue * (1 - p);
  const rNo = poolValue * p;
  return { price: p, rYes, rNo, k: rYes * rNo, poolValue };
}

/** CPMM pool-value-matched: pay `amount` USDC into the NO reserve, YES out. */
export function cpmmBuyYes(price, poolValue, amount) {
  const before = cpmmState(price, poolValue);
  if (!(before.rYes > 0 && before.rNo > 0)) {
    return { yesOut: 0, avgPrice: null, priceBefore: before.price, priceAfter: before.price, priceImpactPct: 0 };
  }
  const rNoNew = before.rNo + amount;
  const rYesNew = before.k / rNoNew;
  const output = Math.max(0, before.rYes - rYesNew);
  const priceAfter = rNoNew / (rYesNew + rNoNew);
  return {
    yesOut: output,
    avgPrice: output > 0 ? amount / output : null,
    priceBefore: before.price,
    priceAfter,
    priceImpactPct: ((priceAfter - before.price) / before.price) * 100,
    reservesAfter: { yes: rYesNew, no: rNoNew }
  };
}

/** LMSR with b = poolValue / ln(2), qNo = 0, qYes = b*logit(p). */
export function lmsrState(price, poolValue) {
  const p = Math.min(1 - 1e-12, Math.max(1e-12, price));
  const b = poolValue / Math.LN2;
  const qNo = 0;
  const qYes = b * Math.log(p / (1 - p));
  const cost = b * Math.log(Math.exp(qYes / b) + Math.exp(qNo / b));
  return { price: p, b, qYes, qNo, cost, poolValue };
}

export function lmsrBuyYes(price, poolValue, amount) {
  const before = lmsrState(price, poolValue);
  const ratio = Math.exp((before.qNo - before.qYes) / before.b);
  const shares = before.b * Math.log(Math.exp(amount / before.b) * (1 + ratio) - ratio);
  const qYesNew = before.qYes + shares;
  const expYes = Math.exp(qYesNew / before.b);
  const expNo = Math.exp(before.qNo / before.b);
  const priceAfter = expYes / (expYes + expNo);
  return {
    yesOut: Math.max(0, shares),
    avgPrice: shares > 0 ? amount / shares : null,
    priceBefore: before.price,
    priceAfter,
    priceImpactPct: ((priceAfter - before.price) / before.price) * 100,
    b: before.b
  };
}

export function lvrProfile(price, liquidity, tauDays, totalDays, steps = 19) {
  const staticLvr = liquidity * phi(phiInv(price)) / (2 * tauDays);
  const peak = liquidity * phi(0) / (2 * tauDays);
  const dynamicScale = totalDays > 0 ? Math.sqrt(Math.max(0, tauDays) / totalDays) : 0;
  const points = [];
  for (let i = 0; i < steps; i += 1) {
    const p = 0.05 + (0.9 * i) / (steps - 1);
    const u = phiInv(p);
    const value = liquidity * phi(u);
    const normalized = peak > 0 ? (value / (2 * tauDays)) / peak : 0;
    points.push({
      p: Number(p.toFixed(4)),
      u: Number(u.toFixed(6)),
      poolValueUsd: Number(value.toFixed(2)),
      staticLvrUsdPerDay: Number((value / (2 * tauDays)).toFixed(2)),
      dynamicLvrUsdPerDay: Number(((value / (2 * tauDays)) * dynamicScale).toFixed(2)),
      normalizedLvr: Number(normalized.toFixed(6))
    });
  }
  return {
    tauDays,
    totalDays,
    dynamicScale,
    peakLvrUsdPerDay: Number(peak.toFixed(2)),
    staticLvrPerDollarPerDay: Number((1 / (2 * tauDays)).toFixed(8)),
    points
  };
}

const TRADE_SIZES = [100, 250, 500, 1000, 2500, 5000, 10000, 25000];

export function computePmammQuote(params = {}) {
  const started = performance.now();
  const elapsed = () => Number((performance.now() - started).toFixed(3));
  // Deterministic work counter: every quote solves 8 matrix trades + 1 target
  // trade by 80-step bisection, plus 19 LVR points (each with one phiInv).
  let mathOps = 0;
  const solve = (fn) => {
    mathOps += 80;
    return fn();
  };
  const p = params.p;
  const L = params.L;
  const tradeUsd = params.tradeUsd;
  const tauDays = params.tauDays;
  const totalDays = params.totalDays;

  const staticState = pmAmmState(p, L);
  const dynamicL = L * Math.sqrt(Math.max(0, tauDays) / totalDays);
  const dynamicState = pmAmmState(p, dynamicL);
  const trades = TRADE_SIZES.map((size) => {
    const pm = solve(() => buyYes(p, L, size));
    const cp = cpmmBuyYes(p, staticState.poolValue, size);
    const lm = lmsrBuyYes(p, staticState.poolValue, size);
    return {
      tradeUsd: size,
      pmAmm: {
        yesOut: Number(pm.yesOut.toFixed(6)),
        avgPrice: Number(pm.avgPrice.toFixed(6)),
        priceAfter: Number(pm.priceAfter.toFixed(6)),
        priceImpactPct: Number(pm.priceImpactPct.toFixed(4)),
        invariantResidual: Number(pm.invariantResidual.toExponential(3))
      },
      cpmm: {
        yesOut: Number(cp.yesOut.toFixed(6)),
        avgPrice: cp.avgPrice === null ? null : Number(cp.avgPrice.toFixed(6)),
        priceAfter: Number(cp.priceAfter.toFixed(6)),
        priceImpactPct: Number(cp.priceImpactPct.toFixed(4))
      },
      lmsr: {
        yesOut: Number(lm.yesOut.toFixed(6)),
        avgPrice: lm.avgPrice === null ? null : Number(lm.avgPrice.toFixed(6)),
        priceAfter: Number(lm.priceAfter.toFixed(6)),
        priceImpactPct: Number(lm.priceImpactPct.toFixed(4)),
        b: Number(lm.b.toFixed(2))
      },
      pmAmmEdgeVsCpmmYes: Number((pm.yesOut - cp.yesOut).toFixed(6)),
      pmAmmEdgeVsLmsrYes: Number((pm.yesOut - lm.yesOut).toFixed(6))
    };
  });

  const target = solve(() => buyYes(p, L, tradeUsd));
  const lvr = lvrProfile(p, L, tauDays, totalDays);
  mathOps += lvr.points.length;

  return {
    preview: Boolean(params.preview),
    engine: 'paradigm-pm-amm/static+dynamic',
    params: { p, L, tradeUsd, tauDays, totalDays },
    invariant: '(y-x)*Phi((y-x)/L) + L*phi((y-x)/L) - y = 0',
    pool: {
      static: {
        liquidity: L,
        u: Number(staticState.u.toFixed(8)),
        reserveYes: Number(staticState.x.toFixed(6)),
        reserveNo: Number(staticState.y.toFixed(6)),
        poolValueUsd: Number(staticState.poolValue.toFixed(6)),
        invariantResidual: Number(staticState.invariant.toExponential(3))
      },
      dynamic: {
        liquidity: Number(dynamicL.toFixed(6)),
        scale: Number((dynamicL / L).toFixed(8)),
        reserveYes: Number(dynamicState.x.toFixed(6)),
        reserveNo: Number(dynamicState.y.toFixed(6)),
        poolValueUsd: Number(dynamicState.poolValue.toFixed(6))
      }
    },
    targetTrade: {
      side: 'YES',
      tradeUsd,
      yesOut: Number(target.yesOut.toFixed(6)),
      avgPrice: Number(target.avgPrice.toFixed(6)),
      priceBefore: Number(target.priceBefore.toFixed(6)),
      priceAfter: Number(target.priceAfter.toFixed(6)),
      priceImpactPct: Number(target.priceImpactPct.toFixed(4)),
      invariantResidual: Number(target.invariantResidual.toExponential(3))
    },
    matrix: trades,
    lvr: {
      model: 'V(P)/(2*(T-t)); dynamic L_t = L0*sqrt((T-t)/T)',
      peakLvrUsdPerDay: lvr.peakLvrUsdPerDay,
      staticLvrPerDollarPerDay: lvr.staticLvrPerDollarPerDay,
      dynamicScale: Number(lvr.dynamicScale.toFixed(8)),
      points: lvr.points
    },
    computeMs: elapsed(),
    mathOps,
    timingNote:
      'Pure CPU, zero I/O. Cloudflare Workers freezes performance.now() during synchronous execution, so computeMs may read 0 in production; scripts/bench-pmamm.mjs measures the same code on Node.'
  };
}
