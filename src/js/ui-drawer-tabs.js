// Strategy drawer tabs: Payoff curve & timeline, Limit Pricer & Orderbook Depth

function getStrategyPayoffTimeline(strategy) {
  const now = Date.now(), todayDate = new Date(now).toISOString().slice(0, 10);
  const optLegs = getCheckedLegs(strategy).filter(l => !l.isFuture);
  const refLegs = optLegs.length ? optLegs : strategy.legs.filter(l => !l.isFuture);
  const expiryTimes = refLegs.map(l => parseExpiryToDate(l.expiry).getTime()).filter(t => Number.isFinite(t) && t > 0);
  const uniqExps = [...new Set(refLegs.map(l => l.expiry))].sort((a, b) => parseExpiryToDate(a) - parseExpiryToDate(b));
  const frontExpiry = expiryTimes.length ? Math.min(...expiryTimes) : (now + 7 * 86400000);
  const latestExpiry = expiryTimes.length ? Math.max(...expiryTimes) : (now + 7 * 86400000);
  const isMultiExpiry = uniqExps.length > 1 && (latestExpiry - frontExpiry > 3600000);
  const frontDate = new Date(Math.max(now, frontExpiry)).toISOString().slice(0, 10);
  const expiryDate = new Date(Math.max(now, latestExpiry)).toISOString().slice(0, 10);
  const frontDays = Math.max(0, Math.round((Date.parse(frontDate + 'T00:00:00Z') - Date.parse(todayDate + 'T00:00:00Z')) / 86400000));
  const maxDays = Math.max(0, Math.round((Date.parse(expiryDate + 'T00:00:00Z') - Date.parse(todayDate + 'T00:00:00Z')) / 86400000));
  return {
    today: todayDate, frontDate, expiryDate,
    frontExpiry, maxExpiry: latestExpiry,
    frontDays, maxDays, isMultiExpiry,
    frontExpCode: uniqExps[0] || '', backExpCode: uniqExps[uniqExps.length - 1] || ''
  };
}
function getPayoffDateForDay(dayOffset, timeline) {
  const d = new Date(timeline.today + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + Number(dayOffset));
  const iso = d.toISOString().slice(0, 10);
  return iso > timeline.expiryDate ? timeline.expiryDate : iso;
}

// Insert exact y=0 root points between adjacent samples so Chart.js segment styling switches cleanly at y=0!
function insertZeroCrossings(pts) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    out.push(pts[i]);
    if (i < pts.length - 1) {
      const a = pts[i], b = pts[i + 1];
      if ((a.y > 1e-6 && b.y < -1e-6) || (a.y < -1e-6 && b.y > 1e-6)) {
        const xZero = a.x - a.y * (b.x - a.x) / (b.y - a.y);
        out.push({ x: xZero, y: 0 });
      }
    }
  }
  return out;
}

