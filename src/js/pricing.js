// Black-Scholes/76 pricing, Greeks, fees, structure classifiers, exact USD bounds & retail vanilla twin

function normalPdf(x) { return 0.3989422804014327 * Math.exp(-0.5 * x * x); }
function normalCdf(value) {
  const absolute = Math.abs(value);
  const t = 1 / (1 + 0.2316419 * absolute);
  const density = 0.3989422804014327 * Math.exp(-0.5 * absolute * absolute);
  const probability = 1 - density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return value >= 0 ? probability : 1 - probability;
}
function calculateOptionValue(forwardOrSpot, strike, type, yearsRemaining, volatility) {
  const intrinsic = type === 'Call' ? Math.max(0, forwardOrSpot - strike) : Math.max(0, strike - forwardOrSpot);
  if (yearsRemaining <= 0 || volatility <= 0 || forwardOrSpot <= 0 || strike <= 0) return intrinsic;
  const deviation = volatility * Math.sqrt(yearsRemaining);
  const d1 = (Math.log(forwardOrSpot / strike) + 0.5 * volatility * volatility * yearsRemaining) / deviation;
  const d2 = d1 - deviation;
  return type === 'Call' ? forwardOrSpot * normalCdf(d1) - strike * normalCdf(d2) : strike * normalCdf(-d2) - forwardOrSpot * normalCdf(-d1);
}
function calculateOptionGreeks(forwardOrSpot, strike, type, years, ivDecimal) {
  if (years <= 1e-5 || ivDecimal <= 0 || forwardOrSpot <= 0 || strike <= 0) {
    return { delta: type === 'Call' ? (forwardOrSpot > strike ? 1 : 0) : (forwardOrSpot < strike ? -1 : 0), gamma: 0, thetaDayUsd: 0, vegaPctUsd: 0 };
  }
  const sqrtT = Math.sqrt(years);
  const d1 = (Math.log(forwardOrSpot / strike) + 0.5 * ivDecimal * ivDecimal * years) / (ivDecimal * sqrtT);
  const pdfD1 = normalPdf(d1);
  return {
    delta: type === 'Call' ? normalCdf(d1) : normalCdf(d1) - 1,
    gamma: pdfD1 / (forwardOrSpot * ivDecimal * sqrtT),
    thetaDayUsd: (-(forwardOrSpot * pdfD1 * ivDecimal) / (2 * sqrtT)) / 365.25,
    vegaPctUsd: forwardOrSpot * pdfD1 * sqrtT * 0.01
  };
}

function computeDeribitComboFeeUsd(legs, spotUsd, customPricesUsd = null) {
  if (!legs || !legs.length || !spotUsd || spotUsd <= 0) return 0;
  const optFees = [];
  let futFees = 0;
  legs.forEach((l, idx) => {
    if (l.isFuture) {
      const notionalUsd = l.usdNotional || (l.size * (l.entryPriceUsd || spotUsd));
      futFees += notionalUsd * 0.0005; // Deribit 5 bps perp taker fee
      return;
    }
    const pxUsd = customPricesUsd && customPricesUsd[idx] != null ? customPricesUsd[idx] : (l.entryPriceUsd || l.entryPrice * spotUsd);
    const pxBtc = pxUsd / spotUsd;
    optFees.push(Math.min(0.0003, 0.125 * Math.max(0, pxBtc)) * l.size * spotUsd);
  });
  let optTotal = 0;
  if (optFees.length >= 2) {
    const maxFee = Math.max(...optFees);
    optTotal = maxFee + 0.5 * (optFees.reduce((a, b) => a + b, 0) - maxFee);
  } else if (optFees.length === 1) optTotal = optFees[0];
  return optTotal + futFees;
}

// Evaluate USD PnL of a Future / Perpetual leg at spot S
function evaluateFutureLegPnlUsd(leg, spotS, polaritySign = 1, perpModel = 'linear', customEntryUsd = null) {
  const entryUsd = customEntryUsd != null ? customEntryUsd : (leg.entryPriceUsd || spotS);
  if (!entryUsd || entryUsd <= 0 || spotS <= 0) return 0;
  const whaleSign = leg.side === 'buy' ? 1 : -1;
  const effSign = whaleSign * polaritySign;
  if (perpModel === 'inverse') {
    // Deribit Inverse Coin-Margined PnL in BTC = NotionalUSD * (1/Entry - 1/S) -> * S in USD = NotionalUSD * (S/Entry - 1)
    const notional = leg.usdNotional || (leg.size * entryUsd);
    const pnlBtc = effSign * notional * (1.0 / entryUsd - 1.0 / spotS);
    return pnlBtc * spotS;
  }
  // Linear BTC-equivalent qty = NotionalUSD / EntryUSD = leg.size
  return effSign * (spotS - entryUsd) * leg.size;
}

function classifySingleExpiryStructure(optLegs) {
  if (!optLegs || optLegs.length === 0) return 'Unknown';
  const calls = optLegs.filter(l => l.type === 'Call'), puts = optLegs.filter(l => l.type === 'Put');
  const netC = calls.reduce((s, l) => s + (l.side === 'buy' ? 1 : -1) * l.size, 0);
  const netP = puts.reduce((s, l) => s + (l.side === 'buy' ? 1 : -1) * l.size, 0);
  if (optLegs.length === 1) return optLegs[0].side === 'buy' ? 'Long ' + optLegs[0].type : 'Short Naked ' + optLegs[0].type;
  if (optLegs.length === 2) {
    if (calls.length === 2 && Math.abs(netC) < 1e-6) {
      const longLeg = calls.find(c => c.side === 'buy'), shortLeg = calls.find(c => c.side === 'sell');
      if (longLeg && shortLeg) return longLeg.strike < shortLeg.strike ? 'Bull Call Spread' : 'Bear Call Credit Spread';
    }
    if (puts.length === 2 && Math.abs(netP) < 1e-6) {
      const longLeg = puts.find(p => p.side === 'buy'), shortLeg = puts.find(p => p.side === 'sell');
      if (longLeg && shortLeg) return longLeg.strike > shortLeg.strike ? 'Bear Put Spread' : 'Bull Put Credit Spread';
    }
    if (calls.length === 1 && puts.length === 1 && Math.abs(calls[0].size - puts[0].size) < 1e-6) {
      if (calls[0].side === 'buy' && puts[0].side === 'buy') return calls[0].strike === puts[0].strike ? 'Long Straddle' : 'Long Strangle';
      if (calls[0].side === 'sell' && puts[0].side === 'sell') return 'Short Straddle / Strangle';
      return 'Risk Reversal';
    }
    return (netC + netP) > 1e-6 ? 'Ratio Backspread (2-Leg Long Wings)' : 'Ratio Frontspread (2-Leg Short Wings)';
  }
  if (optLegs.length === 3 && (calls.length === 3 || puts.length === 3) && Math.abs(netC + netP) < 1e-6) return 'Butterfly';
  if (optLegs.length === 4 && calls.length === 2 && puts.length === 2 && Math.abs(netC) < 1e-6 && Math.abs(netP) < 1e-6) {
    const pLong = puts.find(p => p.side === 'buy'), pShort = puts.find(p => p.side === 'sell');
    const cLong = calls.find(c => c.side === 'buy'), cShort = calls.find(c => c.side === 'sell');
    if (pLong && pShort && cLong && cShort) {
      if (pLong.strike < pShort.strike && cShort.strike < cLong.strike) return 'Iron Condor / Iron Fly (Range)';
      if (pShort.strike < pLong.strike && cLong.strike < cShort.strike) return 'Reverse Iron Condor (Breakout)';
    }
    return '4-Leg Box / Balanced Combo';
  }
  return 'Other / Multi-Leg Ratio';
}

