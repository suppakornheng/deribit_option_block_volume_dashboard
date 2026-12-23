// Market regime calculation, 4-tier V3 sleeve classifier, sizing & net Greeks helpers

async function fetchAndComputeRegime(minTsMs = null) {
  const inst = selectedAsset === 'ETH' ? 'ETH-PERPETUAL' : 'BTC-PERPETUAL';
  const nowMs = Date.now();
  const startMs = (minTsMs ? Math.min(nowMs, minTsMs) : nowMs) - 32 * 86400000;
  try {
    const stepMs = 4000 * 3600000;
    let cur = startMs;
    const candles = [];
    while (cur < nowMs) {
      const nxt = Math.min(nowMs, cur + stepMs);
      const url = DERIBIT_PUBLIC_API + '/get_tradingview_chart_data?instrument_name=' + inst + '&start_timestamp=' + Math.round(cur) + '&end_timestamp=' + Math.round(nxt) + '&resolution=60';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) break;
      const json = await res.json();
      const ticks = json.result?.ticks || [], closes = json.result?.close || [];
      for (let i = 0; i < ticks.length; i++) candles.push({ tsSec: Math.floor(ticks[i] / 1000), close: Number(closes[i]) });
      cur = nxt + 3600000;
    }
    if (candles.length >= 24) {
      candles.sort((a, b) => a.tsSec - b.tsSec);
      marketRegime.candles1h = candles;
      const latest = evaluateRegimeAtTimestamp(nowMs);
      Object.assign(marketRegime, latest, { updatedAtMs: nowMs });
    }
  } catch (e) { }
}

function evaluateRegimeAtTimestamp(tsMs) {
  const candles = marketRegime.candles1h;
  if (!candles || candles.length < 24) return { trend: marketRegime.trend, volRegime: marketRegime.volRegime, ret7d: marketRegime.ret7d, ret30d: marketRegime.ret30d, rv7d: marketRegime.rv7d };
  const targetSec = Math.floor((tsMs || Date.now()) / 1000);
  let idxNow = candles.findIndex(c => c.tsSec >= targetSec);
  if (idxNow === -1) idxNow = candles.length - 1;
  if (idxNow < 24) idxNow = Math.min(candles.length - 1, 24);

  const spotNow = candles[idxNow].close;
  const idx7d = Math.max(0, idxNow - 168), idx30d = Math.max(0, idxNow - 720);
  const ret7d = candles[idx7d].close > 0 ? ((spotNow / candles[idx7d].close) - 1.0) * 100.0 : 0.0;
  const ret30d = candles[idx30d].close > 0 ? ((spotNow / candles[idx30d].close) - 1.0) * 100.0 : 0.0;

  const logRets = [];
  for (let i = idx7d + 1; i <= idxNow; i++) {
    if (candles[i].close > 0 && candles[i - 1].close > 0) logRets.push(Math.log(candles[i].close / candles[i - 1].close));
  }
  let rv7d = 48.0;
  if (logRets.length >= 12) {
    const mean = logRets.reduce((a, b) => a + b, 0) / logRets.length;
    const variance = logRets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / logRets.length;
    rv7d = Math.sqrt(variance) * Math.sqrt(8760.0) * 100.0;
  }
  let trend = 'Range / Chop';
  if (ret7d >= 3.0 || ret30d >= 10.0) trend = 'Bull Trend';
  else if (ret7d <= -3.0 || ret30d <= -10.0) trend = 'Bear / Pullback';

  let volRegime = 'Mid RV (40-65%)';
  if (rv7d < 40.0) volRegime = 'Low RV (<40%)';
  else if (rv7d >= 65.0) volRegime = 'High RV (65%+)';
  return { trend, volRegime, ret7d, ret30d, rv7d };
}

