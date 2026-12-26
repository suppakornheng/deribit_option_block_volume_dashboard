// Cap state, filtering/sorting, V4.2 strategy cards renderer, pagination & drawer shell

function getPortfolioCapState() {
  const bankroll = Math.max(500, v2Settings.bankrollUsd);
  const maxExpUsd = bankroll * (v2Settings.maxExpiryCapPct / 100.0);
  const maxOpenUsd = bankroll * (v2Settings.maxOpenCapPct / 100.0);
  const byExpiry = {};
  let totalOpenUsd = 0;
  activeCopies.forEach(c => {
    const expKey = c.primaryExpiryKey || 'Unknown', r = Number(c.riskUsd) || 0;
    byExpiry[expKey] = (byExpiry[expKey] || 0) + r;
    totalOpenUsd += r;
  });
  const peakExpUsd = Object.values(byExpiry).length ? Math.max(...Object.values(byExpiry)) : 0;
  return { bankroll, maxExpUsd, maxOpenUsd, byExpiry, totalOpenUsd, peakExpUsd };
}

function getFilteredStrategies() {
  const expiryFilter = document.getElementById('expiryFilter')?.value || 'All';
  const stratFilter = document.getElementById('strategyFilter')?.value || 'All';
  const comboFilter = document.getElementById('comboTypeFilter')?.value || 'All';
  const sessFilter = document.getElementById('sessionFilter')?.value || 'All';
  const sizeFilter = document.getElementById('tier2SizeFilter')?.value || 'All';
  const minRisk = Number(document.getElementById('minRiskInput')?.value) || 0;
  const q = searchQuery.trim().toLowerCase();

  let list = parsedStrategies.slice();
  if (currentViewTab === 'signals') {
    list = list.filter(s => s.isSignal);
    if (sleeveSubFilter === 'COPY') list = list.filter(s => s.mode === 'COPY');
    else if (sleeveSubFilter === 'FADE') list = list.filter(s => s.mode === 'FADE');
    else if (sleeveSubFilter !== 'ALL') list = list.filter(s => s.sleeve === sleeveSubFilter);
  } else if (currentViewTab === 'insider') {
    list = list.filter(s => s.isInsider);
  } else if (currentViewTab === 'mega') {
    list = list.filter(s => s.isTier3Mega);
  } else if (currentViewTab === 'hedged') {
    list = list.filter(s => s.hasHedge);
  } else if (currentViewTab === 'cheaper') {
    list = list.filter(s => isCheaperThanWhale(s));
  }

  if (expiryFilter !== 'All') list = list.filter(s => s.legs.some(l => l.expiry === expiryFilter));
  if (stratFilter !== 'All') list = list.filter(s => s.strategyName === stratFilter);
  if (comboFilter === 'HAS_COMBO') list = list.filter(s => Boolean(s.comboCode));
  else if (comboFilter === 'NO_COMBO') list = list.filter(s => !s.comboCode);
  else if (comboFilter !== 'All') list = list.filter(s => s.comboCode === comboFilter);
  if (sessFilter !== 'All') list = list.filter(s => s.sessionTag === sessFilter);
  if (sizeFilter !== 'All') list = list.filter(s => s.sizeBucket === sizeFilter);
  if (selectedStrikeFilter != null) list = list.filter(s => s.legs.some(l => l.strike === selectedStrikeFilter));
  if (minRisk > 0) list = list.filter(s => (s.actionMaxRiskUsd || s.copyMaxRiskUsd || 0) >= minRisk);

  if (dateFilterFrom || dateFilterTo) {
    const startMs = dateFilterFrom ? Date.parse(dateFilterFrom + 'T00:00:00+07:00') : null;
    const endMs = dateFilterTo ? Date.parse(dateFilterTo + 'T23:59:59.999+07:00') : null;
    list = list.filter(s => (startMs == null || s.timestamp >= startMs) && (endMs == null || s.timestamp <= endMs));
  }
  if (q) {
    list = list.filter(s => {
      if ((s.comboType && s.comboType.toLowerCase().includes(q)) || (s.comboCode && s.comboCode.toLowerCase().includes(q))) return true;
      if (s.id.toLowerCase().includes(q) || s.comboId.toLowerCase().includes(q) || s.strategyName.toLowerCase().includes(q) || s.actionStructure.toLowerCase().includes(q)) return true;
      if (s.sleeve && s.sleeve.toLowerCase().includes(q)) return true;
      if (s.isInsider && ('sig_insider'.includes(q) || 'insider'.includes(q) || 'plateau'.includes(q))) return true;
      return s.legs.some(l => l.instrument.toLowerCase().includes(q) || String(l.strike).includes(q) || l.expiry.toLowerCase().includes(q));
    });
  }

  const { by, dir } = strategiesSort;
  list.sort((a, b) => {
    if (by === 'comboTypeSort' || by === 'comboIdSort') {
      const sa = String(a[by] || ''), sb = String(b[by] || '');
      if (!sa && !sb) return 0;
      if (!sa) return 1;
      if (!sb) return -1;
      return sa.localeCompare(sb) * dir;
    }
    if (by === 'comboIdSort') return String(a.comboIdSort || '').localeCompare(String(b.comboIdSort || '')) * dir;
    const fallback = dir === 1 ? Infinity : -Infinity;
    const va = a[by] == null || Number.isNaN(a[by]) ? fallback : (a[by] === Infinity ? 1e12 : a[by]);
    const vb = b[by] == null || Number.isNaN(b[by]) ? fallback : (b[by] === Infinity ? 1e12 : b[by]);
    if (va === vb) return (b.timestampMsec - a.timestampMsec);
    return (va - vb) * dir;
  });
  return list;
}

