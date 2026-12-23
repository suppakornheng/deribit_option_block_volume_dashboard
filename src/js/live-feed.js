// Deribit WebSocket stream, chime alerts, live API loader, file upload & demo dataset

function toggleLiveWebSocket() {
  if (wsEnabled) {
    wsEnabled = false;
    if (wsReconnectTimer) { clearTimeout(wsReconnectTimer); wsReconnectTimer = null; }
    if (deribitWs) { try { deribitWs.close(); } catch (e) { } deribitWs = null; }
    document.getElementById('wsDot')?.classList.remove('live');
    document.getElementById('wsToggleBtn').innerHTML = '<span id="wsDot" class="dot"></span> Live WS: Off';
    return;
  }
  wsEnabled = true; connectDeribitWebSocket();
}

function connectDeribitWebSocket() {
  if (!wsEnabled) return;
  try {
    document.getElementById('wsToggleBtn').innerHTML = '<span id="wsDot" class="dot"></span> Connecting WS...';
    deribitWs = new WebSocket('wss://www.deribit.com/ws/api/v2');
    deribitWs.onopen = () => {
      document.getElementById('wsDot')?.classList.add('live');
      document.getElementById('wsToggleBtn').innerHTML = '<span id="wsDot" class="dot live"></span> Live WS: ON';
      deribitWs.send(JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'public/set_heartbeat', params: { interval: 30 } }));
      deribitWs.send(JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'public/subscribe', params: { channels: ['block_rfq.trades.' + selectedAsset, 'deribit_price_index.' + selectedAsset.toLowerCase() + '_usd'] } }));
    };
    deribitWs.onmessage = evt => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.method === 'heartbeat' && msg.params?.type === 'test_request') {
          deribitWs?.send(JSON.stringify({ jsonrpc: '2.0', id: 102, method: 'public/test', params: {} }));
          return;
        }
        const ch = msg.params?.channel || '', data = msg.params?.data;
        if (ch.startsWith('deribit_price_index') && data?.price) {
          if (selectedAsset === 'ETH') { chainBook.ethSpot = Number(data.price); document.getElementById('pulseEthSpot').textContent = fmtUsd(chainBook.ethSpot, 0); }
          else { chainBook.btcSpot = Number(data.price); document.getElementById('pulseBtcSpot').textContent = fmtUsd(chainBook.btcSpot, 0); }
        } else if (ch.startsWith('block_rfq.trades') && data) {
          const incoming = Array.isArray(data) ? data : [data];
          let added = false;
          incoming.forEach(rfq => {
            if (!rawFetchedRfqs.some(x => String(x.id) === String(rfq.id))) {
              rawFetchedRfqs.unshift(rfq);
              globalDataset = parseBlockRfqTradesArray([rfq], selectedAsset).concat(globalDataset);
              added = true;
            }
          });
          if (added) {
            updateExpiryFilterDropdown(); processAndRenderPositions(); renderChart();
            if (audioChimeEnabled) playSignalChime();
            if (document.hidden) { unseenSignalCount++; document.title = '(' + unseenSignalCount + ' New!) ' + selectedAsset + ' Terminal V4.2'; }
          }
        }
      } catch (e) { }
    };
    deribitWs.onclose = () => { if (wsEnabled) wsReconnectTimer = setTimeout(() => connectDeribitWebSocket(), 3500); };
  } catch (err) { wsEnabled = false; }
}

function playSignalChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = 'sine'; osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.28);
  } catch (e) { }
}
function toggleAudioAlert() {
  audioChimeEnabled = !audioChimeEnabled;
  document.getElementById('soundToggleBtn').textContent = 'Chime: ' + (audioChimeEnabled ? 'ON' : 'Off');
  if (audioChimeEnabled) playSignalChime();
}

function updateExpiryFilterDropdown() {
  const select = document.getElementById('expiryFilter');
  if (!select) return;
  const prev = select.value;
  select.innerHTML = '<option value="All">All Expiries</option>';
  const uniqueExpiries = [...new Set(globalDataset.map(d => d.expiry))].sort((a, b) => parseExpiryToDate(a) - parseExpiryToDate(b));
  uniqueExpiries.forEach(exp => {
    const opt = document.createElement('option');
    opt.value = exp; opt.textContent = exp;
    select.appendChild(opt);
  });
  if ([...select.options].some(o => o.value === prev)) select.value = prev;
}

function swapScreenToDashboard(modeText, isDemo = false) {
  isDemoDataset = isDemo;
  document.getElementById('uploadScreen').classList.add('hidden');
  document.getElementById('dashboardScreen').classList.remove('hidden');
  document.getElementById('dashTitleAsset').textContent = selectedAsset;
  const badge = document.getElementById('modeBadge');
  badge.textContent = modeText;
  badge.className = isDemo ? 'badge badge-warn' : 'badge badge-pos';
  document.getElementById('connDot').className = isDemo ? 'dot demo' : 'dot live';
  document.getElementById('connLabel').textContent = modeText;
}

