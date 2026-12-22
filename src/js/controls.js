// Dashboard controls, risk/cloud/date/execution/help modals & CSV/JSONL exports

function onSizingModeChange(mode) {
  v2Settings.sizingMode = mode;
  safeSetStorage('rfqSizingMode', mode);
  document.getElementById('userRiskInput').value = String(mode === 'bankroll' ? v2Settings.bankrollUsd : v2Settings.fixed1rUsd);
  updatePulseAndKpis(); renderCurrentView();
}
function onUserRiskChange(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 10) return;
  if (v2Settings.sizingMode === 'bankroll') { v2Settings.bankrollUsd = n; safeSetStorage('rfqBankrollUsd', String(n)); }
  else { v2Settings.fixed1rUsd = n; safeSetStorage('rfqUserRiskUsd', String(n)); }
  updatePulseAndKpis(); renderCurrentView();
}

function openRiskSettingsModal() {
  document.getElementById('cfgBankrollUsd').value = String(v2Settings.bankrollUsd);
  document.getElementById('cfgBaseRiskPct').value = String(v2Settings.baseRiskPct);
  document.getElementById('cfgMaxExpiryPct').value = String(v2Settings.maxExpiryCapPct);
  document.getElementById('cfgMaxOpenPct').value = String(v2Settings.maxOpenCapPct);
  document.getElementById('cfgTier3MinCts').value = String(v2Settings.tier3MinContracts);
  const insEl = document.getElementById('cfgInsiderMinCts');
  if (insEl) insEl.value = String(v2Settings.insiderMinContracts || 150);
  document.getElementById('cfgVanillaStyle').value = v2Settings.dhVanillaStyle || 'AUTO';
  document.getElementById('cfgPerpModel').value = v2Settings.perpPayoffModel || 'linear';
  document.getElementById('cfgUseVanillaDh').checked = Boolean(v2Settings.useVanillaForDhCopy);
  document.getElementById('cfgIncludeLegacyS4').checked = Boolean(v2Settings.includeLegacyS4);
  document.getElementById('cfgBridgeUrl').value = bridgeConfig.url || '';
  document.getElementById('cfgBridgeToken').value = bridgeConfig.token || '';
  document.getElementById('cfgSyncStatus').textContent = '';
  document.getElementById('riskSettingsModal').classList.remove('hidden');
}
function closeRiskSettingsModal() { document.getElementById('riskSettingsModal').classList.add('hidden'); }

async function pullCloudSettingsNow() {
  const url = document.getElementById('cfgBridgeUrl').value.trim(), tok = document.getElementById('cfgBridgeToken').value.trim();
  const st = document.getElementById('cfgSyncStatus');
  if (!url) { st.textContent = 'Enter your Cloud Run URL above first.'; return; }
  st.textContent = 'Pulling settings from Cloud Run...';
  try {
    const headers = tok ? { Authorization: 'Bearer ' + tok } : {};
    const res = await fetch(url.replace(/\/$/, '') + '?mode=dashboard', { headers });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    if (json.settings) {
      document.getElementById('cfgBankrollUsd').value = String(json.settings.bankrollUsd || 10000);
      document.getElementById('cfgBaseRiskPct').value = String((json.settings.baseRiskPct || 0.0175) * 100);
      document.getElementById('cfgMaxExpiryPct').value = String((json.settings.maxExpiryCapPct || json.settings.maxExpiryPct || 0.06) * 100);
      document.getElementById('cfgMaxOpenPct').value = String((json.settings.maxOpenCapPct || json.settings.maxOpenPct || 0.22) * 100);
      document.getElementById('cfgTier3MinCts').value = String(json.settings.tier3MinContracts || 200);
      const insEl = document.getElementById('cfgInsiderMinCts');
      if (insEl && json.settings.insiderMinContracts != null) insEl.value = String(json.settings.insiderMinContracts);
      if (json.settings.useVanillaForDhCopy != null) document.getElementById('cfgUseVanillaDh').checked = Boolean(json.settings.useVanillaForDhCopy);
      if (json.settings.dhVanillaStyle) document.getElementById('cfgVanillaStyle').value = json.settings.dhVanillaStyle;
    }
    st.textContent = '✓ Pulled live settings from Firestore config/trading_settings.';
  } catch (e) { st.textContent = 'Cloud pull error: ' + e.message; }
}