function renderDrawerPayoffTab(strategy, body, spot, ivUsed, polaritySign) {
  const checkedLegs = getCheckedLegs(strategy);
  if (checkedLegs.length === 0) {
    body.innerHTML = '<div class="empty-state" style="padding:20px">All legs are unchecked. Check at least one Option or Perpetual/Future leg in the table above to plot its payoff!</div>';
    return;
  }

  const oldTwinChart = payoffChartInstances.get(strategy.id + '_vanilla');
  if (oldTwinChart) { oldTwinChart.destroy(); payoffChartInstances.delete(strategy.id + '_vanilla'); }

  const timeline = getStrategyPayoffTimeline(strategy);
  if (strategy.payoffDays == null) {
    strategy.payoffDays = timeline.isMultiExpiry ? timeline.frontDays : 0;
  }
  const selDays = Math.min(Math.max(0, Number(strategy.payoffDays) || 0), timeline.maxDays);
  strategy.payoffDays = selDays;

  const greeks = computeStrategyNetGreeks(strategy, spot, ivUsed, polaritySign, checkedLegs);
  const expStats = computeTerminalExpectation(strategy, spot, ivUsed, polaritySign, checkedLegs);
  const refExpMs = timeline.isMultiExpiry ? timeline.frontExpiry : timeline.maxExpiry;
  const expYears = Math.max(0.003, (refExpMs - Date.now()) / (365.25 * 86400000));
  const oneSigmaLow = Math.round(spot * Math.exp(-(ivUsed / 100) * Math.sqrt(expYears)));
  const oneSigmaHigh = Math.round(spot * Math.exp((ivUsed / 100) * Math.sqrt(expYears)));
  const scaleMode = strategy.payoffScaleMode || 'unit1', budget = getTargetTradeRiskUsd(strategy);
  const perpModel = strategy.perpModel || (strategy.hasHedge ? 'delta_removed' : 'linear');
  const costBasis = strategy.payoffCostBasis || 'whale';
  const xMode = strategy.payoffXRangeMode || 'be10k';
  const isEth = selectedAsset === 'ETH';

  const sideTwin = strategy.hasHedge ? buildRetailVanillaTwin(strategy, polaritySign) : null;

  const futSwitchHtml = strategy.hasHedge
    ? '<div style="display:inline-flex;align-items:center;gap:5px"><span>DH Equation:</span><div class="seg-switch">' +
    '<button type="button" class="' + (perpModel === 'delta_removed' ? 'active' : '') + '" onclick="setStrategyPerpModel(\'' + strategy.id + '\',\'delta_removed\')" title="Subtracts Black-76 Delta leaving pure Gamma/Theta volatility curve">No-Δ Pure Vol</button>' +
    '<button type="button" class="' + (perpModel === 'linear' ? 'active' : '') + '" onclick="setStrategyPerpModel(\'' + strategy.id + '\',\'linear\')" title="Static hold-to-expiry linear Perp hedge">Static Linear</button>' +
    '<button type="button" class="' + (perpModel === 'inverse' ? 'active' : '') + '" onclick="setStrategyPerpModel(\'' + strategy.id + '\',\'inverse\')" title="Deribit coin-margined inverse Perp">Static Inverse</button>' +
    '</div></div>'
    : '';

  const xRangeSwitchHtml =
    '<div style="display:inline-flex;align-items:center;gap:5px"><span>X-Axis:</span><div class="seg-switch">' +
    '<button type="button" class="' + (xMode === 'be10k' ? 'active' : '') + '" onclick="setStrategyXRangeMode(\'' + strategy.id + '\',\'be10k\')" title="Lowest BE - ' + (isEth ? '$800' : '$10k') + ' to Highest BE + ' + (isEth ? '$800' : '$10k') + '">BE ±' + (isEth ? '800' : '10k') + '</button>' +
    '<button type="button" class="' + (xMode === 'be20k' ? 'active' : '') + '" onclick="setStrategyXRangeMode(\'' + strategy.id + '\',\'be20k\')">BE ±' + (isEth ? '1.6k' : '20k') + '</button>' +
    '<button type="button" class="' + (xMode === 'be35k' ? 'active' : '') + '" onclick="setStrategyXRangeMode(\'' + strategy.id + '\',\'be35k\')">BE ±' + (isEth ? '3k' : '35k') + '</button>' +
    '<button type="button" class="' + (xMode === 'custom' ? 'active' : '') + '" onclick="setStrategyXRangeMode(\'' + strategy.id + '\',\'custom\')">Custom</button>' +
    '</div>' +
    (xMode === 'custom'
      ? '<input class="xrange-custom-inp" type="number" step="' + (isEth ? 50 : 1000) + '" placeholder="Min $" value="' + (strategy.payoffCustomMin || Math.round(spot * 0.75)) + '" onchange="setStrategyCustomXRange(\'' + strategy.id + '\',this.value,null)">' +
        '<span style="color:var(--muted)">–</span>' +
        '<input class="xrange-custom-inp" type="number" step="' + (isEth ? 50 : 1000) + '" placeholder="Max $" value="' + (strategy.payoffCustomMax || Math.round(spot * 1.25)) + '" onchange="setStrategyCustomXRange(\'' + strategy.id + '\',null,this.value)">'
      : '') +
    '</div>';

  const calBadgeHtml = timeline.isMultiExpiry
    ? '<span class="greek-pill" style="border-color:rgba(226,173,86,0.45);color:#f3c372">📅 Calendar Tent: <strong>Front ' + timeline.frontExpCode + ' (D+' + timeline.frontDays + ')</strong> &rarr; Back ' + timeline.backExpCode + ' (D+' + timeline.maxDays + ')</span>' +
      (selDays !== timeline.frontDays ? '<button class="btn btn-xs btn-amber" type="button" onclick="jumpPayoffToFrontExpiry(\'' + strategy.id + '\',' + timeline.frontDays + ')">Jump to Front Exp (D+' + timeline.frontDays + ')</button>' : '')
    : '';

  const dispDelta = perpModel === 'delta_removed' && strategy.hasHedge ? 0.0 : greeks.delta;

  let vanillaSidePanelHtml = '';
  if (strategy.hasHedge && sideTwin) {
    const vRows = sideTwin.legs.map(tl =>
      '<tr>' +
      '<td class="' + (tl.side === 'buy' ? 'pnl-pos' : 'pnl-neg') + '" style="font-weight:700">' + tl.side.toUpperCase() + '</td>' +
      '<td>' + tl.type + '</td>' +
      '<td>' + tl.expiry + '</td>' +
      '<td class="num-col">' + fmtUsd(tl.strike, 0) + '</td>' +
      '<td class="num-col">' + formatNumber(tl.size, 1) + '</td>' +
      '<td class="num-col">' + formatNumber(tl.entryPrice, 4) + ' <span class="quote-side-tag ' + (tl.quoteSideUsed === 'Ask' ? 'quote-ask' : 'quote-bid') + '">' + tl.quoteSideUsed.toUpperCase() + '</span></td>' +
      '<td class="num-col" style="font-weight:600">' + fmtUsd(tl.entryPriceUsd, 0) + '</td>' +
      '</tr>'
    ).join('');

    vanillaSidePanelHtml =
      '<div class="vanilla-side-card">' +
      '<div class="vanilla-side-head">' +
      '<div><strong style="color:#b392eb;font-size:13px">🟣 Vanilla Equivalent (1.0 Unit)</strong><div class="num" style="font-size:11px;color:var(--ink-secondary)">' + sideTwin.label + ' · Cost: ' + fmtUsd(sideTwin.unitCostUsd, 0) + '/unit</div></div>' +
      '<div style="display:flex;gap:5px;flex-wrap:wrap">' +
      '<button class="btn btn-xs" type="button" onclick="copyOrderTicket(\'' + strategy.id + '\',this,\'normal\')">📋 Copy Normal</button>' +
      '<button class="btn btn-xs btn-purple" type="button" onclick="copyOrderTicket(\'' + strategy.id + '\',this,\'vanilla\')">📋 Copy Vanilla</button>' +
      '<button class="btn btn-xs" type="button" onclick="openMarkCopiedModal(\'' + strategy.id + '\',\'normal\')">📌 Pin Normal</button>' +
      '<button class="btn btn-xs btn-purple" type="button" onclick="openMarkCopiedModal(\'' + strategy.id + '\',\'vanilla\')">📌 Pin Vanilla</button>' +
      '</div>' +
      '</div>' +
      '<div class="legs-table-wrap"><table class="legs-table"><thead><tr><th>Side</th><th>Type</th><th>Exp</th><th class="num-col">Strike</th><th class="num-col">Unit</th><th class="num-col">Quote (BTC)</th><th class="num-col">Ask/Bid ($)</th></tr></thead><tbody>' + vRows + '</tbody></table></div>' +
      '<div class="num" style="font-size:11px;color:var(--muted)">Vanilla BE: <strong style="color:var(--ink)">' + (sideTwin.metrics.breakevens.map(b => fmtUsd(b, 0)).join(' / ') || '-') + '</strong>' + (sideTwin.metrics.beMovePct != null ? ' (±' + formatNumber(sideTwin.metrics.beMovePct, 2) + '%)' : '') + '</div>' +
      '<div class="vanilla-payoff-box"><canvas id="vanillaCanvas_' + strategy.id + '"></canvas></div>' +
      '</div>';
  }

  body.innerHTML =
    '<div class="greeks-strip">' +
    '<span class="greek-pill">Checked Legs: <strong class="num">' + checkedLegs.length + '/' + strategy.legs.length + '</strong></span>' +
    '<span class="greek-pill">Net Δ: <strong id="gDelta_' + strategy.id + '" class="num">' + (dispDelta >= 0 ? '+' : '') + formatNumber(dispDelta, 3) + '</strong></span>' +
    '<span class="greek-pill">Net Γ: <strong id="gGamma_' + strategy.id + '" class="num">' + formatNumber(greeks.gamma, 5) + '</strong></span>' +
    '<span class="greek-pill">Daily Θ: <strong id="gTheta_' + strategy.id + '" class="num ' + (greeks.thetaDayUsd >= 0 ? 'pnl-pos' : 'pnl-neg') + '">' + formatUsdSigned(greeks.thetaDayUsd, 2) + '/d</strong></span>' +
    '<span class="greek-pill">Vega (+1% IV): <strong id="gVega_' + strategy.id + '" class="num">' + formatUsdSigned(greeks.vegaPctUsd, 2) + '</strong></span>' +
    '<span class="greek-pill">±1σ Cone: <strong id="sigmaLbl_' + strategy.id + '" class="num">' + fmtUsd(oneSigmaLow, 0) + ' – ' + fmtUsd(oneSigmaHigh, 0) + '</strong></span>' +
    '<span class="greek-pill">Net PoP: <strong class="num" style="color:#7ea3f4">' + (expStats.popPct != null ? formatNumber(expStats.popPct, 1) + '%' : '-') + '</strong></span>' +
    calBadgeHtml +
    '</div>' +
    '<div class="payoff-controls">' +
    '<label style="display:inline-flex;align-items:center;gap:5px">Scale: <select id="scaleMode_' + strategy.id + '">' +
    '<option value="unit1" ' + (scaleMode === 'unit1' ? 'selected' : '') + '>1.0 Unit (Default)</option>' +
    '<option value="1r" ' + (scaleMode === '1r' ? 'selected' : '') + '>My 1R (' + fmtUsd(budget, 0) + ')</option>' +
    '<option value="whale" ' + (scaleMode === 'whale' ? 'selected' : '') + '>Whale Full Size (' + formatNumber(strategy.amount, 1) + ' cts)</option>' +
    '</select></label>' +
    '<div style="display:inline-flex;align-items:center;gap:5px"><span>Entry Basis:</span><div class="seg-switch">' +
    '<button type="button" class="' + (costBasis === 'whale' ? 'active' : '') + '" onclick="setStrategyCostBasis(\'' + strategy.id + '\',\'whale\')">Whale Fill</button>' +
    '<button type="button" class="' + (costBasis === 'live' ? 'active' : '') + '" onclick="setStrategyCostBasis(\'' + strategy.id + '\',\'live\')">Live Ask/Bid</button>' +
    '</div></div>' +
    xRangeSwitchHtml +
    futSwitchHtml +
    '<span>Val Day: <strong id="dayLbl_' + strategy.id + '" class="num">D+' + selDays + (timeline.isMultiExpiry && selDays === timeline.frontDays ? ' (Front Exp)' : '') + '</strong></span>' +
    '<input id="dayRange_' + strategy.id + '" type="range" min="0" max="' + timeline.maxDays + '" step="1" value="' + selDays + '" style="width:90px">' +
    '<span title="Shifts each leg IV while preserving front/back term skew">IV: <strong id="ivLbl_' + strategy.id + '" class="num">' + Math.round(ivUsed) + '%</strong></span>' +
    '<input id="ivRange_' + strategy.id + '" type="range" min="15" max="160" step="1" value="' + Math.round(ivUsed) + '" style="width:86px">' +
    '</div>' +
    (vanillaSidePanelHtml
      ? '<div class="dh-dual-grid"><div class="payoff-canvas-box" style="height:305px"><canvas id="payoffCanvas_' + strategy.id + '"></canvas></div>' + vanillaSidePanelHtml + '</div>'
      : '<div class="payoff-canvas-box" style="height:285px"><canvas id="payoffCanvas_' + strategy.id + '"></canvas></div>');

  const canvas = document.getElementById('payoffCanvas_' + strategy.id);
  const vCanvas = document.getElementById('vanillaCanvas_' + strategy.id);
  const scaleSelect = document.getElementById('scaleMode_' + strategy.id);
  const dayInput = document.getElementById('dayRange_' + strategy.id);
  const ivInput = document.getElementById('ivRange_' + strategy.id);

  const refreshCurve = () => {
    strategy.payoffScaleMode = scaleSelect.value;
    strategy.payoffDays = Number(dayInput.value);
    strategy.payoffIv = Number(ivInput.value);
    const sLow = Math.round(spot * Math.exp(-(strategy.payoffIv / 100) * Math.sqrt(expYears)));
    const sHigh = Math.round(spot * Math.exp((strategy.payoffIv / 100) * Math.sqrt(expYears)));
    document.getElementById('dayLbl_' + strategy.id).textContent = 'D+' + strategy.payoffDays + (timeline.isMultiExpiry && strategy.payoffDays === timeline.frontDays ? ' (Front Exp)' : '');
    document.getElementById('ivLbl_' + strategy.id).textContent = strategy.payoffIv + '%';
    document.getElementById('sigmaLbl_' + strategy.id).textContent = fmtUsd(sLow, 0) + ' – ' + fmtUsd(sHigh, 0);
    const g = computeStrategyNetGreeks(strategy, spot, strategy.payoffIv, polaritySign, checkedLegs);
    const effD = (strategy.perpModel || 'delta_removed') === 'delta_removed' && strategy.hasHedge ? 0.0 : g.delta;
    document.getElementById('gDelta_' + strategy.id).textContent = (effD >= 0 ? '+' : '') + formatNumber(effD, 3);
    document.getElementById('gGamma_' + strategy.id).textContent = formatNumber(g.gamma, 5);
    document.getElementById('gTheta_' + strategy.id).textContent = formatUsdSigned(g.thetaDayUsd, 2) + '/d';
    document.getElementById('gVega_' + strategy.id).textContent = formatUsdSigned(g.vegaPctUsd, 2);
    mountPayoffChart(strategy, canvas, timeline, spot, sLow, sHigh, polaritySign, checkedLegs, vCanvas, sideTwin);
  };

  scaleSelect.addEventListener('change', refreshCurve);
  dayInput.addEventListener('input', refreshCurve);
  ivInput.addEventListener('input', refreshCurve);
  mountPayoffChart(strategy, canvas, timeline, spot, oneSigmaLow, oneSigmaHigh, polaritySign, checkedLegs, vCanvas, sideTwin);
}

