// Live Deribit chain sync, strict Ask/Bid pricing, leg toggles, GEX & overview charts

// Fetch BOTH kind=option AND kind=future so Perpetual/Future Bid & Ask USD prices are 100% live!
async function syncEntireOptionChain(manualNotify = false) {
  const btn = document.getElementById('syncChainBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
  try {
    if (bridgeConfig.url) {
      try {
        const headers = bridgeConfig.token ? { Authorization: 'Bearer ' + bridgeConfig.token } : {};
        const bRes = await fetch(bridgeConfig.url.replace(/\/$/, '') + '?mode=dashboard', { headers });
        if (bRes.ok) {
          const bJson = await bRes.json();
          if (bJson?.oi && typeof bJson.oi === 'object') chainBook.baselineOi = Object.assign({}, bJson.oi, chainBook.baselineOi);
          if (bJson?.settings) {
            const st = bJson.settings;
            if (st.megaWhaleMinContracts || st.tier3MinContracts) {
              v2Settings.megaWhaleMinContracts = Number(st.megaWhaleMinContracts || st.tier3MinContracts);
              v2Settings.tier3MinContracts = v2Settings.megaWhaleMinContracts;
            }
            if (st.insiderMinContracts) v2Settings.insiderMinContracts = Number(st.insiderMinContracts);
            if (st.insiderMaxFrontDte) v2Settings.insiderMaxFrontDte = Number(st.insiderMaxFrontDte);
            if (st.insiderMinPlateauRr) v2Settings.insiderMinPlateauRr = Number(st.insiderMinPlateauRr);
          }
          if (bJson?.regime) {
            marketRegime.trend = bJson.regime.trend || marketRegime.trend;
            marketRegime.volRegime = bJson.regime.volRegime || marketRegime.volRegime;
            marketRegime.ret7d = Number(bJson.regime.ret7d ?? marketRegime.ret7d);
            marketRegime.ret30d = Number(bJson.regime.ret30d ?? marketRegime.ret30d);
            marketRegime.rv7d = Number(bJson.regime.rv7d ?? marketRegime.rv7d);
          }
          const csBadge = document.getElementById('cloudSyncBadge');
          if (csBadge) { csBadge.textContent = '☁️ Cloud Bridge Synced'; csBadge.className = 'badge badge-purple'; }
        }
      } catch (e) { }
    }

    const currencies = selectedAsset === 'ETH' ? ['ETH', 'BTC'] : ['BTC', 'ETH'];
    for (const cur of currencies) {
      // 1. Fetch Futures & Perpetual Ask/Bid USD quotes
      try {
        const futUrl = DERIBIT_PUBLIC_API + '/get_book_summary_by_currency?currency=' + encodeURIComponent(cur) + '&kind=future';
        const fRes = await fetch(futUrl, { cache: 'no-store' });
        if (fRes.ok) {
          const fJson = await fRes.json();
          (fJson.result || []).forEach(item => {
            const inst = item.instrument_name;
            const bid = item.bid_price != null && Number(item.bid_price) > 0 ? Number(item.bid_price) : null;
            const ask = item.ask_price != null && Number(item.ask_price) > 0 ? Number(item.ask_price) : null;
            const oi = Number(item.open_interest) || 0;
            if (chainBook.baselineOi[inst] == null) chainBook.baselineOi[inst] = oi;
            chainBook.items[inst] = { isFuture: true, openInterest: oi, bidPrice: bid, askPrice: ask, underlyingPrice: bid && ask ? 0.5 * (bid + ask) : (bid || ask) };
            if (inst === 'BTC-PERPETUAL') { chainBook.perpBid = bid; chainBook.perpAsk = ask; if (bid && ask && !chainBook.btcSpot) chainBook.btcSpot = 0.5 * (bid + ask); }
          });
        }
      } catch (e) { }

      // 2. Fetch Options Ask/Bid BTC quotes (STRICTLY NO MARK FALLBACK USED IN LEGS)
      const url = DERIBIT_PUBLIC_API + '/get_book_summary_by_currency?currency=' + encodeURIComponent(cur) + '&kind=option';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      const payload = await res.json();
      const items = payload.result || [];
      let atmClosestDiff = Infinity;
      items.forEach(item => {
        const inst = item.instrument_name, oi = Number(item.open_interest) || 0;
        if (chainBook.baselineOi[inst] == null) chainBook.baselineOi[inst] = oi;
        const bid = item.bid_price != null && Number(item.bid_price) > 0 ? Number(item.bid_price) : null;
        const ask = item.ask_price != null && Number(item.ask_price) > 0 ? Number(item.ask_price) : null;
        const markIv = item.mark_iv != null && Number(item.mark_iv) > 0 ? Number(item.mark_iv) : null;
        const uPrice = Number(item.underlying_price) || null;
        chainBook.items[inst] = { isFuture: false, openInterest: oi, bidPrice: bid, askPrice: ask, markIv, underlyingPrice: uPrice };
        if (cur === 'BTC' && uPrice) chainBook.btcSpot = uPrice;
        if (cur === 'ETH' && uPrice) chainBook.ethSpot = uPrice;
        if (cur === selectedAsset && uPrice && markIv) {
          const m = inst.match(/-(\d+)-[CP]$/);
          if (m) {
            const diff = Math.abs(parseInt(m[1], 10) - uPrice);
            if (diff < atmClosestDiff) { atmClosestDiff = diff; chainBook.atmIv = markIv; }
          }
        }
      });
    }

    if (Date.now() - marketRegime.updatedAtMs > 10 * 60 * 1000) {
      const earliestTs = rawFetchedRfqs.length ? Math.min(...rawFetchedRfqs.map(r => r.timestamp || Date.now())) : Date.now();
      await fetchAndComputeRegime(earliestTs);
    }

    chainBook.lastSyncMs = Date.now();
    applyChainBookToStrategies();
    updateActiveCopiesRadar();
    updatePulseAndKpis();
    renderGexChart();
    renderCurrentView();
  } catch (err) {
    if (manualNotify) showBanner('Live Deribit book sync warning: ' + err.message, 'warn');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⚡ Sync Live Ask/Bid & IV'; }
  }
}

// Strict Whale-Side Ask/Bid Pricing (BUY -> Ask, SELL -> Bid; NEVER Mark Price!)
function applyChainBookToStrategies() {
  const liveSpot = selectedAsset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot;
  parsedStrategies.forEach(strategy => {
    const pol = strategy.polaritySign || 1;
    let pricedCount = 0, liveEntryComplete = true;
    const liveActionPricesUsd = [];
    let ivSum = 0, ivCnt = 0;
    const perpModel = strategy.perpModel || v2Settings.perpPayoffModel || 'linear';

    strategy.legs.forEach(leg => {
      const book = chainBook.items[leg.instrument];
      const spot = (leg.asset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot) || book?.underlyingPrice || leg.entryIndexPrice || liveSpot;
      if (leg.entryPriceUsd == null && spot != null) { leg.entryIndexPrice = spot; leg.entryPriceUsd = leg.isFuture ? spot : (leg.entryPrice * spot); }

      const whaleSign = leg.side === 'buy' ? 1 : -1;
      const userSign = whaleSign * pol;

      if (leg.isExpired && leg.dateKey && chainBook.deliveryPrices[leg.dateKey] > 0) {
        const expSpot = chainBook.deliveryPrices[leg.dateKey];
        if (leg.isFuture) {
          leg.currentPrice = 1.0; leg.currentPriceUsd = expSpot; leg.quoteSideUsed = 'EXP'; leg.currentIndexPrice = expSpot;
          leg.pnlUsd = evaluateFutureLegPnlUsd(leg, expSpot, 1, perpModel, leg.entryPriceUsd);
          leg.actionPnlUsd = evaluateFutureLegPnlUsd(leg, expSpot, pol, perpModel, leg.entryPriceUsd);
          leg.pnl = leg.pnlUsd / expSpot;
        } else {
          const intrinsicUsd = leg.type === 'Call' ? Math.max(0, expSpot - leg.strike) : Math.max(0, leg.strike - expSpot);
          const payoffBtc = intrinsicUsd / expSpot;
          leg.currentPrice = payoffBtc; leg.currentPriceUsd = intrinsicUsd; leg.quoteSideUsed = 'EXP'; leg.currentIndexPrice = expSpot;
          const entryU = leg.entryPriceUsd != null ? leg.entryPriceUsd : leg.entryPrice * expSpot;
          leg.pnl = whaleSign * (payoffBtc - leg.entryPrice) * leg.size;
          leg.pnlUsd = whaleSign * (intrinsicUsd - entryU) * leg.size;
          leg.actionPnlUsd = userSign * (intrinsicUsd - entryU) * leg.size;
        }
        pricedCount++; liveEntryComplete = false;
        return;
      }

      if (!book) {
        leg.currentPrice = null; leg.currentPriceUsd = null; leg.quoteSideUsed = whaleSign > 0 ? 'NO ASK' : 'NO BID';
        liveEntryComplete = false;
        return;
      }

      leg.openInterest = book.openInterest;
      const baseOi = chainBook.baselineOi[leg.instrument];
      leg.deltaOi = baseOi != null ? (book.openInterest - baseOi) : 0;
      if (book.markIv) { leg.markIv = book.markIv; ivSum += book.markIv; ivCnt++; }

      if (leg.isFuture) {
        const whaleQuoteUsd = whaleSign > 0 ? book.askPrice : book.bidPrice;
        leg.quoteSideUsed = whaleSign > 0 ? 'Ask' : 'Bid';
        if (whaleQuoteUsd != null && whaleQuoteUsd > 0) {
          leg.currentPrice = 1.0;
          leg.currentPriceUsd = whaleQuoteUsd;
          leg.currentIndexPrice = whaleQuoteUsd;
          leg.pnlUsd = evaluateFutureLegPnlUsd(leg, whaleQuoteUsd, 1, perpModel, leg.entryPriceUsd);
          leg.actionPnlUsd = evaluateFutureLegPnlUsd(leg, whaleQuoteUsd, pol, perpModel, leg.entryPriceUsd);
          leg.pnl = leg.pnlUsd / whaleQuoteUsd;
          pricedCount++;
        } else {
          leg.currentPrice = null; leg.currentPriceUsd = null; leg.pnlUsd = null; leg.actionPnlUsd = null;
        }
        const userQuoteUsd = userSign > 0 ? book.askPrice : book.bidPrice;
        if (userQuoteUsd != null && userQuoteUsd > 0) { leg.liveEntryQuote = userQuoteUsd; liveActionPricesUsd.push(userQuoteUsd); }
        else { leg.liveEntryQuote = null; liveEntryComplete = false; }
      } else {
        const whaleQuoteBtc = whaleSign > 0 ? book.askPrice : book.bidPrice;
        leg.quoteSideUsed = whaleSign > 0 ? 'Ask' : 'Bid';
        if (whaleQuoteBtc != null && whaleQuoteBtc > 0 && spot != null) {
          leg.currentPrice = whaleQuoteBtc;
          leg.currentPriceUsd = whaleQuoteBtc * spot;
          leg.currentIndexPrice = spot;
          const entryU = leg.entryPriceUsd != null ? leg.entryPriceUsd : leg.entryPrice * spot;
          leg.pnl = whaleSign * (whaleQuoteBtc - leg.entryPrice) * leg.size;
          leg.pnlUsd = whaleSign * (leg.currentPriceUsd - entryU) * leg.size;
          leg.actionPnlUsd = userSign * (leg.currentPriceUsd - entryU) * leg.size;
          pricedCount++;
        } else {
          leg.currentPrice = null; leg.currentPriceUsd = null; leg.pnl = null; leg.pnlUsd = null; leg.actionPnlUsd = null;
        }
        const userOpenQuoteBtc = userSign > 0 ? book.askPrice : book.bidPrice;
        if (userOpenQuoteBtc != null && userOpenQuoteBtc > 0 && spot != null) {
          leg.liveEntryQuote = userOpenQuoteBtc;
          liveActionPricesUsd.push(userOpenQuoteBtc * spot);
        } else {
          leg.liveEntryQuote = null; liveEntryComplete = false;
        }
      }
    });

    if (ivCnt > 0) {
      strategy.liveAvgIv = Math.round((ivSum / ivCnt) * 10) / 10;
      if (!strategy.payoffIv) strategy.payoffIv = Math.round(strategy.liveAvgIv);
    }
    if (strategy.hasHedge) strategy.retailTwin = buildRetailVanillaTwin(strategy);

    const regAtEntry = evaluateRegimeAtTimestamp(strategy.timestamp);
    strategy.regimeAtEntry = regAtEntry;
    const copyM = computeExactUsdMetrics(strategy.legs, null, 1, 0, strategy.btcPriceAtEntry, perpModel);
    const fadeM = computeExactUsdMetrics(strategy.legs, null, -1, 0, strategy.btcPriceAtEntry, perpModel);
    const slv = evaluateStage3V3SleeveAndTiers(strategy.strategyName, strategy.baseOptStrategy, strategy.entryDte, copyM, fadeM, strategy.amount, strategy.campaignClips, strategy.sessionTag, strategy.hasHedge, regAtEntry, strategy.retailTwin);
    const insiderInfo = evaluateSigInsider(strategy.strategyName, strategy.legs, strategy.entryDte, strategy.amount, strategy.hasHedge, strategy.btcPriceAtEntry, strategy.timestamp);

    Object.assign(strategy, {
      isInsider: insiderInfo.isInsider,
      retailSpreadText: insiderInfo.retailSpreadText,
      isSignal: slv.isSignal || insiderInfo.isInsider,
      sleeve: slv.isSignal ? slv.sleeve : (insiderInfo.isInsider ? 'INSIDER' : null),
      sleeveFull: slv.isSignal ? slv.sleeveFull : (insiderInfo.isInsider ? 'R6_SIG_INSIDER_Convex' : null),
      mode: slv.mode,
      polaritySign: slv.polaritySign,
      convictionWeight: slv.isSignal ? slv.weight : (insiderInfo.isInsider ? (v2Settings.weights.INSIDER || 1.15) : 1.0),
      actionStructure: slv.isSignal ? slv.actionStructure : (insiderInfo.isInsider ? insiderInfo.retailSpreadText : slv.actionStructure),
      sleeveExpectedR: slv.isSignal ? slv.expectedNetR : (insiderInfo.isInsider ? 4.81 : slv.expectedNetR),
      sleeveOosWinPct: slv.isSignal ? slv.oosWinPct : (insiderInfo.isInsider ? 83.3 : slv.oosWinPct),
      sleeveReason: slv.isSignal ? slv.reason : (insiderInfo.isInsider ? insiderInfo.reason : slv.reason),
      sizeBucket: slv.sizeBucket, t2SizeHint: slv.t2SizeHint, t2SizeCls: slv.t2SizeCls,
      t2SessTxt: slv.t2SessTxt, t2SessCls: slv.t2SessCls,
      burstType: slv.burstType, t2BurstTxt: slv.t2BurstTxt, t2BurstCls: slv.t2BurstCls,
      isTier3Mega: slv.isTier3Mega
    });

    const checkedLegs = getCheckedLegs(strategy);
    const activeMetrics = computeExactUsdMetrics(checkedLegs, null, strategy.polaritySign, 0, strategy.btcPriceAtEntry, perpModel);
    const plateauM = computePlateauConvexMetrics(checkedLegs, strategy.btcPriceAtEntry, strategy.timestamp, strategy.polaritySign);
    strategy.actionMaxRiskUsd = activeMetrics.maxRiskUsd;
    strategy.actionMaxRewardUsd = activeMetrics.maxRewardUsd;
    strategy.actionRr = activeMetrics.rr;
    strategy.actionHasCappedRr = activeMetrics.hasCappedRr;
    strategy.isFrontExpiryMetric = Boolean(activeMetrics.isFrontExpiryMetric);
    strategy.breakevens = activeMetrics.breakevens;
    strategy.beMovePct = activeMetrics.beMovePct;
    strategy.plateauRr = plateauM.plateauRr;
    strategy.plateauUsd = plateauM.plateauUsd;
    strategy.peakProfitUsd = plateauM.peakProfitUsd;
    strategy.peakSpot = activeMetrics.peakSpot || plateauM.peakSpot;
    strategy.effectiveRr = (activeMetrics.hasCappedRr && Number.isFinite(activeMetrics.rr))
      ? activeMetrics.rr
      : (plateauM.plateauRr != null ? plateauM.plateauRr : null);
    strategy.maxPeakProfitUsd = (Number.isFinite(activeMetrics.maxRewardUsd) && activeMetrics.maxRewardUsd > 0)
      ? activeMetrics.maxRewardUsd
      : (plateauM.peakProfitUsd != null ? plateauM.peakProfitUsd : null);

    strategy.avgLegIv = strategy.liveAvgIv || strategy.entryAvgIv || null;
    const refSpotForPop = liveSpot || strategy.btcPriceAtEntry || 65000;
    const popStats = computeTerminalExpectation(strategy, refSpotForPop, strategy.avgLegIv || DEFAULT_PAYOFF_IV, strategy.polaritySign, checkedLegs);
    strategy.netPopPct = popStats.popPct;

    strategy.pricedLegCount = pricedCount;
    const pricedChecked = checkedLegs.filter(l => l.pnlUsd != null);
    strategy.whaleMtmPnlUsd = pricedChecked.length > 0 ? pricedChecked.reduce((s, l) => s + (l.pnlUsd || 0), 0) : null;
    strategy.actionPnlUsd = pricedChecked.length > 0 ? pricedChecked.reduce((s, l) => s + (l.actionPnlUsd || 0), 0) : null;

    const minDenomFloor = Math.max(100, (strategy.amount || 1) * (selectedAsset === 'ETH' ? 5 : 25));
    const safeWhaleBasis = strategy.copyMaxRiskUsd > 0
      ? strategy.copyMaxRiskUsd
      : Math.max(Math.abs(strategy.plateauUsd || 0), strategy.whaleNetEntryUsd || 0, minDenomFloor);
    const safeActionBasis = strategy.actionMaxRiskUsd > 0
      ? strategy.actionMaxRiskUsd
      : Math.max(Math.abs(strategy.plateauUsd || 0), strategy.whaleNetEntryUsd || 0, minDenomFloor);

    strategy.whaleMtmPnlPct = (strategy.whaleMtmPnlUsd != null && safeWhaleBasis > 0) ? (strategy.whaleMtmPnlUsd / safeWhaleBasis) * 100.0 : null;
    strategy.actionPnlPct = (strategy.actionPnlUsd != null && safeActionBasis > 0) ? (strategy.actionPnlUsd / safeActionBasis) * 100.0 : null;

    if (liveEntryComplete && liveActionPricesUsd.length === strategy.legs.length) {
      const liveM = computeExactUsdMetrics(strategy.legs, liveActionPricesUsd, strategy.polaritySign, 0, liveSpot, perpModel);
      strategy.liveActionRiskUsd = liveM.maxRiskUsd;
      strategy.liveActionRr = liveM.rr;
      strategy.liveBeMovePct = liveM.beMovePct;
      if (strategy.actionHasCappedRr && strategy.actionRr > 0 && Number.isFinite(liveM.rr)) {
        strategy.rrSlipPct = ((strategy.actionRr - liveM.rr) / strategy.actionRr) * 100.0;
      } else if (!strategy.actionHasCappedRr && strategy.actionMaxRiskUsd > 0 && liveM.maxRiskUsd > 0) {
        strategy.rrSlipPct = ((liveM.maxRiskUsd - strategy.actionMaxRiskUsd) / strategy.actionMaxRiskUsd) * 100.0;
      }
      strategy.entryDiscountPct = strategy.rrSlipPct != null ? -strategy.rrSlipPct : null;
    } else {
      strategy.liveActionRr = null; strategy.rrSlipPct = null; strategy.entryDiscountPct = null;
    }
  });
}

function isCheaperThanWhale(s) {
  if (s.dte <= 0.2) return false;
  if (s.actionHasCappedRr && s.liveActionRr != null && s.actionRr != null && s.liveActionRr > s.actionRr * 1.03) return true;
  if (!s.actionHasCappedRr && s.liveActionRiskUsd != null && s.actionMaxRiskUsd != null && s.liveActionRiskUsd < s.actionMaxRiskUsd * 0.97) return true;
  return false;
}

// Toggle individual leg or header Select-All / Deselect-All checkbox
function toggleLegCheckbox(strategyId, legIdx, isChecked) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s || !s.legs[legIdx]) return;
  s.legs[legIdx].checked = Boolean(isChecked);
  s.drawerOpen = true; // Auto-open payoff drawer so user immediately sees selected-leg payoff!
  applyChainBookToStrategies();
  renderStrategiesTable();
}
function toggleAllLegsCheckbox(strategyId, checkAll) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.legs.forEach(l => { l.checked = Boolean(checkAll); });
  s.drawerOpen = true;
  applyChainBookToStrategies();
  renderStrategiesTable();
}

