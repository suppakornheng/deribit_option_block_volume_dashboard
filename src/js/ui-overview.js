// Pulse strip, KPIs, view tabs, sleeve sub-filters, navigation & order ticket copy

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
  document.getElementById('kpiRegimeSub').textContent = '7d: ' + (marketRegime.ret7d >= 0 ? '+' : '') + formatNumber(marketRegime.ret7d, 1) + '% · 30d: ' + (marketRegime.ret30d >= 0 ? '+' : '') + formatNumber(marketRegime.ret30d, 1) + '% · RV: ' + formatNumber(marketRegime.rv7d, 1) + '%';

  let callVol = 0, putVol = 0;
  globalDataset.forEach(r => { if (r.category.startsWith('Call')) callVol += r.volume; else putVol += r.volume; });
  const totVol = callVol + putVol, callPct = totVol > 0 ? (callVol / totVol) * 100 : 50;
  document.getElementById('pulsePcFill').style.width = callPct + '%';
  document.getElementById('pulsePcText').textContent = totVol > 0 ? formatNumber(callPct, 0) + '% C / ' + formatNumber(100 - callPct, 0) + '% P' : '-';
  document.getElementById('pulseSyncAge').textContent = chainBook.lastSyncMs ? new Date(chainBook.lastSyncMs).toTimeString().split(' ')[0] : 'Pending';

  const signals = parsedStrategies.filter(s => s.isSignal);
  const megaList = parsedStrategies.filter(s => s.isTier3Mega);
  const t4List = parsedStrategies.filter(s => s.isTier4NewOpen);
  const dhList = parsedStrategies.filter(s => s.hasHedge);
  const cheaper = parsedStrategies.filter(s => isCheaperThanWhale(s));

  document.getElementById('kpiTotalCombos').textContent = formatNumber(parsedStrategies.length, 0);
  document.getElementById('kpiTotalContracts').textContent = formatNumber(rawFetchedRfqs.length, 0) + ' raw clips · ' + formatNumber(dhList.length, 0) + ' DH synthetic';
  document.getElementById('kpiCopySignals').textContent = formatNumber(signals.length, 0) + ' T1 Signals';
  document.getElementById('kpiCheaperCount').textContent = megaList.length + ' T3 Mega · ' + t4List.length + ' T4 +dOI · ' + cheaper.length + ' Better Px';

  const cap = getPortfolioCapState();
  const openPct = (cap.totalOpenUsd / cap.bankroll) * 100.0, friPct = (cap.peakExpUsd / cap.bankroll) * 100.0;
  document.getElementById('kpiMyOpenRisk').textContent = fmtUsd(cap.totalOpenUsd, 0);
  document.getElementById('kpiMyOpenPnl').textContent = 'Fri Peak: ' + formatNumber(friPct, 1) + '%/' + v2Settings.maxExpiryCapPct + '% · Tot: ' + formatNumber(openPct, 1) + '%/' + v2Settings.maxOpenCapPct + '%';

  document.getElementById('tabT3MinLbl').textContent = formatNumber(v2Settings.tier3MinContracts, 0);
  document.getElementById('tabCountAll').textContent = parsedStrategies.length;
  document.getElementById('tabCountSignals').textContent = signals.length;
  document.getElementById('tabCountMega').textContent = megaList.length;
  document.getElementById('tabCountTape').textContent = t4List.length;
  document.getElementById('tabCountHedged').textContent = dhList.length;
  document.getElementById('tabCountCheaper').textContent = cheaper.length;
  document.getElementById('tabCountPortfolio').textContent = activeCopies.length;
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
  ['strategyFilter', 'sessionFilter', 'tier2SizeFilter', 'expiryFilter'].forEach(id => {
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
      const txt = '🟣 RETAIL VANILLA TICKET (RFQ #' + s.id + ')\n' + twin.label + '\n' +
        twin.legs.map((tl, i) => (i + 1) + ') ' + tl.side.toUpperCase() + ' 1.0x ' + tl.instrument + ' @ ' + formatNumber(tl.entryPrice, 4) + ' (' + fmtUsd(tl.entryPriceUsd, 0) + ' ' + tl.quoteSideUsed + ')').join('\n');
      navigator.clipboard.writeText(txt).then(() => { const o = btnEl.textContent; btnEl.textContent = '✓ Vanilla Copied'; setTimeout(() => { btnEl.textContent = o; }, 1300); });
      return;
    }
  }
  const pol = s.polaritySign || 1, budget = getTargetTradeRiskUsd(s);
  const checked = getCheckedLegs(s);
  const scale = (s.actionMaxRiskUsd && s.actionMaxRiskUsd > 0) ? (budget / s.actionMaxRiskUsd) : 1;
  const tInfo = formatTimestampWithSession(s.timestamp);
  const lines = [
    '🐋 WHALE BLOCK RFQ V3: ' + s.strategyName + (s.isSignal ? ' [' + s.sleeveFull + ']' : ''),
    'ID: ' + s.id + ' | Size: ' + formatNumber(s.amount, 1) + ' cts | BTC: ' + fmtUsd(s.btcPriceAtEntry, 0) + ' | DTE: ' + formatNumber(s.entryDte, 1) + 'd',
    'Time: ' + tInfo.plainText,
    'Tiers: T1=' + (s.sleeveFull || 'Watch') + ' | T2.1=' + s.sizeBucket + ' | T2.2=' + s.sessionTag + ' | T2.3=' + s.burstType + ' | T3=' + (s.isTier3Mega ? 'MEGA' : 'No') + ' | T4_OI=' + s.oiStatus,
    'YOUR ACTION: ' + s.actionStructure + ' | My 1R Alloc: ' + fmtUsd(budget, 0)
  ];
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
      btnEl.textContent = '✓ Copied';
      setTimeout(() => { btnEl.textContent = orig; }, 1300);
    }).catch(() => { });
  }
}