async function saveRiskSettingsAndSync() {
  v2Settings.bankrollUsd = Number(document.getElementById('cfgBankrollUsd').value) || 10000;
  v2Settings.baseRiskPct = Number(document.getElementById('cfgBaseRiskPct').value) || 1.75;
  v2Settings.maxExpiryCapPct = Number(document.getElementById('cfgMaxExpiryPct').value) || 6.0;
  v2Settings.maxOpenCapPct = Number(document.getElementById('cfgMaxOpenPct').value) || 22.0;
  v2Settings.tier3MinContracts = Number(document.getElementById('cfgTier3MinCts').value) || 200;
  const insEl = document.getElementById('cfgInsiderMinCts');
  if (insEl) v2Settings.insiderMinContracts = Number(insEl.value) || 150;
  v2Settings.dhVanillaStyle = document.getElementById('cfgVanillaStyle').value || 'AUTO';
  v2Settings.perpPayoffModel = document.getElementById('cfgPerpModel').value || 'linear';
  v2Settings.useVanillaForDhCopy = Boolean(document.getElementById('cfgUseVanillaDh').checked);
  v2Settings.includeLegacyS4 = Boolean(document.getElementById('cfgIncludeLegacyS4').checked);
  bridgeConfig.url = document.getElementById('cfgBridgeUrl').value.trim();
  bridgeConfig.token = document.getElementById('cfgBridgeToken').value.trim();

  const btn = document.getElementById('retailVanillaHeaderBtn');
  if (btn) {
    btn.textContent = 'Retail Vanilla DH: ' + (v2Settings.useVanillaForDhCopy ? 'ON' : 'OFF');
    btn.className = 'btn btn-xs ' + (v2Settings.useVanillaForDhCopy ? 'btn-purple' : '');
  }

  safeSetStorage('rfqBankrollUsd', String(v2Settings.bankrollUsd));
  safeSetStorage('rfqBridgeUrl', bridgeConfig.url);
  if (v2Settings.sizingMode === 'bankroll') document.getElementById('userRiskInput').value = String(v2Settings.bankrollUsd);

  const st = document.getElementById('cfgSyncStatus');
  if (bridgeConfig.url) {
    st.textContent = 'Pushing settings to Cloud Run Firestore...';
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (bridgeConfig.token) headers.Authorization = 'Bearer ' + bridgeConfig.token;
      const res = await fetch(bridgeConfig.url.replace(/\/$/, '') + '?mode=settings', {
        method: 'POST', headers,
        body: JSON.stringify({
          bankrollUsd: v2Settings.bankrollUsd,
          baseRiskPct: v2Settings.baseRiskPct / 100.0,
          maxExpiryCapPct: v2Settings.maxExpiryCapPct / 100.0,
          maxOpenCapPct: v2Settings.maxOpenCapPct / 100.0,
          tier3MinContracts: v2Settings.tier3MinContracts,
          insiderMinContracts: v2Settings.insiderMinContracts,
          useVanillaForDhCopy: v2Settings.useVanillaForDhCopy,
          dhVanillaStyle: v2Settings.dhVanillaStyle
        })
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      st.textContent = '✓ Saved locally & synced to Cloud Run Firestore!';
    } catch (e) { st.textContent = 'Saved locally (Cloud push error: ' + e.message + ')'; }
  } else closeRiskSettingsModal();

  parsedStrategies.forEach(s => { if (!s.hasHedge) s.perpModel = v2Settings.perpPayoffModel; });
  applyChainBookToStrategies();
  updatePulseAndKpis();
  renderCurrentView();
}

function toggleMergeSplitClips() {
  mergeSplitClips = !mergeSplitClips;
  document.getElementById('mergeClipsPill')?.classList.toggle('active', mergeSplitClips);
  visibleCardLimit = 25;
  processAndRenderPositions();
}
function setAutoSyncInterval(msStr) {
  if (chainBook.autoSyncTimer) { clearInterval(chainBook.autoSyncTimer); chainBook.autoSyncTimer = null; }
  const ms = Number(msStr) || 0;
  if (ms > 0) chainBook.autoSyncTimer = setInterval(() => syncEntireOptionChain(false), ms);
}
function onSearchInput(val) {
  searchQuery = val;
  const inp = document.getElementById('searchInput');
  if (inp && inp.value !== val) inp.value = val;
  visibleCardLimit = 25;
  renderCurrentView();
}
function onSortSelectChange(val) {
  const [by, dirStr] = String(val).split(':');
  strategiesSort.by = by;
  strategiesSort.dir = Number(dirStr) || -1;
  const dBtn = document.getElementById('sortDirBtn');
  if (dBtn) dBtn.textContent = strategiesSort.dir === 1 ? '↑ Asc' : '↓ Desc';
  renderCurrentView();
}
function flipSortDirection() {
  strategiesSort.dir = strategiesSort.dir === 1 ? -1 : 1;
  const dBtn = document.getElementById('sortDirBtn');
  if (dBtn) dBtn.textContent = strategiesSort.dir === 1 ? '↑ Asc' : '↓ Desc';
  renderCurrentView();
}
function toggleAnalyticsCharts() {
  const sec = document.getElementById('analyticsSection'), btn = document.getElementById('toggleChartsBtn');
  if (!sec || !btn) return;
  const hidden = sec.classList.toggle('hidden');
  btn.textContent = hidden ? 'Show Charts ▾' : 'Hide Charts ▴';
}
function stopAndDisconnectDashboard() {
  if (chainBook.autoSyncTimer) { clearInterval(chainBook.autoSyncTimer); chainBook.autoSyncTimer = null; }
  if (wsEnabled) toggleLiveWebSocket();
  destroyAllPayoffCharts();
  document.getElementById('dashboardScreen').classList.add('hidden');
  document.getElementById('uploadScreen').classList.remove('hidden');
  document.getElementById('connDot').className = 'dot';
  document.getElementById('connLabel').textContent = 'Standby';
  hideBanner();
}

function openDateRangeModal() {
  document.getElementById('dateFrom').value = dateFilterFrom || '';
  document.getElementById('dateTo').value = dateFilterTo || '';
  document.getElementById('dateRangeModal').classList.remove('hidden');
}
function closeDateRangeModal() { document.getElementById('dateRangeModal').classList.add('hidden'); }
function applyDateRangeFilter() {
  dateFilterFrom = document.getElementById('dateFrom').value || null;
  dateFilterTo = document.getElementById('dateTo').value || null;
  closeDateRangeModal(); renderChartAndTable();
}
function clearDateRangeFilter() { dateFilterFrom = null; dateFilterTo = null; closeDateRangeModal(); renderChartAndTable(); }
function getIctDateString(offsetDays = 0) { return new Date(Date.now() + 7 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10); }
function setDateRangeToday() { dateFilterFrom = dateFilterTo = getIctDateString(0); closeDateRangeModal(); renderChartAndTable(); }
function setDateRangeYesterday() { dateFilterFrom = dateFilterTo = getIctDateString(-1); closeDateRangeModal(); renderChartAndTable(); }

function saveBridgeConfig() {
  bridgeConfig.url = document.getElementById('bridgeUrlInput').value.trim();
  bridgeConfig.token = document.getElementById('bridgeTokenInput').value.trim();
  safeSetStorage('rfqBridgeUrl', bridgeConfig.url);
  document.getElementById('bridgeSavedNote').textContent = bridgeConfig.url
    ? 'Saved Cloud Bridge endpoint: ' + bridgeConfig.url
    : 'Cleared bridge endpoint (standalone mode active).';
}

function openExecutionModal(payload) {
  currentStagedPayload = payload;
  const preview = document.getElementById('stagedOrderPreview'), btn = document.getElementById('executeStagedBtn');
  document.getElementById('stagedOrderResult').textContent = '';
  if (payload && payload.orders?.length) {
    preview.textContent = 'Staged ' + payload.strategyName + ' (RFQ #' + payload.strategyId + '):\n' +
      payload.orders.map((o, i) => '  ' + (i + 1) + ') ' + o.side.toUpperCase() + ' ' + (o.isFuture ? fmtUsd(o.amount, 0) : o.amount + 'x') + ' ' + o.instrument + ' @ ' + (o.isFuture ? fmtUsd(o.price, 1) : o.price.toFixed(4) + ' ' + selectedAsset) + ' (post_only=true)').join('\n');
    btn.disabled = false;
  } else {
    preview.textContent = 'Open any Strategy Card drawer -> Tab 2 (Tick-Safe Limit Pricer) -> click "Stage Limit Orders" to preview checked legs here.';
    btn.disabled = true;
  }
  document.getElementById('executionModal').classList.remove('hidden');
}
function closeExecutionModal() { document.getElementById('executionModal').classList.add('hidden'); }

function openHelpModal(sectionId = null) {
  const modal = document.getElementById('helpModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  document.querySelectorAll('.guide-section').forEach(el => { el.style.borderColor = ''; });
  if (sectionId) {
    const target = document.getElementById('guideSection_' + sectionId);
    if (target) { target.style.borderColor = 'var(--brand)'; target.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  }
}
function closeHelpModal() { document.getElementById('helpModal')?.classList.add('hidden'); }

async function submitStagedOrders() {
  if (!currentStagedPayload?.orders?.length) return;
  const clientId = document.getElementById('deribitClientId').value.trim();
  const clientSecret = document.getElementById('deribitClientSecret').value.trim();
  const resEl = document.getElementById('stagedOrderResult');
  if (!clientId || !clientSecret) { resEl.textContent = 'Enter your Deribit API Client ID & Secret above to transmit orders.'; return; }
  const base = 'https://www.deribit.com';
  resEl.textContent = 'Authenticating with ' + base + '...';
  try {
    const authRes = await fetch(base + '/api/v2/public/auth?client_id=' + encodeURIComponent(clientId) + '&client_secret=' + encodeURIComponent(clientSecret) + '&grant_type=client_credentials');
    const authJson = await authRes.json();
    const token = authJson.result?.access_token;
    if (!token) throw new Error(authJson.error?.message || 'Auth rejected');
    const results = [];
    for (const ord of currentStagedPayload.orders) {
      const endpoint = ord.side === 'buy' ? 'private/buy' : 'private/sell';
      const tickPx = ord.isFuture ? (Math.round(ord.price * 2) / 2) : roundDeribitOptionTick(ord.price);
      const u = base + '/api/v2/' + endpoint + '?instrument_name=' + encodeURIComponent(ord.instrument) + '&amount=' + ord.amount + '&type=limit&price=' + tickPx + '&post_only=true';
      const oRes = await fetch(u, { headers: { Authorization: 'Bearer ' + token } });
      const oJson = await oRes.json();
      if (oJson.error) throw new Error(ord.instrument + ': ' + oJson.error.message);
      results.push(ord.side.toUpperCase() + ' ' + ord.instrument + ': #' + (oJson.result?.order?.order_id || 'OK'));
    }
    resEl.textContent = '✓ Submitted ' + results.length + ' post-only limit legs (BUY first): ' + results.join(' | ');
  } catch (err) { resEl.textContent = 'Order transmission error: ' + err.message; }
}

function downloadDatasetAsJsonl() {
  if (!rawFetchedRfqs.length) { showBanner('No RFQ records loaded to export.', 'warn'); return; }
  const content = rawFetchedRfqs.map(r => JSON.stringify(r)).join('\n') + '\n';
  const blob = new Blob([content], { type: 'application/x-jsonlines;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.setAttribute('download', 'deribit_block_rfqs_' + selectedAsset + '_' + new Date().toISOString().slice(0, 10) + '.jsonl');
  document.body.appendChild(link); link.click(); document.body.removeChild(link);
}

function exportStrategiesCSV() {
  const list = getFilteredStrategies();
  if (!list.length) { showBanner('No filtered strategies to export.', 'warn'); return; }
  const header = ['RFQ_ID', 'ComboID', 'Direction', 'AmountCts', 'Clips', 'WhaleStrategy', 'Tier1_Sleeve', 'SigInsider', 'EffectiveRR', 'PlateauRR', 'SetupRR', 'AvgLegIV_Pct', 'NetPoP_Pct', 'EntrySpotUSD', 'BeMovePct', 'CheckedMaxRiskUSD', 'MaxPeakProfitUSD', 'WhaleMTM_USD', 'WhaleMTM_Pct', 'MyActionMTM_USD', 'MyActionMTM_Pct', 'Legs_USD_AskBid'];
  const esc = v => {
    if (v == null) return '';
    const s = String(v);
    return (s.includes(',') || s.includes('"') || s.includes('\n')) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const rows = list.map(s => {
    const legsTxt = getCheckedLegs(s).map(l => l.side.toUpperCase() + ' ' + formatNumber(l.size, 2) + 'x ' + l.instrument + ' Entry=' + fmtUsd(l.entryPriceUsd, 0) + ' Now(' + (l.quoteSideUsed || '-') + ')=' + fmtUsd(l.currentPriceUsd, 0)).join(' ; ');
    return [
      s.id, s.comboId, s.rfqDirection, s.amount, s.campaignClips, s.strategyName,
      s.sleeveFull || 'WATCH', s.isInsider ? 'YES' : 'NO',
      s.effectiveRr != null ? s.effectiveRr.toFixed(3) : '',
      s.plateauRr != null ? s.plateauRr.toFixed(2) : '',
      s.actionRr === Infinity ? 'INF' : (s.actionRr != null ? s.actionRr.toFixed(3) : ''),
      s.avgLegIv != null ? s.avgLegIv.toFixed(1) : '',
      s.netPopPct != null ? s.netPopPct.toFixed(1) : '',
      s.btcPriceAtEntry != null ? s.btcPriceAtEntry.toFixed(2) : '',
      s.beMovePct != null ? s.beMovePct.toFixed(2) : '',
      s.actionMaxRiskUsd != null ? s.actionMaxRiskUsd.toFixed(2) : '',
      s.maxPeakProfitUsd != null ? s.maxPeakProfitUsd.toFixed(2) : '',
      s.whaleMtmPnlUsd != null ? s.whaleMtmPnlUsd.toFixed(2) : '',
      s.whaleMtmPnlPct != null ? s.whaleMtmPnlPct.toFixed(2) : '',
      s.actionPnlUsd != null ? s.actionPnlUsd.toFixed(2) : '',
      s.actionPnlPct != null ? s.actionPnlPct.toFixed(2) : '',
      legsTxt
    ].map(esc).join(',');
  });
  const blob = new Blob([[header.join(',')].concat(rows).join('\n')], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.setAttribute('download', 'deribit_v4_1_ideas_' + selectedAsset + '_' + new Date().toISOString().slice(0, 10) + '.csv');
  document.body.appendChild(link); link.click(); document.body.removeChild(link);
}