function computeChainGexByStrike() {
  const spot = selectedAsset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot;
  if (!spot || spot <= 0) return [];
  const strikeGex = new Map(), now = Date.now();
  Object.entries(chainBook.items).forEach(([inst, book]) => {
    if (book.isFuture || !inst.startsWith(selectedAsset + '-') || !book.openInterest) return;
    const m = inst.match(/^(BTC|ETH)-([0-9A-Z]+)-(\d+)-([CP])$/);
    if (!m) return;
    const expMs = parseExpiryToDate(m[2]).getTime();
    if (expMs <= now) return;
    const years = (expMs - now) / (365.25 * 86400000), strike = parseInt(m[3], 10);
    if (strike < spot * 0.65 || strike > spot * 1.45) return;
    const type = m[4] === 'C' ? 'Call' : 'Put';
    const iv = (book.markIv || chainBook.atmIv || DEFAULT_PAYOFF_IV) / 100;
    const { gamma } = calculateOptionGreeks(spot, strike, type, years, iv);
    const gexUsdMillions = ((type === 'Call' ? 1 : -1) * book.openInterest * gamma * spot * spot * 0.01) / 1e6;
    strikeGex.set(strike, (strikeGex.get(strike) || 0) + gexUsdMillions);
  });
  return [...strikeGex.entries()].map(([strike, gex]) => ({ strike, gex })).sort((a, b) => a.strike - b.strike);
}