function destroyAllPayoffCharts() { payoffChartInstances.forEach(c => c.destroy()); payoffChartInstances.clear(); }

function renderStrategiesTable() {
  const container = document.getElementById('positionsTable');
  if (!container) return;
  destroyAllPayoffCharts();
  container.innerHTML = '';

  const filtered = getFilteredStrategies(), visible = filtered.slice(0, visibleCardLimit);
  const countLbl = document.getElementById('showingCountLabel');
  if (countLbl) countLbl.textContent = 'Showing ' + visible.length + ' of ' + filtered.length;
  document.getElementById('loadMoreWrap')?.classList.toggle('hidden', filtered.length <= visibleCardLimit);

  if (filtered.length === 0) {
    container.innerHTML = '<div class="empty-state"><div style="font-size:15px;font-weight:600;color:var(--ink);margin-bottom:6px">No matching option or synthetic ideas</div><div>Adjust your active tab, Tier filter, or search query to inspect more Block RFQ prints.</div></div>';
    return;
  }
  if (filtered.length <= 2) visible.forEach(s => { s.drawerOpen = true; });
  const capState = getPortfolioCapState();

  visible.forEach(strategy => {
    const cheaper = isCheaperThanWhale(strategy), isFade = strategy.mode === 'FADE', pol = strategy.polaritySign || 1;
    const card = document.createElement('div');
    card.className = 'strategy-card'
      + (strategy.isInsider ? ' is-insider-signal' : (strategy.isSignal ? (isFade ? ' is-fade-signal' : ' is-copy-signal') : ''))
      + (strategy.isTier3Mega ? ' is-mega-whale' : '')
      + (cheaper ? ' is-cheaper' : '');

    const desiredRiskUsd = getTargetTradeRiskUsd(strategy);
    const expUsedUsd = capState.byExpiry[strategy.primaryExpiryKey] || 0;
    const remExpUsd = Math.max(0, capState.maxExpUsd - expUsedUsd);
    const remOpenUsd = Math.max(0, capState.maxOpenUsd - capState.totalOpenUsd);
    const isActionable = strategy.isSignal || strategy.isInsider;
    const clampedRiskUsd = isActionable ? Math.min(desiredRiskUsd, remExpUsd, remOpenUsd) : desiredRiskUsd;
    const isCapFull = isActionable && clampedRiskUsd < 25;
    const effectiveBudgetUsd = isCapFull ? 0 : clampedRiskUsd;
    const scale = (strategy.actionMaxRiskUsd && strategy.actionMaxRiskUsd > 0) ? (effectiveBudgetUsd / strategy.actionMaxRiskUsd) : 0;

    // Top Signal / SIG_INSIDER Banner
    let bannerHtml = '';
    const capWarn = isCapFull ? '<span class="badge badge-neg">\u{1F6D1} CAP FULL — WATCH ONLY</span>' : '';
    if (strategy.isInsider) {
      const pTxt = strategy.plateauRr === Infinity ? 'Credit-Financed (\u221E)' : (strategy.plateauRr != null ? formatNumber(strategy.plateauRr, 1) + 'x Plateau RR' : 'Convex Insider');
      const retailSpreadNote = strategy.retailInsiderSpread
        ? ' \u00B7 <span style="color:#fff">Small-Acct Spread Guard: ' + strategy.retailInsiderSpread + '</span>'
        : '';
      const preSettleNote = strategy.isMultiExpiry
        ? '<span class="badge badge-warn">\u23F0 Close Front @ 14:30 ICT (' + (strategy.frontExpiry || '') + ')</span>'
        : '';
      bannerHtml = '<div class="action-translation-banner insider-mode">' +
        '<div><strong>\u{1F525} SIG_INSIDER [' + pTxt + ' \u00B7 ' + formatNumber(strategy.amount, 0) + ' cts]</strong>: Whale Printed <u>' + strategy.strategyName + '</u>' + retailSpreadNote + '</div>' +
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' + preSettleNote + '<span class="num" style="font-size:11.5px">Stage 4 OOS: 83.3% WR (PF 28.82)</span>' + capWarn + '</div>' +
        '</div>';
    } else if (strategy.isSignal) {
      const modeCls = isFade ? 'fade-mode' : 'copy-mode';
      const icon = isFade ? '\u{1F504} INVERSE-COPY (FADE)' : '\u{1F7E2} COPY SIGNAL';
      bannerHtml = '<div class="action-translation-banner ' + modeCls + '">' +
        '<div><strong>' + icon + ' [' + strategy.sleeve + ' \u00B7 ' + formatNumber(strategy.convictionWeight, 2) + 'x]</strong>: Whale Printed <u>' + strategy.strategyName + '</u> &rarr; <strong>YOUR ACTION: ' + strategy.actionStructure + '</strong></div>' +
        '<div style="display:flex;align-items:center;gap:6px"><span class="num" style="font-size:11.5px">OOS EV: +' + formatNumber(strategy.sleeveExpectedR, 2) + 'R (' + formatNumber(strategy.sleeveOosWinPct, 1) + '% WR)</span>' + capWarn + '</div>' +
        '</div>';
    }

    // V4.2 Radar Strip (Replaces noisy delayed T4 dOI with Stage 4 Plateau / Tent Convexity Radar)
    const t1Html = strategy.isSignal
      ? '<span class="badge ' + (isFade ? 'badge-cyan' : 'badge-pos') + '">T1: ' + strategy.sleeveFull + ' (' + formatNumber(strategy.convictionWeight, 2) + 'x)</span>'
      : '<span class="badge badge-neutral">T1: Watch Only</span>';
    const insiderChipHtml = strategy.isInsider
      ? '<span class="badge badge-warn">\u{1F575}\uFE0F SIG_INSIDER (' + (strategy.plateauRr === Infinity ? 'Credit \u221E' : formatNumber(strategy.plateauRr, 1) + 'x Plateau') + ')</span>'
      : (strategy.plateauRr != null && strategy.plateauRr >= 2.0 ? '<span class="badge badge-info">Plateau RR: ' + formatNumber(strategy.plateauRr, 1) + 'x</span>' : '');
    const t2Html =
      '<span class="badge ' + strategy.t2SizeCls + '">T2.1: ' + strategy.sizeBucket + ' \u00B7 ' + strategy.t2SizeHint + '</span>' +
      '<span class="badge ' + strategy.t2SessCls + '">T2.2: ' + strategy.t2SessTxt + '</span>' +
      '<span class="badge ' + strategy.t2BurstCls + '">T2.3: ' + strategy.t2BurstTxt + '</span>';
    const t3Html = strategy.isTier3Mega
      ? '<span class="badge badge-warn">\u{1F6A8} T3 Mega (' + formatNumber(strategy.amount, 1) + ' cts)</span>'
      : '';

    const tierStripHtml = '<div class="tier-strip"><span class="tier-lbl">V4.2 Radar:</span>' + t1Html + insiderChipHtml + t2Html + t3Html + '</div>';

    const extraBadges = [];
    if (strategy.hasHedge) extraBadges.push('<span class="badge badge-purple">\u{1F6E1}\uFE0F Synthetic DH (' + strategy.baseOptStrategy + ' + Perp)</span>');
    if (strategy.isMultiExpiry) {
      const dteSpan = formatNumber(strategy.entryDte, 1) + 'd\u2192' + formatNumber(strategy.backEntryDte || strategy.entryDte, 1) + 'd';
      extraBadges.push('<span class="badge badge-info">\u{1F4C5} Term: ' + dteSpan + '</span>');
    }
    if (strategy.promotedByClips) extraBadges.push('<span class="badge badge-purple">\u{1F680} Promoted Split-Clip</span>');
    if (cheaper) extraBadges.push('<span class="badge badge-cyan">\u{1F48E} Better Ask/Bid Now</span>');
    if (strategy.isSettledHistorical) extraBadges.push('<span class="badge badge-neutral">\u{1F3C1} Settled 08:00 UTC</span>');

    const checkedCount = strategy.legs.filter(l => l.checked !== false).length;
    const allChecked = checkedCount === strategy.legs.length;

    const legRowsHtml = strategy.legs.map((l, legIdx) => {
      const isChk = l.checked !== false;
      const whaleSide = l.side.toUpperCase();
      const mySide = pol === -1 ? (l.side === 'buy' ? 'SELL' : 'BUY') : whaleSide;
      const myLots = (!isCapFull && scale > 0 && isChk)
        ? roundDeribitLots(l.isFuture ? (l.usdNotional || l.size * (l.entryPriceUsd || 65000)) * scale : l.size * scale, l.asset, l.isFuture)
        : 0;
      const lotStr = isCapFull ? '0 (Cap)' : (myLots > 0 ? (l.isFuture ? fmtUsd(myLots, 0) : formatNumber(myLots, l.asset === 'ETH' ? 0 : 1)) : '-');

      const fillBtcStr = l.isFuture ? 'Perp/Fut' : formatNumber(l.entryPrice, 4);
      const entryUsdStr = l.entryPriceUsd != null ? fmtUsd(l.entryPriceUsd, l.isFuture ? 2 : 0) : '-';

      let nowNativeStr = '-', nowUsdStr = '-';
      const qTag = l.quoteSideUsed === 'Ask'
        ? '<span class="quote-side-tag quote-ask">ASK</span>'
        : (l.quoteSideUsed === 'Bid' ? '<span class="quote-side-tag quote-bid">BID</span>' : (l.quoteSideUsed === 'EXP' ? '<span class="quote-side-tag">EXP</span>' : ''));

      if (l.currentPriceUsd != null) {
        nowNativeStr = (l.isFuture ? fmtUsd(l.currentPriceUsd, 1) : formatNumber(l.currentPrice, 4)) + qTag;
        nowUsdStr = fmtUsd(l.currentPriceUsd, l.isFuture ? 2 : 0);
      } else if (l.quoteSideUsed) {
        nowNativeStr = '<span style="color:var(--muted);font-size:10.5px">' + l.quoteSideUsed + '</span>';
      }

      const ivFwdCell = l.isFuture
        ? '<span style="color:var(--muted)">Hedge</span>'
        : (l.markIv != null
          ? formatNumber(l.markIv, 1) + '%' + (l.forwardPrice ? ' <span style="color:var(--muted);font-size:10px">F:' + formatNumber(l.forwardPrice / 1000, 1) + 'k</span>' : '')
          : '-');

      const legPnlVal = (strategy.isSignal || strategy.isInsider) ? l.actionPnlUsd : l.pnlUsd;
      const legBasisUsd = l.isFuture ? (l.usdNotional || l.size * (l.entryPriceUsd || 1)) : ((l.entryPriceUsd || 0) * l.size);
      const pnlCls = legPnlVal == null ? '' : (legPnlVal >= 0 ? 'pnl-pos' : 'pnl-neg');
      const whaleQtyTxt = l.isFuture ? formatNumber(l.size, 2) + ' ' + l.asset + ' (' + fmtUsd(l.usdNotional, 0) + ')' : formatNumber(l.size, 1);

      return '<tr class="' + (!isChk ? 'leg-unchecked ' : '') + (l.isFuture ? 'hedge-leg-row' : '') + '">' +
        '<td class="chk-col"><input type="checkbox" ' + (isChk ? 'checked' : '') + ' onchange="toggleLegCheckbox(\'' + strategy.id + '\',' + legIdx + ',this.checked)" title="Include/exclude this leg in Payoff &amp; Risk"></td>' +
        '<td class="' + (l.side === 'buy' ? 'pnl-pos' : 'pnl-neg') + '" style="font-weight:700">' + whaleSide + '</td>' +
        '<td class="' + (mySide === 'BUY' ? 'pnl-pos' : 'pnl-neg') + '">' + mySide + '</td>' +
        '<td>' + l.type + '</td>' +
        '<td>' + l.expiry + '</td>' +
        '<td class="num-col">' + fmtUsd(l.strike, 0) + '</td>' +
        '<td class="num-col">' + whaleQtyTxt + '</td>' +
        '<td class="num-col" style="color:#7ea3f4;font-weight:700">' + lotStr + '</td>' +
        '<td class="num-col">' + fillBtcStr + '</td>' +
        '<td class="num-col" style="font-weight:600">' + entryUsdStr + '</td>' +
        '<td class="num-col">' + nowNativeStr + '</td>' +
        '<td class="num-col" style="font-weight:600">' + nowUsdStr + '</td>' +
        '<td class="num-col">' + ivFwdCell + '</td>' +
        '<td class="num-col ' + pnlCls + '">' + (legPnlVal != null ? formatUsdWithPct(legPnlVal, legBasisUsd, 0) : '-') + '</td>' +
        '</tr>';
    }).join('');

    const timeInfo = formatTimestampWithSession(strategy.timestamp);
    const rrSuffix = strategy.isMultiExpiry ? 'R (Tent)' : 'R';
    const fillRrStr = strategy.actionRr === Infinity
      ? (strategy.beMovePct != null ? 'BE \u00B1' + formatNumber(strategy.beMovePct, 2) + '%' : '\u221E Upside')
      : (strategy.actionRr != null ? formatNumber(strategy.actionRr, 2) + rrSuffix : (strategy.actionMaxRiskUsd == null ? 'Uncapped' : '-'));

    let liveBookHtml = '<span style="color:var(--muted)">Sync Ask/Bid</span>';
    if (strategy.isSettledHistorical) liveBookHtml = '<span style="color:var(--ink-secondary)">08:00 UTC Settled</span>';
    else if (strategy.rrSlipPct != null) {
      const slip = strategy.rrSlipPct;
      const cls = slip <= 5 ? 'pnl-pos' : (slip <= 15 ? 'pnl-warn' : 'pnl-neg');
      const lTxt = strategy.liveActionRr === Infinity ? (strategy.liveBeMovePct != null ? 'BE \u00B1' + formatNumber(strategy.liveBeMovePct, 2) + '%' : '\u221E') : (strategy.liveActionRr != null ? formatNumber(strategy.liveActionRr, 2) + 'R' : '');
      liveBookHtml = '<span class="' + cls + '">' + lTxt + ' (' + (slip >= 0 ? '+' : '') + formatNumber(slip, 0) + '% vs Whale)</span>';
    }

    const whaleBasis = strategy.copyMaxRiskUsd > 0 ? strategy.copyMaxRiskUsd : strategy.whaleNetEntryUsd;
    const actionBasis = strategy.actionMaxRiskUsd > 0 ? strategy.actionMaxRiskUsd : strategy.whaleNetEntryUsd;
    const whaleMtmStr = strategy.whaleMtmPnlUsd != null ? formatUsdWithPct(strategy.whaleMtmPnlUsd, whaleBasis, 0) : '-';
    const myActionMtmStr = strategy.actionPnlUsd != null ? formatUsdWithPct(strategy.actionPnlUsd, actionBasis, 0) : '-';
    const whaleCls = strategy.whaleMtmPnlUsd == null ? '' : (strategy.whaleMtmPnlUsd >= 0 ? 'pnl-pos' : 'pnl-neg');
    const actionCls = strategy.actionPnlUsd == null ? '' : (strategy.actionPnlUsd >= 0 ? 'pnl-pos' : 'pnl-neg');
    const subMtmHtml = checkedCount < strategy.legs.length
      ? '<span class="pnl-warn">' + checkedCount + '/' + strategy.legs.length + ' checked legs</span>'
      : (strategy.isSettledHistorical ? 'Realized Delivery' : strategy.pricedLegCount + '/' + strategy.legs.length + ' live Ask/Bid');

    const isAlreadyCopied = activeCopies.some(c => c.strategyId === strategy.id);
    const subStructHtml = strategy.subStructures?.length ? '<div style="font-size:11px;color:var(--ink-secondary);margin-bottom:5px">' + strategy.subStructures.map(b => b.expiry + ': ' + b.structure).join(' \u00B7 ') + '</div>' : '';
    const beLine = strategy.breakevens?.length ? '<span style="color:var(--ink-secondary);font-size:11.5px" class="num">\u00B7 Checked BE: <strong>' + strategy.breakevens.map(b => fmtUsd(b, 0)).join(' / ') + '</strong>' + (strategy.beMovePct != null ? ' (\u00B1' + formatNumber(strategy.beMovePct, 2) + '%)' : '') + '</span>' : '';
    const peakLine = strategy.maxTentProfitUsd > 0
      ? '<span style="color:#4cc394;font-size:11.5px" class="num">\u00B7 Tent Peak: <strong>+' + fmtUsd(strategy.maxTentProfitUsd, 0) + '</strong>' + (strategy.peakSpot ? ' @ ' + fmtUsd(strategy.peakSpot, 0) : '') + '</span>'
      : '';
    const twinHint = (strategy.hasHedge && strategy.retailTwin)
      ? '<span style="color:#b392eb;font-size:11.5px" class="num">\u00B7 Vanilla Twin: <strong>' + strategy.retailTwin.label + '</strong> (~' + fmtUsd(strategy.retailTwin.unitCostUsd, 0) + '/1.0 unit)</span>'
      : '';

    card.id = 'card_' + strategy.id;
    const quickPinBtns = strategy.hasHedge
      ? '<button class="btn btn-xs btn-purple" type="button" onclick="openMarkCopiedModal(\'' + strategy.id + '\', \'vanilla\')">\u{1F4CC} Pin Vanilla</button>' +
      '<button class="btn btn-xs" type="button" onclick="openMarkCopiedModal(\'' + strategy.id + '\', \'normal\')">\u{1F4CC} Pin Normal DH</button>'
      : '<button class="btn btn-xs ' + (isAlreadyCopied ? 'btn-emerald' : '') + '" type="button" onclick="openMarkCopiedModal(\'' + strategy.id + '\')">' + (isAlreadyCopied ? '\u2713 In Portfolio' : '\u{1F4CC} Pin Portfolio') + '</button>';

    const jsonBtnsHtml =
      '<div class="json-btn-row">' +
      '<button class="btn btn-xs" type="button" title="Copy single-line JSONL record" onclick="copyRawJson(\'' + strategy.id + '\', false, this)">{ } JSONL</button>' +
      '<button class="btn btn-xs" type="button" title="Copy pretty-printed JSON (2-space indent)" onclick="copyRawJson(\'' + strategy.id + '\', true, this)">{ } Pretty</button>' +
      '</div>';

    const dteMetaTxt = strategy.isMultiExpiry
      ? formatNumber(strategy.entryDte, 1) + 'd\u2192' + formatNumber(strategy.backEntryDte || strategy.entryDte, 1) + 'd'
      : formatNumber(strategy.entryDte, 1) + 'd';

    card.innerHTML = bannerHtml + tierStripHtml +
      '<div class="card-summary">' +
      '<div>' +
      '<div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;flex-wrap:wrap"><strong class="num" style="font-size:14px">#' + strategy.id + '</strong><span class="badge badge-neutral">' + strategy.rfqDirection.toUpperCase() + ' PKG \u00B7 ' + formatNumber(strategy.amount, 1) + ' cts</span></div>' +
      '<div style="font-weight:700;color:' + (strategy.isInsider ? '#e2ad56' : (isFade ? '#56b6c8' : (strategy.hasHedge ? '#b392eb' : '#7ea3f4'))) + ';margin-bottom:4px">' + strategy.strategyName + '</div>' +
      (strategy.comboType ? '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px"><span class="badge badge-combo-type">\u{1F3F7} ' + strategy.comboCode + ' \u00b7 ' + strategy.comboType + '</span><code class="combo-id-inline">' + strategy.comboId + '</code></div>' : '') +
      subStructHtml +
      '<div style="display:flex;flex-wrap:wrap;gap:4px">' + extraBadges.join('') + '</div>' +
      '</div>' +
      '<div class="metric-cell"><span class="m-lbl">Time &amp; JSONL Meta</span>' + timeInfo.fullHtml + '<span class="m-sub">DTE: <strong>' + dteMetaTxt + '</strong> \u00B7 Spot: ' + fmtUsd(strategy.btcPriceAtEntry, 0) + '</span><span class="m-sub">' + strategy.regimeAtEntry.trend + ' \u00B7 RV ' + formatNumber(strategy.regimeAtEntry.rv7d, 0) + '%' + (strategy.effectiveIvPct ? ' \u00B7 IV ' + formatNumber(strategy.effectiveIvPct, 0) + '%' : '') + '</span></div>' +
      '<div class="legs-table-wrap"><table class="legs-table"><thead><tr>' +
      '<th class="chk-col"><input id="masterChk_' + strategy.id + '" type="checkbox" ' + (allChecked ? 'checked' : '') + ' onchange="toggleAllLegsCheckbox(\'' + strategy.id + '\',this.checked)" title="Select All / Deselect All Legs for Payoff"></th>' +
      '<th>Whale</th><th>My Side</th><th>Type</th><th>Exp</th><th class="num-col">Strike/Ref</th><th class="num-col">Whale Qty</th><th class="num-col">My Lots</th><th class="num-col">Fill (BTC)</th><th class="num-col">Entry ($)</th><th class="num-col">Whale Ask/Bid</th><th class="num-col">Now ($)</th><th class="num-col">IV / Fwd</th><th class="num-col">' + ((strategy.isSignal || strategy.isInsider) ? 'My PnL (%)' : 'Whale PnL (%)') + '</th>' +
      '</tr></thead><tbody>' + legRowsHtml + '</tbody></table></div>' +
      '<div class="metric-cell"><span class="m-lbl">' + (strategy.isMultiExpiry ? 'Max Tent Risk' : 'Checked Max Risk') + '</span><span class="m-val">' + (strategy.actionMaxRiskUsd != null ? fmtUsd(strategy.actionMaxRiskUsd, 0) : 'Uncapped') + '</span><span class="m-sub" style="color:#7ea3f4">My 1R Alloc: <strong>' + fmtUsd(effectiveBudgetUsd, 0) + '</strong></span><span class="m-sub">Est Fee: ~' + fmtUsd(strategy.comboFeeUsd, 0) + '</span></div>' +
      '<div class="metric-cell"><span class="m-lbl">Setup Quality &rarr; Live</span><span class="m-val">' + fillRrStr + '</span><span class="m-sub">' + liveBookHtml + '</span>' + (strategy.plateauRr != null ? '<span class="m-sub" style="color:#e2ad56">Plateau: <strong>' + (strategy.plateauRr === Infinity ? '\u221E' : formatNumber(strategy.plateauRr, 1) + 'x') + '</strong></span>' : '') + '</div>' +
      '<div class="metric-cell"><span class="m-lbl">Whale &amp; My Action MTM</span><span class="m-sub">Whale: <strong class="' + whaleCls + '">' + whaleMtmStr + '</strong></span><span class="m-sub">My (' + strategy.mode + '): <strong class="' + actionCls + '">' + myActionMtmStr + '</strong></span><span class="m-sub">' + subMtmHtml + '</span></div>' +
      '<div style="display:flex;flex-direction:column;gap:5px"><button class="btn btn-xs ' + (isFade ? 'btn-cyan' : 'btn-primary') + '" type="button" onclick="copyOrderTicket(\'' + strategy.id + '\', this, \'normal\')">\u{1F4CB} Copy Ticket</button>' + quickPinBtns + jsonBtnsHtml + '</div>' +
      '</div>' +
      '<div class="card-footer-bar"><div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">' + (strategy.insiderReason ? '<span style="color:#e2ad56;font-size:11.5px">\u{1F575}\uFE0F ' + strategy.insiderReason + '</span>' : (strategy.sleeveReason ? '<span style="color:var(--ink-secondary);font-size:11.5px">\u{1F4A1} ' + strategy.sleeveReason + '</span>' : '')) + beLine + peakLine + twinHint + '</div><button class="btn btn-xs" type="button" onclick="toggleCardDrawer(\'' + strategy.id + '\')">' + (strategy.drawerOpen ? 'Hide Black-76 Payoff &amp; Tools \u25B4' : 'Black-76 Payoff \u00B7 Auto-Settle Time Slider \u00B7 Pricer \u25BE') + '</button></div>' +
      '<div id="drawer_' + strategy.id + '" class="drawer-panel ' + (strategy.drawerOpen ? '' : 'hidden') + '"></div>';

    container.appendChild(card);
    const masterChk = document.getElementById('masterChk_' + strategy.id);
    if (masterChk && checkedCount > 0 && checkedCount < strategy.legs.length) masterChk.indeterminate = true;

    if (strategy.drawerOpen) renderCardDrawerContent(strategy);
  });
}

