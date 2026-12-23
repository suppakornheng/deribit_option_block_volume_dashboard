// Strategy drawer tabs V4.2: True Black-76 Multi-Expiry Auto-Settle Payoff, Limit Pricer & Depth

function getStrategyPayoffTimeline(strategy) {
  const baseTsMs = strategy?.isSettledHistorical ? (strategy.timestamp || Date.now()) : Date.now();
  const optLegs = getCheckedLegs(strategy).filter(l => !l.isFuture);
  const refLegs = optLegs.length ? optLegs : strategy.legs.filter(l => !l.isFuture);

  const byExp = new Map();
  refLegs.forEach(l => {
    const ms = parseExpiryToDate(l.expiry).getTime();
    if (Number.isFinite(ms) && ms > 0 && !byExp.has(l.expiry)) {
      byExp.set(l.expiry, { expiry: l.expiry, expMs: ms });
    }
  });
  const expGroups = [...byExp.values()].sort((a, b) => a.expMs - b.expMs);
  const latestExpiry = expGroups.length ? expGroups[expGroups.length - 1].expMs : (baseTsMs + 7 * 86400000);
  const safeMaxExp = Math.max(baseTsMs + 3600000, latestExpiry);
  const maxDays = Math.max(0.1, Number(((safeMaxExp - baseTsMs) / 86400000).toFixed(2)));

  const milestones = [{ label: 'Now (0.0d)', tsMs: baseTsMs, days: 0, kind: 'now' }];
  expGroups.forEach((g, idx) => {
    if (g.expMs <= baseTsMs) return;
    const dAtExp = Math.max(0, Number(((g.expMs - 1000 - baseTsMs) / 86400000).toFixed(2)));
    const isLast = idx === expGroups.length - 1;
    milestones.push({
      label: (expGroups.length > 1 ? 'T' + (idx + 1) + ' ' : 'Exp ') + g.expiry,
      tsMs: g.expMs - 1000,
      days: dAtExp,
      kind: isLast ? 'final_exp' : 'front_exp'
    });
    if (!isLast && g.expMs + 120000 < safeMaxExp) {
      const dAfter = Math.min(maxDays, Number(((g.expMs + 120000 - baseTsMs) / 86400000).toFixed(2)));
      milestones.push({
        label: 'After ' + g.expiry + ' (Detached)',
        tsMs: g.expMs + 120000,
        days: dAfter,
        kind: 'detached'
      });
    }
  });

  return {
    baseTsMs,
    maxExpiry: safeMaxExp,
    maxDays,
    expGroups,
    hasMultiExpiry: expGroups.length > 1,
    milestones
  };
}

function getEvalTimestampForStrategy(strategy, timeline) {
  if (strategy.payoffExactTsMs != null && Number.isFinite(strategy.payoffExactTsMs)) {
    return Math.max(timeline.baseTsMs, Math.min(timeline.maxExpiry, Number(strategy.payoffExactTsMs)));
  }
  const d = Math.max(0, Math.min(timeline.maxDays, Number(strategy.payoffDays) || 0));
  return Math.min(timeline.maxExpiry, timeline.baseTsMs + d * 86400000);
}

function formatEvalTimestampLabel(evalTsMs, baseTsMs) {
  const days = Math.max(0, (evalTsMs - baseTsMs) / 86400000);
  const dt = new Date(evalTsMs);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dateTxt = String(dt.getUTCDate()).padStart(2, '0') + ' ' + months[dt.getUTCMonth()] + ' ' + dt.toISOString().slice(11, 16) + ' UTC';
  return days < 0.03 ? 'Now · 0.0d (' + dateTxt + ')' : '+' + formatNumber(days, 1) + 'd (' + dateTxt + ')';
}

// Insert exact y=0 root points between adjacent samples so Chart.js segment styling switches cleanly at y=0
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

function computePayoffDomainBounds(strategy, liveSpot, epochMetrics, checkedLegs, sideTwin = null) {
  const isEth = selectedAsset === 'ETH' || checkedLegs.some(l => l.asset === 'ETH');
  const stepRound = isEth ? 25 : 100;
  const mode = strategy.payoffRangeMode || 'be10k';

  if (mode === 'custom' && strategy.payoffMinX > 0 && strategy.payoffMaxX > strategy.payoffMinX + stepRound) {
    return { start: Math.round(strategy.payoffMinX), end: Math.round(strategy.payoffMaxX) };
  }

  let pad = isEth ? 1000 : 10000;
  if (mode === 'be20k') pad = isEth ? 2000 : 20000;
  else if (mode === 'be35k') pad = isEth ? 3500 : 35000;

  const bes = (epochMetrics?.breakevens || []).filter(v => Number.isFinite(v) && v > 10);
  const optStrikes = checkedLegs.filter(l => !l.isFuture).map(l => l.strike).filter(v => v > 10);
  const twinStrikes = sideTwin ? [sideTwin.callStrike, sideTwin.putStrike].filter(v => v > 10) : [];

  let minAnchor, maxAnchor;
  if (bes.length > 0) {
    minAnchor = Math.min(...bes);
    maxAnchor = Math.max(...bes);
  } else {
    const anchors = [...optStrikes, ...twinStrikes, liveSpot].filter(v => Number.isFinite(v) && v > 10);
    minAnchor = anchors.length ? Math.min(...anchors) : liveSpot * 0.9;
    maxAnchor = anchors.length ? Math.max(...anchors) : liveSpot * 1.1;
  }

  // Keep liveSpot comfortably inside the viewport
  minAnchor = Math.min(minAnchor, liveSpot);
  maxAnchor = Math.max(maxAnchor, liveSpot);

  const minFloor = isEth ? 50 : 500;
  const start = Math.max(minFloor, Math.floor((minAnchor - pad) / stepRound) * stepRound);
  const end = Math.max(start + stepRound * 10, Math.ceil((maxAnchor + pad) / stepRound) * stepRound);
  return { start, end };
}

function setStrategyPayoffRangeMode(strategyId, mode) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.payoffRangeMode = mode;
  renderCardDrawerContent(s);
}

function applyCustomPayoffRange(strategyId) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  const minEl = document.getElementById('minX_' + s.id);
  const maxEl = document.getElementById('maxX_' + s.id);
  const minV = Number(minEl?.value), maxV = Number(maxEl?.value);
  if (Number.isFinite(minV) && Number.isFinite(maxV) && maxV > minV + 50) {
    s.payoffMinX = minV;
    s.payoffMaxX = maxV;
    s.payoffRangeMode = 'custom';
    renderCardDrawerContent(s);
  }
}

function setStrategyIvShockMode(strategyId, mode) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.ivShockMode = mode;
  renderCardDrawerContent(s);
}