// Evaluate 4-Tier Classification (Tier 1 Sleeve + Tier 2.1/2.2/2.3 + Tier 3 + Tier 4)
function evaluateStage3V3SleeveAndTiers(strategyName, baseOptStrategy, entryDte, copyMetrics, fadeMetrics, ideaContracts, clipCount, sessionTag, hasHedge, regAtEntry, retailTwin = null) {
  const be = copyMetrics.beMovePct, whaleRr = copyMetrics.rr;
  const trend = regAtEntry.trend, volReg = regAtEntry.volRegime;
  const baseRow = V3_DUAL_LEADERBOARD.find(r => r.strategy === strategyName) || V3_DUAL_LEADERBOARD.find(r => r.strategy === baseOptStrategy);

  // Tier 2.1: Size Bucket & Hedge Shield
  let sizeBucket = '200+ cts', t2SizeHint = 'Fade Pool (+1.26R)', t2SizeCls = 'badge-cyan';
  if (ideaContracts <= 10) { sizeBucket = '<10 cts'; t2SizeHint = 'Small Clip'; t2SizeCls = 'badge-neutral'; }
  else if (ideaContracts <= 50) { sizeBucket = '10-50 cts'; t2SizeHint = 'Copy Sweet Spot (+0.31R)'; t2SizeCls = 'badge-pos'; }
  else if (ideaContracts <= 200) { sizeBucket = '50-200 cts'; t2SizeHint = 'Fade Lean (+0.54R)'; t2SizeCls = 'badge-cyan'; }
  if (hasHedge) { t2SizeHint = 'Smart Vol Desk (No Fade!)'; t2SizeCls = 'badge-purple'; }

  // Tier 2.2: Session Fingerprint
  const sessMap = {
    US: { txt: 'US · Copy Lean (+0.38R)', cls: 'badge-pos' },
    Asia: { txt: 'Asia · Fade Lean (+0.48R)', cls: 'badge-cyan' },
    Europe: { txt: 'Europe · Fade Lean (+0.23R)', cls: 'badge-cyan' },
    Late: { txt: 'Late · Fade Lean (+0.72R)', cls: 'badge-cyan' }
  };
  const t2Sess = sessMap[sessionTag] || { txt: sessionTag, cls: 'badge-neutral' };

  // Tier 2.3: Burst Type
  let burstType = 'Single Ticket', t2BurstTxt = 'Single Ticket (Fade +0.41R)', t2BurstCls = 'badge-neutral';
  if (clipCount >= 5) { burstType = 'Whale Sweep (5+)'; t2BurstTxt = 'Whale Sweep ' + clipCount + 'x (Copy +1.00R)'; t2BurstCls = 'badge-pos'; }
  else if (clipCount >= 2) { burstType = 'Split Clip (2-4)'; t2BurstTxt = 'Split Clip ' + clipCount + 'x'; t2BurstCls = 'badge-info'; }

  const isTier3Mega = ideaContracts >= (v2Settings.megaWhaleMinContracts || v2Settings.tier3MinContracts || 200);

  let slv = {
    isSignal: false, sleeve: null, sleeveFull: null, mode: 'COPY', polaritySign: 1, weight: 1.0,
    actionStructure: strategyName, expectedNetR: baseRow?.net1mCopyEv ?? baseRow?.grossCopyEv ?? null,
    oosWinPct: baseRow?.copyWin ?? null, reason: baseRow?.verdict || ''
  };

  if (entryDte != null && entryDte > 0) {
    if (strategyName === 'Long Strangle' && volReg === 'Low RV (<40%)' && trend !== 'Bull Trend') {
      slv = { isSignal: true, sleeve: 'S1A', sleeveFull: 'S1A_Copy_Strangle_LowRV', mode: 'COPY', polaritySign: 1, weight: v2Settings.weights.S1A, actionStructure: 'BUY Long Strangle (Low RV <40%)', expectedNetR: 1.958, oosWinPct: 66.7, reason: 'Low 7d RV (<40%) outside Bull Trend grind' };
    } else if (strategyName === 'Long Strangle' && ((ideaContracts >= 10 && ideaContracts <= 50) || (be != null && be < 3.0)) && trend !== 'Bull Trend') {
      slv = { isSignal: true, sleeve: 'S1B', sleeveFull: 'S1B_Copy_Strangle_Core', mode: 'COPY', polaritySign: 1, weight: v2Settings.weights.S1B, actionStructure: 'BUY Long Strangle (Core 10–50 cts / Tight BE)', expectedNetR: 1.270, oosWinPct: 70.0, reason: (be != null && be < 3.0) ? 'Tight Breakeven (' + formatNumber(be, 2) + '% < 3%)' : 'Agile Whale Size (' + formatNumber(ideaContracts, 1) + ' cts)' };
    } else if (strategyName === 'Long Straddle' && trend !== 'Bull Trend' && (be == null || be < 10.0)) {
      slv = { isSignal: true, sleeve: 'S1B', sleeveFull: 'S1B_Copy_Straddle_Core', mode: 'COPY', polaritySign: 1, weight: v2Settings.weights.S1B, actionStructure: 'BUY Long Straddle (Confirmed OOS Survivor)', expectedNetR: 0.290, oosWinPct: 50.0, reason: 'Standalone Long Straddle confirmed +0.290R Net OOS' };
    } else if (strategyName === 'Short Straddle / Strangle' && !hasHedge && be != null && be >= 3.0 && be < 6.0) {
      slv = { isSignal: true, sleeve: 'S2', sleeveFull: 'S2_Fade_ShortVol_3to6BE', mode: 'FADE', polaritySign: -1, weight: v2Settings.weights.S2, actionStructure: 'BUY Long Straddle / Strangle (Fade Unhedged Seller)', expectedNetR: 0.629, oosWinPct: 46.5, reason: 'Unhedged Short Vol with ' + formatNumber(be, 2) + '% BE (3–6% sweet spot)' };
    } else if (strategyName === 'Bull Put Credit Spread' && !hasHedge && copyMetrics.hasCappedRr && whaleRr != null && whaleRr >= 0.20 && whaleRr < 0.35) {
      slv = { isSignal: true, sleeve: 'S3', sleeveFull: 'S3_Fade_BullPut_20to35R', mode: 'FADE', polaritySign: -1, weight: v2Settings.weights.S3, actionStructure: 'BUY Bear Put Debit Spread (Fade Unhedged Put Seller)', expectedNetR: 0.960, oosWinPct: 83.3, reason: 'Unhedged Bull Put Credit at ' + formatNumber(whaleRr, 2) + 'R -> ' + formatNumber(fadeMetrics.rr, 2) + 'R Debit Spread' };
    } else if ((strategyName === 'DH Long Call (Synth Straddle)' || strategyName === 'DH Long Put (Synth Straddle)' || strategyName === 'DH Long Straddle / Strangle') && be != null && be < 6.0) {
      const actionLbl = (v2Settings.useVanillaForDhCopy && retailTwin)
        ? retailTwin.label + ' [Retail Vanilla Mode]'
        : 'COPY ' + strategyName + ' (+24h Gamma Scalp)';
      slv = { isSignal: true, sleeve: 'S5', sleeveFull: 'S5_Copy_SynthLongVol_DH', mode: 'COPY', polaritySign: 1, weight: v2Settings.weights.S5, actionStructure: actionLbl, expectedNetR: 0.874, oosWinPct: 100.0, reason: 'Smart Vol Desk Synthetic Straddle (Tight BE ' + formatNumber(be, 2) + '% < 6%)' };
    } else if (v2Settings.includeLegacyS4 && strategyName === 'Long Call' && !hasHedge && be != null && be >= 3.0 && be < 6.0) {
      slv = { isSignal: true, sleeve: 'S4', sleeveFull: 'S4_Legacy_LongCall', mode: 'COPY', polaritySign: 1, weight: v2Settings.weights.S4, actionStructure: 'BUY Unhedged Long Call (Legacy S4)', expectedNetR: -1.033, oosWinPct: 23.8, reason: 'Legacy S4 enabled (Warning: decayed OOS after DH separation)' };
    }
  }

  return Object.assign(slv, {
    sizeBucket, t2SizeHint, t2SizeCls,
    t2SessTxt: t2Sess.txt, t2SessCls: t2Sess.cls,
    burstType, t2BurstTxt, t2BurstCls,
    isTier3Mega
  });
}