function mountPayoffChart(strategy, canvas, timeline, liveSpot, oneSigmaLow, oneSigmaHigh, polaritySign, checkedLegs, vanillaCanvas = null, sideTwin = null) {
  if (!canvas || typeof Chart === 'undefined') return;
  const existing = payoffChartInstances.get(strategy.id);
  if (existing) existing.destroy();
  const existingTwin = payoffChartInstances.get(strategy.id + '_vanilla');
  if (existingTwin) existingTwin.destroy();

  const perpModel = strategy.perpModel || (strategy.hasHedge ? 'delta_removed' : 'linear');
  const optChecked = checkedLegs.filter(l => !l.isFuture);
  const useNoDeltaEq = strategy.hasHedge && perpModel === 'delta_removed' && optChecked.length > 0;

  const scale = getPayoffScale(strategy, polaritySign, checkedLegs);
  const useLiveBasis = strategy.payoffCostBasis === 'live';
  const refSpot = useLiveBasis ? liveSpot : (strategy.btcPriceAtEntry || liveSpot);
  const customCostUsd = checkedLegs.map(l => (useLiveBasis && l.currentPriceUsd != null) ? l.currentPriceUsd : (l.entryPriceUsd != null ? l.entryPriceUsd : l.entryPrice * liveSpot));
  const feeDragScaled = computeDeribitComboFeeUsd(useNoDeltaEq ? optChecked : checkedLegs, liveSpot, useNoDeltaEq ? null : customCostUsd) * scale;

  const baseLegIvsDec = checkedLegs.map((leg, idx) => {
    if (leg.isFuture) return 0;
    return solveLegImpliedVolDecimal(leg, refSpot, useLiveBasis ? Date.now() : (leg.entryTsMs || strategy.timestamp), customCostUsd[idx], useLiveBasis || Boolean(leg.markIv));
  });
  const optIvList = checkedLegs.map((l, i) => (!l.isFuture ? baseLegIvsDec[i] * 100 : null)).filter(v => v != null);
  const baseAvgIvPct = optIvList.length ? optIvList.reduce((a, b) => a + b, 0) / optIvList.length : (strategy.liveAvgIv || strategy.entryAvgIv || DEFAULT_PAYOFF_IV);
  const sliderIvPct = Number(strategy.payoffIv) || Math.round(baseAvgIvPct);
  const ivShiftDec = (sliderIvPct - baseAvgIvPct) / 100.0;

  const selDays = Number(strategy.payoffDays ?? (timeline.isMultiExpiry ? timeline.frontDays : 0));
  const valTs = selDays === 0
    ? Date.now()
    : (timeline.isMultiExpiry && selDays === timeline.frontDays
      ? timeline.frontExpiry
      : Math.min(timeline.maxExpiry, Date.parse(getPayoffDateForDay(selDays, timeline) + 'T08:00:00Z')));

  const evalAt = (s, ts) => {
    if (useNoDeltaEq) {
      return evaluateDeltaRemovedOptionPnlUsd(optChecked, s, ts, refSpot, polaritySign, useLiveBasis, sliderIvPct) * scale - feeDragScaled;
    }
    return checkedLegs.reduce((tot, leg, idx) => {
      const entryU = customCostUsd[idx];
      if (leg.isFuture) return tot + evaluateFutureLegPnlUsd(leg, s, polaritySign, perpModel, entryU) * scale;
      const exp = leg.expMs || parseExpiryToDate(leg.expiry).getTime();
      const yrs = Math.max(0, (exp - ts) / (365.25 * 86400000));
      const legIvDec = Math.min(3.50, Math.max(0.05, baseLegIvsDec[idx] + ivShiftDec));
      const val = yrs <= 1e-6
        ? (leg.type === 'Call' ? Math.max(0, s - leg.strike) : Math.max(0, leg.strike - s))
        : calculateOptionValue(s, leg.strike, leg.type, yrs, legIvDec);
      return tot + ((leg.side === 'buy' ? 1 : -1) * polaritySign) * (val - entryU) * leg.size * scale;
    }, 0) - feeDragScaled;
  };

  const primaryBeRefTs = timeline.isMultiExpiry ? valTs : timeline.maxExpiry;
  const twinStrikes = sideTwin ? [sideTwin.callStrike, sideTwin.putStrike] : [];
  const strikes = (useNoDeltaEq ? twinStrikes : checkedLegs.map(l => l.strike)).concat(twinStrikes).filter(v => v > 50);
  const scanLo = Math.max(selectedAsset === 'ETH' ? 50 : 500, Math.min(...(strikes.length ? strikes : [liveSpot]), liveSpot) * 0.25);
  const scanHi = Math.max(...(strikes.length ? strikes : [liveSpot]), liveSpot) * 2.35;
  const scanPts = new Set([scanLo, scanHi, liveSpot, ...strikes]);
  for (let i = 0; i <= 240; i++) scanPts.add(scanLo + (scanHi - scanLo) * (i / 240));
  const sortedScan = [...scanPts].sort((a, b) => a - b);
  const scanVals = sortedScan.map(x => evalAt(x, primaryBeRefTs));

  const detectedBes = [];
  for (let i = 0; i < sortedScan.length - 1; i++) {
    const y0 = scanVals[i], y1 = scanVals[i + 1];
    if (Math.abs(y0) < 1e-6 && sortedScan[i] > scanLo * 1.01) detectedBes.push(sortedScan[i]);
    else if (y0 * y1 < 0) {
      const r = sortedScan[i] - y0 * (sortedScan[i + 1] - sortedScan[i]) / (y1 - y0);
      if (r > scanLo * 1.01 && r < scanHi * 0.99) detectedBes.push(r);
    }
  }

  const isEth = selectedAsset === 'ETH';
  const roundStep = isEth ? 10 : 100;
  const xMode = strategy.payoffXRangeMode || 'be10k';
  const marginMap = {
    be10k: isEth ? 800 : 10000,
    be20k: isEth ? 1600 : 20000,
    be35k: isEth ? 3000 : 35000
  };
  let start, end;
  if (xMode === 'custom' && (strategy.payoffCustomMin > 0 || strategy.payoffCustomMax > 0)) {
    start = Math.max(isEth ? 20 : 200, Number(strategy.payoffCustomMin) || Math.round(liveSpot * 0.75));
    end = Math.max(start + (isEth ? 100 : 1000), Number(strategy.payoffCustomMax) || Math.round(liveSpot * 1.25));
  } else {
    const pad = marginMap[xMode] || (isEth ? 800 : 10000);
    if (detectedBes.length > 0) {
      const loBe = Math.min(...detectedBes), hiBe = Math.max(...detectedBes);
      start = Math.max(isEth ? 50 : 500, Math.floor((loBe - pad) / roundStep) * roundStep);
      end = Math.ceil((hiBe + pad) / roundStep) * roundStep;
    } else {
      const minRef = Math.min(...(strikes.length ? strikes : [liveSpot]), liveSpot, oneSigmaLow || liveSpot * 0.9);
      const maxRef = Math.max(...(strikes.length ? strikes : [liveSpot]), liveSpot, oneSigmaHigh || liveSpot * 1.1);
      start = Math.max(isEth ? 50 : 500, Math.floor((minRef - pad) / roundStep) * roundStep);
      end = Math.ceil((maxRef + pad) / roundStep) * roundStep;
    }
  }

  const step = Math.max(isEth ? 5 : 25, Math.round((end - start) / 140));
  const xGridSet = new Set();
  for (let p = start; p <= end; p += step) xGridSet.add(p);
  xGridSet.add(end);
  checkedLegs.forEach(l => { if (l.strike >= start && l.strike <= end) xGridSet.add(l.strike); });
  twinStrikes.forEach(k => { if (k >= start && k <= end) xGridSet.add(k); });
  if (liveSpot >= start && liveSpot <= end) xGridSet.add(Math.round(liveSpot));
  const xGrid = [...xGridSet].sort((a, b) => a - b);

  const dateRaw = xGrid.map(p => ({ x: p, y: evalAt(p, valTs) }));
  const expRaw = xGrid.map(p => ({ x: p, y: evalAt(p, timeline.maxExpiry) }));
  const datePts = insertZeroCrossings(dateRaw);
  const expiryPts = insertZeroCrossings(expRaw);
  const zeroPts = [{ x: start, y: 0 }, { x: end, y: 0 }];

  const primaryRaw = timeline.isMultiExpiry ? dateRaw : expRaw;
  const visibleBeDots = [];
  for (let i = 0; i < primaryRaw.length - 1; i++) {
    const a = primaryRaw[i], b = primaryRaw[i + 1];
    if (Math.abs(a.y) < 1e-6) visibleBeDots.push({ x: a.x, y: 0 });
    else if ((a.y > 0 && b.y < 0) || (a.y < 0 && b.y > 0)) {
      const xz = a.x - a.y * (b.x - a.x) / (b.y - a.y);
      if (xz >= start && xz <= end) visibleBeDots.push({ x: xz, y: 0 });
    }
  }
  const dedupBeDots = [];
  visibleBeDots.forEach(pt => {
    if (!dedupBeDots.length || Math.abs(pt.x - dedupBeDots[dedupBeDots.length - 1].x) > (end - start) * 0.025) {
      dedupBeDots.push(pt);
    }
  });

  let peakDot = null;
  let bestPeakIdx = -1, bestPeakY = -Infinity;
  for (let i = 1; i < primaryRaw.length - 1; i++) {
    if (primaryRaw[i].y > bestPeakY) { bestPeakY = primaryRaw[i].y; bestPeakIdx = i; }
  }
  if (bestPeakIdx > 0 && bestPeakIdx < primaryRaw.length - 1 && bestPeakY > 0) {
    const leftEndY = primaryRaw[0].y, rightEndY = primaryRaw[primaryRaw.length - 1].y;
    if (bestPeakY > leftEndY + Math.abs(bestPeakY) * 0.03 && bestPeakY > rightEndY + Math.abs(bestPeakY) * 0.03) {
      peakDot = { x: primaryRaw[bestPeakIdx].x, y: bestPeakY };
    }
  }

  const greenColor = '#2ebd85', redColor = '#e05858', amberDash = 'rgba(226,173,86,0.88)';
  const greenRedSegment = { borderColor: ctx => (0.5 * (ctx.p0.parsed.y + ctx.p1.parsed.y) >= 0 ? greenColor : redColor) };
  const greenRedDashedSegment = { borderColor: ctx => (0.5 * (ctx.p0.parsed.y + ctx.p1.parsed.y) >= 0 ? 'rgba(46,189,133,0.82)' : 'rgba(224,88,88,0.82)') };

  const makeOverlayPlugin = (bePoints, pkPoint) => ({
    id: 'spotAndKeyPointsPlugin',
    afterDraw(ch) {
      const xScale = ch.scales.x, yScale = ch.scales.y;
      if (!xScale || !yScale) return;
      const ctx = ch.ctx;
      ctx.save();

      if (liveSpot && liveSpot >= xScale.min && liveSpot <= xScale.max) {
        const px = xScale.getPixelForValue(liveSpot);
        ctx.beginPath(); ctx.setLineDash([3, 3]); ctx.strokeStyle = '#7ea3f4'; ctx.lineWidth = 1.2;
        ctx.moveTo(px, yScale.top); ctx.lineTo(px, yScale.bottom); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#7ea3f4'; ctx.font = '600 10px ui-monospace, monospace';
        ctx.fillText('Spot ' + fmtUsd(liveSpot, 0), Math.min(px + 4, xScale.right - 76), yScale.top + 12);
      }

      ctx.setLineDash([]);
      bePoints.forEach((bp, idx) => {
        if (bp.x < xScale.min || bp.x > xScale.max) return;
        const bx = xScale.getPixelForValue(bp.x), by = yScale.getPixelForValue(0);
        ctx.beginPath(); ctx.arc(bx, by, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#12151b'; ctx.stroke();
        ctx.fillStyle = '#d6dde6'; ctx.font = '600 10px ui-monospace, monospace';
        const lbl = formatNumber(bp.x, 0);
        const yOff = idx % 2 === 0 ? 14 : -8;
        ctx.fillText(lbl, Math.max(xScale.left + 4, Math.min(bx - 18, xScale.right - 46)), Math.min(yScale.bottom - 4, Math.max(yScale.top + 12, by + yOff)));
      });

      if (pkPoint && pkPoint.x >= xScale.min && pkPoint.x <= xScale.max) {
        const px = xScale.getPixelForValue(pkPoint.x), py = yScale.getPixelForValue(pkPoint.y);
        ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#2ebd85'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        ctx.fillStyle = '#4cc394'; ctx.font = '700 10.5px ui-monospace, monospace';
        const pkLbl = 'Peak ' + formatUsdSigned(pkPoint.y, 0) + ' @ ' + fmtUsd(pkPoint.x, 0);
        ctx.fillText(pkLbl, Math.max(xScale.left + 6, Math.min(px - 36, xScale.right - 125)), Math.max(yScale.top + 22, py - 8));
      }

      ctx.restore();
    }
  });

  const makeChartConfig = (datasets, bePoints, pkPoint) => ({
    type: 'line',
    data: { datasets },
    plugins: [makeOverlayPlugin(bePoints, pkPoint)],
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'end', labels: { color: '#a3aebf', boxWidth: 12, font: { size: 11 }, filter: i => i.text !== 'Zero Line' } },
        tooltip: {
          filter: i => i.datasetIndex !== 0,
          callbacks: {
            title: items => {
              const px = items[0]?.parsed?.x;
              if (px == null) return '';
              const pctMove = liveSpot > 0 ? ((px - liveSpot) / liveSpot) * 100.0 : null;
              const pctStr = pctMove != null ? ' (' + (pctMove >= 0 ? '+' : '') + formatNumber(pctMove, 2) + '%)' : '';
              return selectedAsset + ': ' + fmtUsd(px, 0) + pctStr;
            },
            label: ctx => ctx.dataset.label + ': ' + formatUsdSigned(ctx.parsed.y, 2)
          }
        }
      },
      scales: {
        x: { type: 'linear', min: start, max: end, grid: { color: 'rgba(40,48,62,0.55)' }, ticks: { color: '#748094', maxTicksLimit: 8, callback: v => USD_SYM + formatNumber(v, 0) } },
        y: { grid: { color: 'rgba(40,48,62,0.55)' }, ticks: { color: '#748094', callback: v => formatUsdSigned(v, 0) } }
      }
    }
  });

  const modeTag = useNoDeltaEq ? 'DH (No-Δ)' : (strategy.hasHedge ? 'DH (' + perpModel + ')' : 'Payoff');
  const mainDatasets = [
    { label: 'Zero Line', data: zeroPts, borderColor: 'rgba(148,163,184,0.32)', borderWidth: 1, pointRadius: 0, borderDash: [4, 4] }
  ];

  if (timeline.isMultiExpiry) {
    mainDatasets.push({
      label: 'Back Expiry (D+' + timeline.maxDays + ')',
      data: expiryPts, borderColor: amberDash, borderWidth: 1.7, pointRadius: 0, borderDash: [5, 4], fill: false
    });
    if (selDays !== timeline.frontDays) {
      const frontTentPts = insertZeroCrossings(xGrid.map(p => ({ x: p, y: evalAt(p, timeline.frontExpiry) })));
      mainDatasets.push({
        label: 'Front Exp Tent (D+' + timeline.frontDays + ')',
        data: frontTentPts, borderColor: 'rgba(86,182,200,0.85)', borderWidth: 1.6, pointRadius: 0, borderDash: [2, 3], fill: false
      });
    }
    mainDatasets.push({
      label: selDays === timeline.frontDays ? 'Front Exp Tent (D+' + selDays + ')' : 'Val Date (D+' + selDays + ')',
      data: datePts, borderColor: greenColor, segment: greenRedSegment,
      fill: { target: 'origin', above: 'rgba(46,189,133,0.13)', below: 'rgba(224,88,88,0.13)' },
      borderWidth: 2.4, pointRadius: 0
    });
  } else {
    mainDatasets.push({
      label: modeTag + ' At Expiry',
      data: expiryPts, borderColor: greenColor, segment: greenRedDashedSegment,
      borderWidth: 1.8, pointRadius: 0, borderDash: [6, 4], fill: false
    });
    mainDatasets.push({
      label: modeTag + ' Val Date (D+' + selDays + ')',
      data: datePts, borderColor: greenColor, segment: greenRedSegment,
      fill: { target: 'origin', above: 'rgba(46,189,133,0.12)', below: 'rgba(224,88,88,0.12)' },
      borderWidth: 2.3, pointRadius: 0
    });
  }

  payoffChartInstances.set(strategy.id, new Chart(canvas.getContext('2d'), makeChartConfig(mainDatasets, dedupBeDots, peakDot)));

  if (vanillaCanvas && sideTwin) {
    const mode = strategy.payoffScaleMode || 'unit1';
    const vScale = mode === 'whale' ? (strategy.amount || 1) : (mode === '1r' && sideTwin.metrics.maxRiskUsd > 0 ? (getTargetTradeRiskUsd(strategy) / sideTwin.metrics.maxRiskUsd) : 1.0);
    const vFee = computeDeribitComboFeeUsd(sideTwin.legs, liveSpot) * vScale;
    const ivDec = sliderIvPct / 100.0;
    const evalVanilla = (s, ts) => sideTwin.legs.reduce((tot, tl) => {
      const yrs = Math.max(0, (parseExpiryToDate(tl.expiry).getTime() - ts) / (365.25 * 86400000));
      const val = yrs <= 1e-6
        ? (tl.type === 'Call' ? Math.max(0, s - tl.strike) : Math.max(0, tl.strike - s))
        : calculateOptionValue(s, tl.strike, tl.type, yrs, ivDec);
      return tot + (tl.side === 'buy' ? 1 : -1) * (val - tl.entryPriceUsd) * tl.size * vScale;
    }, 0) - vFee;
    const vExpPts = insertZeroCrossings(xGrid.map(p => ({ x: p, y: evalVanilla(p, timeline.maxExpiry) })));
    const vCurPts = insertZeroCrossings(xGrid.map(p => ({ x: p, y: evalVanilla(p, valTs) })));
    const vDatasets = [
      { label: 'Zero Line', data: zeroPts, borderColor: 'rgba(148,163,184,0.32)', borderWidth: 1, pointRadius: 0, borderDash: [4, 4] },
      { label: 'Vanilla Expiry', data: vExpPts, borderColor: greenColor, segment: greenRedDashedSegment, borderWidth: 1.8, pointRadius: 0, borderDash: [6, 4], fill: false },
      { label: 'Vanilla Val Date', data: vCurPts, borderColor: greenColor, segment: greenRedSegment, fill: { target: 'origin', above: 'rgba(46,189,133,0.12)', below: 'rgba(224,88,88,0.12)' }, borderWidth: 2.2, pointRadius: 0 }
    ];
    payoffChartInstances.set(strategy.id + '_vanilla', new Chart(vanillaCanvas.getContext('2d'), makeChartConfig(vDatasets, (sideTwin.metrics.breakevens || []).map(x => ({ x, y: 0 })), null)));
  }
}

