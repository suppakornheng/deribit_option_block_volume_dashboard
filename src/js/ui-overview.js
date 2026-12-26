// Pulse strip, KPIs, view tabs, sleeve sub-filters, navigation, ticket & JSON/JSONL copy

function updatePulseAndKpis() {
  document.getElementById('pulseBtcSpot').textContent = chainBook.btcSpot ? fmtUsd(chainBook.btcSpot, 0) : '-';
  document.getElementById('pulsePerpBook').textContent = (chainBook.perpAsk && chainBook.perpBid) ? (fmtUsd(chainBook.perpAsk, 1) + ' / ' + fmtUsd(chainBook.perpBid, 1)) : '-';
  document.getElementById('pulseEthSpot').textContent = chainBook.ethSpot ? fmtUsd(chainBook.ethSpot, 0) : '-';
  document.getElementById('pulseAtmIv').textContent = chainBook.atmIv ? formatNumber(chainBook.atmIv, 1) + '%' : '-';

  const regBadge = document.getElementById('pulseRegimeBadge');
  if (regBadge) {
    regBadge.textContent = marketRegime.trend + ' (7d ' + (marketRegime.ret7d >= 0 ? '+' : '') + formatNumber(marketRegime.ret7d, 1) + '%)';
    regBadge.className = 'badge ' + (marketRegime.trend === 'Bull Trend' ? 'badge-warn' : (marketRegime.trend === 'Bear / Pullback' ? 'badge-neg' : 'badge-pos'));
  }
  const rvBadge = document.getElementById('pulseRvBadge');
  if (rvBadge) {
    rvBadge.textContent = formatNumber(marketRegime.rv7d, 1) + '% (' + marketRegime.volRegime.split(' ')[0] + ')';
    rvBadge.className = 'badge ' + (marketRegime.rv7d < 40 ? 'badge-pos' : 'badge-info');
  }

  document.getElementById('kpiRegimeState').textContent = marketRegime.trend;
  document.getElementById('kpiRegimeSub').textContent = '7d: ' + (marketRegime.ret7d >= 0 ? '+' : '') + formatNumber(marketRegime.ret7d, 1) + '% \u00B7 30d: ' + (marketRegime.ret30d >= 0 ? '+' : '') + formatNumber(marketRegime.ret30d, 1) + '% \u00B7 RV: ' + formatNumber(marketRegime.rv7d, 1) + '%';

  let callVol = 0, putVol = 0;
  globalDataset.forEach(r => { if (r.category.startsWith('Call')) callVol += r.volume; else putVol += r.volume; });
  const totVol = callVol + putVol, callPct = totVol > 0 ? (callVol / totVol) * 100 : 50;
  document.getElementById('pulsePcFill').style.width = callPct + '%';
  document.getElementById('pulsePcText').textContent = totVol > 0 ? formatNumber(callPct, 0) + '% C / ' + formatNumber(100 - callPct, 0) + '% P' : '-';
  document.getElementById('pulseSyncAge').textContent = chainBook.lastSyncMs ? new Date(chainBook.lastSyncMs).toTimeString().split(' ')[0] : 'Pending';

  const signals = parsedStrategies.filter(s => s.isSignal);
  const insiderList = parsedStrategies.filter(s => s.isInsider);
  const megaList = parsedStrategies.filter(s => s.isTier3Mega);
  const dhList = parsedStrategies.filter(s => s.hasHedge);
  const cheaper = parsedStrategies.filter(s => isCheaperThanWhale(s));

  document.getElementById('kpiTotalCombos').textContent = formatNumber(parsedStrategies.length, 0);
  document.getElementById('kpiTotalContracts').textContent = formatNumber(rawFetchedRfqs.length, 0) + ' raw clips \u00B7 ' + formatNumber(dhList.length, 0) + ' DH synthetic';
  document.getElementById('kpiCopySignals').textContent = formatNumber(signals.length, 0) + ' T1 \u00B7 ' + formatNumber(insiderList.length, 0) + ' Insider';
  document.getElementById('kpiCheaperCount').textContent = insiderList.length + ' SIG_INSIDER \u00B7 ' + megaList.length + ' T3 Mega \u00B7 ' + cheaper.length + ' Better Px';

  const cap = getPortfolioCapState();
  const openPct = (cap.totalOpenUsd / cap.bankroll) * 100.0, friPct = (cap.peakExpUsd / cap.bankroll) * 100.0;
  document.getElementById('kpiMyOpenRisk').textContent = fmtUsd(cap.totalOpenUsd, 0);
  document.getElementById('kpiMyOpenPnl').textContent = 'Fri Peak: ' + formatNumber(friPct, 1) + '%/' + v2Settings.maxExpiryCapPct + '% \u00B7 Tot: ' + formatNumber(openPct, 1) + '%/' + v2Settings.maxOpenCapPct + '%';

  const t3Lbl = document.getElementById('tabT3MinLbl');
  if (t3Lbl) t3Lbl.textContent = formatNumber(v2Settings.tier3MinContracts, 0);
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
  setTxt('tabCountAll', parsedStrategies.length);
  setTxt('tabCountSignals', signals.length);
  setTxt('tabCountInsider', insiderList.length);
  setTxt('tabCountMega', megaList.length);
  setTxt('tabCountHedged', dhList.length);
  setTxt('tabCountCheaper', cheaper.length);
  setTxt('tabCountPortfolio', activeCopies.length);
}