function appendApiLog(msg) {
  const logger = document.getElementById('apiLogOutput');
  if (!logger) return;
  logger.textContent += '[' + new Date().toTimeString().split(' ')[0] + '] ' + msg + '\n';
  logger.scrollTop = logger.scrollHeight;
}

async function startLiveApiEngine(deepLinkRfqId = null) {
  if (isFetchingApi) return;
  isFetchingApi = true; hideBanner();
  includeExpiredContracts = Boolean(document.getElementById('includeExpiredToggleSetup')?.checked);
  selectedAsset = document.getElementById('apiCurrency')?.value || 'BTC';
  const lookbackDays = parseInt(document.getElementById('apiLookback')?.value, 10) || 7;
  const cutOffTimestamp = Date.now() - lookbackDays * 86400000;

  const btn = document.getElementById('apiBtnStart'), progressPanel = document.getElementById('apiProgressContainer');
  const bar = document.getElementById('apiProgressBar'), statusTxt = document.getElementById('apiProgressStatus');
  const countTxt = document.getElementById('apiRecordCount'), logger = document.getElementById('apiLogOutput');
  if (btn) btn.disabled = true;
  progressPanel?.classList.remove('hidden');
  if (logger) logger.textContent = '';

  let parsedRecordsAccumulator = [];
  rawFetchedRfqs = [];
  let continuationToken = '', cycleCount = 1;
  appendApiLog('Fetching live ' + selectedAsset + ' Block RFQs (lookback ' + lookbackDays + 'd)...');

  try {
    await fetchAndComputeRegime(cutOffTimestamp);
    while (cycleCount <= 25) {
      if (statusTxt) statusTxt.textContent = 'Fetching Batch #' + cycleCount + '...';
      let url = DERIBIT_PUBLIC_API + '/get_block_rfq_trades?currency=' + encodeURIComponent(selectedAsset);
      if (continuationToken) url += '&continuation=' + encodeURIComponent(continuationToken);
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const payload = await response.json();
      const rawRfqs = payload.result?.block_rfqs || [];
      continuationToken = payload.result?.continuation || '';
      if (rawRfqs.length === 0) break;

      rawFetchedRfqs = rawFetchedRfqs.concat(rawRfqs);
      parsedRecordsAccumulator = parsedRecordsAccumulator.concat(parseBlockRfqTradesArray(rawRfqs, selectedAsset));
      const oldest = rawRfqs[rawRfqs.length - 1];
      if (countTxt) countTxt.textContent = formatNumber(parsedRecordsAccumulator.length, 0) + ' legs';
      const pct = Math.min(100, Math.max(8, ((Date.now() - oldest.timestamp) / (Date.now() - cutOffTimestamp)) * 100));
      if (bar) bar.style.width = pct + '%';
      appendApiLog('Batch #' + cycleCount + ': ' + rawRfqs.length + ' RFQs');
      if (oldest.timestamp < cutOffTimestamp || !continuationToken) { if (bar) bar.style.width = '100%'; break; }
      cycleCount++;
      await new Promise(r => setTimeout(r, 120));
    }

    if (parsedRecordsAccumulator.length === 0) showBanner('No option block RFQs matched in the selected lookback window.', 'warn');
    else {
      globalDataset = parsedRecordsAccumulator;
      updateExpiryFilterDropdown();
      swapScreenToDashboard('LIVE DERIBIT API', false);
      if (deepLinkRfqId) { searchQuery = String(deepLinkRfqId); document.getElementById('searchInput').value = searchQuery; }
      renderChart(); processAndRenderPositions();
    }
  } catch (err) {
    showBanner('Could not connect to Deribit API (' + err.message + '). Load a local .jsonl file or click Sample RFQs.', 'error');
  } finally {
    if (btn) btn.disabled = false;
    isFetchingApi = false;
  }
}

function handleFileLoading(event) {
  const file = event.target?.files?.[0];
  if (!file) return;
  includeExpiredContracts = Boolean(document.getElementById('includeExpiredToggleSetup')?.checked);
  const status = document.getElementById('uploadStatus');
  if (status) status.textContent = 'Reading ' + file.name + '...';
  const reader = new FileReader();
  reader.onload = async e => {
    const text = String(e.target.result || '');
    globalDataset = parseRawJsonLines(text);
    if (globalDataset.length === 0 && rawFetchedRfqs.length > 0 && !includeExpiredContracts) {
      includeExpiredContracts = true;
      document.getElementById('includeExpiredToggleSetup').checked = true;
      globalDataset = parseRawJsonLines(text);
    }
    if (globalDataset.length === 0) {
      showBanner('No valid option legs found in ' + file.name + '.', 'warn');
      event.target.value = '';
      return;
    }
    const earliestTs = rawFetchedRfqs.reduce((m, r) => Math.min(m, r.timestamp || Date.now()), Date.now());
    await fetchAndComputeRegime(earliestTs);
    updateExpiryFilterDropdown();
    swapScreenToDashboard('LOCAL FILE: ' + file.name, false);
    renderChart(); processAndRenderPositions();
    event.target.value = '';
  };
  reader.readAsText(file);
}