function renderDrawerPricerTab(strategy, body, spot, ivUsed, polaritySign) {
  const checkedLegs = getCheckedLegs(strategy);
  const pct = strategy.limitSliderPct ?? 50, budget = getTargetTradeRiskUsd(strategy);
  const perpModel = strategy.perpModel || v2Settings.perpPayoffModel || 'linear';
  const baseM = computeExactUsdMetrics(checkedLegs, null, polaritySign, 0, strategy.btcPriceAtEntry, perpModel);
  const plateauFallback = (strategy.plateauUsd != null && strategy.plateauUsd < -10) ? Math.abs(strategy.plateauUsd) : null;
  const refRisk = baseM.maxRiskUsd || (polaritySign === -1 ? strategy.fadeMaxRiskUsd : strategy.copyMaxRiskUsd) || plateauFallback;
  const scale = (refRisk && refRisk > 0) ? (budget / refRisk) : (1 / (strategy.amount || 1));

  const calcForPct = sliderVal => {
    const w = sliderVal / 100, simPricesUsd = [], simPricesNative = [];
    checkedLegs.forEach(leg => {
      const book = chainBook.items[leg.instrument];
      const userSign = (leg.side === 'buy' ? 1 : -1) * polaritySign;
      if (leg.isFuture) {
        const bidU = book?.bidPrice ?? (leg.entryPriceUsd || spot) * 0.9995;
        const askU = book?.askPrice ?? (leg.entryPriceUsd || spot) * 1.0005;
        const rawU = userSign > 0 ? (bidU + w * (askU - bidU)) : (askU - w * (askU - bidU));
        const tickU = Math.round(rawU * 2) / 2;
        simPricesNative.push(tickU); simPricesUsd.push(tickU);
      } else {
        const bid = book?.bidPrice ?? leg.entryPrice * 0.96, ask = book?.askPrice ?? leg.entryPrice * 1.04;
        const rawBtc = userSign > 0 ? (bid + w * (ask - bid)) : (ask - w * (ask - bid));
        const tickSafeBtc = roundDeribitOptionTick(rawBtc);
        simPricesNative.push(tickSafeBtc); simPricesUsd.push(tickSafeBtc * spot);
      }
    });
    const feeUsd = computeDeribitComboFeeUsd(checkedLegs, spot, simPricesUsd);
    const m = computeExactUsdMetrics(checkedLegs, simPricesUsd, polaritySign, feeUsd, spot, perpModel);
    return { simPricesNative, simPricesUsd, feeUsd, metrics: m };
  };

  const twin = strategy.retailTwin;
  const twinBoxHtml = (strategy.hasHedge && twin)
    ? '<div class="exec-box" style="border-color:rgba(168,85,247,0.45)">' +
    '<h4 style="color:#c084fc">Retail Vanilla Option Alternative (Zero Perp Re-Hedge Fee)</h4>' +
    '<div class="num" style="font-size:12px;color:var(--ink-secondary);line-height:1.7">' +
    '<div>• Recommended Structure: <strong style="color:#fff">' + twin.label + '</strong></div>' +
    '<div>• 0.1 BTC Lot Debit Cost (Live Ask): <strong>' + fmtUsd(twin.unitCostUsd * 0.1, 2) + '</strong></div>' +
    '<div>• Breakevens: <strong>' + (twin.metrics.breakevens.map(b => fmtUsd(b, 0)).join(' / ') || '-') + '</strong> (±' + formatNumber(twin.metrics.beMovePct, 2) + '%)</div>' +
    '<div style="margin-top:8px"><button class="btn btn-xs btn-purple" type="button" id="stageVanillaBtn_' + strategy.id + '">⚡ Stage Retail Vanilla Straddle/Strangle</button></div>' +
    '</div>' +
    '</div>'
    : '';

  const expStats = computeTerminalExpectation(strategy, spot, ivUsed, polaritySign, checkedLegs);
  body.innerHTML =
    '<div class="exec-grid">' +
    '<div class="exec-box">' +
    '<h4>Tick-Safe Limit Pricer (' + checkedLegs.length + ' Checked Legs · ' + (polaritySign === -1 ? 'FADE' : 'COPY') + ')</h4>' +
    '<div style="display:flex;align-items:center;gap:10px;margin:10px 0"><span style="font-size:11px;color:var(--muted)">Passive Bid</span><input id="limitSlider_' + strategy.id + '" type="range" min="0" max="100" step="5" value="' + pct + '" style="flex:1"><span style="font-size:11px;color:var(--muted)">Cross Ask</span></div>' +
    '<div id="limitReadout_' + strategy.id + '" class="num" style="font-size:12.5px;line-height:1.7"></div>' +
    '<div style="margin-top:10px"><button class="btn btn-xs ' + (polaritySign === -1 ? 'btn-cyan' : 'btn-primary') + '" type="button" id="stageBtn_' + strategy.id + '">⚡ Stage Checked Limit Orders (BUY First)</button></div>' +
    '</div>' +
    twinBoxHtml +
    '<div class="exec-box">' +
    '<h4>V4.1 Sizing &amp; Terminal Expectation</h4>' +
    '<div style="font-size:12px;color:var(--ink-secondary);line-height:1.75" class="num">' +
    '<div>• Target 1R Budget: <strong>' + fmtUsd(budget, 0) + '</strong></div>' +
    '<div>• Est. Combo + Hedge Fee (Scaled): <strong>' + fmtUsd(computeDeribitComboFeeUsd(checkedLegs, spot) * scale, 2) + '</strong></div>' +
    '<div>• Expected Terminal PnL: <strong>' + (expStats.expectedTerminalPnlUsd != null ? formatUsdSigned(expStats.expectedTerminalPnlUsd * scale, 0) : '-') + '</strong></div>' +
    '<div>• Net Probability of Profit: <strong>' + (expStats.popPct != null ? formatNumber(expStats.popPct, 1) + '%' : '-') + '</strong></div>' +
    '</div>' +
    '</div>' +
    '</div>';

  const updateReadout = val => {
    strategy.limitSliderPct = val;
    const { simPricesNative, metrics } = calcForPct(val);
    const rrTxt = metrics.rr === Infinity
      ? (metrics.beMovePct != null ? 'BE ±' + formatNumber(metrics.beMovePct, 2) + '% (Uncapped)' : '∞ Upside')
      : (metrics.rr != null
        ? formatNumber(metrics.rr, 2) + 'R' + (metrics.isFrontExpiryMetric ? ' (Front Exp)' : '')
        : (strategy.plateauRr != null ? 'Plateau ' + formatNumber(strategy.plateauRr, 1) + 'x' : '-'));
    document.getElementById('limitReadout_' + strategy.id).innerHTML =
      '<div>Book Aggression: <strong>' + val + '%</strong> (Tick-Rounded)</div>' +
      '<div>Net Setup Quality: <strong class="pnl-pos">' + rrTxt + '</strong></div>' +
      '<div>Scaled Max Risk: <strong>' + fmtUsd((metrics.maxRiskUsd || refRisk || 0) * scale, 2) + '</strong></div>';

    document.getElementById('stageBtn_' + strategy.id).onclick = () => {
      const orders = checkedLegs.map((leg, i) => {
        const userSign = (leg.side === 'buy' ? 1 : -1) * polaritySign;
        const rawQty = leg.isFuture ? (leg.usdNotional || leg.size * spot) * scale : leg.size * scale;
        return { instrument: leg.instrument, isFuture: leg.isFuture, side: userSign > 0 ? 'buy' : 'sell', amount: roundDeribitLots(rawQty, leg.asset, leg.isFuture), price: simPricesNative[i] };
      });
      orders.sort((a, b) => (a.side === 'buy' ? -1 : 1) - (b.side === 'buy' ? -1 : 1));
      openExecutionModal({ strategyId: strategy.id, strategyName: (polaritySign === -1 ? 'FADE: ' : 'COPY: ') + strategy.strategyName, orders });
    };
  };

  const vBtn = document.getElementById('stageVanillaBtn_' + strategy.id);
  if (vBtn && twin) {
    vBtn.onclick = () => {
      const vScale = twin.metrics.maxRiskUsd > 0 ? (budget / twin.metrics.maxRiskUsd) : 0.1;
      const lots = roundDeribitLots(vScale, selectedAsset, false);
      const orders = twin.legs.map(tl => ({ instrument: tl.instrument, isFuture: false, side: 'buy', amount: lots, price: roundDeribitOptionTick(tl.entryPrice) }));
      openExecutionModal({ strategyId: strategy.id, strategyName: 'RETAIL VANILLA: ' + twin.label, orders });
    };
  }

  const slider = document.getElementById('limitSlider_' + strategy.id);
  slider.addEventListener('input', e => updateReadout(Number(e.target.value)));
  updateReadout(pct);
}