function loadMoreCards() { visibleCardLimit += 25; renderStrategiesTable(); }

function toggleCardDrawer(strategyId) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.drawerOpen = !s.drawerOpen;
  const drawer = document.getElementById('drawer_' + s.id);
  if (!drawer) { renderStrategiesTable(); return; }
  if (s.drawerOpen) { drawer.classList.remove('hidden'); renderCardDrawerContent(s); }
  else {
    const oldChart = payoffChartInstances.get(s.id);
    if (oldChart) { oldChart.destroy(); payoffChartInstances.delete(s.id); }
    const oldTwin = payoffChartInstances.get(s.id + '_vanilla');
    if (oldTwin) { oldTwin.destroy(); payoffChartInstances.delete(s.id + '_vanilla'); }
    drawer.classList.add('hidden');
    renderStrategiesTable();
  }
}
function switchDrawerTab(strategyId, tabName) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.drawerTab = tabName; renderCardDrawerContent(s);
}
function switchDrawerPolarity(strategyId, polMode) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.drawerPolarity = polMode; renderCardDrawerContent(s);
}
function setStrategyPerpModel(strategyId, model) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.perpModel = model;
  applyChainBookToStrategies();
  renderStrategiesTable();
}
function setStrategyCostBasis(strategyId, basis) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.payoffCostBasis = basis;
  renderCardDrawerContent(s);
}
function toggleStrategyRetailTwinOverlay(strategyId) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  s.showRetailTwinOverlay = !s.showRetailTwinOverlay;
  renderCardDrawerContent(s);
}

