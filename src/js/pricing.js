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
  if (expiries.size > 1) return empty;

  const pricesUsd = customPricesUsd || legs.map(l => l.entryPriceUsd);
  if (pricesUsd.some(p => p == null || !Number.isFinite(p))) return empty;

  const entrySpot = entrySpotOverride || legs.find(l => l.entryIndexPrice > 0)?.entryIndexPrice || chainBook.btcSpot || optLegs[0]?.strike || 65000;
  const strikes = optLegs.map(l => Number(l.strike)).filter(Number.isFinite);
  const futEntries = legs.filter(l => l.isFuture).map((_, idx) => pricesUsd[idx]).filter(Number.isFinite);
  // Note: both Linear USD and Deribit Inverse Perp USD PnL = Notional*(S/Entry - 1) are linear in S!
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

  // Also check S -> 0 downside bound: at S=0.01, pnlAt[0] captures finite downside (unless short inverse? No, at S->0, Notional*(S/Entry - 1) -> -Notional, finite!).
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