async function renderDrawerDepthTab(strategy, body, polaritySign) {
  body.innerHTML = '<div style="color:var(--muted);font-size:12px">Fetching live Deribit Ask/Bid order-book depth...</div>';
  try {
    const cards = await Promise.all(strategy.legs.map(async leg => {
      const url = DERIBIT_PUBLIC_API + '/get_order_book?instrument_name=' + encodeURIComponent(leg.instrument) + '&depth=3';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json(), r = json.result || {};
      const uSpot = r.underlying_price || chainBook.btcSpot || strategy.btcPriceAtEntry || 65000;
      const fmtLvl = b => leg.isFuture ? (fmtUsd(b[0], 1) + ' (' + fmtUsd(b[1], 0) + ')') : (formatNumber(b[0], 4) + ' [' + fmtUsd(b[0] * uSpot, 0) + '] × ' + formatNumber(b[1], 1));
      const bids = (r.bids || []).map(fmtLvl).join(' · ') || 'No Bid';
      const asks = (r.asks || []).map(fmtLvl).join(' · ') || 'No Ask';
      const mySide = ((leg.side === 'buy' ? 1 : -1) * polaritySign) > 0 ? 'BUY' : 'SELL';
      return '<div class="exec-box"><h4>Whale: <span class="' + (leg.side === 'buy' ? 'pnl-pos' : 'pnl-neg') + '">' + leg.side.toUpperCase() + '</span> · My Side: <span class="' + (mySide === 'BUY' ? 'pnl-pos' : 'pnl-neg') + '">' + mySide + '</span> ' + leg.instrument + '</h4><div class="num" style="font-size:11.5px;line-height:1.65;color:var(--ink-secondary)"><div>IV: <strong>' + (r.mark_iv ? formatNumber(r.mark_iv, 1) + '%' : 'Future') + '</strong> · OI: <strong>' + formatNumber(r.open_interest, 0) + '</strong></div><div class="pnl-neg">Asks (Long Ref): ' + asks + '</div><div class="pnl-pos">Bids (Short Ref): ' + bids + '</div></div></div>';
    }));
    body.innerHTML = '<div class="exec-grid">' + cards.join('') + '</div>';
  } catch (err) {
    body.innerHTML = '<div class="exec-box" style="color:var(--muted)">Live order-book depth unavailable (' + err.message + ').</div>';
  }
}