function renderCardDrawerContent(strategy) {
  const drawer = document.getElementById('drawer_' + strategy.id);
  if (!drawer) return;
  const oldChart = payoffChartInstances.get(strategy.id);
  if (oldChart) { oldChart.destroy(); payoffChartInstances.delete(strategy.id); }

  const spot = (selectedAsset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot) || strategy.btcPriceAtEntry || strategy.legs[0]?.strike || 65000;
  const ivUsed = Number(strategy.payoffIv) || strategy.liveAvgIv || chainBook.atmIv || DEFAULT_PAYOFF_IV;
  const tab = strategy.drawerTab || 'payoff', polMode = strategy.drawerPolarity || 'auto', effPol = getActiveDrawerPolaritySign(strategy);

  drawer.innerHTML =
    '<div class="drawer-tabs">' +
    '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
    '<button class="btn btn-xs ' + (tab === 'payoff' ? 'btn-primary' : '') + '" type="button" onclick="switchDrawerTab(\'' + strategy.id + '\', \'payoff\')">1. Black-76 Multi-Expiry Payoff (Auto-Settle &amp; Detach)</button>' +
    '<button class="btn btn-xs ' + (tab === 'pricer' ? 'btn-primary' : '') + '" type="button" onclick="switchDrawerTab(\'' + strategy.id + '\', \'pricer\')">2. Tick-Safe Limit Pricer &amp; Retail Vanilla Builder</button>' +
    '<button class="btn btn-xs ' + (tab === 'depth' ? 'btn-primary' : '') + '" type="button" onclick="switchDrawerTab(\'' + strategy.id + '\', \'depth\')">3. Live Ask/Bid Order-Book Depth</button>' +
    '</div>' +
    '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
    '<span style="font-size:11.5px;color:var(--muted)">Side:</span>' +
    '<button class="btn btn-xs ' + (polMode === 'auto' ? (effPol === -1 ? 'btn-cyan' : 'btn-emerald') : '') + '" type="button" onclick="switchDrawerPolarity(\'' + strategy.id + '\', \'auto\')">Auto (' + (effPol === -1 ? 'FADE' : 'COPY') + ')</button>' +
    '<button class="btn btn-xs ' + (polMode === 'copy' ? 'btn-emerald' : '') + '" type="button" onclick="switchDrawerPolarity(\'' + strategy.id + '\', \'copy\')">Whale Side (COPY)</button>' +
    '<button class="btn btn-xs ' + (polMode === 'fade' ? 'btn-cyan' : '') + '" type="button" onclick="switchDrawerPolarity(\'' + strategy.id + '\', \'fade\')">Inverse (FADE)</button>' +
    '</div>' +
    '</div>' +
    '<div id="drawerBody_' + strategy.id + '"></div>';

  const body = document.getElementById('drawerBody_' + strategy.id);
  if (tab === 'payoff') renderDrawerPayoffTab(strategy, body, spot, ivUsed, effPol);
  else if (tab === 'pricer') renderDrawerPricerTab(strategy, body, spot, ivUsed, effPol);
  else renderDrawerDepthTab(strategy, body, effPol);
}
