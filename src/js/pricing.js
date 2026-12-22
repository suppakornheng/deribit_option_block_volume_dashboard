// Black-Scholes/76 pricing, Greeks, fees, structure classifiers, exact USD bounds & retail vanilla twin

function normalPdf(x) { return 0.3989422804014327 * Math.exp(-0.5 * x * x); }
function normalCdf(value) {
  const absolute = Math.abs(value);
  const t = 1 / (1 + 0.2316419 * absolute);
  const density = 0.3989422804014327 * Math.exp(-0.5 * absolute * absolute);
  const probability = 1 - density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return value >= 0 ? probability : 1 - probability;
}
function calculateOptionValue(underlying, strike, type, yearsRemaining, volatility) {
  const intrinsic = type === 'Call' ? Math.max(0, underlying - strike) : Math.max(0, strike - underlying);
  if (yearsRemaining <= 0 || volatility <= 0 || underlying <= 0 || strike <= 0) return intrinsic;
  const deviation = volatility * Math.sqrt(yearsRemaining);
  const d1 = (Math.log(underlying / strike) + 0.5 * volatility * volatility * yearsRemaining) / deviation;
  const d2 = d1 - deviation;
  return type === 'Call' ? underlying * normalCdf(d1) - strike * normalCdf(d2) : strike * normalCdf(-d2) - underlying * normalCdf(-d1);
}
function calculateOptionGreeks(spot, strike, type, years, ivDecimal) {
  if (years <= 1e-5 || ivDecimal <= 0 || spot <= 0 || strike <= 0) return { delta: type === 'Call' ? (spot > strike ? 1 : 0) : (spot < strike ? -1 : 0), gamma: 0, thetaDayUsd: 0, vegaPctUsd: 0 };
  const sqrtT = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + 0.5 * ivDecimal * ivDecimal * years) / (ivDecimal * sqrtT);
  const pdfD1 = normalPdf(d1);
  return {
    delta: type === 'Call' ? normalCdf(d1) : normalCdf(d1) - 1,
    gamma: pdfD1 / (spot * ivDecimal * sqrtT),
    thetaDayUsd: (-(spot * pdfD1 * ivDecimal) / (2 * sqrtT)) / 365.25,
    vegaPctUsd: spot * pdfD1 * sqrtT * 0.01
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

// === V4 Plateau Convexity Engine & Small-Account Insider Spread Translator ===
function computePlateauConvexMetrics(legs, spotUsd, frontExpMs, cumAmount = 1, totOptCts = 1) {
  const empty = {
    valid: false, plateauType: 'NONE', flatLowUsd: null, flatHighUsd: null,
    plateauUsd: null, maxPeakUsd: null, peakSpotUsd: null, peakGainAboveFlat: 0,
    plateauRr: null, minLongOtmPct: 999, frontBreakevens: [], frontBeMovePct: null
  };
  if (!legs || !legs.length || !spotUsd || spotUsd <= 0 || !frontExpMs) return empty;
  const optLegs = legs.filter(l => !l.isFuture);
  if (!optLegs.length) return empty;

  const s0 = spotUsd;
  const loS = 0.50 * s0, hiS = 1.50 * s0, step = (hiS - loS) / 360;
  const gridSet = new Set();
  for (let i = 0; i <= 360; i++) gridSet.add(Math.round((loS + i * step) * 100) / 100);

  let minLongOtmPct = 999;
  optLegs.forEach(l => {
    if (l.strike >= 0.45 * s0 && l.strike <= 1.55 * s0) gridSet.add(l.strike);
    if (l.side === 'buy') {
      const otm = l.type === 'Call' ? ((l.strike - s0) / s0) * 100.0 : ((s0 - l.strike) / s0) * 100.0;
      if (otm < minLongOtmPct) minLongOtmPct = otm;
    }
  });

  const sGrid = [...gridSet].sort((a, b) => a - b);
  const perpModel = (v2Settings.perpPayoffModel === 'inverse') ? 'inverse' : 'linear';

  const evalFrontAt = s => legs.reduce((tot, l) => {
    const entryU = l.entryPriceUsd != null ? l.entryPriceUsd : (l.isFuture ? s0 : l.entryPrice * s0);
    if (l.isFuture) return tot + evaluateFutureLegPnlUsd(l, s, 1, perpModel, entryU);
    const legExpMs = l.expMs || parseExpiryToDate(l.expiry).getTime();
    const remYrs = Math.max(0, (legExpMs - frontExpMs) / (365.25 * 86400000));
    let valU = 0;
    if (remYrs <= 1e-7) {
      valU = l.type === 'Call' ? Math.max(0, s - l.strike) : Math.max(0, l.strike - s);
    } else {
      const ivDec = l.impliedVolDec || ((l.markIv || chainBook.atmIv || DEFAULT_PAYOFF_IV) / 100.0);
      valU = calculateOptionValue(s, l.strike, l.type, remYrs, ivDec);
    }
    return tot + (l.side === 'buy' ? 1 : -1) * (valU - entryU) * l.size;
  }, 0);

  const yGrid = sGrid.map(evalFrontAt);
  const nSeg = sGrid.length - 1;
  const slopes = [];
  let minNearSlope = Infinity;
  const refCts = Math.max(totOptCts || cumAmount || 1, 1);

  for (let i = 0; i < nSeg; i++) {
    const ds = Math.max(sGrid[i + 1] - sGrid[i], 1e-6);
    const sl = Math.abs(yGrid[i + 1] - yGrid[i]) / ds;
    slopes.push(sl);
    const mid = 0.5 * (sGrid[i] + sGrid[i + 1]);
    if (mid >= 0.82 * s0 && mid <= 1.18 * s0 && sl < minNearSlope) minNearSlope = sl;
  }

  const flatTol = Math.max(0.04 * refCts, 1e-3);
  let isFlat = slopes.map(sl => sl <= flatTol);
  if (!isFlat.some(Boolean)) {
    const relaxTol = Math.max(minNearSlope * 2.2, 0.12 * refCts);
    isFlat = slopes.map((sl, i) => {
      const mid = 0.5 * (sGrid[i] + sGrid[i + 1]);
      return mid >= 0.80 * s0 && mid <= 1.20 * s0 && sl <= relaxTol;
    });
  }

  const zones = [];
  let curStart = -1;
  for (let i = 0; i < nSeg; i++) {
    if (isFlat[i] && curStart === -1) curStart = i;
    else if (!isFlat[i] && curStart !== -1) {
      if (sGrid[i] - sGrid[curStart] >= 0.005 * s0) {
        const dist = s0 < sGrid[curStart] ? (sGrid[curStart] - s0) : (s0 > sGrid[i] ? (s0 - sGrid[i]) : 0);
        zones.push({ i0: curStart, i1: i, dist });
      }
      curStart = -1;
    }
  }
  if (curStart !== -1 && sGrid[nSeg] - sGrid[curStart] >= 0.005 * s0) {
    const dist = s0 < sGrid[curStart] ? (sGrid[curStart] - s0) : (s0 > sGrid[nSeg] ? (s0 - sGrid[nSeg]) : 0);
    zones.push({ i0: curStart, i1: nSeg, dist });
  }

  let plateauUsd = 0, flatLowUsd = s0, flatHighUsd = s0;
  if (zones.length > 0) {
    zones.sort((a, b) => a.dist - b.dist);
    const z = zones[0];
    flatLowUsd = sGrid[z.i0];
    flatHighUsd = sGrid[z.i1];
    let sumY = 0;
    for (let k = z.i0; k <= z.i1; k++) sumY += yGrid[k];
    plateauUsd = sumY / (z.i1 - z.i0 + 1);
  } else {
    let bestIdx = 0;
    for (let i = 1; i < sGrid.length; i++) {
      if (Math.abs(sGrid[i] - s0) < Math.abs(sGrid[bestIdx] - s0)) bestIdx = i;
    }
    plateauUsd = yGrid[bestIdx];
  }

  let maxPeakUsd = -Infinity, peakSpotUsd = s0;
  for (let i = 0; i < sGrid.length; i++) {
    if (sGrid[i] >= 0.65 * s0 && sGrid[i] <= 1.35 * s0 && yGrid[i] > maxPeakUsd) {
      maxPeakUsd = yGrid[i];
      peakSpotUsd = sGrid[i];
    }
  }

  const peakGainAboveFlat = maxPeakUsd - plateauUsd;
  const minConvexFloor = Math.max(25.0 * (cumAmount || 1), 250.0);
  let plateauType = 'PURE_SELLER', plateauRr = null;

  if (peakGainAboveFlat >= minConvexFloor && maxPeakUsd > 0) {
    if (plateauUsd < -1.0) {
      plateauType = 'DEBIT_FLAT_CONVEX';
      plateauRr = maxPeakUsd / Math.max(Math.abs(plateauUsd), 1.0);
    } else {
      plateauType = 'CREDIT_BONUS_CONVEX';
      const denom = Math.max(plateauUsd, Math.max(25.0 * (cumAmount || 1), 500.0));
      plateauRr = maxPeakUsd / denom;
    }
  }

  const roots = [];
  for (let i = 0; i < nSeg; i++) {
    if (yGrid[i] * yGrid[i + 1] < 0) {
      const r = sGrid[i] - yGrid[i] * (sGrid[i + 1] - sGrid[i]) / (yGrid[i + 1] - yGrid[i]);
      if (!roots.length || Math.abs(r - roots[roots.length - 1]) > 25) roots.push(Math.round(r));
    }
  }
  const frontBeMovePct = roots.length > 0
    ? roots.reduce((acc, r) => acc + (Math.abs(r - s0) / s0) * 100.0, 0) / roots.length
    : null;

  return {
    valid: true, plateauType, flatLowUsd, flatHighUsd, plateauUsd,
    maxPeakUsd, peakSpotUsd, peakGainAboveFlat, plateauRr,
    minLongOtmPct, frontBreakevens: roots, frontBeMovePct
  };
}

function buildInsiderRetailSpreadPlan(strategy) {
  if (!strategy?.plateau?.valid) return null;
  const optLegs = (strategy.legs || []).filter(l => !l.isFuture);
  if (!optLegs.length) return null;

  const frontLeg = optLegs.reduce((minL, l) => (!minL || (l.expMs || parseExpiryToDate(l.expiry).getTime()) < (minL.expMs || parseExpiryToDate(minL.expiry).getTime()) ? l : minL), null);
  const expiry = frontLeg.expiry, asset = frontLeg.asset;
  const spot = (asset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot) || strategy.btcPriceAtEntry || frontLeg.strike;
  const bearishPeak = strategy.plateau.peakSpotUsd < spot;
  const optChar = bearishPeak ? 'P' : 'C';
  const optType = bearishPeak ? 'Put' : 'Call';
  const prefix = asset + '-' + expiry + '-';

  const strikes = [];
  Object.entries(chainBook.items).forEach(([inst, bk]) => {
    if (!bk.isFuture && inst.startsWith(prefix) && inst.endsWith('-' + optChar) && bk.askPrice > 0 && bk.bidPrice > 0) {
      const k = parseInt(inst.split('-')[2], 10);
      if (Number.isFinite(k)) strikes.push(k);
    }
  });
  strikes.sort((a, b) => a - b);

  let kLong, kShort, lAskBtc, sBidBtc;
  const yrs = Math.max(1 / 365.25, (strategy.dte || strategy.entryDte || 7) / 365.25);
  const ivDec = ((strategy.liveAvgIv || chainBook.atmIv || DEFAULT_PAYOFF_IV) / 100.0);

  if (strikes.length >= 2) {
    const closest = target => strikes.reduce((best, k) => Math.abs(k - target) < Math.abs(best - target) ? k : best, strikes[0]);
    if (bearishPeak) {
      kLong = closest(spot * 0.98);
      kShort = closest(Math.max(strategy.plateau.peakSpotUsd, kLong * 0.93));
      if (kShort >= kLong) kShort = [...strikes].reverse().find(k => k < kLong) || 0;
    } else {
      kLong = closest(spot * 1.02);
      kShort = closest(Math.min(strategy.plateau.peakSpotUsd, kLong * 1.07));
      if (kShort <= kLong) kShort = strikes.find(k => k > kLong) || 0;
    }
    if (kShort && kLong && kShort !== kLong) {
      lAskBtc = chainBook.items[prefix + kLong + '-' + optChar]?.askPrice;
      sBidBtc = chainBook.items[prefix + kShort + '-' + optChar]?.bidPrice;
    }
  }

  if (!lAskBtc || !sBidBtc) {
    const step = asset === 'ETH' ? 100 : 1000;
    if (bearishPeak) {
      kLong = Math.round((spot * 0.98) / step) * step;
      kShort = Math.max(step, Math.round(Math.min(kLong - step * 2, Math.max(strategy.plateau.peakSpotUsd, spot * 0.90)) / step) * step);
    } else {
      kLong = Math.round((spot * 1.02) / step) * step;
      kShort = Math.round(Math.max(kLong + step * 2, Math.min(strategy.plateau.peakSpotUsd, spot * 1.10)) / step) * step;
    }
    lAskBtc = calculateOptionValue(spot, kLong, optType, yrs, ivDec) / spot;
    sBidBtc = calculateOptionValue(spot, kShort, optType, yrs, ivDec) / spot;
  }

  const netDebitBtc = Math.max(0.0005, lAskBtc - sBidBtc);
  const spreadLegs = [
    { instrument: prefix + kLong + '-' + optChar, asset, strike: kLong, expiry, dateKey: frontLeg.dateKey || '', expMs: frontLeg.expMs || 0, type: optType, side: 'buy', size: 1, entryPrice: lAskBtc, entryPriceUsd: lAskBtc * spot, quoteSideUsed: 'Ask', entryIndexPrice: spot, isFuture: false, checked: true },
    { instrument: prefix + kShort + '-' + optChar, asset, strike: kShort, expiry, dateKey: frontLeg.dateKey || '', expMs: frontLeg.expMs || 0, type: optType, side: 'sell', size: 1, entryPrice: sBidBtc, entryPriceUsd: sBidBtc * spot, quoteSideUsed: 'Bid', entryIndexPrice: spot, isFuture: false, checked: true }
  ];
  const m = computeExactUsdMetrics(spreadLegs, null, 1, computeDeribitComboFeeUsd(spreadLegs, spot), spot, 'linear');
  const unitCostUsd = netDebitBtc * spot;
  return {
    label: 'BUY ' + optType + ' Spread ' + fmtUsd(kLong, 0) + '/' + fmtUsd(kShort, 0) + ' (' + expiry + ')',
    expiry, unitCostUsd, minLotCostUsd: unitCostUsd * (asset === 'ETH' ? 1.0 : 0.1),
    metrics: m, legs: spreadLegs
  };
}


// Solve per-leg Black-76 implied volatility (decimal, e.g. 0.52 = 52%) from entry or live USD price
function solveLegImpliedVolDecimal(leg, refSpot, refTsMs = null, customCostUsd = null, preferLiveMarkIv = false) {
  if (!leg || leg.isFuture) return 0.50;
  if (preferLiveMarkIv && leg.markIv != null && leg.markIv > 1) {
    return Math.min(3.50, Math.max(0.05, leg.markIv / 100.0));
  }
  const spot = Number(refSpot || leg.entryIndexPrice || chainBook.btcSpot || leg.strike || 65000);
  const expMs = leg.expMs || parseExpiryToDate(leg.expiry).getTime();
  const baseTs = refTsMs != null ? refTsMs : (leg.entryTsMs || Date.now());
  const yrs = Math.max(1 / 365.25, (expMs - baseTs) / (365.25 * 86400000));
  const targetUsd = customCostUsd != null
    ? customCostUsd
    : (leg.entryPriceUsd != null ? leg.entryPriceUsd : (leg.entryPrice || 0) * spot);
  if (targetUsd > 0 && spot > 0 && leg.strike > 0) {
    const solved = invertOptionImpliedVol(targetUsd, spot, leg.strike, yrs, leg.type);
    if (Number.isFinite(solved) && solved >= 0.05 && solved <= 3.95) return solved;
  }
  if (leg.markIv != null && leg.markIv > 1) return Math.min(3.50, Math.max(0.05, leg.markIv / 100.0));
  return (chainBook.atmIv || DEFAULT_PAYOFF_IV) / 100.0;
}

// Bybit-Style Multi-Expiry / Calendar Front-Expiry Curve & Exact RR Calculator
function computeCalendarFrontExpiryMetrics(legs, customPricesUsd = null, polaritySign = 1, feeDragUsd = 0, entrySpotOverride = null, perpModel = 'linear') {
  const empty = {
    maxRiskUsd: null, maxRewardUsd: null, rr: null, hasCappedRr: false,
    cappedRisk: false, uncappedUpside: false, breakevens: [], beMovePct: null,
    isFrontExpiryMetric: true, peakSpot: null, frontExpMs: null, backExpMs: null
  };
  if (!legs || !legs.length) return empty;
  const optLegs = legs.filter(l => !l.isFuture);
  if (!optLegs.length) return empty;

  const pricesUsd = customPricesUsd || legs.map(l => l.entryPriceUsd);
  if (pricesUsd.some(p => p == null || !Number.isFinite(p))) return empty;

  const entrySpot = entrySpotOverride || legs.find(l => l.entryIndexPrice > 0)?.entryIndexPrice || chainBook.btcSpot || optLegs[0]?.strike || 65000;
  const expMsList = optLegs.map(l => l.expMs || parseExpiryToDate(l.expiry).getTime()).filter(t => t > 0);
  if (!expMsList.length) return empty;
  const frontExpMs = Math.min(...expMsList);
  const backExpMs = Math.max(...expMsList);
  const preferLiveIv = Boolean(customPricesUsd);

  const legIvs = legs.map((leg, i) => leg.isFuture ? 0 : solveLegImpliedVolDecimal(leg, entrySpot, leg.entryTsMs || Date.now(), pricesUsd[i], preferLiveIv));

  const evalAtFront = s => legs.reduce((sum, leg, i) => {
    if (leg.isFuture) return sum + evaluateFutureLegPnlUsd(leg, s, polaritySign, perpModel, pricesUsd[i]);
    const expMs = leg.expMs || parseExpiryToDate(leg.expiry).getTime();
    const remYrs = Math.max(0, (expMs - frontExpMs) / (365.25 * 86400000));
    const theoUsd = remYrs <= 1e-6
      ? (leg.type === 'Call' ? Math.max(0, s - leg.strike) : Math.max(0, leg.strike - s))
      : calculateOptionValue(s, leg.strike, leg.type, remYrs, legIvs[i]);
    const effSign = (leg.side === 'buy' ? 1 : -1) * polaritySign;
    return sum + effSign * (theoUsd - pricesUsd[i]) * leg.size;
  }, 0) - feeDragUsd;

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

  const uncappedDownsideOnUpsideTail = infSlope < -1e-7;
  const uncappedUpside = infSlope > 1e-7;
  const cappedRisk = !uncappedDownsideOnUpsideTail;

  const strikes = optLegs.map(l => Number(l.strike)).filter(v => v > 0);
  const minK = Math.min(...strikes, entrySpot);
  const maxK = Math.max(...strikes, entrySpot);
  const probeMax = Math.max(maxK * 2.25, entrySpot * 2.1);
  const gridSet = new Set([0.05, Math.max(1, minK * 0.25), Math.max(1, minK * 0.5), entrySpot, probeMax]);
  strikes.forEach(k => { gridSet.add(k); if (k > 200) { gridSet.add(k - 100); gridSet.add(k + 100); } });
  const steps = 220;
  const loScan = Math.max(10, minK * 0.35), hiScan = Math.max(loScan + 1000, maxK * 1.85);
  for (let i = 0; i <= steps; i++) gridSet.add(loScan + (hiScan - loScan) * (i / steps));
  const pts = [...gridSet].filter(v => v > 0).sort((a, b) => a - b);
  const pnlAt = pts.map(evalAtFront);

  let minPnl = Infinity, maxPnl = -Infinity, peakSpot = entrySpot;
  for (let i = 0; i < pts.length; i++) {
    if (pnlAt[i] < minPnl) minPnl = pnlAt[i];
    if (pnlAt[i] > maxPnl) { maxPnl = pnlAt[i]; peakSpot = pts[i]; }
  }

  const maxRiskUsd = cappedRisk ? (minPnl < 0 ? Math.abs(minPnl) : 0) : null;
  const maxRewardUsd = !uncappedUpside ? (maxPnl > 0 ? maxPnl : 0) : Infinity;

  let rr = null, hasCappedRr = false;
  if (cappedRisk && maxRiskUsd != null && maxRiskUsd > 1e-6) {
    if (uncappedUpside) { rr = Infinity; hasCappedRr = false; }
    else if (maxRewardUsd > 0) { rr = maxRewardUsd / maxRiskUsd; hasCappedRr = true; }
    else { rr = 0; hasCappedRr = true; }
  }

  const roots = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const y0 = pnlAt[i], y1 = pnlAt[i + 1];
    if (Math.abs(y0) < 1e-5 && pts[i] > 10) roots.push(pts[i]);
    else if (y0 * y1 < 0) {
      const r = pts[i] - y0 * (pts[i + 1] - pts[i]) / (y1 - y0);
      if (r > 10 && r < probeMax * 0.98) roots.push(r);
    }
  }
  const uniqRoots = [];
  roots.sort((a, b) => a - b).forEach(r => {
    const rounded = Math.round(r);
    if (!uniqRoots.length || Math.abs(rounded - uniqRoots[uniqRoots.length - 1]) >= (entrySpot > 5000 ? 80 : 5)) {
      uniqRoots.push(rounded);
    }
  });

  let beMovePct = null;
  if (uniqRoots.length > 0 && entrySpot > 0) {
    const distSum = uniqRoots.reduce((acc, r) => acc + (Math.abs(r - entrySpot) / entrySpot) * 100.0, 0);
    beMovePct = distSum / uniqRoots.length;
  }

  return {
    maxRiskUsd, maxRewardUsd, rr, hasCappedRr, cappedRisk, uncappedUpside,
    breakevens: uniqRoots, beMovePct, isFrontExpiryMetric: true,
    peakSpot: Math.round(peakSpot), frontExpMs, backExpMs
  };
}