function jumpPayoffMilestone(strategyId, targetTsMs) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  const tl = getStrategyPayoffTimeline(s);
  s.payoffExactTsMs = Number(targetTsMs);
  s.payoffDays = Math.max(0, Number(((s.payoffExactTsMs - tl.baseTsMs) / 86400000).toFixed(2)));
  renderCardDrawerContent(s);
}

function setSettledAssumptionPreset(strategyId, expiry, mode, priceVal) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  if (!s.settledAssumptions) s.settledAssumptions = {};
  s.settledAssumptions[expiry] = { mode, price: Math.round(Number(priceVal) || 0) };
  renderCardDrawerContent(s);
}

function setSettledAssumptionCustom(strategyId, expiry, rawVal) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  const px = Number(rawVal);
  if (!Number.isFinite(px) || px <= 0) return;
  if (!s.settledAssumptions) s.settledAssumptions = {};
  s.settledAssumptions[expiry] = { mode: 'custom', price: Math.round(px) };
  renderCardDrawerContent(s);
}

function buildSettledAssumptionBarHtml(strategy, epoch, scale) {
  if (!epoch.hasDetachedLegs) return '';
  const rowsHtml = epoch.settledDetails.map(d => {
    const scaledCash = d.realizedUsd * scale;
    const cashCls = scaledCash >= 0 ? 'pnl-pos' : 'pnl-neg';
    const delivBtn = d.deliveryPrice != null
      ? '<button type="button" class="milestone-pill ' + (d.mode === 'delivery' ? 'active' : '') + '" onclick="setSettledAssumptionPreset(\'' + strategy.id + '\',\'' + d.expiry + '\',\'delivery\',' + Math.round(d.deliveryPrice) + ')">08:00 Delivery (' + fmtUsd(d.deliveryPrice, 0) + ')</button>'
      : '';
    const spotNow = Math.round((selectedAsset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot) || strategy.btcPriceAtEntry || d.settleSpot);
    const spotBtn = '<button type="button" class="milestone-pill ' + (d.mode === 'spot' ? 'active' : '') + '" onclick="setSettledAssumptionPreset(\'' + strategy.id + '\',\'' + d.expiry + '\',\'spot\',' + spotNow + ')">Spot (' + fmtUsd(spotNow, 0) + ')</button>';
    const peakBtn = d.peakSpot != null
      ? '<button type="button" class="milestone-pill ' + (d.mode === 'peak' ? 'active' : '') + '" onclick="setSettledAssumptionPreset(\'' + strategy.id + '\',\'' + d.expiry + '\',\'peak\',' + Math.round(d.peakSpot) + ')">Peak/K (' + fmtUsd(d.peakSpot, 0) + ')</button>'
      : '';
    const beLowBtn = d.beLow != null
      ? '<button type="button" class="milestone-pill ' + (d.mode === 'be_low' ? 'active' : '') + '" onclick="setSettledAssumptionPreset(\'' + strategy.id + '\',\'' + d.expiry + '\',\'be_low\',' + Math.round(d.beLow) + ')">BE Low (' + fmtUsd(d.beLow, 0) + ')</button>'
      : '';
    const beHighBtn = d.beHigh != null
      ? '<button type="button" class="milestone-pill ' + (d.mode === 'be_high' ? 'active' : '') + '" onclick="setSettledAssumptionPreset(\'' + strategy.id + '\',\'' + d.expiry + '\',\'be_high\',' + Math.round(d.beHigh) + ')">BE High (' + fmtUsd(d.beHigh, 0) + ')</button>'
      : '';

    return '<div class="settled-row">' +
      '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
      '<span class="badge badge-cyan">\u{23F1} ' + d.expiry + ' Leg' + (d.legCount > 1 ? 's' : '') + ' Detached</span>' +
      '<span style="color:var(--ink-secondary)">Settled at:</span>' +
      delivBtn + spotBtn + peakBtn + beLowBtn + beHighBtn +
      '<input type="number" class="range-custom-inp" value="' + Math.round(d.settleSpot) + '" step="100" title="Custom Settlement Spot USD" onchange="setSettledAssumptionCustom(\'' + strategy.id + '\',\'' + d.expiry + '\',this.value)">' +
      '</div>' +
      '<div class="num">Locked Cash PnL: <strong class="' + cashCls + '">' + formatUsdSigned(scaledCash, 2) + ' fixed</strong></div>' +
      '</div>';
  }).join('');

  return '<div class="settled-assumption-bar">' + rowsHtml + '</div>';
}