function loadSampleDemoDataset() {
  const fmtExp = daysAhead => {
    const d = new Date(Date.now() + daysAhead * 86400000);
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    return d.getUTCDate() + months[d.getUTCMonth()] + String(d.getUTCFullYear()).slice(-2);
  };
  const exp7d = fmtExp(7), exp14d = fmtExp(14), exp21d = fmtExp(21), exp63d = fmtExp(63);
  const now = Date.now(), spot = 63263.66;
  Object.assign(marketRegime, { trend: 'Range / Chop', volRegime: 'Low RV (<40%)', ret7d: 1.2, ret30d: 4.5, rv7d: 36.8, candles1h: [], updatedAtMs: now });

  const sampleRfqs = [
    // 1) DeriTrade / Bybit-style Call Calendar Spread (test Time Slider past T1 -> Auto-Settle & Detach + Ghost Tent!)
    {
      id: 64801, timestamp: now - 120000, amount: 40, direction: 'buy', mark_price: 0.0412, combo_id: 'CCAL-' + exp7d + '-' + exp63d,
      trades: [{ price: 0.0415, amount: 40, direction: 'buy' }],
      legs: [
        { instrument_name: 'BTC-' + exp7d + '-64000-C', direction: 'sell', price: 0.0155, ratio: 1 },
        { instrument_name: 'BTC-' + exp63d + '-64000-C', direction: 'buy', price: 0.0570, ratio: 1 }
      ],
      index_prices: { btc_usd: spot }
    },
    // 2) Stage 4 SIG_INSIDER Financed Diagonal (#60155 / #63220 archetype: >=150 cts, DTE <=15d, high Plateau RR)
    {
      id: 60155, timestamp: now - 180000, amount: 200, direction: 'buy', mark_price: 0.0024, combo_id: 'DIAG-INSIDER-' + exp14d,
      trades: [{ price: 0.0025, amount: 200, direction: 'buy' }],
      legs: [
        { instrument_name: 'BTC-' + exp14d + '-61000-P', direction: 'sell', price: 0.0195, ratio: 1 },
        { instrument_name: 'BTC-' + exp63d + '-68000-C', direction: 'buy', price: 0.0220, ratio: 1 }
      ],
      index_prices: { btc_usd: spot }
    },
    // 3) S5 Synthetic Straddle DH (Long Call + Short Perp Hedge)
    {
      id: 48610, timestamp: now - 240000, amount: 25, direction: 'buy', mark_price: 0.0235, combo_id: 'BTC-' + exp7d + '-65000-C',
      trades: [{ price: 0.0240, amount: 25, direction: 'buy', hedge_amount: 727500 }],
      legs: [{ price: 0.0240, instrument_name: 'BTC-' + exp7d + '-65000-C', direction: 'buy', ratio: 1 }],
      hedge: { price: 63270.0, amount: 727500, instrument_name: 'BTC-PERPETUAL', direction: 'sell' },
      index_prices: { btc_usd: spot }
    },
    // 4) S1A Low-RV Long Strangle
    {
      id: 48615, timestamp: now - 360000, amount: 18, direction: 'buy', mark_price: 0.0185, combo_id: 'STRG-' + exp7d,
      trades: [{ price: 0.0188, amount: 18, direction: 'buy' }],
      legs: [
        { instrument_name: 'BTC-' + exp7d + '-65000-C', direction: 'buy', price: 0.0096, ratio: 1 },
        { instrument_name: 'BTC-' + exp7d + '-61000-P', direction: 'buy', price: 0.0092, ratio: 1 }
      ],
      index_prices: { btc_usd: spot }
    },
    // 5) S2 Fade Mega Whale Unhedged Short Straddle (240 cts)
    {
      id: 48620, timestamp: now - 900000, amount: 240, direction: 'sell', mark_price: 0.0435, combo_id: 'STRD-' + exp14d,
      trades: [{ price: 0.0428, amount: 240, direction: 'sell' }],
      legs: [
        { instrument_name: 'BTC-' + exp14d + '-63000-C', direction: 'buy', price: 0.0216, ratio: 1 },
        { instrument_name: 'BTC-' + exp14d + '-63000-P', direction: 'buy', price: 0.0212, ratio: 1 }
      ],
      index_prices: { btc_usd: spot }
    },
    // 6) S3 Fade Unhedged Bull Put Credit Spread
    {
      id: 48625, timestamp: now - 1500000, amount: 30, direction: 'buy', mark_price: -0.0110, combo_id: 'PSPRD-' + exp14d,
      trades: [{ price: -0.0105, amount: 30, direction: 'buy' }],
      legs: [
        { instrument_name: 'BTC-' + exp14d + '-61000-P', direction: 'sell', price: 0.0175, ratio: 1 },
        { instrument_name: 'BTC-' + exp14d + '-57000-P', direction: 'buy', price: 0.0070, ratio: 1 }
      ],
      index_prices: { btc_usd: spot }
    }
  ];

  chainBook.btcSpot = 63520; chainBook.perpBid = 63518.5; chainBook.perpAsk = 63521.5;
  chainBook.ethSpot = 3140; chainBook.atmIv = 38.2; chainBook.lastSyncMs = now;
  chainBook.spotIndex = { BTC: 63520, ETH: 3140 };
  chainBook.forwards = {
    ['BTC-' + exp7d]: 63610,
    ['BTC-' + exp14d]: 63720,
    ['BTC-' + exp21d]: 63840,
    ['BTC-' + exp63d]: 64580
  };

  chainBook.items = {
    'BTC-PERPETUAL': { isFuture: true, openInterest: 12500000, bidPrice: 63518.5, askPrice: 63521.5, underlyingPrice: 63520 },
    ['BTC-' + exp7d + '-64000-C']: { isFuture: false, openInterest: 410, bidPrice: 0.0148, askPrice: 0.0154, markIv: 38.0, underlyingPrice: 63610, indexPrice: 63520 },
    ['BTC-' + exp63d + '-64000-C']: { isFuture: false, openInterest: 620, bidPrice: 0.0568, askPrice: 0.0580, markIv: 42.5, underlyingPrice: 64580, indexPrice: 63520 },
    ['BTC-' + exp14d + '-61000-P']: { isFuture: false, openInterest: 410, bidPrice: 0.0162, askPrice: 0.0168, markIv: 39.8, underlyingPrice: 63720, indexPrice: 63520 },
    ['BTC-' + exp63d + '-68000-C']: { isFuture: false, openInterest: 530, bidPrice: 0.0225, askPrice: 0.0234, markIv: 43.2, underlyingPrice: 64580, indexPrice: 63520 },
    ['BTC-' + exp7d + '-65000-C']: { isFuture: false, openInterest: 340, bidPrice: 0.0242, askPrice: 0.0248, markIv: 37.8, underlyingPrice: 63610, indexPrice: 63520 },
    ['BTC-' + exp7d + '-61000-P']: { isFuture: false, openInterest: 295, bidPrice: 0.0086, askPrice: 0.0090, markIv: 38.5, underlyingPrice: 63610, indexPrice: 63520 },
    ['BTC-' + exp7d + '-63000-C']: { isFuture: false, openInterest: 210, bidPrice: 0.0210, askPrice: 0.0216, markIv: 37.9, underlyingPrice: 63610, indexPrice: 63520 },
    ['BTC-' + exp7d + '-63000-P']: { isFuture: false, openInterest: 205, bidPrice: 0.0195, askPrice: 0.0201, markIv: 38.0, underlyingPrice: 63610, indexPrice: 63520 },
    ['BTC-' + exp14d + '-63000-C']: { isFuture: false, openInterest: 520, bidPrice: 0.0222, askPrice: 0.0228, markIv: 39.0, underlyingPrice: 63720, indexPrice: 63520 },
    ['BTC-' + exp14d + '-63000-P']: { isFuture: false, openInterest: 510, bidPrice: 0.0202, askPrice: 0.0208, markIv: 39.1, underlyingPrice: 63720, indexPrice: 63520 },
    ['BTC-' + exp14d + '-57000-P']: { isFuture: false, openInterest: 390, bidPrice: 0.0064, askPrice: 0.0069, markIv: 41.5, underlyingPrice: 63720, indexPrice: 63520 }
  };

  selectedAsset = 'BTC';
  globalDataset = parseRawJsonLines(sampleRfqs.map(r => JSON.stringify(r)).join('\n'));
  updateExpiryFilterDropdown();
  swapScreenToDashboard('SAMPLE DATA PREVIEW (V4.2)', true);
  showBanner('V4.2 Sample Loaded: Open #64801 (Call Calendar) and drag "Days passed" past T1 (' + exp7d + ') to watch Front Leg Auto-Settle & Detach + Ghost Tent, or inspect #60155 (SIG_INSIDER)!', 'warn');
  renderChart(); renderGexChart(); processAndRenderPositions();
}