// Stage 4 Plateau Convexity Engine (captures uncapped ratio/financed Calendar & Diagonal setups like #60155 & #63220)
function computePlateauConvexMetrics(legs, spot, evalTsMs = null, polaritySign = 1, customPricesUsd = null) {
  const empty = {
    plateauUsd: null, peakProfitUsd: null, peakSpot: null, plateauRr: null,
    maxLossUsd: null, netCreditUsd: 0, isFinanced: false, frontDte: 0, backDte: 0,
    breakevens: [], beMovePct: null
  };
  if (!legs || !legs.length || !spot || spot <= 0) return empty;
  const optLegs = legs.filter(l => !l.isFuture);
  if (optLegs.length < 2) return empty;

  const nowMs = evalTsMs || Date.now();
  const expList = optLegs.map(l => l.expMs || parseExpiryToDate(l.expiry).getTime()).filter(t => t > 0);
  if (!expList.length) return empty;
  const frontExpMs = Math.min(...expList), backExpMs = Math.max(...expList);
  const frontDte = Math.max(0, (frontExpMs - nowMs) / 86400000);
  const backDte = Math.max(0, (backExpMs - nowMs) / 86400000);

  let netCashUsd = 0;
  const legIvs = optLegs.map((l, idx) => {
    const entryU = customPricesUsd && customPricesUsd[idx] != null
      ? customPricesUsd[idx]
      : (l.entryPriceUsd != null ? l.entryPriceUsd : (l.entryPrice || 0) * spot);
    const effSign = (l.side === 'buy' ? 1 : -1) * polaritySign;
    netCashUsd += -effSign * entryU * l.size;
    return solveLegImpliedVolDecimal(l, spot, nowMs, entryU, Boolean(customPricesUsd));
  });

  const strikes = optLegs.map(l => l.strike).filter(k => k > 0);
  const minK = Math.min(...strikes, spot), maxK = Math.max(...strikes, spot);
  const lo = Math.max(100, minK * 0.50), hi = maxK * 1.65;
  const nGrid = 180;
  const sGrid = [], pnlCurve = [];
  let peakProfit = -Infinity, peakSpot = spot, minCurve = Infinity;

  for (let i = 0; i <= nGrid; i++) {
    const s = lo + (hi - lo) * (i / nGrid);
    let tot = 0;
    for (let j = 0; j < optLegs.length; j++) {
      const l = optLegs[j];
      const entryU = customPricesUsd && customPricesUsd[j] != null
        ? customPricesUsd[j]
        : (l.entryPriceUsd != null ? l.entryPriceUsd : (l.entryPrice || 0) * spot);
      const expMs = l.expMs || parseExpiryToDate(l.expiry).getTime();
      const remYrs = Math.max(0, (expMs - frontExpMs) / (365.25 * 86400000));
      const theo = remYrs <= 1e-6
        ? (l.type === 'Call' ? Math.max(0, s - l.strike) : Math.max(0, l.strike - s))
        : calculateOptionValue(s, l.strike, l.type, remYrs, legIvs[j]);
      const effSign = (l.side === 'buy' ? 1 : -1) * polaritySign;
      tot += effSign * (theo - entryU) * l.size;
    }
    sGrid.push(s);
    pnlCurve.push(tot);
    if (tot > peakProfit) { peakProfit = tot; peakSpot = s; }
    if (tot < minCurve) minCurve = tot;
  }

  if (peakProfit <= 0) return empty;

  const span = Math.max(1, maxK - minK);
  const eps = Math.max(10, 0.008 * peakProfit);
  const flatVals = [];
  for (let i = 1; i < nGrid; i++) {
    const dPnl = Math.abs(pnlCurve[i + 1] - pnlCurve[i - 1]);
    const dS = sGrid[i + 1] - sGrid[i - 1];
    if ((dPnl / dS) * span < eps * 2.5 && pnlCurve[i] < peakProfit * 0.55) {
      flatVals.push(pnlCurve[i]);
    }
  }
  flatVals.sort((a, b) => a - b);
  const plateauUsd = flatVals.length >= 4 ? flatVals[Math.floor(flatVals.length / 2)] : minCurve;
  const maxQty = Math.max(...optLegs.map(l => l.size), 1);
  const denomFloor = maxQty * (spot > 5000 ? 15.0 : 1.5);

  let plateauRr = null;
  if (plateauUsd < -1.0) {
    plateauRr = peakProfit / Math.max(Math.abs(plateauUsd), denomFloor);
  } else if (netCashUsd >= 0) {
    plateauRr = peakProfit / denomFloor;
  }

  return {
    plateauUsd, peakProfitUsd: peakProfit, peakSpot: Math.round(peakSpot),
    plateauRr, maxLossUsd: minCurve, netCreditUsd: netCashUsd,
    isFinanced: netCashUsd >= -250 || (plateauUsd > -denomFloor * 2),
    frontDte, backDte
  };
}