function getCheckedLegs(strategy) {
  if (!strategy?.legs?.length) return [];
  const active = strategy.legs.filter(l => l.checked !== false);
  return active.length > 0 ? active : [];
}

function getActiveDrawerPolaritySign(strategy) {
  const mode = strategy.drawerPolarity || 'auto';
  if (mode === 'copy') return 1;
  if (mode === 'fade') return -1;
  return strategy.polaritySign || 1;
}
function getTargetTradeRiskUsd(strategy) {
  let base1r = v2Settings.fixed1rUsd;
  if (v2Settings.sizingMode === 'bankroll') base1r = v2Settings.bankrollUsd * (v2Settings.baseRiskPct / 100.0) * (strategy.convictionWeight || 1.0);
  const whaleCap = (strategy.actionMaxRiskUsd && strategy.actionMaxRiskUsd > 0) ? strategy.actionMaxRiskUsd * (v2Settings.maxWhalePartPct / 100.0) : Infinity;
  return Math.max(10, Math.min(base1r, whaleCap));
}
function getPayoffScale(strategy, polaritySign = 1, activeLegs = null) {
  const mode = strategy.payoffScaleMode || 'unit1';
  if (mode === 'whale') return 1.0;
  if (mode === 'unit1') return (strategy.amount && strategy.amount > 0) ? (1 / strategy.amount) : 1;

  const legsToUse = activeLegs || getCheckedLegs(strategy);
  const m = computeUnifiedStrategyMetrics(legsToUse, null, polaritySign, 0, strategy.btcPriceAtEntry, strategy.perpModel || v2Settings.perpPayoffModel, strategy.liveAvgIv || chainBook.atmIv || DEFAULT_PAYOFF_IV);
  const refRisk = m.maxRiskUsd || (polaritySign === -1 ? strategy.fadeMaxRiskUsd : strategy.copyMaxRiskUsd);
  const budget = getTargetTradeRiskUsd(strategy);
  return (refRisk && refRisk > 0) ? (budget / refRisk) : ((strategy.amount && strategy.amount > 0) ? (1 / strategy.amount) : 1);
}