function buildEpochSummaryPillsHtml(strategy, epoch, epochMetrics, scale) {
  const maxMakeTxt = epochMetrics.uncappedUpside || epochMetrics.maxRewardUsd === Infinity
    ? 'No limit (\u221E)'
    : (epochMetrics.maxRewardUsd != null ? formatUsdSigned(epochMetrics.maxRewardUsd * scale, 2) : '-');
  const maxLoseTxt = epochMetrics.maxRiskUsd != null
    ? '-' + fmtUsd(epochMetrics.maxRiskUsd * scale, 2)
    : 'Uncapped';
  const rrTxt = epochMetrics.rr === Infinity
    ? '\u221E Upside'
    : (epochMetrics.rr != null ? formatNumber(epochMetrics.rr, 2) + 'R' : '-');
  const beTxt = epochMetrics.breakevens?.length
    ? epochMetrics.breakevens.map(b => fmtUsd(b, 0)).join(' \u00B7 ')
    : 'None';
  const detachedChip = epoch.hasDetachedLegs
    ? '<span class="greek-pill" style="border-color:rgba(86,182,200,0.45)">Settled Fixed: <strong class="num ' + (epoch.totalSettledUsd >= 0 ? 'pnl-pos' : 'pnl-neg') + '">' + formatUsdSigned(epoch.totalSettledUsd * scale, 2) + '</strong></span>'
    : '';

  return '<span class="greek-pill">Target Exp: <strong class="num" style="color:#7ea3f4">' + epoch.targetExpiryLabel + ' (08:00 UTC)</strong></span>' +
    '<span class="greek-pill">Most it makes: <strong class="num pnl-pos">' + maxMakeTxt + '</strong></span>' +
    '<span class="greek-pill">Most it loses: <strong class="num pnl-neg">' + maxLoseTxt + '</strong></span>' +
    '<span class="greek-pill">Epoch RR: <strong class="num pnl-pos">' + rrTxt + '</strong></span>' +
    '<span class="greek-pill">Breakevens: <strong class="num">' + beTxt + '</strong></span>' +
    detachedChip;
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
  const evalTs = getEvalTimestampForStrategy(strategy, timeline);
  const selDays = Math.max(0, Math.min(timeline.maxDays, Number(((evalTs - timeline.baseTsMs) / 86400000).toFixed(2))));
  const useLiveBasis = strategy.payoffCostBasis === 'live';
  const scale = getPayoffScale(strategy, polaritySign, checkedLegs);
  const feeRaw = computeDeribitComboFeeUsd(checkedLegs, spot);

  const epoch = partitionMultiExpiryEpoch(checkedLegs, evalTs, strategy, polaritySign, spot, useLiveBasis);
  const epochMetrics = computeEpochTargetMetrics(epoch, strategy, polaritySign, useLiveBasis ? spot : (strategy.btcPriceAtEntry || spot), useLiveBasis, feeRaw);

  const greeks = computeStrategyNetGreeks(strategy, spot, ivUsed, polaritySign, checkedLegs, evalTs);
  const expStats = computeTerminalExpectation(strategy, spot, ivUsed, polaritySign, checkedLegs, evalTs);
  const expYears = Math.max(0.003, (epoch.targetExpiryMs - evalTs) / (365.25 * 86400000));
  const oneSigmaLow = Math.round(spot * Math.exp(-(ivUsed / 100) * Math.sqrt(expYears)));
  const oneSigmaHigh = Math.round(spot * Math.exp((ivUsed / 100) * Math.sqrt(expYears)));

  const scaleMode = strategy.payoffScaleMode || 'unit1', budget = getTargetTradeRiskUsd(strategy);
  const perpModel = strategy.perpModel || (strategy.hasHedge ? 'delta_removed' : 'linear');
  const costBasis = strategy.payoffCostBasis || 'whale';
  const rangeMode = strategy.payoffRangeMode || 'be10k';
  const ivShockMode = strategy.ivShockMode || (timeline.hasMultiExpiry ? 'near_more' : 'alike');
  const isEth = selectedAsset === 'ETH' || checkedLegs.some(l => l.asset === 'ETH');

  const sideTwin = strategy.hasHedge ? buildRetailVanillaTwin(strategy, polaritySign) : null;
  const domainBounds = computePayoffDomainBounds(strategy, spot, epochMetrics, checkedLegs, sideTwin);
  if (strategy.payoffMinX == null) strategy.payoffMinX = domainBounds.start;
  if (strategy.payoffMaxX == null) strategy.payoffMaxX = domainBounds.end;

  const futSwitchHtml = strategy.hasHedge
    ? '<div style="display:inline-flex;align-items:center;gap:5px"><span>DH Equation:</span><div class="seg-switch">' +
    '<button type="button" class="' + (perpModel === 'delta_removed' ? 'active' : '') + '" onclick="setStrategyPerpModel(\'' + strategy.id + '\',\'delta_removed\')" title="Subtracts Black-76 Delta leaving pure Gamma/Theta volatility curve">No-\u0394 Pure Vol</button>' +
    '<button type="button" class="' + (perpModel === 'linear' ? 'active' : '') + '" onclick="setStrategyPerpModel(\'' + strategy.id + '\',\'linear\')" title="Static hold-to-expiry linear Perp hedge">Static Linear</button>' +
    '<button type="button" class="' + (perpModel === 'inverse' ? 'active' : '') + '" onclick="setStrategyPerpModel(\'' + strategy.id + '\',\'inverse\')" title="Deribit coin-margined inverse Perp">Static Inverse</button>' +
    '</div></div>'
    : '';

  const rangeSwitchHtml =
    '<div style="display:inline-flex;align-items:center;gap:5px"><span>X-Range:</span><div class="seg-switch">' +
    '<button type="button" class="' + (rangeMode === 'be10k' ? 'active' : '') + '" onclick="setStrategyPayoffRangeMode(\'' + strategy.id + '\',\'be10k\')">' + (isEth ? 'BE \u00B11k' : 'BE \u00B110k') + '</button>' +
    '<button type="button" class="' + (rangeMode === 'be20k' ? 'active' : '') + '" onclick="setStrategyPayoffRangeMode(\'' + strategy.id + '\',\'be20k\')">' + (isEth ? 'BE \u00B12k' : 'BE \u00B120k') + '</button>' +
    '<button type="button" class="' + (rangeMode === 'be35k' ? 'active' : '') + '" onclick="setStrategyPayoffRangeMode(\'' + strategy.id + '\',\'be35k\')">' + (isEth ? 'BE \u00B13.5k' : 'BE \u00B135k') + '</button>' +
    '<button type="button" class="' + (rangeMode === 'custom' ? 'active' : '') + '" onclick="setStrategyPayoffRangeMode(\'' + strategy.id + '\',\'custom\')">Custom</button>' +
    '</div>' +
    (rangeMode === 'custom'
      ? '<input id="minX_' + strategy.id + '" class="range-custom-inp" type="number" step="500" value="' + Math.round(domainBounds.start) + '">–<input id="maxX_' + strategy.id + '" class="range-custom-inp" type="number" step="500" value="' + Math.round(domainBounds.end) + '"><button class="btn btn-xs" type="button" onclick="applyCustomPayoffRange(\'' + strategy.id + '\')">Set</button>'
      : '') +
    '</div>';

  const ivShockHtml = timeline.hasMultiExpiry
    ? '<div class="seg-switch" title="Near More scales front-expiry IV shock by sqrt(T_far / T_near), matching Deribit term-structure vol behavior">' +
      '<button type="button" class="' + (ivShockMode === 'alike' ? 'active' : '') + '" onclick="setStrategyIvShockMode(\'' + strategy.id + '\',\'alike\')">Alike</button>' +
      '<button type="button" class="' + (ivShockMode === 'near_more' ? 'active' : '') + '" onclick="setStrategyIvShockMode(\'' + strategy.id + '\',\'near_more\')">Near More</button>' +
      '</div>'
    : '';

  const milestonePillsHtml = timeline.milestones.length > 1
    ? '<div class="milestone-bar"><span style="font-size:11px;color:var(--muted)">Jump:</span>' +
      timeline.milestones.map(m => {
        const isAct = Math.abs(evalTs - m.tsMs) < 90000;
        return '<button type="button" class="milestone-pill ' + (isAct ? 'active' : '') + '" onclick="jumpPayoffMilestone(\'' + strategy.id + '\',' + m.tsMs + ')">' + m.label + '</button>';
      }).join('') +
      '</div>'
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
      '<div><strong style="color:#b392eb;font-size:13px">\u{1F7E3} Vanilla Equivalent (1.0 Unit)</strong><div class="num" style="font-size:11px;color:var(--ink-secondary)">' + sideTwin.label + ' \u00B7 Cost: ' + fmtUsd(sideTwin.unitCostUsd, 0) + '/unit</div></div>' +
      '<div style="display:flex;gap:5px;flex-wrap:wrap">' +
      '<button class="btn btn-xs" type="button" onclick="copyOrderTicket(\'' + strategy.id + '\',this,\'normal\')">\u{1F4CB} Copy Normal</button>' +
      '<button class="btn btn-xs btn-purple" type="button" onclick="copyOrderTicket(\'' + strategy.id + '\',this,\'vanilla\')">\u{1F4CB} Copy Vanilla</button>' +
      '<button class="btn btn-xs" type="button" onclick="openMarkCopiedModal(\'' + strategy.id + '\',\'normal\')">\u{1F4CC} Pin Normal</button>' +
      '<button class="btn btn-xs btn-purple" type="button" onclick="openMarkCopiedModal(\'' + strategy.id + '\',\'vanilla\')">\u{1F4CC} Pin Vanilla</button>' +
      '</div>' +
      '</div>' +
      '<div class="legs-table-wrap"><table class="legs-table"><thead><tr><th>Side</th><th>Type</th><th>Exp</th><th class="num-col">Strike</th><th class="num-col">Unit</th><th class="num-col">Quote (BTC)</th><th class="num-col">Ask/Bid ($)</th></tr></thead><tbody>' + vRows + '</tbody></table></div>' +
      '<div class="num" style="font-size:11px;color:var(--muted)">Vanilla BE: <strong style="color:var(--ink)">' + (sideTwin.metrics.breakevens.map(b => fmtUsd(b, 0)).join(' / ') || '-') + '</strong>' + (sideTwin.metrics.beMovePct != null ? ' (\u00B1' + formatNumber(sideTwin.metrics.beMovePct, 2) + '%)' : '') + '</div>' +
      '<div class="vanilla-payoff-box"><canvas id="vanillaCanvas_' + strategy.id + '"></canvas></div>' +
      '</div>';
  }

  body.innerHTML =
    '<div id="epochSummaryStrip_' + strategy.id + '" class="greeks-strip">' +
    buildEpochSummaryPillsHtml(strategy, epoch, epochMetrics, scale) +
    '</div>' +
    '<div class="greeks-strip">' +
    '<span class="greek-pill">Active Opt Legs: <strong id="gActiveCnt_' + strategy.id + '" class="num">' + epoch.activeOptLegs.length + '/' + checkedLegs.filter(l => !l.isFuture).length + '</strong></span>' +
    '<span class="greek-pill">Black-76 \u0394: <strong id="gDelta_' + strategy.id + '" class="num">' + (dispDelta >= 0 ? '+' : '') + formatNumber(dispDelta, 3) + '</strong></span>' +
    '<span class="greek-pill">Net \u0393: <strong id="gGamma_' + strategy.id + '" class="num">' + formatNumber(greeks.gamma, 5) + '</strong></span>' +
    '<span class="greek-pill">Daily \u0398: <strong id="gTheta_' + strategy.id + '" class="num ' + (greeks.thetaDayUsd >= 0 ? 'pnl-pos' : 'pnl-neg') + '">' + formatUsdSigned(greeks.thetaDayUsd, 2) + '/d</strong></span>' +
    '<span class="greek-pill">Vega (+1% IV): <strong id="gVega_' + strategy.id + '" class="num">' + formatUsdSigned(greeks.vegaPctUsd, 2) + '</strong></span>' +
    '<span class="greek-pill">\u00B11\u03C3 Cone: <strong id="sigmaLbl_' + strategy.id + '" class="num">' + fmtUsd(oneSigmaLow, 0) + ' – ' + fmtUsd(oneSigmaHigh, 0) + '</strong></span>' +
    '<span class="greek-pill">Net PoP: <strong id="gPop_' + strategy.id + '" class="num" style="color:#7ea3f4">' + (expStats.popPct != null ? formatNumber(expStats.popPct, 1) + '%' : '-') + '</strong></span>' +
    '</div>' +
    '<div id="settledBarWrap_' + strategy.id + '">' + buildSettledAssumptionBarHtml(strategy, epoch, scale) + '</div>' +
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
    rangeSwitchHtml +
    futSwitchHtml +
    '<span style="display:inline-flex;align-items:center;gap:6px">Days passed: <strong id="dayLbl_' + strategy.id + '" class="num" style="color:#fff">' + formatEvalTimestampLabel(evalTs, timeline.baseTsMs) + '</strong></span>' +
    '<input id="dayRange_' + strategy.id + '" type="range" min="0" max="' + timeline.maxDays + '" step="0.1" value="' + selDays + '" style="width:125px">' +
    milestonePillsHtml +
    '<span style="display:inline-flex;align-items:center;gap:5px">IV: <strong id="ivLbl_' + strategy.id + '" class="num">' + Math.round(ivUsed) + '%</strong>' + ivShockHtml + '</span>' +
    '<input id="ivRange_' + strategy.id + '" type="range" min="15" max="160" step="1" value="' + Math.round(ivUsed) + '" style="width:88px">' +
    '</div>' +
    (vanillaSidePanelHtml
      ? '<div class="dh-dual-grid"><div class="payoff-canvas-box" style="height:300px"><canvas id="payoffCanvas_' + strategy.id + '"></canvas></div>' + vanillaSidePanelHtml + '</div>'
      : '<div class="payoff-canvas-box" style="height:285px"><canvas id="payoffCanvas_' + strategy.id + '"></canvas></div>');

  const canvas = document.getElementById('payoffCanvas_' + strategy.id);
  const vCanvas = document.getElementById('vanillaCanvas_' + strategy.id);
  const scaleSelect = document.getElementById('scaleMode_' + strategy.id);
  const dayInput = document.getElementById('dayRange_' + strategy.id);
  const ivInput = document.getElementById('ivRange_' + strategy.id);

  let lastDetachedSig = epoch.settledDetails.map(d => d.expiry + ':' + d.mode + ':' + d.settleSpot).join('|') + '|scale:' + scaleMode;

  const refreshCurve = (fromSlider = false) => {
    strategy.payoffScaleMode = scaleSelect.value;
    if (fromSlider) strategy.payoffExactTsMs = null;
    strategy.payoffDays = Number(dayInput.value);
    strategy.payoffIv = Number(ivInput.value);

    const curEvalTs = getEvalTimestampForStrategy(strategy, timeline);
    const curScale = getPayoffScale(strategy, polaritySign, checkedLegs);
    const curEpoch = partitionMultiExpiryEpoch(checkedLegs, curEvalTs, strategy, polaritySign, spot, useLiveBasis);
    const curEpochMetrics = computeEpochTargetMetrics(curEpoch, strategy, polaritySign, useLiveBasis ? spot : (strategy.btcPriceAtEntry || spot), useLiveBasis, feeRaw);

    const curExpYrs = Math.max(0.003, (curEpoch.targetExpiryMs - curEvalTs) / (365.25 * 86400000));
    const sLow = Math.round(spot * Math.exp(-(strategy.payoffIv / 100) * Math.sqrt(curExpYrs)));
    const sHigh = Math.round(spot * Math.exp((strategy.payoffIv / 100) * Math.sqrt(curExpYrs)));

    document.getElementById('dayLbl_' + strategy.id).textContent = formatEvalTimestampLabel(curEvalTs, timeline.baseTsMs);
    document.getElementById('ivLbl_' + strategy.id).textContent = strategy.payoffIv + '%';
    document.getElementById('sigmaLbl_' + strategy.id).textContent = fmtUsd(sLow, 0) + ' – ' + fmtUsd(sHigh, 0);
    document.getElementById('gActiveCnt_' + strategy.id).textContent = curEpoch.activeOptLegs.length + '/' + checkedLegs.filter(l => !l.isFuture).length;

    const sumStrip = document.getElementById('epochSummaryStrip_' + strategy.id);
    if (sumStrip) sumStrip.innerHTML = buildEpochSummaryPillsHtml(strategy, curEpoch, curEpochMetrics, curScale);

    const nextDetachedSig = curEpoch.settledDetails.map(d => d.expiry + ':' + d.mode + ':' + d.settleSpot).join('|') + '|scale:' + strategy.payoffScaleMode;
    if (nextDetachedSig !== lastDetachedSig) {
      lastDetachedSig = nextDetachedSig;
      const barWrap = document.getElementById('settledBarWrap_' + strategy.id);
      if (barWrap) barWrap.innerHTML = buildSettledAssumptionBarHtml(strategy, curEpoch, curScale);
    }

    const g = computeStrategyNetGreeks(strategy, spot, strategy.payoffIv, polaritySign, checkedLegs, curEvalTs);
    const effD = (strategy.perpModel || 'delta_removed') === 'delta_removed' && strategy.hasHedge ? 0.0 : g.delta;
    document.getElementById('gDelta_' + strategy.id).textContent = (effD >= 0 ? '+' : '') + formatNumber(effD, 3);
    document.getElementById('gGamma_' + strategy.id).textContent = formatNumber(g.gamma, 5);
    document.getElementById('gTheta_' + strategy.id).textContent = formatUsdSigned(g.thetaDayUsd, 2) + '/d';
    document.getElementById('gVega_' + strategy.id).textContent = formatUsdSigned(g.vegaPctUsd, 2);

    const popSt = computeTerminalExpectation(strategy, spot, strategy.payoffIv, polaritySign, checkedLegs, curEvalTs);
    const popEl = document.getElementById('gPop_' + strategy.id);
    if (popEl) popEl.textContent = popSt.popPct != null ? formatNumber(popSt.popPct, 1) + '%' : '-';

    mountPayoffChart(strategy, canvas, timeline, spot, sLow, sHigh, polaritySign, checkedLegs, vCanvas, sideTwin, curEvalTs, curEpoch, curEpochMetrics);
  };

  scaleSelect.addEventListener('change', () => refreshCurve(false));
  dayInput.addEventListener('input', () => refreshCurve(true));
  ivInput.addEventListener('input', () => refreshCurve(false));
  mountPayoffChart(strategy, canvas, timeline, spot, oneSigmaLow, oneSigmaHigh, polaritySign, checkedLegs, vCanvas, sideTwin, evalTs, epoch, epochMetrics);
}