function renderGexChart() {
  const canvas = document.getElementById('gexChart');
  if (!canvas || typeof Chart === 'undefined') return;
  const gexRows = computeChainGexByStrike(), sub = document.getElementById('gexSubtitle');
  if (gexRows.length === 0) { if (sub) sub.textContent = 'Sync chain for live GEX'; return; }

  let maxPos = { strike: null, gex: -Infinity }, maxNeg = { strike: null, gex: Infinity };
  gexRows.forEach(r => { if (r.gex > maxPos.gex) maxPos = r; if (r.gex < maxNeg.gex) maxNeg = r; });
  if (maxPos.strike) {
    document.getElementById('kpiPosGex').textContent = fmtUsd(maxPos.strike, 0);
    document.getElementById('kpiNegGex').textContent = maxNeg.gex < 0
      ? '-GEX Vacuum: ' + fmtUsd(maxNeg.strike, 0) + ' (' + formatNumber(maxNeg.gex, 2) + 'M)'
      : 'Peak +GEX: +' + fmtUsd(maxPos.gex, 2) + 'M';
  }
  if (sub) sub.textContent = gexRows.length + ' active strikes (±40% spot)';

  if (gexChartInstance) gexChartInstance.destroy();
  gexChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: gexRows.map(r => r.strike),
      datasets: [{ label: 'Net GEX (M USD / 1%)', data: gexRows.map(r => r.gex), backgroundColor: gexRows.map(r => r.gex >= 0 ? 'rgba(16,185,129,0.72)' : 'rgba(239,68,68,0.72)'), borderRadius: 2 }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      onClick: (_, elements) => { if (elements.length > 0) setStrikeFilter(gexRows[elements[0].index].strike); },
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { color: 'rgba(34,48,73,0.35)' }, ticks: { color: '#7b8da8', maxTicksLimit: 10, callback: function (v) { return USD_SYM + formatNumber(this.getLabelForValue(v), 0); } } },
        y: { grid: { color: 'rgba(34,48,73,0.35)' }, ticks: { color: '#7b8da8', callback: v => (v >= 0 ? '+' : '') + formatNumber(v, 1) + 'M' } }
      }
    }
  });
}