function computeStrategyNetGreeks(strategy, spot, ivPct, polaritySign = 1, activeLegs = null, evalTsMs = null) {
  const baseTs = strategy?.isSettledHistorical ? (strategy.timestamp || Date.now()) : Date.now();
  const refTs = evalTsMs != null ? evalTsMs : baseTs;
  const legsToUse = activeLegs || getCheckedLegs(strategy);
  const scale = getPayoffScale(strategy, polaritySign, legsToUse);
  const optAll = legsToUse.filter(l => !l.isFuture);
  const expMsList = optAll.map(l => parseExpiryToDate(l.expiry).getTime()).filter(t => t > 0);
  const maxExpMs = expMsList.length ? Math.max(...expMsList) : 0;
  const activeOpt = optAll.filter(l => {
    const expMs = parseExpiryToDate(l.expiry).getTime();
    return expMs === maxExpMs || refTs <= expMs + 60000;
  });

  let delta = 0, gamma = 0, thetaDayUsd = 0, vegaPctUsd = 0;
  legsToUse.forEach(leg => {
    const signedQty = (leg.side === 'buy' ? 1 : -1) * polaritySign * leg.size * scale;
    if (leg.isFuture) {
      delta += signedQty;
      return;
    }
    const expMs = parseExpiryToDate(leg.expiry).getTime();
    if (expMs < maxExpMs && refTs > expMs + 60000) return;
    const years = Math.max(0, (expMs - refTs) / (365.25 * 86400000));
    const baseIvDec = solveLegImpliedVolDecimal(leg, spot, ivPct || DEFAULT_PAYOFF_IV, strategy.payoffCostBasis === 'live', baseTs);
    const effIvDec = getShockedLegIvDecimal(leg, baseIvDec, strategy, refTs, activeOpt);
    const fwdS = getForwardPriceForExpiry(spot, leg.expiry, refTs, leg.asset || selectedAsset, strategy.btcPriceAtEntry || spot);
    const g = calculateOptionGreeks(fwdS, leg.strike, leg.type, years, effIvDec);
    delta += g.delta * signedQty;
    gamma += g.gamma * signedQty;
    thetaDayUsd += g.thetaDayUsd * signedQty;
    vegaPctUsd += g.vegaPctUsd * signedQty;
  });
  return { delta, gamma, thetaDayUsd, vegaPctUsd };
}