function classifySyntheticOrVanillaStructure(allLegs, entrySpot, entryDte) {
  const optLegs = allLegs.filter(l => !l.isFuture);
  const futLegs = allLegs.filter(l => l.isFuture);
  const expiries = new Set(optLegs.map(l => l.expiry));
  let baseOpt = 'Unknown';
  if (expiries.size > 1) {
    const byExp = new Map();
    optLegs.forEach(l => { if (!byExp.has(l.expiry)) byExp.set(l.expiry, []); byExp.get(l.expiry).push(l); });
    const multiCount = [...byExp.values()].filter(arr => arr.length >= 2).length;
    baseOpt = multiCount >= 2 ? 'Multi-Expiry Combo' : 'Calendar / Diagonal';
  } else {
    baseOpt = classifySingleExpiryStructure(optLegs);
  }

  if (futLegs.length === 0) return { strategyName: baseOpt, baseOptStrategy: baseOpt, hedgeRole: 'NONE', netOptDelta: 0, netFutDelta: 0 };

  const years = Math.max(1 / 365.25, (entryDte || 7) / 365.25);
  let optDeltaBtc = 0;
  optLegs.forEach(l => {
    const g = calculateOptionGreeks(entrySpot || l.strike, l.strike, l.type, years, 0.50);
    optDeltaBtc += (l.side === 'buy' ? 1 : -1) * l.size * g.delta;
  });
  const futDeltaBtc = futLegs.reduce((s, f) => s + (f.side === 'buy' ? 1 : -1) * f.size, 0);
  const optTotQty = optLegs.reduce((s, l) => s + l.size, 0) || 1;
  const hedgeRatio = Math.abs(futDeltaBtc) / optTotQty;

  // Tiny residual delta hedge (<8% of contract size) keeps base structure name unless single-leg
  const opposesDelta = (optDeltaBtc * futDeltaBtc) < -1e-6;
  if (!opposesDelta && Math.abs(futDeltaBtc) > 0.08 * optTotQty) {
    return { strategyName: 'Delta-Stacked Directional', baseOptStrategy: baseOpt, hedgeRole: 'DELTA_STACKED', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  }

  if (expiries.size > 1) {
    return { strategyName: baseOpt === 'Calendar / Diagonal' ? 'DH Calendar / Diagonal' : 'DH Multi-Expiry Combo', baseOptStrategy: baseOpt, hedgeRole: 'DELTA_HEDGED', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  }
  if (baseOpt === 'Long Call') {
    return { strategyName: hedgeRatio >= 0.85 ? 'Covered / Married Short Perp + Call' : 'DH Long Call (Synth Straddle)', baseOptStrategy: baseOpt, hedgeRole: 'SYNTH_LONG_VOL', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  }
  if (baseOpt === 'Long Put') {
    return { strategyName: hedgeRatio >= 0.85 ? 'Protective Put / Married Perp' : 'DH Long Put (Synth Straddle)', baseOptStrategy: baseOpt, hedgeRole: 'SYNTH_LONG_VOL', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  }
  if (baseOpt === 'Short Naked Call') {
    return { strategyName: hedgeRatio >= 0.85 ? 'Covered Call / Short Put + Perp' : 'DH Short Call (Synth Short Straddle)', baseOptStrategy: baseOpt, hedgeRole: 'SYNTH_SHORT_VOL', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  }
  if (baseOpt === 'Short Naked Put') {
    return { strategyName: hedgeRatio >= 0.85 ? 'Covered Call / Short Put + Perp' : 'DH Short Put (Synth Short Straddle)', baseOptStrategy: baseOpt, hedgeRole: 'SYNTH_SHORT_VOL', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  }
  if (baseOpt === 'Long Straddle' || baseOpt === 'Long Strangle') return { strategyName: 'DH Long Straddle / Strangle', baseOptStrategy: baseOpt, hedgeRole: 'SYNTH_LONG_VOL', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  if (baseOpt === 'Short Straddle / Strangle') return { strategyName: 'DH Short Straddle / Strangle', baseOptStrategy: baseOpt, hedgeRole: 'SYNTH_SHORT_VOL', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  if (baseOpt === 'Risk Reversal') return { strategyName: 'DH Risk Reversal (Skew)', baseOptStrategy: baseOpt, hedgeRole: 'SKEW_ARB', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
  return { strategyName: 'DH Multi-Leg Vol Combo', baseOptStrategy: baseOpt, hedgeRole: 'DELTA_HEDGED', netOptDelta: optDeltaBtc, netFutDelta: futDeltaBtc };
}

// Exact piecewise-linear USD bounds including BOTH Option legs AND Future/Perp legs!
function computeExactUsdMetrics(legs, customPricesUsd = null, polaritySign = 1, feeDragUsd = 0, entrySpotOverride = null, perpModel = 'linear') {
  const empty = { maxRiskUsd: null, maxRewardUsd: null, rr: null, hasCappedRr: false, cappedRisk: false, uncappedUpside: false, breakevens: [], beMovePct: null };
  if (!legs || legs.length === 0) return empty;
  const optLegs = legs.filter(l => !l.isFuture);
  const expiries = new Set(optLegs.map(l => l.expiry));
  if (expiries.size > 1) {
    return computeCalendarFrontExpiryMetrics(legs, customPricesUsd, polaritySign, feeDragUsd, entrySpotOverride, perpModel);
  }

  const pricesUsd = customPricesUsd || legs.map(l => l.entryPriceUsd);
  if (pricesUsd.some(p => p == null || !Number.isFinite(p))) return empty;

  const entrySpot = entrySpotOverride || legs.find(l => l.entryIndexPrice > 0)?.entryIndexPrice || chainBook.btcSpot || optLegs[0]?.strike || 65000;
  const strikes = optLegs.map(l => Number(l.strike)).filter(Number.isFinite);
  const futEntries = legs.filter(l => l.isFuture).map((_, idx) => pricesUsd[idx]).filter(Number.isFinite);
  const pts = [...new Set([0.01, ...strikes, ...futEntries, entrySpot])].filter(v => v >= 0).sort((a, b) => a - b);

  const evalTotalAt = s => legs.reduce((sum, leg, i) => {
    if (leg.isFuture) return sum + evaluateFutureLegPnlUsd(leg, s, polaritySign, perpModel, pricesUsd[i]);
    const intrinsic = leg.type === 'Call' ? Math.max(0, s - leg.strike) : Math.max(0, leg.strike - s);
    const whaleSign = leg.side === 'buy' ? 1 : -1;
    return sum + (whaleSign * polaritySign) * (intrinsic - pricesUsd[i]) * leg.size;
  }, 0) - feeDragUsd;

  const pnlAt = pts.map(evalTotalAt);

  const infSlope = legs.reduce((sum, leg, i) => {
    const effSign = (leg.side === 'buy' ? 1 : -1) * polaritySign;
    if (leg.isFuture) {
      if (perpModel === 'inverse') {
        const eUsd = pricesUsd[i] || entrySpot;
        const notional = leg.usdNotional || (leg.size * eUsd);
        return sum + effSign * (notional / eUsd);
      }
      return sum + effSign * leg.size;
    }
    return leg.type === 'Call' ? sum + effSign * leg.size : sum;
  }, 0);

  const uncappedUpside = infSlope > 1e-7;
  const uncappedDownside = infSlope < -1e-7;
  const cappedRisk = !uncappedDownside;

  const minVertexPnl = Math.min(...pnlAt), maxVertexPnl = Math.max(...pnlAt);
  const maxRiskUsd = cappedRisk ? (minVertexPnl < 0 ? Math.abs(minVertexPnl) : 0) : null;
  const maxRewardUsd = !uncappedUpside ? (maxVertexPnl > 0 ? maxVertexPnl : 0) : Infinity;

  let rr = null, hasCappedRr = false;
  if (cappedRisk && maxRiskUsd != null && maxRiskUsd > 1e-6) {
    if (uncappedUpside) { rr = Infinity; hasCappedRr = false; }
    else if (maxRewardUsd > 0) { rr = maxRewardUsd / maxRiskUsd; hasCappedRr = true; }
    else { rr = 0; hasCappedRr = true; }
  }

  const roots = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const y0 = pnlAt[i], y1 = pnlAt[i + 1];
    if (Math.abs(y0) < 1e-5 && pts[i] > 1) roots.push(pts[i]);
    else if (y0 * y1 < 0) {
      const r = pts[i] - y0 * (pts[i + 1] - pts[i]) / (y1 - y0);
      if (r > 1) roots.push(r);
    }
  }
  const lastIdx = pts.length - 1;
  if (Math.abs(pnlAt[lastIdx]) < 1e-5 && pts[lastIdx] > 1) roots.push(pts[lastIdx]);
  else if (pnlAt[lastIdx] * infSlope < 0) {
    const r = pts[lastIdx] - pnlAt[lastIdx] / infSlope;
    if (r > 1) roots.push(r);
  }

  const uniqRoots = [...new Set(roots.map(r => Math.round(r)))].filter(r => r > 10).sort((a, b) => a - b);
  let beMovePct = null;
  if (uniqRoots.length > 0 && entrySpot > 0) {
    const distSum = uniqRoots.reduce((acc, r) => acc + (Math.abs(r - entrySpot) / entrySpot) * 100.0, 0);
    beMovePct = distSum / uniqRoots.length;
  }
  return { maxRiskUsd, maxRewardUsd, rr, hasCappedRr, cappedRisk, uncappedUpside, breakevens: uniqRoots, beMovePct };
}

// Solve implied volatility from USD option price so Delta-Removed payoff has zero jump at Entry Spot
function invertOptionImpliedVol(targetUsd, spot, strike, years, type) {
  if (years <= 1e-5 || spot <= 0 || strike <= 0 || targetUsd <= 0) return 0.50;
  const intrinsic = type === 'Call' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  if (targetUsd <= intrinsic + 0.5) return 0.20;
  let lo = 0.05, hi = 4.00;
  for (let i = 0; i < 24; i++) {
    const mid = 0.5 * (lo + hi);
    if (calculateOptionValue(spot, strike, type, years, mid) > targetUsd) hi = mid;
    else lo = mid;
  }
  return 0.5 * (lo + hi);
}

// Pure Volatility / Delta-Removed Equation: subtracts Black-76 Delta * (S - S_ref) leaving pure Gamma + Theta
function evaluateDeltaRemovedOptionPnlUsd(optLegs, spotS, evalTs, refSpot, polaritySign = 1, useLiveBasis = false, ivOverridePct = null) {
  if (!optLegs || !optLegs.length || !refSpot || refSpot <= 0) return 0;
  const now = Date.now();
  return optLegs.reduce((tot, leg) => {
    const expMs = parseExpiryToDate(leg.expiry).getTime();
    const remYears = Math.max(1 / 365.25, (expMs - now) / (365.25 * 86400000));
    const alpha = evalTs <= now ? 0 : Math.min(1.0, Math.max(0.0, (evalTs - now) / Math.max(3600000, expMs - now)));
    const costUsd = (useLiveBasis && leg.currentPriceUsd != null) ? leg.currentPriceUsd : (leg.entryPriceUsd != null ? leg.entryPriceUsd : leg.entryPrice * refSpot);
    const solvedIv = ivOverridePct != null ? (ivOverridePct / 100.0) : invertOptionImpliedVol(costUsd, refSpot, leg.strike, remYears, leg.type);

    // Effective gamma horizon preserves dynamic re-hedging convexity through expiry
    const gammaYears = remYears * Math.max(0.22, 1.0 - 0.62 * alpha);
    const vAtS = calculateOptionValue(spotS, leg.strike, leg.type, gammaYears, solvedIv);
    const vAtRef = calculateOptionValue(refSpot, leg.strike, leg.type, gammaYears, solvedIv);
    const gRef = calculateOptionGreeks(refSpot, leg.strike, leg.type, gammaYears, solvedIv);

    // Convexity gain (>= 0 on BOTH upside & downside) minus elapsed Theta decay (= 1-sigma breakeven)
    const convexityUsd = (vAtS - vAtRef) - gRef.delta * (spotS - refSpot);
    const oneSigmaMove = refSpot * solvedIv * Math.sqrt(remYears);
    const fullThetaBleed = 0.5 * gRef.gamma * oneSigmaMove * oneSigmaMove;
    const effSign = (leg.side === 'buy' ? 1 : -1) * polaritySign;
    return tot + effSign * (convexityUsd - alpha * fullThetaBleed) * leg.size;
  }, 0);
}

// Build Retail Vanilla Twin (Straddle / Strangle) matching volatility direction & live Ask/Bid USD quotes
function buildRetailVanillaTwin(strategy, polaritySign = 1) {
  const optLegs = strategy.legs.filter(l => !l.isFuture);
  if (!optLegs.length) return null;
  const expiry = optLegs[0].expiry, asset = optLegs[0].asset;
  const liveSpot = (asset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot) || strategy.btcPriceAtEntry || optLegs[0].strike;
  const anchorStrike = optLegs[0].strike;

  const whaleIsShortVol = strategy.hedgeRole === 'SYNTH_SHORT_VOL' || String(strategy.strategyName || '').includes('Short');
  const netVolSign = (whaleIsShortVol ? -1 : 1) * polaritySign;
  const vanillaSide = netVolSign >= 0 ? 'buy' : 'sell';

  const prefix = asset + '-' + expiry + '-';
  const strikesMap = new Map();
  Object.entries(chainBook.items).forEach(([inst, bk]) => {
    if (!inst.startsWith(prefix)) return;
    const m = inst.match(/-(\d+)-([CP])$/);
    if (!m) return;
    const k = parseInt(m[1], 10), t = m[2];
    if (!strikesMap.has(k)) strikesMap.set(k, {});
    strikesMap.get(k)[t] = { inst, book: bk };
  });

  const availStrikes = [...strikesMap.keys()].sort((a, b) => a - b);
  const distPct = Math.abs(anchorStrike - liveSpot) / liveSpot * 100.0;
  const style = v2Settings.dhVanillaStyle || 'AUTO';
  const wantStraddle = style === 'STRADDLE' || (style === 'AUTO' && distPct < 2.0);

  let callStrike = anchorStrike, putStrike = anchorStrike;
  if (availStrikes.length > 0) {
    const closestTo = target => availStrikes.reduce((best, k) => Math.abs(k - target) < Math.abs(best - target) ? k : best, availStrikes[0]);
    if (wantStraddle) {
      callStrike = putStrike = closestTo(liveSpot);
    } else {
      const offset = Math.max(liveSpot * 0.03, Math.abs(anchorStrike - liveSpot));
      callStrike = closestTo(liveSpot + offset);
      putStrike = closestTo(liveSpot - offset);
      if (callStrike <= putStrike) {
        callStrike = closestTo(liveSpot * 1.03);
        putStrike = closestTo(liveSpot * 0.97);
      }
    }
  } else if (!wantStraddle) {
    const step = asset === 'ETH' ? 100 : 1000;
    const offset = Math.max(step, Math.round(Math.max(liveSpot * 0.03, Math.abs(anchorStrike - liveSpot)) / step) * step);
    callStrike = Math.round((liveSpot + offset) / step) * step;
    putStrike = Math.round((liveSpot - offset) / step) * step;
  }

  const callInst = asset + '-' + expiry + '-' + callStrike + '-C';
  const putInst = asset + '-' + expiry + '-' + putStrike + '-P';
  const cBook = chainBook.items[callInst], pBook = chainBook.items[putInst];
  const yrs = Math.max(1 / 365.25, (strategy.dte || strategy.entryDte || 7) / 365.25);
  const ivDec = ((strategy.liveAvgIv || chainBook.atmIv || DEFAULT_PAYOFF_IV) / 100);

  const cTheoBtc = calculateOptionValue(liveSpot, callStrike, 'Call', yrs, ivDec) / liveSpot;
  const pTheoBtc = calculateOptionValue(liveSpot, putStrike, 'Put', yrs, ivDec) / liveSpot;
  const cQuoteBtc = (vanillaSide === 'buy' ? cBook?.askPrice : cBook?.bidPrice) || cTheoBtc;
  const pQuoteBtc = (vanillaSide === 'buy' ? pBook?.askPrice : pBook?.bidPrice) || pTheoBtc;
  const qSideTag = vanillaSide === 'buy' ? 'Ask' : 'Bid';

  const twinLegs = [
    { instrument: callInst, asset, strike: callStrike, expiry, dateKey: optLegs[0].dateKey || '', expMs: optLegs[0].expMs || 0, type: 'Call', side: vanillaSide, size: 1, entryPrice: cQuoteBtc, entryPriceUsd: cQuoteBtc * liveSpot, currentPrice: cQuoteBtc, currentPriceUsd: cQuoteBtc * liveSpot, quoteSideUsed: qSideTag, openInterest: cBook?.openInterest ?? null, entryIndexPrice: liveSpot, isFuture: false, checked: true },
    { instrument: putInst, asset, strike: putStrike, expiry, dateKey: optLegs[0].dateKey || '', expMs: optLegs[0].expMs || 0, type: 'Put', side: vanillaSide, size: 1, entryPrice: pQuoteBtc, entryPriceUsd: pQuoteBtc * liveSpot, currentPrice: pQuoteBtc, currentPriceUsd: pQuoteBtc * liveSpot, quoteSideUsed: qSideTag, openInterest: pBook?.openInterest ?? null, entryIndexPrice: liveSpot, isFuture: false, checked: true }
  ];
  const fee1 = computeDeribitComboFeeUsd(twinLegs, liveSpot);
  const m = computeExactUsdMetrics(twinLegs, null, 1, fee1, liveSpot, 'linear');
  const verb = vanillaSide.toUpperCase();
  const label = callStrike === putStrike
    ? verb + ' Vanilla ATM Straddle ' + fmtUsd(callStrike, 0) + ' (' + expiry + ')'
    : verb + ' Vanilla Strangle ' + fmtUsd(putStrike, 0) + 'P / ' + fmtUsd(callStrike, 0) + 'C (' + expiry + ')';
  return { label, vanillaSide, callInst, putInst, callStrike, putStrike, expiry, unitCostUsd: (cQuoteBtc + pQuoteBtc) * liveSpot, metrics: m, legs: twinLegs };
}

function getMultiExpiryBreakdown(legs) {
  const optLegs = (legs || []).filter(l => !l.isFuture);
  if (!optLegs.length) return [];
  const byExp = new Map();
  optLegs.forEach(l => { if (!byExp.has(l.expiry)) byExp.set(l.expiry, []); byExp.get(l.expiry).push(l); });
  if (byExp.size <= 1) return [];
  return [...byExp.entries()]
    .sort((a, b) => parseExpiryToDate(a[0]) - parseExpiryToDate(b[0]))
    .map(([exp, expLegs]) => ({ expiry: exp, structure: classifySingleExpiryStructure(expLegs), legCount: expLegs.length }));
}


// === V4.2 True Black-76 Forward Curve, Multi-Expiry Epoch Auto-Settlement & Insider Engine ===

function getForwardPriceForExpiry(spotS, expiryStr, evalTsMs = null, asset = null, refSpotOverride = null) {
  if (!spotS || spotS <= 0 || !expiryStr || expiryStr === 'PERP' || expiryStr === 'FUT') return spotS;
  const expMs = parseExpiryToDate(expiryStr).getTime();
  const refNow = evalTsMs != null ? evalTsMs : Date.now();
  const remYears = (expMs - refNow) / (365.25 * 86400000);
  if (remYears <= 1e-6) return spotS;

  const cur = asset || selectedAsset || 'BTC';
  const fwdMap = chainBook.forwards || {};
  const liveFwd = fwdMap[cur + ':' + expiryStr] || fwdMap[expiryStr] || null;
  const liveSpotAnchor = (cur === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot) || refSpotOverride || spotS;
  const nowYears = Math.max(1 / 365.25, (expMs - Date.now()) / (365.25 * 86400000));

  if (liveFwd != null && liveFwd > 0 && liveSpotAnchor > 0 && expMs > Date.now() + 60000) {
    const rawBasisRate = Math.log(liveFwd / liveSpotAnchor) / nowYears;
    const clampedBasis = Math.max(-0.35, Math.min(0.45, rawBasisRate));
    return spotS * Math.exp(clampedBasis * remYears);
  }
  return spotS;
}

function solveLegImpliedVolDecimal(leg, refSpot, fallbackIvPct = DEFAULT_PAYOFF_IV, useLiveBasis = false, baseTsMs = null) {
  if (leg.markIv != null && leg.markIv > 5 && leg.markIv < 300) return leg.markIv / 100.0;
  const expMs = parseExpiryToDate(leg.expiry).getTime();
  const nowRef = baseTsMs != null ? baseTsMs : Date.now();
  const remYears = Math.max(1 / 365.25, (expMs - nowRef) / (365.25 * 86400000));
  const costUsd = (useLiveBasis && leg.currentPriceUsd != null) ? leg.currentPriceUsd : (leg.entryPriceUsd != null ? leg.entryPriceUsd : (leg.entryPrice || 0) * refSpot);
  if (costUsd > 0 && refSpot > 0) {
    const fwd0 = getForwardPriceForExpiry(refSpot, leg.expiry, nowRef, leg.asset || selectedAsset, refSpot);
    const solved = invertOptionImpliedVol(costUsd, fwd0, leg.strike, remYears, leg.type);
    if (Number.isFinite(solved) && solved >= 0.08 && solved <= 2.5) return solved;
  }
  return (fallbackIvPct || DEFAULT_PAYOFF_IV) / 100.0;
}

function getShockedLegIvDecimal(leg, baseLegIvDec, strategy, evalTsMs, activeOptLegs) {
  const baseAvgPct = Number(strategy?.liveAvgIv || chainBook.atmIv || DEFAULT_PAYOFF_IV);
  const sliderPct = strategy?.payoffIv != null ? Number(strategy.payoffIv) : baseAvgPct;
  const shiftDec = (sliderPct - baseAvgPct) / 100.0;
  if (Math.abs(shiftDec) < 1e-5) return baseLegIvDec;

  const shockMode = strategy?.ivShockMode || 'near_more';
  if (shockMode === 'near_more' && activeOptLegs && activeOptLegs.length > 1) {
    const remYrsList = activeOptLegs.map(l => Math.max(1 / 365.25, (parseExpiryToDate(l.expiry).getTime() - evalTsMs) / (365.25 * 86400000)));
    const maxYrs = Math.max(...remYrsList, 1 / 365.25);
    const legYrs = Math.max(1 / 365.25, (parseExpiryToDate(leg.expiry).getTime() - evalTsMs) / (365.25 * 86400000));
    const weight = Math.min(2.6, Math.sqrt(maxYrs / legYrs));
    return Math.max(0.05, Math.min(3.5, baseLegIvDec + shiftDec * weight));
  }
  return Math.max(0.05, Math.min(3.5, baseLegIvDec + shiftDec));
}

function partitionMultiExpiryEpoch(legs, evalTsMs, strategy, polaritySign = 1, liveSpot = null, useLiveBasis = false) {
  const optLegs = (legs || []).filter(l => !l.isFuture);
  const futLegs = (legs || []).filter(l => l.isFuture);
  const spotRef = liveSpot || (selectedAsset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot) || strategy?.btcPriceAtEntry || optLegs[0]?.strike || 65000;

  const byExp = new Map();
  optLegs.forEach(l => {
    const expMs = parseExpiryToDate(l.expiry).getTime();
    if (!byExp.has(l.expiry)) byExp.set(l.expiry, { expiry: l.expiry, expMs, dateKey: l.dateKey || parseExpiryToDateKey(l.expiry), legs: [] });
    byExp.get(l.expiry).legs.push(l);
  });
  const sortedGroups = [...byExp.values()].sort((a, b) => a.expMs - b.expMs);

  const settledGroups = [];
  const activeGroups = [];
  sortedGroups.forEach((grp, idx) => {
    const isFinalGroup = idx === sortedGroups.length - 1;
    if (!isFinalGroup && evalTsMs > grp.expMs + 60000) settledGroups.push(grp);
    else activeGroups.push(grp);
  });

  if (!strategy.settledAssumptions) strategy.settledAssumptions = {};
  let totalSettledUsd = 0;

  const frontTentRef = sortedGroups.length > 1
    ? computeCalendarFrontExpiryMetrics(legs, null, polaritySign, 0, strategy?.btcPriceAtEntry || spotRef, strategy?.perpModel || 'linear', strategy?.liveAvgIv || chainBook.atmIv || DEFAULT_PAYOFF_IV)
    : null;

  const settledDetails = settledGroups.map(grp => {
    const delivPx = grp.dateKey ? chainBook.deliveryPrices[grp.dateKey] : null;
    let cfg = strategy.settledAssumptions[grp.expiry];
    if (!cfg || !Number.isFinite(Number(cfg.price)) || Number(cfg.price) <= 0) {
      if (delivPx != null && delivPx > 0) cfg = { mode: 'delivery', price: Number(delivPx) };
      else cfg = { mode: 'spot', price: Math.round(spotRef) };
      strategy.settledAssumptions[grp.expiry] = cfg;
    } else if (cfg.mode === 'spot' && (!delivPx || delivPx <= 0)) {
      cfg.price = Math.round(spotRef);
    }
    const settleSpot = Number(cfg.price) || Math.round(spotRef);
    const realizedUsd = grp.legs.reduce((sum, l) => {
      const entryU = (useLiveBasis && l.currentPriceUsd != null) ? l.currentPriceUsd : (l.entryPriceUsd != null ? l.entryPriceUsd : (l.entryPrice || 0) * spotRef);
      const intrinsic = l.type === 'Call' ? Math.max(0, settleSpot - l.strike) : Math.max(0, l.strike - settleSpot);
      const effSign = (l.side === 'buy' ? 1 : -1) * polaritySign;
      return sum + effSign * (intrinsic - entryU) * l.size;
    }, 0);
    totalSettledUsd += realizedUsd;
    return {
      expiry: grp.expiry, expMs: grp.expMs, dateKey: grp.dateKey,
      deliveryPrice: delivPx > 0 ? Number(delivPx) : null,
      mode: cfg.mode, settleSpot, realizedUsd, legCount: grp.legs.length,
      peakSpot: frontTentRef?.peakSpot || grp.legs[0]?.strike || Math.round(spotRef),
      beLow: frontTentRef?.breakevens?.[0] || null,
      beHigh: (frontTentRef?.breakevens?.length > 1) ? frontTentRef.breakevens[frontTentRef.breakevens.length - 1] : null
    };
  });

  const activeOptLegs = activeGroups.flatMap(g => g.legs);
  const activeAllLegs = activeOptLegs.concat(futLegs);
  const targetGroup = activeGroups[0] || sortedGroups[sortedGroups.length - 1] || null;
  const targetExpiryMs = targetGroup ? targetGroup.expMs : (evalTsMs + 7 * 86400000);
  const targetExpiryLabel = targetGroup ? targetGroup.expiry : 'EXP';

  return {
    sortedGroups, settledGroups, settledDetails, totalSettledUsd,
    activeOptLegs, activeAllLegs, targetExpiryMs, targetExpiryLabel,
    hasMultipleExpiries: sortedGroups.length > 1,
    hasDetachedLegs: settledDetails.length > 0
  };
}

function computeEpochTargetMetrics(epoch, strategy, polaritySign = 1, spotRef = 65000, useLiveBasis = false, feeDragUsd = 0) {
  const empty = { maxRiskUsd: null, maxRewardUsd: null, rr: null, hasCappedRr: false, uncappedUpside: false, breakevens: [], beMovePct: null, peakSpot: null };
  const activeLegs = epoch.activeAllLegs;
  if (!activeLegs || !activeLegs.length) return empty;

  const perpModel = strategy?.perpModel || v2Settings.perpPayoffModel || 'linear';
  const targetTs = epoch.targetExpiryMs;
  const baseTs = strategy?.isSettledHistorical ? (strategy.timestamp || Date.now()) : Date.now();
  const legBaseIvs = activeLegs.map(l => l.isFuture ? 0 : solveLegImpliedVolDecimal(l, spotRef, strategy?.liveAvgIv || DEFAULT_PAYOFF_IV, useLiveBasis, baseTs));
  const legShockedIvs = activeLegs.map((l, i) => l.isFuture ? 0 : getShockedLegIvDecimal(l, legBaseIvs[i], strategy, targetTs, epoch.activeOptLegs));

  const allExpireAtTarget = epoch.activeOptLegs.every(l => Math.abs(parseExpiryToDate(l.expiry).getTime() - targetTs) <= 60000);
  let infSlope = 0;
  if (allExpireAtTarget) {
    infSlope = activeLegs.reduce((sum, l) => {
      const effSign = (l.side === 'buy' ? 1 : -1) * polaritySign;
      if (l.isFuture) return sum + effSign * l.size;
      return l.type === 'Call' ? sum + effSign * l.size : sum;
    }, 0);
  }

  const strikes = epoch.activeOptLegs.map(l => Number(l.strike)).filter(v => v > 0);
  const lo = Math.max(50, Math.min(spotRef, ...(strikes.length ? strikes : [spotRef])) * 0.25);
  const hi = Math.max(spotRef, ...(strikes.length ? strikes : [spotRef])) * 2.25;
  const steps = 260;
  const gridSet = new Set([0.01, ...strikes, Math.round(spotRef)]);
  for (let i = 0; i <= steps; i++) gridSet.add(lo + (hi - lo) * (i / steps));
  const grid = [...gridSet].filter(v => v > 0).sort((a, b) => a - b);

  const evalTargetAt = s => {
    const activeSum = activeLegs.reduce((tot, l, idx) => {
      const entryU = (useLiveBasis && l.currentPriceUsd != null) ? l.currentPriceUsd : (l.entryPriceUsd != null ? l.entryPriceUsd : (l.entryPrice || 0) * spotRef);
      if (l.isFuture) return tot + evaluateFutureLegPnlUsd(l, s, polaritySign, perpModel, entryU);
      const expMs = parseExpiryToDate(l.expiry).getTime();
      const yrs = Math.max(0, (expMs - targetTs) / (365.25 * 86400000));
      const fwdS = getForwardPriceForExpiry(s, l.expiry, targetTs, l.asset || selectedAsset, spotRef);
      const val = calculateOptionValue(fwdS, l.strike, l.type, yrs, legShockedIvs[idx]);
      return tot + ((l.side === 'buy' ? 1 : -1) * polaritySign) * (val - entryU) * l.size;
    }, 0);
    return epoch.totalSettledUsd + activeSum - feeDragUsd;
  };

  const pnls = grid.map(evalTargetAt);
  let maxReward = -Infinity, minPnl = Infinity, peakIdx = 0;
  for (let i = 0; i < pnls.length; i++) {
    if (pnls[i] > maxReward) { maxReward = pnls[i]; peakIdx = i; }
    if (pnls[i] < minPnl) minPnl = pnls[i];
  }

  const uncappedUpside = allExpireAtTarget ? (infSlope > 1e-7) : ((pnls[pnls.length - 1] - pnls[pnls.length - 2]) / (grid[grid.length - 1] - grid[grid.length - 2]) > 1e-4 && maxReward === pnls[pnls.length - 1]);
  const uncappedDownside = allExpireAtTarget && infSlope < -1e-7;
  const maxRiskUsd = !uncappedDownside ? (minPnl < 0 ? Math.abs(minPnl) : 0) : null;
  const maxRewardUsd = uncappedUpside ? Infinity : Math.max(0, maxReward);

  const roots = [];
  for (let i = 0; i < grid.length - 1; i++) {
    const y0 = pnls[i], y1 = pnls[i + 1];
    if (Math.abs(y0) < 1e-5 && grid[i] > 10) roots.push(grid[i]);
    else if (y0 * y1 < 0) roots.push(grid[i] - y0 * (grid[i + 1] - grid[i]) / (y1 - y0));
  }
  if (allExpireAtTarget && Math.abs(infSlope) > 1e-7) {
    const lastY = pnls[pnls.length - 1], lastX = grid[grid.length - 1];
    if (lastY * infSlope < 0) {
      const asymRoot = lastX - lastY / infSlope;
      if (asymRoot > 10) roots.push(asymRoot);
    }
  }
  const uniqRoots = [...new Set(roots.map(r => Math.round(r)))].filter(r => r > 10).sort((a, b) => a - b);
  let beMovePct = null;
  if (uniqRoots.length > 0 && spotRef > 0) {
    beMovePct = uniqRoots.reduce((acc, r) => acc + (Math.abs(r - spotRef) / spotRef) * 100.0, 0) / uniqRoots.length;
  }

  let rr = null, hasCappedRr = false;
  if (maxRiskUsd != null && maxRiskUsd > 1e-6) {
    if (uncappedUpside) { rr = Infinity; hasCappedRr = false; }
    else if (maxRewardUsd > 0) { rr = maxRewardUsd / maxRiskUsd; hasCappedRr = true; }
    else { rr = 0; hasCappedRr = true; }
  }
  return { maxRiskUsd, maxRewardUsd, rr, hasCappedRr, uncappedUpside, breakevens: uniqRoots, beMovePct, peakSpot: uncappedUpside ? null : Math.round(grid[peakIdx]) };
}

function computeCalendarFrontExpiryMetrics(legs, customPricesUsd = null, polaritySign = 1, feeDragUsd = 0, entrySpotOverride = null, perpModel = 'linear', fallbackIvPct = DEFAULT_PAYOFF_IV) {
  const empty = { isMultiExpiry: false, frontExpiry: null, frontExpMs: 0, maxRiskUsd: null, maxRewardUsd: null, rr: null, hasCappedRr: false, cappedRisk: false, uncappedUpside: false, breakevens: [], beMovePct: null, peakSpot: null };
  if (!legs || !legs.length) return empty;
  const optLegs = legs.filter(l => !l.isFuture);
  const expSet = new Set(optLegs.map(l => l.expiry));
  if (expSet.size <= 1) return empty;

  const pricesUsd = customPricesUsd || legs.map(l => l.entryPriceUsd);
  if (pricesUsd.some(p => p == null || !Number.isFinite(p))) return empty;

  const refSpot = entrySpotOverride || legs.find(l => l.entryIndexPrice > 0)?.entryIndexPrice || chainBook.btcSpot || optLegs[0]?.strike || 65000;
  const expDates = optLegs.map(l => ({ expiry: l.expiry, ms: parseExpiryToDate(l.expiry).getTime() })).filter(x => x.ms > 0).sort((a, b) => a.ms - b.ms);
  if (!expDates.length) return empty;
  const frontExpMs = expDates[0].ms, frontExpiry = expDates[0].expiry;

  const legIvs = legs.map(l => l.isFuture ? 0 : solveLegImpliedVolDecimal(l, refSpot, fallbackIvPct, false));
  const strikes = optLegs.map(l => Number(l.strike)).filter(Number.isFinite);
  const lo = Math.max(100, Math.min(refSpot, ...strikes) * 0.35);
  const hi = Math.max(refSpot, ...strikes) * 1.95;

  const steps = 260;
  const gridSet = new Set(strikes);
  gridSet.add(Math.round(refSpot));
  for (let i = 0; i <= steps; i++) gridSet.add(lo + (hi - lo) * (i / steps));
  const grid = [...gridSet].sort((a, b) => a - b);

  const evalAtFront = s => legs.reduce((tot, leg, idx) => {
    const entryU = pricesUsd[idx];
    if (leg.isFuture) return tot + evaluateFutureLegPnlUsd(leg, s, polaritySign, perpModel, entryU);
    const expMs = parseExpiryToDate(leg.expiry).getTime();
    const yrs = Math.max(0, (expMs - frontExpMs) / (365.25 * 86400000));
    const fwdS = getForwardPriceForExpiry(s, leg.expiry, frontExpMs, leg.asset || selectedAsset, refSpot);
    const val = calculateOptionValue(fwdS, leg.strike, leg.type, yrs, legIvs[idx]);
    return tot + ((leg.side === 'buy' ? 1 : -1) * polaritySign) * (val - entryU) * leg.size;
  }, 0) - feeDragUsd;

  const pnls = grid.map(evalAtFront);
  let maxReward = -Infinity, minPnl = Infinity, peakIdx = 0;
  for (let i = 0; i < pnls.length; i++) {
    if (pnls[i] > maxReward) { maxReward = pnls[i]; peakIdx = i; }
    if (pnls[i] < minPnl) minPnl = pnls[i];
  }

  const leftSlope = (pnls[1] - pnls[0]) / Math.max(1, grid[1] - grid[0]);
  const rightSlope = (pnls[pnls.length - 1] - pnls[pnls.length - 2]) / Math.max(1, grid[pnls.length - 1] - grid[pnls.length - 2]);
  const uncappedDown = pnls[0] < minPnl + 1 && leftSlope > 0.05 * (optLegs[0]?.size || 1);
  const uncappedTailLoss = pnls[pnls.length - 1] < minPnl + 1 && rightSlope < -0.05 * (optLegs[0]?.size || 1);
  const uncappedUpside = pnls[pnls.length - 1] >= maxReward - 1 && rightSlope > 0.05 * (optLegs[0]?.size || 1);
  const cappedRisk = !(uncappedDown || uncappedTailLoss);

  const maxRiskUsd = cappedRisk ? (minPnl < 0 ? Math.abs(minPnl) : 0) : Math.abs(minPnl);
  const maxRewardUsd = uncappedUpside ? Infinity : Math.max(0, maxReward);

  let rr = null, hasCappedRr = false;
  if (maxRiskUsd != null && maxRiskUsd > 1e-6) {
    if (uncappedUpside) { rr = Infinity; hasCappedRr = false; }
    else if (maxRewardUsd > 0) { rr = maxRewardUsd / maxRiskUsd; hasCappedRr = cappedRisk; }
    else { rr = 0; hasCappedRr = cappedRisk; }
  }

  const roots = [];
  for (let i = 0; i < grid.length - 1; i++) {
    const y0 = pnls[i], y1 = pnls[i + 1];
    if (Math.abs(y0) < 1e-5) roots.push(grid[i]);
    else if (y0 * y1 < 0) roots.push(grid[i] - y0 * (grid[i + 1] - grid[i]) / (y1 - y0));
  }
  const uniqRoots = [...new Set(roots.map(r => Math.round(r)))].filter(r => r > 10).sort((a, b) => a - b);
  let beMovePct = null;
  if (uniqRoots.length > 0 && refSpot > 0) {
    beMovePct = uniqRoots.reduce((acc, r) => acc + (Math.abs(r - refSpot) / refSpot) * 100.0, 0) / uniqRoots.length;
  }

  return {
    isMultiExpiry: true, frontExpiry, frontExpMs,
    maxRiskUsd, maxRewardUsd, rr, hasCappedRr, cappedRisk, uncappedUpside,
    breakevens: uniqRoots, beMovePct, peakSpot: Math.round(grid[peakIdx])
  };
}

function computeUnifiedStrategyMetrics(legs, customPricesUsd = null, polaritySign = 1, feeDragUsd = 0, entrySpotOverride = null, perpModel = 'linear', fallbackIvPct = DEFAULT_PAYOFF_IV) {
  const optLegs = (legs || []).filter(l => !l.isFuture);
  const expSet = new Set(optLegs.map(l => l.expiry));
  if (expSet.size > 1) return computeCalendarFrontExpiryMetrics(legs, customPricesUsd, polaritySign, feeDragUsd, entrySpotOverride, perpModel, fallbackIvPct);
  const exact = computeExactUsdMetrics(legs, customPricesUsd, polaritySign, feeDragUsd, entrySpotOverride, perpModel);
  let peakSpot = null;
  if (optLegs.length > 0 && exact.maxRewardUsd !== Infinity) peakSpot = optLegs[0].strike;
  return Object.assign({ isMultiExpiry: false, frontExpiry: optLegs[0]?.expiry || null, frontExpMs: 0, peakSpot }, exact);
}

function computePlateauConvexMetrics(legs, entrySpot, ivPct = DEFAULT_PAYOFF_IV) {
  const empty = { plateauRr: 0, plateauLossUsd: null, peakProfitUsd: 0, isCreditConvex: false, hasNakedTail: false, frontExpMs: 0 };
  const optLegs = (legs || []).filter(l => !l.isFuture);
  if (optLegs.length < 2 || !entrySpot || entrySpot <= 0) return empty;
  const expTimes = optLegs.map(l => parseExpiryToDate(l.expiry).getTime()).filter(t => t > 0);
  if (!expTimes.length) return empty;
  const frontExpMs = Math.min(...expTimes);

  const legIvs = optLegs.map(l => solveLegImpliedVolDecimal(l, entrySpot, ivPct, false));
  const steps = 161, lo = entrySpot * 0.45, hi = entrySpot * 1.75, dx = (hi - lo) / (steps - 1);
  const pnls = [];
  let peak = -Infinity;
  for (let i = 0; i < steps; i++) {
    const s = lo + i * dx;
    let pnl = 0;
    optLegs.forEach((l, idx) => {
      const yrs = Math.max(0, (parseExpiryToDate(l.expiry).getTime() - frontExpMs) / (365.25 * 86400000));
      const fwdS = getForwardPriceForExpiry(s, l.expiry, frontExpMs, l.asset || selectedAsset, entrySpot);
      const valUsd = calculateOptionValue(fwdS, l.strike, l.type, yrs, legIvs[idx]);
      const costUsd = l.entryPriceUsd != null ? l.entryPriceUsd : (l.entryPrice * entrySpot);
      pnl += (l.side === 'buy' ? 1 : -1) * (valUsd - costUsd) * l.size;
    });
    pnls.push(pnl);
    if (pnl > peak) peak = pnl;
  }
  if (peak <= 0) return Object.assign({}, empty, { frontExpMs });

  const tol = Math.max(25.0, Math.abs(peak) * 0.0025);
  const flatLosses = [], flatPositive = [];
  for (let i = 1; i < steps - 1; i++) {
    const slope = Math.abs(pnls[i + 1] - pnls[i - 1]) / (2 * dx);
    if (slope * entrySpot * 0.01 <= tol) {
      if (pnls[i] < 0) flatLosses.push(Math.abs(pnls[i]));
      else flatPositive.push(pnls[i]);
    }
  }
  const minGridPnl = Math.min(...pnls);
  const edgeSlopeLeft = (pnls[2] - pnls[0]) / (2 * dx);
  const edgeSlopeRight = (pnls[steps - 1] - pnls[steps - 3]) / (2 * dx);
  const hasNakedTail = (pnls[0] < -peak * 0.25 && edgeSlopeLeft > 0.02) || (pnls[steps - 1] < -peak * 0.25 && edgeSlopeRight < -0.02);

  if (flatLosses.length === 0 && (minGridPnl >= -1.0 || flatPositive.length >= 4)) {
    return { plateauRr: 99.9, plateauLossUsd: 0, peakProfitUsd: peak, isCreditConvex: true, hasNakedTail, frontExpMs };
  }
  const plateauLoss = flatLosses.length > 0 ? Math.min(...flatLosses) : (minGridPnl < 0 ? Math.abs(minGridPnl) : 0);
  if (plateauLoss <= 1e-6) return { plateauRr: 99.9, plateauLossUsd: 0, peakProfitUsd: peak, isCreditConvex: true, hasNakedTail, frontExpMs };
  return { plateauRr: peak / plateauLoss, plateauLossUsd: plateauLoss, peakProfitUsd: peak, isCreditConvex: false, hasNakedTail, frontExpMs };
}

function buildInsiderRetailSpread(legs, entrySpot) {
  const optLegs = (legs || []).filter(l => !l.isFuture);
  if (!optLegs.length) return null;
  const frontExpMs = Math.min(...optLegs.map(l => parseExpiryToDate(l.expiry).getTime()).filter(t => t > 0));
  const frontLegs = optLegs.filter(l => parseExpiryToDate(l.expiry).getTime() === frontExpMs);
  const anchor = frontLegs.find(l => l.side === 'buy') || optLegs.find(l => l.side === 'buy') || frontLegs[0] || optLegs[0];
  const step = anchor.asset === 'ETH' ? 100 : (entrySpot >= 50000 ? 2000 : 1000);
  if (anchor.type === 'Put') {
    const capK = anchor.side === 'buy' ? Math.max(step, anchor.strike - 2 * step) : anchor.strike - 2 * step;
    return 'Capped Retail Put Spread (' + anchor.expiry + ' ' + fmtUsd(anchor.strike, 0) + '/' + fmtUsd(capK, 0) + 'P — close before 14:30 ICT front expiry)';
  }
  const capK = anchor.strike + 2 * step;
  return 'Capped Retail Call Spread (' + anchor.expiry + ' ' + fmtUsd(anchor.strike, 0) + '/' + fmtUsd(capK, 0) + 'C — close before 14:30 ICT front expiry)';
}

function evaluateSigInsider(strategyName, legs, amount, entryDte, entrySpot, ivPct = DEFAULT_PAYOFF_IV) {
  const optLegs = (legs || []).filter(l => !l.isFuture);
  const minCts = v2Settings.insiderMinCts || 150;
  const maxDte = v2Settings.insiderMaxDte || 15;
  const minRr = v2Settings.insiderMinPlatRr || 6.0;
  const plat = computePlateauConvexMetrics(legs, entrySpot, ivPct);
  if (optLegs.length < 2 || amount < minCts || entryDte <= 0 || entryDte > maxDte) return Object.assign({ isInsider: false, retailGuardNote: null }, plat);
  if (strategyName === 'Long Put' || strategyName === 'Short Naked Call' || strategyName === 'Short Naked Put') return Object.assign({ isInsider: false, retailGuardNote: null }, plat);
  const qualifies = plat.isCreditConvex || plat.plateauRr >= minRr;
  const retailGuardNote = (qualifies && (plat.hasNakedTail || new Set(optLegs.map(l => l.expiry)).size > 1)) ? buildInsiderRetailSpread(legs, entrySpot) : null;
  return Object.assign({ isInsider: qualifies, retailGuardNote }, plat);
}