function mountPayoffChart(strategy, canvas, timeline, liveSpot, oneSigmaLow, oneSigmaHigh, polaritySign, checkedLegs, vanillaCanvas = null, sideTwin = null, evalTsOverride = null, epochOverride = null, epochMetricsOverride = null) {
  if (!canvas || typeof Chart === 'undefined') return;
  const existing = payoffChartInstances.get(strategy.id);
  if (existing) existing.destroy();
  const existingTwin = payoffChartInstances.get(strategy.id + '_vanilla');
  if (existingTwin) existingTwin.destroy();

  const evalTs = evalTsOverride != null ? evalTsOverride : getEvalTimestampForStrategy(strategy, timeline);
  const useLiveBasis = strategy.payoffCostBasis === 'live';
  const refSpot = useLiveBasis ? liveSpot : (strategy.btcPriceAtEntry || liveSpot);
  const scale = getPayoffScale(strategy, polaritySign, checkedLegs);
  const perpModel = strategy.perpModel || (strategy.hasHedge ? 'delta_removed' : 'linear');
  const optChecked = checkedLegs.filter(l => !l.isFuture);
  const useNoDeltaEq = strategy.hasHedge && perpModel === 'delta_removed' && optChecked.length > 0;

  const customCostUsd = checkedLegs.map(l => (useLiveBasis && l.currentPriceUsd != null) ? l.currentPriceUsd : (l.entryPriceUsd != null ? l.entryPriceUsd : l.entryPrice * liveSpot));
  const rawFeeDrag = computeDeribitComboFeeUsd(useNoDeltaEq ? optChecked : checkedLegs, liveSpot, useNoDeltaEq ? null : customCostUsd);
  const feeDragScaled = rawFeeDrag * scale;

  const epoch = epochOverride || partitionMultiExpiryEpoch(checkedLegs, evalTs, strategy, polaritySign, liveSpot, useLiveBasis);
  const epochMetrics = epochMetricsOverride || computeEpochTargetMetrics(epoch, strategy, polaritySign, refSpot, useLiveBasis, rawFeeDrag);

  const { start, end } = computePayoffDomainBounds(strategy, liveSpot, epochMetrics, checkedLegs, sideTwin);
  const step = Math.max(5, Math.round((end - start) / 150));

  const xGridSet = new Set();
  for (let p = start; p <= end; p += step) xGridSet.add(p);
  epoch.activeAllLegs.forEach(l => { if (l.strike >= start && l.strike <= end) xGridSet.add(l.strike); });
  (epochMetrics.breakevens || []).forEach(b => { if (b >= start && b <= end) xGridSet.add(b); });
  if (epochMetrics.peakSpot >= start && epochMetrics.peakSpot <= end) xGridSet.add(epochMetrics.peakSpot);
  if (sideTwin) {
    if (sideTwin.callStrike >= start && sideTwin.callStrike <= end) xGridSet.add(sideTwin.callStrike);
    if (sideTwin.putStrike >= start && sideTwin.putStrike <= end) xGridSet.add(sideTwin.putStrike);
  }
  if (liveSpot >= start && liveSpot <= end) xGridSet.add(Math.round(liveSpot));
  const xGrid = [...xGridSet].sort((a, b) => a - b);

  const ivNum = Number(strategy.payoffIv) || strategy.liveAvgIv || chainBook.atmIv || DEFAULT_PAYOFF_IV;
  const baseTs = timeline.baseTsMs;
  const activeLegs = epoch.activeAllLegs;
  const baseLegIvs = activeLegs.map(l => l.isFuture ? 0 : solveLegImpliedVolDecimal(l, refSpot, ivNum, useLiveBasis, baseTs));
  const shockedIvsNow = activeLegs.map((l, i) => l.isFuture ? 0 : getShockedLegIvDecimal(l, baseLegIvs[i], strategy, evalTs, epoch.activeOptLegs));
  const shockedIvsExp = activeLegs.map((l, i) => l.isFuture ? 0 : getShockedLegIvDecimal(l, baseLegIvs[i], strategy, epoch.targetExpiryMs, epoch.activeOptLegs));

  const evalEpochAt = (s, ts, ivArr) => {
    if (useNoDeltaEq) {
      return (epoch.totalSettledUsd + evaluateDeltaRemovedOptionPnlUsd(epoch.activeOptLegs, s, ts, refSpot, polaritySign, useLiveBasis, ivNum)) * scale - feeDragScaled;
    }
    const activeSum = activeLegs.reduce((tot, leg, idx) => {
      const entryU = (useLiveBasis && leg.currentPriceUsd != null) ? leg.currentPriceUsd : (leg.entryPriceUsd != null ? leg.entryPriceUsd : leg.entryPrice * liveSpot);
      if (leg.isFuture) return tot + evaluateFutureLegPnlUsd(leg, s, polaritySign, perpModel, entryU);
      const expMs = parseExpiryToDate(leg.expiry).getTime();
      const yrs = Math.max(0, (expMs - ts) / (365.25 * 86400000));
      const fwdS = getForwardPriceForExpiry(s, leg.expiry, ts, leg.asset || selectedAsset, refSpot);
      const val = calculateOptionValue(fwdS, leg.strike, leg.type, yrs, ivArr[idx]);
      return tot + ((leg.side === 'buy' ? 1 : -1) * polaritySign) * (val - entryU) * leg.size;
    }, 0);
    return (epoch.totalSettledUsd + activeSum) * scale - feeDragScaled;
  };

  // 1) Dashed curve = At Target Expiry (T1 before settlement; T2 after T1 is settled!)
  const expiryPts = insertZeroCrossings(xGrid.map(p => ({ x: p, y: evalEpochAt(p, epoch.targetExpiryMs, shockedIvsExp) })));
  // 2) Solid curve (filled) = Scrolled Val Date / Now (starts at 0.0d Now and morphs smoothly)
  const scrolledPts = insertZeroCrossings(xGrid.map(p => ({ x: p, y: evalEpochAt(p, evalTs, shockedIvsNow) })));
  const zeroPts = [{ x: start, y: 0 }, { x: end, y: 0 }];

  // 3) Optional Faint Gray Ghost T1 Tent ("T1 Tent, as before") when front legs have been auto-detached
  let ghostTentPts = null;
  let ghostLabel = '';
  if (epoch.hasDetachedLegs && epoch.sortedGroups.length > 1) {
    const frontGrp = epoch.sortedGroups[0];
    const t1Ms = frontGrp.expMs;
    const allBaseIvs = checkedLegs.map(l => l.isFuture ? 0 : solveLegImpliedVolDecimal(l, refSpot, ivNum, useLiveBasis, baseTs));
    const allShockIvsT1 = checkedLegs.map((l, i) => l.isFuture ? 0 : getShockedLegIvDecimal(l, allBaseIvs[i], strategy, t1Ms, optChecked));
    ghostLabel = frontGrp.expiry + ' Tent, as before';
    ghostTentPts = xGrid.map(p => {
      const sumAll = checkedLegs.reduce((tot, leg, idx) => {
        const entryU = customCostUsd[idx];
        if (leg.isFuture) return tot + evaluateFutureLegPnlUsd(leg, p, polaritySign, perpModel, entryU);
        const expMs = parseExpiryToDate(leg.expiry).getTime();
        const yrs = Math.max(0, (expMs - t1Ms) / (365.25 * 86400000));
        const fwdS = getForwardPriceForExpiry(p, leg.expiry, t1Ms, leg.asset || selectedAsset, refSpot);
        const val = calculateOptionValue(fwdS, leg.strike, leg.type, yrs, allShockIvsT1[idx]);
        return tot + ((leg.side === 'buy' ? 1 : -1) * polaritySign) * (val - entryU) * leg.size;
      }, 0);
      return { x: p, y: sumAll * scale - feeDragScaled };
    });
  }

  // Markers on Target Expiry curve: White BE dots + Green Peak dot
  const beMarkerPts = (epochMetrics.breakevens || [])
    .filter(b => b >= start && b <= end)
    .map(b => ({ x: b, y: 0 }));

  const peakMarkerPts = [];
  if (!epochMetrics.uncappedUpside && epochMetrics.peakSpot != null && epochMetrics.peakSpot >= start && epochMetrics.peakSpot <= end) {
    const pkY = evalEpochAt(epochMetrics.peakSpot, epoch.targetExpiryMs, shockedIvsExp);
    if (pkY > 0) peakMarkerPts.push({ x: epochMetrics.peakSpot, y: pkY });
  }

  const greenColor = '#2ebd85', redColor = '#e05858';
  const greenRedSegment = { borderColor: ctx => (0.5 * (ctx.p0.parsed.y + ctx.p1.parsed.y) >= 0 ? greenColor : redColor) };
  const greenRedDashedSegment = { borderColor: ctx => (0.5 * (ctx.p0.parsed.y + ctx.p1.parsed.y) >= 0 ? 'rgba(46,189,133,0.86)' : 'rgba(224,88,88,0.86)') };

  const spotLinePlugin = {
    id: 'spotRefPlugin_' + strategy.id,
    afterDraw(ch) {
      const xScale = ch.scales.x, yScale = ch.scales.y;
      if (!xScale || !yScale) return;
      const ctx = ch.ctx;
      if (liveSpot && liveSpot >= xScale.min && liveSpot <= xScale.max) {
        const px = xScale.getPixelForValue(liveSpot);
        ctx.save(); ctx.beginPath(); ctx.setLineDash([3, 3]); ctx.strokeStyle = '#7ea3f4'; ctx.lineWidth = 1.2;
        ctx.moveTo(px, yScale.top); ctx.lineTo(px, yScale.bottom); ctx.stroke();
        ctx.fillStyle = '#7ea3f4'; ctx.font = '600 10px ui-monospace, monospace';
        ctx.fillText('Spot ' + fmtUsd(liveSpot, 0), Math.min(px + 4, xScale.right - 74), yScale.top + 12);
        ctx.restore();
      }
      if (epoch.hasDetachedLegs) {
        const cashScaled = epoch.totalSettledUsd * scale;
        if (cashScaled >= yScale.min && cashScaled <= yScale.max) {
          const py = yScale.getPixelForValue(cashScaled);
          ctx.save(); ctx.beginPath(); ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(86, 182, 200, 0.55)'; ctx.lineWidth = 1.1;
          ctx.moveTo(xScale.left, py); ctx.lineTo(xScale.right, py); ctx.stroke();
          ctx.fillStyle = '#56b6c8'; ctx.font = '600 10px ui-monospace, monospace';
          ctx.fillText('Settled ' + formatUsdSigned(cashScaled, 1) + ' fixed', xScale.left + 6, Math.max(yScale.top + 12, py - 4));
          ctx.restore();
        }
      }
    }
  };

  const daysPassed = Math.max(0, (evalTs - baseTs) / 86400000);
  const solidLabel = daysPassed < 0.03 ? 'Now (0.0d)' : ('Scrolled (+' + formatNumber(daysPassed, 1) + 'd)');
  const dashedLabel = 'At Expiry, ' + epoch.targetExpiryLabel;

  const datasets = [
    { label: 'Zero Line', data: zeroPts, borderColor: 'rgba(148,163,184,0.30)', borderWidth: 1, pointRadius: 0, borderDash: [4, 4] }
  ];
  if (ghostTentPts) {
    datasets.push({
      label: ghostLabel,
      data: ghostTentPts,
      borderColor: 'rgba(163, 174, 191, 0.44)',
      borderWidth: 1.5,
      pointRadius: 0,
      borderDash: [2, 4],
      fill: false
    });
  }
  datasets.push(
    {
      label: dashedLabel,
      data: expiryPts,
      borderColor: greenColor,
      segment: greenRedDashedSegment,
      borderWidth: 1.85,
      pointRadius: 0,
      borderDash: [6, 4],
      fill: false
    },
    {
      label: solidLabel,
      data: scrolledPts,
      borderColor: greenColor,
      segment: greenRedSegment,
      fill: { target: 'origin', above: 'rgba(46,189,133,0.13)', below: 'rgba(224,88,88,0.13)' },
      borderWidth: 2.4,
      pointRadius: 0
    }
  );
  if (beMarkerPts.length) {
    datasets.push({
      label: 'Breakeven',
      data: beMarkerPts,
      showLine: false,
      pointRadius: 4.5,
      pointHoverRadius: 6,
      pointBackgroundColor: '#ffffff',
      pointBorderColor: '#12151b',
      pointBorderWidth: 1.5
    });
  }
  if (peakMarkerPts.length) {
    datasets.push({
      label: 'Tent Peak',
      data: peakMarkerPts,
      showLine: false,
      pointRadius: 5,
      pointHoverRadius: 6.5,
      pointBackgroundColor: '#2ebd85',
      pointBorderColor: '#ffffff',
      pointBorderWidth: 1.5
    });
  }

  const hiddenLegendLabels = new Set(['Zero Line', 'Breakeven', 'Tent Peak']);

  const buildOptions = () => ({
    responsive: true, maintainAspectRatio: false, animation: false, parsing: false,
    interaction: { mode: 'nearest', axis: 'x', intersect: false },
    plugins: {
      legend: {
        position: 'top', align: 'end',
        labels: { color: '#a3aebf', boxWidth: 12, font: { size: 11 }, filter: item => !hiddenLegendLabels.has(item.text) }
      },
      tooltip: {
        filter: item => item.dataset.label !== 'Zero Line',
        callbacks: {
          title: items => {
            const xVal = items[0]?.parsed?.x;
            if (xVal == null) return '';
            const pctMove = liveSpot > 0 ? ((xVal - liveSpot) / liveSpot) * 100.0 : 0;
            return selectedAsset + ' ' + fmtUsd(xVal, 0) + ' (' + (pctMove >= 0 ? '+' : '') + formatNumber(pctMove, 2) + '% vs Spot)';
          },
          label: ctx => ctx.dataset.label + ': ' + formatUsdSigned(ctx.parsed.y, 2)
        }
      }
    },
    scales: {
      x: { type: 'linear', min: start, max: end, grid: { color: 'rgba(40,48,62,0.55)' }, ticks: { color: '#748094', maxTicksLimit: 8, callback: v => USD_SYM + formatNumber(v, 0) } },
      y: { grid: { color: 'rgba(40,48,62,0.55)' }, ticks: { color: '#748094', callback: v => formatUsdSigned(v, 0) } }
    }
  });

  payoffChartInstances.set(strategy.id, new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: { datasets },
    plugins: [spotLinePlugin],
    options: buildOptions()
  }));

  if (vanillaCanvas && sideTwin) {
    const mode = strategy.payoffScaleMode || 'unit1';
    const vScale = mode === 'whale' ? (strategy.amount || 1) : (mode === '1r' && sideTwin.metrics.maxRiskUsd > 0 ? (getTargetTradeRiskUsd(strategy) / sideTwin.metrics.maxRiskUsd) : 1.0);
    const vFee = computeDeribitComboFeeUsd(sideTwin.legs, liveSpot) * vScale;
    const ivDec = ivNum / 100.0;
    const vExpMs = parseExpiryToDate(sideTwin.expiry).getTime();
    const evalVanilla = (s, ts) => sideTwin.legs.reduce((tot, tl) => {
      const yrs = Math.max(0, (vExpMs - ts) / (365.25 * 86400000));
      const fwdS = getForwardPriceForExpiry(s, tl.expiry, ts, tl.asset || selectedAsset, liveSpot);
      const val = calculateOptionValue(fwdS, tl.strike, tl.type, yrs, ivDec);
      return tot + (tl.side === 'buy' ? 1 : -1) * (val - tl.entryPriceUsd) * tl.size * vScale;
    }, 0) - vFee;
    const vExpPts = insertZeroCrossings(xGrid.map(p => ({ x: p, y: evalVanilla(p, vExpMs) })));
    const vCurPts = insertZeroCrossings(xGrid.map(p => ({ x: p, y: evalVanilla(p, Math.min(vExpMs, evalTs)) })));
    payoffChartInstances.set(strategy.id + '_vanilla', new Chart(vanillaCanvas.getContext('2d'), {
      type: 'line',
      data: {
        datasets: [
          { label: 'Zero Line', data: zeroPts, borderColor: 'rgba(148,163,184,0.30)', borderWidth: 1, pointRadius: 0, borderDash: [4, 4] },
          { label: 'Vanilla At Expiry', data: vExpPts, borderColor: greenColor, segment: greenRedDashedSegment, borderWidth: 1.8, pointRadius: 0, borderDash: [6, 4], fill: false },
          { label: 'Vanilla Scrolled', data: vCurPts, borderColor: greenColor, segment: greenRedSegment, fill: { target: 'origin', above: 'rgba(46,189,133,0.13)', below: 'rgba(224,88,88,0.13)' }, borderWidth: 2.3, pointRadius: 0 }
        ]
      },
      plugins: [spotLinePlugin],
      options: buildOptions()
    }));
  }
}