function computeTerminalExpectation(strategy, spot, ivPct, polaritySign = 1, activeLegs = null, evalTsMs = null) {
  const legsToUse = activeLegs || getCheckedLegs(strategy);
  if (!spot || spot <= 0 || !legsToUse.length) return { popPct: null, expectedTerminalPnlUsd: null };
  const baseTs = strategy?.isSettledHistorical ? (strategy.timestamp || Date.now()) : Date.now();
  const refTs = evalTsMs != null ? evalTsMs : baseTs;
  const useLiveCost = strategy.payoffCostBasis === 'live';

  const epoch = partitionMultiExpiryEpoch(legsToUse, refTs, strategy, polaritySign, spot, useLiveCost);
  const evalTargetMs = epoch.targetExpiryMs || (refTs + 7 * 86400000);
  const years = Math.max(1 / 365.25, (evalTargetMs - refTs) / (365.25 * 86400000));
  const sigma = ((ivPct || strategy.liveAvgIv || DEFAULT_PAYOFF_IV) / 100) * Math.sqrt(years);
  const feeDrag = computeDeribitComboFeeUsd(legsToUse, spot);
  const perpModel = strategy.perpModel || v2Settings.perpPayoffModel || 'linear';
  const remLegs = epoch.activeAllLegs;
  const legBaseIvs = remLegs.map(l => l.isFuture ? 0 : solveLegImpliedVolDecimal(l, spot, ivPct || DEFAULT_PAYOFF_IV, useLiveCost, baseTs));
  const legIvs = remLegs.map((l, i) => l.isFuture ? 0 : getShockedLegIvDecimal(l, legBaseIvs[i], strategy, evalTargetMs, epoch.activeOptLegs));

  const steps = 61, zMin = -3.5, zMax = 3.5, dz = (zMax - zMin) / (steps - 1);
  let weightSum = 0, winWeight = 0, evUsd = 0;
  for (let i = 0; i < steps; i++) {
    const z = zMin + i * dz, w = normalPdf(z) * dz;
    const sTerm = spot * Math.exp(-0.5 * sigma * sigma + sigma * z);
    const activePnl = remLegs.reduce((sum, leg, idx) => {
      const entryU = (useLiveCost && leg.currentPriceUsd != null) ? leg.currentPriceUsd : (leg.entryPriceUsd != null ? leg.entryPriceUsd : leg.entryPrice * spot);
      if (leg.isFuture) return sum + evaluateFutureLegPnlUsd(leg, sTerm, polaritySign, perpModel, entryU);
      const remYrs = Math.max(0, (parseExpiryToDate(leg.expiry).getTime() - evalTargetMs) / (365.25 * 86400000));
      const fwdTerm = getForwardPriceForExpiry(sTerm, leg.expiry, evalTargetMs, leg.asset || selectedAsset, spot);
      const val = calculateOptionValue(fwdTerm, leg.strike, leg.type, remYrs, legIvs[idx]);
      return sum + ((leg.side === 'buy' ? 1 : -1) * polaritySign) * (val - entryU) * leg.size;
    }, 0);
    const termPnl = epoch.totalSettledUsd + activePnl - feeDrag;
    weightSum += w;
    if (termPnl > 0) winWeight += w;
    evUsd += w * termPnl;
  }
  return { popPct: weightSum > 0 ? (winWeight / weightSum) * 100 : null, expectedTerminalPnlUsd: weightSum > 0 ? evUsd / weightSum : null };
}