function setViewTab(tab) {
  currentViewTab = tab; visibleCardLimit = 25;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  const isFlow = (tab !== 'portfolio' && tab !== 'backtest');
  document.getElementById('sleeveSubFilterBar')?.classList.toggle('hidden', tab !== 'signals');
  document.getElementById('flowCommandBar').classList.toggle('hidden', !isFlow);
  document.getElementById('flowContainer').classList.toggle('hidden', !isFlow);
  document.getElementById('portfolioView').classList.toggle('hidden', tab !== 'portfolio');
  document.getElementById('backtestView').classList.toggle('hidden', tab !== 'backtest');
  renderCurrentView();
}
function setSleeveSubFilter(slv) {
  sleeveSubFilter = slv;
  document.querySelectorAll('#sleeveSubFilterBar .toggle-pill').forEach(el => el.classList.toggle('active', el.dataset.sleeve === slv));
  visibleCardLimit = 25; renderCurrentView();
}
function renderCurrentView() {
  if (currentViewTab === 'portfolio') renderPortfolioView();
  else if (currentViewTab === 'backtest') renderBacktestView();
  else renderStrategiesTable();
}
function renderChartAndTable() { renderChart(); renderCurrentView(); }

function toggleGlobalVanillaForDh() {
  v2Settings.useVanillaForDhCopy = !v2Settings.useVanillaForDhCopy;
  const btn = document.getElementById('retailVanillaHeaderBtn');
  if (btn) {
    btn.textContent = 'Retail Vanilla DH: ' + (v2Settings.useVanillaForDhCopy ? 'ON' : 'OFF');
    btn.className = 'btn btn-xs ' + (v2Settings.useVanillaForDhCopy ? 'btn-purple' : '');
  }
  applyChainBookToStrategies();
  renderCurrentView();
}

function jumpToIdeaFromPortfolio(strategyId) {
  selectedStrikeFilter = null;
  dateFilterFrom = null;
  dateFilterTo = null;
  document.getElementById('strikeFilterChip')?.classList.add('hidden');
  ['strategyFilter', 'comboTypeFilter', 'sessionFilter', 'tier2SizeFilter', 'expiryFilter'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = 'All';
  });
  const minR = document.getElementById('minRiskInput');
  if (minR) minR.value = '';

  searchQuery = String(strategyId);
  const sInp = document.getElementById('searchInput');
  if (sInp) sInp.value = searchQuery;

  const target = parsedStrategies.find(x => x.id === String(strategyId));
  if (target) target.drawerOpen = true;

  setViewTab('all');
  setTimeout(() => {
    const cardEl = document.getElementById('card_' + strategyId);
    if (cardEl) {
      cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      cardEl.classList.add('card-jump-highlight');
    }
  }, 60);
}

