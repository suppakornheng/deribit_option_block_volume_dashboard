// Global listeners & Terminal V3 bootstrap

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { unseenSignalCount = 0; document.title = 'Deribit Block RFQ Quant Terminal V4.1'; }
});

document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
    if (e.key === 'Escape') document.activeElement.blur();
    return;
  }
  if (e.key === '/') { e.preventDefault(); document.getElementById('searchInput')?.focus(); }
  else if (e.key === 's') setViewTab(currentViewTab === 'signals' ? 'all' : 'signals');
  else if (e.key === 'i') setViewTab(currentViewTab === 'insider' ? 'all' : 'insider');
  else if (e.key === 'm') setViewTab(currentViewTab === 'mega' ? 'all' : 'mega');
  else if (e.key === 'd') setViewTab(currentViewTab === 'hedged' ? 'all' : 'hedged');
  else if (e.key === 'r' && !document.getElementById('dashboardScreen').classList.contains('hidden')) syncEntireOptionChain(true);
  else if (e.key === 'Escape') { onSearchInput(''); clearStrikeFilter(); }
});

(function initTerminalV3() {
  loadActiveCopiesFromStorage();
  const savedMode = safeGetStorage('rfqSizingMode');
  if (savedMode === 'bankroll' || savedMode === 'fixed1r') {
    v2Settings.sizingMode = savedMode;
    document.getElementById('sizingModeSelect').value = savedMode;
  }
  const savedBankroll = Number(safeGetStorage('rfqBankrollUsd'));
  if (savedBankroll >= 500) v2Settings.bankrollUsd = savedBankroll;
  const savedRisk = Number(safeGetStorage('rfqUserRiskUsd'));
  if (savedRisk >= 10) v2Settings.fixed1rUsd = savedRisk;
  document.getElementById('userRiskInput').value = String(v2Settings.sizingMode === 'bankroll' ? v2Settings.bankrollUsd : v2Settings.fixed1rUsd);

  const savedBridge = safeGetStorage('rfqBridgeUrl');
  if (savedBridge) {
    bridgeConfig.url = savedBridge;
    document.getElementById('bridgeUrlInput').value = savedBridge;
  }

  const dz = document.getElementById('dropzoneBox');
  if (dz) {
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileLoading({ target: { files: [file], value: '' } });
    });
  }

  try {
    const params = new URLSearchParams(window.location.search);
    const rfqParam = params.get('rfq'), assetParam = params.get('asset');
    if (assetParam === 'BTC' || assetParam === 'ETH') document.getElementById('apiCurrency').value = assetParam;
    if (rfqParam) startLiveApiEngine(rfqParam);
  } catch (e) { }
})();