function evaluateSigInsider(legs, plateau, ideaContracts, entryDte) {
  if (!v2Settings.enableInsiderAlerts || !plateau?.valid) return false;
  const optCount = (legs || []).filter(l => !l.isFuture).length;
  if (optCount < 2) return false;
  if (ideaContracts < (v2Settings.insiderMinContracts || 150)) return false;
  if (entryDte == null || entryDte <= 0.05 || entryDte > (v2Settings.insiderMaxFrontDte || 15)) return false;
  if (plateau.minLongOtmPct > 12.0) return false;

  const minRr = v2Settings.insiderMinPlateauRr || 6.0;
  if (plateau.plateauType === 'DEBIT_FLAT_CONVEX' && plateau.plateauRr >= minRr) return true;
  if (
    plateau.plateauType === 'CREDIT_BONUS_CONVEX' &&
    plateau.plateauRr >= 3.0 &&
    plateau.peakGainAboveFlat >= Math.max(15000, 30.0 * ideaContracts)
  ) {
    return true;
  }
  return false;
}

function enrichParsedStrategiesV4() {
  if (!Array.isArray(parsedStrategies)) return;
  const megaMin = v2Settings.megaWhaleMinContracts || v2Settings.tier3MinContracts || 200;

  parsedStrategies.forEach(s => {
    const optLegs = (s.legs || []).filter(l => !l.isFuture);
    if (!optLegs.length) return;

    const expList = optLegs.map(l => l.expMs || parseExpiryToDate(l.expiry).getTime()).filter(t => t > 0);
    if (!expList.length) return;
    s.minExpMs = Math.min(...expList);
    s.maxExpMs = Math.max(...expList);
    s.backDte = Math.max(0, (s.maxExpMs - Date.now()) / 86400000);
    s.isMultiExpiry = new Set(optLegs.map(l => l.expiry)).size > 1;
    s.totalLegQty = optLegs.reduce((acc, l) => acc + (Number(l.size) || 0), 0);
    s.isTier3Mega = (Number(s.amount) || 0) >= megaMin;

    const spot0 = s.btcPriceAtEntry || optLegs[0].entryIndexPrice || chainBook.btcSpot || optLegs[0].strike;
    optLegs.forEach(l => {
      if (!l.impliedVolDec && l.entryPriceUsd > 0 && spot0 > 0) {
        const legExp = l.expMs || parseExpiryToDate(l.expiry).getTime();
        const yrs = Math.max(1 / 365.25, (legExp - (s.timestamp || Date.now())) / (365.25 * 86400000));
        l.impliedVolDec = invertOptionImpliedVol(l.entryPriceUsd, spot0, l.strike, yrs, l.type);
      }
    });

    const chk = getCheckedLegs(s);
    s.plateau = computePlateauConvexMetrics(chk, spot0, s.minExpMs, s.amount, s.totalLegQty);
    s.plateauRr = s.plateau.plateauRr;
    s.isInsider = evaluateSigInsider(s.legs, s.plateau, s.amount, s.entryDte);
    s.insiderPlan = s.isInsider ? buildInsiderRetailSpreadPlan(s) : null;

    if ((!s.breakevens || s.breakevens.length === 0) && s.plateau.frontBreakevens?.length) {
      s.breakevens = s.plateau.frontBreakevens;
      s.beMovePct = s.plateau.frontBeMovePct;
    }
  });
}