function copyOrderTicket(strategyId, btnEl, forceType = null) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  if (forceType === 'vanilla' && s.hasHedge) {
    const twin = buildRetailVanillaTwin(s, getActiveDrawerPolaritySign(s));
    if (twin && navigator.clipboard?.writeText) {
      const txt = '\u{1F7E3} RETAIL VANILLA TICKET (RFQ #' + s.id + ')\n' + twin.label + '\n' +
        twin.legs.map((tl, i) => (i + 1) + ') ' + tl.side.toUpperCase() + ' 1.0x ' + tl.instrument + ' @ ' + formatNumber(tl.entryPrice, 4) + ' (' + fmtUsd(tl.entryPriceUsd, 0) + ' ' + tl.quoteSideUsed + ')').join('\n');
      navigator.clipboard.writeText(txt).then(() => { const o = btnEl.textContent; btnEl.textContent = '\u2713 Vanilla Copied'; setTimeout(() => { btnEl.textContent = o; }, 1300); });
      return;
    }
  }
  const pol = s.polaritySign || 1, budget = getTargetTradeRiskUsd(s);
  const checked = getCheckedLegs(s);
  const scale = (s.actionMaxRiskUsd && s.actionMaxRiskUsd > 0) ? (budget / s.actionMaxRiskUsd) : 1;
  const tInfo = formatTimestampWithSession(s.timestamp);
  const sigHeader = s.isInsider ? ' [SIG_INSIDER \u00B7 ' + (s.plateauRr === Infinity ? 'Credit \u221E' : formatNumber(s.plateauRr, 1) + 'x Plateau') + ']' : (s.isSignal ? ' [' + s.sleeveFull + ']' : '');
  const lines = [
    '\u{1F40B} WHALE BLOCK RFQ V4.2: ' + s.strategyName + sigHeader,
    ...(s.comboType ? ['Combo: ' + s.comboType + ' [' + s.comboId + ']'] : []),
    'ID: ' + s.id + ' | Size: ' + formatNumber(s.amount, 1) + ' cts | Spot: ' + fmtUsd(s.btcPriceAtEntry, 0) + ' | DTE: ' + formatNumber(s.entryDte, 1) + 'd',
    'Time: ' + tInfo.plainText,
    'YOUR ACTION: ' + s.actionStructure + ' | My 1R Alloc: ' + fmtUsd(budget, 0)
  ];
  if (s.retailInsiderSpread) lines.push('Small-Account Guard: ' + s.retailInsiderSpread);
  if (s.hasHedge && v2Settings.useVanillaForDhCopy && s.retailTwin && s.mode === 'COPY') {
    const vLots = roundDeribitLots(s.retailTwin.metrics.maxRiskUsd > 0 ? (budget / s.retailTwin.metrics.maxRiskUsd) : 0.1, selectedAsset, false);
    s.retailTwin.legs.forEach((tl, idx) => {
      lines.push((idx + 1) + ') BUY ' + vLots + 'x ' + tl.instrument + ' @ Ask ' + formatNumber(tl.entryPrice, 4) + ' (' + fmtUsd(tl.entryPriceUsd, 0) + ') [Retail Vanilla]');
    });
  } else {
    checked.forEach((l, idx) => {
      const mySide = ((l.side === 'buy' ? 1 : -1) * pol) > 0 ? 'BUY' : 'SELL';
      const rawQ = l.isFuture ? (l.usdNotional || l.size * s.btcPriceAtEntry) * scale : l.size * scale;
      const lots = roundDeribitLots(rawQ, l.asset, l.isFuture);
      lines.push((idx + 1) + ') ' + mySide + ' ' + (l.isFuture ? fmtUsd(lots, 0) : lots + 'x') + ' ' + l.instrument + ' (Entry ' + fmtUsd(l.entryPriceUsd, 0) + ' | Now ' + fmtUsd(l.currentPriceUsd, 0) + ')');
    });
  }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(lines.join('\n')).then(() => {
      const orig = btnEl.textContent;
      btnEl.textContent = '\u2713 Copied';
      setTimeout(() => { btnEl.textContent = orig; }, 1300);
    }).catch(() => { });
  }
}

// Copy raw JSONL (1-line per clip) or Pretty-Printed JSON (2-space indent)
function copyRawJson(strategyId, pretty = false, btnEl = null) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  const clipIdSet = new Set((s.clipIds && s.clipIds.length ? s.clipIds : [s.id]).map(String));
  let matched = rawFetchedRfqs.filter(r => clipIdSet.has(String(r.id ?? r.request_id ?? '')));

  if (!matched.length) {
    matched = [{
      id: Number.isFinite(Number(s.id)) ? Number(s.id) : s.id,
      timestamp: s.timestamp,
      direction: s.rfqDirection,
      amount: s.amount,
      combo_id: s.comboId || undefined,
      mark_price: s.rawMarkPrice ?? undefined,
      index_prices: { [selectedAsset.toLowerCase() + '_usd']: s.btcPriceAtEntry },
      legs: s.legs.filter(l => !l.isFuture).map(l => ({
        instrument_name: l.instrument,
        direction: l.side,
        ratio: l.ratio || 1,
        price: l.entryPrice
      }))
    }];
  }

  const outText = pretty
    ? JSON.stringify(matched.length === 1 ? matched[0] : matched, null, 2)
    : matched.map(r => JSON.stringify(r)).join('\n');

  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(outText).then(() => {
      if (btnEl) {
        const orig = btnEl.textContent;
        btnEl.textContent = pretty ? '\u2713 Pretty' : '\u2713 JSONL';
        setTimeout(() => { btnEl.textContent = orig; }, 1300);
      }
    }).catch(() => { });
  }
}