function renderChart() {
  const canvas = document.getElementById('optionsChart');
  if (!canvas || typeof Chart === 'undefined') return;
  const filterValue = document.getElementById('expiryFilter')?.value || 'All';
  const sortedUniqueStrikes = [...new Set(globalDataset.map(d => d.strike))].sort((a, b) => a - b);
  const categories = ['Call Buy Blocked', 'Call Sell Blocked', 'Put Buy Blocked', 'Put Sell Blocked'];
  const colors = { 'Call Buy Blocked': '#10b981', 'Call Sell Blocked': '#f97316', 'Put Buy Blocked': '#eab308', 'Put Sell Blocked': '#38bdf8' };

  const scopedTotals = new Map();
  let maxGlobalVolume = 0;
  globalDataset.forEach(record => {
    if (filterValue !== 'All' && record.expiry !== filterValue) return;
    const key = record.strike + '|' + record.category;
    const tot = (scopedTotals.get(key) || 0) + (Number(record.volume) || 0);
    scopedTotals.set(key, tot);
    if (tot > maxGlobalVolume) maxGlobalVolume = tot;
  });

  const xAxisLimit = maxGlobalVolume * 1.05 || 10;
  const datasets = categories.map(cat => {
    const isCall = cat.startsWith('Call');
    return {
      label: cat,
      data: sortedUniqueStrikes.map(strike => {
        const sum = scopedTotals.get(strike + '|' + cat) || 0;
        return isCall ? -sum : sum;
      }),
      backgroundColor: colors[cat], borderColor: colors[cat], borderWidth: 1, barThickness: 7, grouped: false
    };
  });

  if (chartInstance) chartInstance.destroy();
  chartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: { labels: sortedUniqueStrikes, datasets },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      onClick: (_, elements) => { if (elements.length > 0) setStrikeFilter(sortedUniqueStrikes[elements[0].index]); },
      scales: {
        x: { min: -xAxisLimit, max: xAxisLimit, grid: { color: 'rgba(34,48,73,0.4)' }, ticks: { color: '#7b8da8', callback: val => formatNumber(Math.abs(val), 0) } },
        y: { reverse: true, grid: { color: 'rgba(34,48,73,0.4)' }, ticks: { color: '#7b8da8', font: { size: 11 }, callback: function (v) { return USD_SYM + formatNumber(this.getLabelForValue(v), 0); } } }
      },
      plugins: { legend: { position: 'bottom', labels: { color: '#b0bfd4', boxWidth: 12, font: { size: 11 } } } }
    }
  });
}

function setStrikeFilter(strike) {
  selectedStrikeFilter = selectedStrikeFilter === strike ? null : strike;
  const chip = document.getElementById('strikeFilterChip');
  if (chip) {
    if (selectedStrikeFilter != null) { chip.textContent = 'Strike: ' + fmtUsd(selectedStrikeFilter, 0) + ' ×'; chip.classList.remove('hidden'); }
    else chip.classList.add('hidden');
  }
  visibleCardLimit = 25; renderCurrentView();
}
function clearStrikeFilter() { selectedStrikeFilter = null; document.getElementById('strikeFilterChip')?.classList.add('hidden'); renderCurrentView(); }