// Small-account safety translator for SIG_INSIDER naked-wing / multi-expiry structures
function translateInsiderToRetailSpread(legs, spot, peakSpot) {
  const optLegs = (legs || []).filter(l => !l.isFuture);
  if (!optLegs.length) return '';
  const step = optLegs[0].asset === 'ETH' ? 100 : 2000;
  const frontLeg = optLegs.reduce((best, l) => (!best || l.expMs < best.expMs ? l : best), null);
  const exp = frontLeg?.expiry || optLegs[0].expiry;
  const targetK = Math.round((peakSpot || spot) / step) * step;
  if ((peakSpot || spot) >= spot) {
    const loK = Math.max(step, Math.round(spot / step) * step);
    const hiK = Math.max(loK + step, targetK);
    return 'Capped Bull Call Spread ' + exp + ' ' + fmtUsd(loK, 0) + '/' + fmtUsd(hiK, 0) + 'C (Close @ 14:30 ICT)';
  }
  const hiK = Math.max(step * 2, Math.round(spot / step) * step);
  const loK = Math.max(step, Math.min(hiK - step, targetK));
  return 'Capped Bear Put Spread ' + exp + ' ' + fmtUsd(hiK, 0) + '/' + fmtUsd(loK, 0) + 'P (Close @ 14:30 ICT)';
}

// Stage 4 Validated SIG_INSIDER Detector (66.7% IS / 83.3% OOS WR, PF 28.82)
function evaluateSigInsider(strategyName, legs, entryDte, ideaContracts, hasHedge, spot, tsMs) {
  const optLegs = (legs || []).filter(l => !l.isFuture);
  const empty = { isInsider: false, plateauRr: null, plateauUsd: null, peakProfitUsd: null, peakSpot: null, retailSpreadText: '', reason: '' };
  if (optLegs.length < 2) return empty;
  if (strategyName === 'Long Put' || strategyName === 'Short Naked Put' || strategyName === 'Short Naked Call') return empty;

  const pm = computePlateauConvexMetrics(optLegs, spot, tsMs, 1);
  const minCts = v2Settings.insiderMinContracts || 150;
  const maxDte = v2Settings.insiderMaxDte || 15;
  const minPr = v2Settings.insiderMinPlateauRr || 6.0;

  const dteOk = entryDte != null && entryDte > 0.15 && entryDte <= maxDte;
  const sizeOk = ideaContracts >= minCts;
  const expiries = new Set(optLegs.map(l => l.expiry));
  const isMultiExp = expiries.size > 1;
  const convexOk = (pm.plateauRr != null && pm.plateauRr >= minPr) || (isMultiExp && pm.isFinanced && pm.peakProfitUsd > 15000);

  const isInsider = Boolean(dteOk && sizeOk && convexOk && !hasHedge);
  const retailSpreadText = isInsider ? translateInsiderToRetailSpread(optLegs, spot, pm.peakSpot) : '';
  const reason = isInsider
    ? ('Stage 4 SIG_INSIDER: ' + formatNumber(ideaContracts, 0) + ' cts · DTE ' + formatNumber(entryDte, 1) + 'd · Plateau ' + formatNumber(pm.plateauRr || 0, 1) + 'x -> Peak ' + fmtUsd(pm.peakProfitUsd, 0) + ' @ ' + fmtUsd(pm.peakSpot, 0))
    : '';

  return {
    isInsider,
    plateauRr: pm.plateauRr,
    plateauUsd: pm.plateauUsd,
    peakProfitUsd: pm.peakProfitUsd,
    peakSpot: pm.peakSpot,
    retailSpreadText,
    reason
  };
}