function renderDrawerPricerTab(strategy, body, spot, ivUsed, polaritySign) {
  const checkedLegs = getCheckedLegs(strategy);
  const pct = strategy.limitSliderPct ?? 50, budget = getTargetTradeRiskUsd(strategy);
  const perpModel = strategy.perpModel || v2Settings.perpPayoffModel || 'linear';
  const baseM = computeUnifiedStrategyMetrics(checkedLegs, null, polaritySign, 0, strategy.btcPriceAtEntry, perpModel, ivUsed);
  const refRisk = baseM.maxRiskUsd || (polaritySign === -1 ? strategy.fadeMaxRiskUsd : strategy.copyMaxRiskUsd);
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
    const m = computeUnifiedStrategyMetrics(checkedLegs, simPricesUsd, polaritySign, feeUsd, spot, perpModel, ivUsed);
    return { simPricesNative, simPricesUsd, feeUsd, metrics: m };
  };

  const twin = strategy.retailTwin;
  const twinBoxHtml = (strategy.hasHedge && twin)
    ? '<div class="exec-box" style="border-color:rgba(168,85,247,0.45)">' +
    '<h4 style="color:#c084fc">Retail Vanilla Option Alternative (Zero Perp Re-Hedge Fee)</h4>' +
    '<div class="num" style="font-size:12px;color:var(--ink-secondary);line-height:1.7">' +
    '<div>\u2022 Recommended Structure: <strong style="color:#fff">' + twin.label + '</strong></div>' +
    '<div>\u2022 0.1 BTC Lot Debit Cost (Live Ask): <strong>' + fmtUsd(twin.unitCostUsd * 0.1, 2) + '</strong></div>' +
    '<div>\u2022 Breakevens: <strong>' + (twin.metrics.breakevens.map(b => fmtUsd(b, 0)).join(' / ') || '-') + '</strong> (\u00B1' + formatNumber(twin.metrics.beMovePct, 2) + '%)</div>' +
    '<div style="margin-top:8px"><button class="btn btn-xs btn-purple" type="button" id="stageVanillaBtn_' + strategy.id + '">\u26A1 Stage Retail Vanilla Straddle/Strangle</button></div>' +
    '</div>' +
    '</div>'
    : '';

  const expStats = computeTerminalExpectation(strategy, spot, ivUsed, polaritySign, checkedLegs);
  body.innerHTML =
    '<div class="exec-grid">' +
    '<div class="exec-box">' +
    '<h4>Tick-Safe Limit Pricer (' + checkedLegs.length + ' Checked Legs \u00B7 ' + (polaritySign === -1 ? 'FADE' : 'COPY') + ')</h4>' +
    '<div style="display:flex;align-items:center;gap:10px;margin:10px 0"><span style="font-size:11px;color:var(--muted)">Passive Bid</span><input id="limitSlider_' + strategy.id + '" type="range" min="0" max="100" step="5" value="' + pct + '" style="flex:1"><span style="font-size:11px;color:var(--muted)">Cross Ask</span></div>' +
    '<div id="limitReadout_' + strategy.id + '" class="num" style="font-size:12.5px;line-height:1.7"></div>' +
    '<div style="margin-top:10px"><button class="btn btn-xs ' + (polaritySign === -1 ? 'btn-cyan' : 'btn-primary') + '" type="button" id="stageBtn_' + strategy.id + '">\u26A1 Stage Checked Limit Orders (BUY First)</button></div>' +
    '</div>' +
    twinBoxHtml +
    '<div class="exec-box">' +
    '<h4>V4.2 Sizing &amp; Terminal Expectation</h4>' +
    '<div style="font-size:12px;color:var(--ink-secondary);line-height:1.75" class="num">' +
    '<div>\u2022 Target 1R Budget: <strong>' + fmtUsd(budget, 0) + '</strong></div>' +
    '<div>\u2022 Est. Combo + Hedge Fee (Scaled): <strong>' + fmtUsd(computeDeribitComboFeeUsd(checkedLegs, spot) * scale, 2) + '</strong></div>' +
    '<div>\u2022 Expected Terminal PnL: <strong>' + (expStats.expectedTerminalPnlUsd != null ? formatUsdSigned(expStats.expectedTerminalPnlUsd * scale, 0) : '-') + '</strong></div>' +
    '<div>\u2022 Net Probability of Profit: <strong>' + (expStats.popPct != null ? formatNumber(expStats.popPct, 1) + '%' : '-') + '</strong></div>' +
    '</div>' +
    '</div>' +
    '</div>';

  const updateReadout = val => {
    strategy.limitSliderPct = val;
    const { simPricesNative, metrics } = calcForPct(val);
    const rrLabel = metrics.isMultiExpiry ? 'R (Tent @ ' + metrics.frontExpiry + ')' : 'R';
    const rrTxt = metrics.rr === Infinity
      ? (metrics.beMovePct != null ? 'BE \u00B1' + formatNumber(metrics.beMovePct, 2) + '% (Uncapped)' : '\u221E Upside')
      : (metrics.rr != null ? formatNumber(metrics.rr, 2) + rrLabel : '-');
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
      const fmtLvl = b => leg.isFuture ? (fmtUsd(b[0], 1) + ' (' + fmtUsd(b[1], 0) + ')') : (formatNumber(b[0], 4) + ' [' + fmtUsd(b[0] * uSpot, 0) + '] \u00D7 ' + formatNumber(b[1], 1));
      const bids = (r.bids || []).map(fmtLvl).join(' \u00B7 ') || 'No Bid';
      const asks = (r.asks || []).map(fmtLvl).join(' \u00B7 ') || 'No Ask';
      const mySide = ((leg.side === 'buy' ? 1 : -1) * polaritySign) > 0 ? 'BUY' : 'SELL';
      const fwdHint = !leg.isFuture && r.underlying_price ? ' \u00B7 Fwd: <strong>' + fmtUsd(r.underlying_price, 0) + '</strong>' : '';
      return '<div class="exec-box"><h4>Whale: <span class="' + (leg.side === 'buy' ? 'pnl-pos' : 'pnl-neg') + '">' + leg.side.toUpperCase() + '</span> \u00B7 My Side: <span class="' + (mySide === 'BUY' ? 'pnl-pos' : 'pnl-neg') + '">' + mySide + '</span> ' + leg.instrument + '</h4><div class="num" style="font-size:11.5px;line-height:1.65;color:var(--ink-secondary)"><div>IV: <strong>' + (r.mark_iv ? formatNumber(r.mark_iv, 1) + '%' : 'Future') + '</strong>' + fwdHint + '</div><div class="pnl-neg">Asks (Long Ref): ' + asks + '</div><div class="pnl-pos">Bids (Short Ref): ' + bids + '</div></div></div>';
    }));
    body.innerHTML = '<div class="exec-grid">' + cards.join('') + '</div>';
  } catch (err) {
    body.innerHTML = '<div class="exec-box" style="color:var(--muted)">Live order-book depth unavailable (' + err.message + ').</div>';
  }
}
