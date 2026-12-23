// Active portfolio persistence, Track modal, Pre-Settlement & +2R Exit Radar, Portfolio & Playbook views

function loadActiveCopiesFromStorage() {
  const raw = safeGetStorage('rfqActiveCopiesV3') || safeGetStorage('rfqActiveCopiesV2');
  if (!raw) return;
  try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) activeCopies = parsed; } catch (e) { }
}
function saveActiveCopiesToStorage() { safeSetStorage('rfqActiveCopiesV3', JSON.stringify(activeCopies)); }

function openMarkCopiedModal(strategyId, presetExecType = null) {
  const s = parsedStrategies.find(x => x.id === String(strategyId));
  if (!s) return;
  document.getElementById('copyModalStrategyId').value = s.id;
  document.getElementById('copyModalPolarity').value = s.mode === 'FADE' ? 'FADE' : 'COPY';
  document.getElementById('copyModalRiskUsd').value = String(Math.round(getTargetTradeRiskUsd(s)));

  const dhWrap = document.getElementById('copyModalDhTypeWrap');
  const dhSel = document.getElementById('copyModalExecType');
  if (dhWrap && dhSel) {
    dhWrap.classList.toggle('hidden', !s.hasHedge);
    dhSel.value = presetExecType || (v2Settings.useVanillaForDhCopy ? 'vanilla' : 'normal');
  }
  onCopyModalExecTypeChange();
  document.getElementById('markCopiedModal').classList.remove('hidden');
}
function onCopyModalExecTypeChange() {
  const id = document.getElementById('copyModalStrategyId')?.value;
  const s = parsedStrategies.find(x => x.id === String(id));
  if (!s) return;
  const execType = document.getElementById('copyModalExecType')?.value || 'normal';
  const polSign = document.getElementById('copyModalPolarity')?.value === 'FADE' ? -1 : 1;
  if (s.hasHedge && execType === 'vanilla') {
    const twin = buildRetailVanillaTwin(s, polSign);
    document.getElementById('copyModalNote').value = twin ? 'Retail Vanilla: ' + twin.label : s.strategyName;
  } else if (s.isInsider) {
    document.getElementById('copyModalNote').value = 'SIG_INSIDER (' + (s.retailInsiderSpread || s.strategyName) + ')';
  } else {
    document.getElementById('copyModalNote').value = s.hasHedge ? 'Normal Synthetic DH: ' + s.strategyName : (s.sleeve ? s.sleeve + ' (' + s.actionStructure + ')' : s.strategyName);
  }
}
function closeMarkCopiedModal() { document.getElementById('markCopiedModal')?.classList.add('hidden'); }

function confirmMarkAsCopied() {
  const id = document.getElementById('copyModalStrategyId').value;
  const polMode = document.getElementById('copyModalPolarity').value, polSign = polMode === 'FADE' ? -1 : 1;
  const execType = document.getElementById('copyModalExecType')?.value || 'normal';
  const riskAlloc = Number(document.getElementById('copyModalRiskUsd').value) || 175;
  const tpPct = Number(document.getElementById('copyModalTpPct').value) || 65;
  const note = document.getElementById('copyModalNote').value.trim();
  const s = parsedStrategies.find(x => x.id === String(id));
  if (!s) { closeMarkCopiedModal(); return; }

  const useVanilla = Boolean(s.hasHedge && execType === 'vanilla');
  const twin = useVanilla ? buildRetailVanillaTwin(s, polSign) : null;
  const srcLegs = (useVanilla && twin) ? twin.legs : getCheckedLegs(s);
  const effPolarity = (useVanilla && twin) ? 1 : polSign;

  const refRisk = (useVanilla && twin) ? (twin.metrics.maxRiskUsd || twin.unitCostUsd || riskAlloc) : ((polSign === -1 ? s.fadeMaxRiskUsd : s.copyMaxRiskUsd) || s.actionMaxRiskUsd || riskAlloc);
  const refRr = (useVanilla && twin) ? twin.metrics.rr : (polSign === -1 ? s.fadeRr : s.copyRr) || s.actionRr;

  activeCopies = activeCopies.filter(c => c.strategyId !== s.id);
  activeCopies.unshift({
    strategyId: s.id,
    strategyName: (useVanilla && twin) ? twin.label : (s.actionStructure || s.strategyName),
    execModeTag: useVanilla ? 'VANILLA' : (s.isInsider ? 'INSIDER' : (s.hasHedge ? 'SYNTH_DH' : 'NORMAL')),
    sleeve: s.isInsider ? 'SIG_INSIDER' : (s.sleeve || polMode), mode: polMode, polaritySign: effPolarity,
    primaryExpiryKey: s.primaryExpiryKey, isMultiExpiry: Boolean(s.isMultiExpiry), frontExpiry: s.frontExpiry || null,
    copiedAtMs: Date.now(), riskUsd: riskAlloc, tpPct, note, refMaxRiskUsd: refRisk, setupRr: refRr,
    legs: srcLegs.map(l => ({ instrument: l.instrument, isFuture: Boolean(l.isFuture), usdNotional: l.usdNotional, side: l.side, size: l.size, strike: l.strike, type: l.type, expiry: l.expiry, entryPrice: l.entryPrice, entryPriceUsd: l.entryPriceUsd })),
    exitAlert: null, currentPnlUsd: null
  });
  saveActiveCopiesToStorage(); updateActiveCopiesRadar(); updatePulseAndKpis(); closeMarkCopiedModal(); renderCurrentView();
}
function removeActiveCopy(strategyId) {
  activeCopies = activeCopies.filter(c => c.strategyId !== String(strategyId));
  saveActiveCopiesToStorage(); updateActiveCopiesRadar(); updatePulseAndKpis(); renderCurrentView();
}

function updateActiveCopiesRadar() {
  const now = Date.now();
  activeCopies.forEach(copy => {
    const pol = copy.polaritySign || (copy.mode === 'FADE' ? -1 : 1);
    const scale = copy.refMaxRiskUsd > 0 ? (copy.riskUsd / copy.refMaxRiskUsd) : 1;
    let allPriced = true, pnlSum = 0, exitWarning = null;
    const optExps = [];

    copy.legs.forEach(leg => {
      const book = chainBook.items[leg.instrument];
      if (!leg.isFuture && leg.expiry) {
        const ms = parseExpiryToDate(leg.expiry).getTime();
        if (ms > 0) optExps.push({ expiry: leg.expiry, ms });
      }
      if (!book) { allPriced = false; return; }
      const spot = (leg.instrument.startsWith('ETH') ? chainBook.ethSpot : chainBook.btcSpot) || book.underlyingPrice || 65000;
      const whaleSign = leg.side === 'buy' ? 1 : -1;
      const userSign = whaleSign * pol;
      if (leg.isFuture) {
        const qU = whaleSign > 0 ? book.askPrice : book.bidPrice;
        if (qU != null && qU > 0) pnlSum += evaluateFutureLegPnlUsd(leg, qU, pol, v2Settings.perpPayoffModel, leg.entryPriceUsd) * scale;
        else allPriced = false;
        return;
      }
      const qBtc = whaleSign > 0 ? book.askPrice : book.bidPrice;
      if (qBtc != null && qBtc > 0) {
        const eUsd = leg.entryPriceUsd != null ? leg.entryPriceUsd : leg.entryPrice * spot;
        pnlSum += userSign * ((qBtc * spot) - eUsd) * leg.size * scale;
      } else allPriced = false;
    });

    copy.currentPnlUsd = allPriced ? pnlSum : null;

    // 1) Multi-Expiry 30m Pre-Settlement Front-Leg Exit Warning (14:30 ICT / 07:30 UTC)
    const uniqExps = [...new Map(optExps.map(x => [x.expiry, x.ms])).entries()].sort((a, b) => a[1] - b[1]);
    if (uniqExps.length > 1) {
      const [frontExp, frontMs] = uniqExps[0];
      const minsLeft = (frontMs - now) / 60000;
      if (minsLeft > 0 && minsLeft <= 90) {
        exitWarning = '\u23F0 CLOSE ALL LEGS BEFORE 15:00 ICT (' + Math.round(minsLeft) + 'm to ' + frontExp + ')';
      }
    }
    // 2) Live +2.0R Take-Profit Radar
    if (!exitWarning && copy.currentPnlUsd != null && copy.riskUsd > 0 && copy.currentPnlUsd >= 2.0 * copy.riskUsd) {
      const multR = copy.currentPnlUsd / copy.riskUsd;
      exitWarning = '\u{1F4B0} LIVE TP +' + formatNumber(multR, 2) + 'R REACHED';
    }
    copy.exitAlert = exitWarning;
  });
}

function renderPortfolioView() {
  const el = document.getElementById('portfolioView');
  if (!el) return;
  updateActiveCopiesRadar();
  const cap = getPortfolioCapState();
  const openPct = (cap.totalOpenUsd / cap.bankroll) * 100.0, peakFriPct = (cap.peakExpUsd / cap.bankroll) * 100.0;

  const expMeters = Object.entries(cap.byExpiry).map(([expKey, usd]) => {
    const pct = (usd / cap.bankroll) * 100.0, barW = Math.min(100, (pct / v2Settings.maxExpiryCapPct) * 100);
    return '<div class="exec-box"><h4>Friday Expiry: ' + expKey + '</h4><div class="num" style="font-size:12px;display:flex;justify-content:space-between"><span>Used: <strong>' + fmtUsd(usd, 0) + ' (' + formatNumber(pct, 2) + '%)</strong></span><span>Cap: ' + formatNumber(v2Settings.maxExpiryCapPct, 1) + '% (' + fmtUsd(cap.maxExpUsd, 0) + ')</span></div><div class="progress-track"><div class="progress-bar" style="width:' + barW + '%"></div></div></div>';
  }).join('');

  if (activeCopies.length === 0) {
    el.innerHTML = '<div class="empty-state"><div style="font-size:15px;font-weight:600;color:var(--ink);margin-bottom:6px">No active positions pinned</div><div>Click <strong>"\u{1F4CC} Pin Portfolio"</strong> on any card to track your 6% Friday cluster caps, 22% total open cap, +2R Live TP Alert, and 14:30 ICT Pre-Settlement Calendar Exit Radar.</div></div>';
    return;
  }

  const rows = activeCopies.map(c => {
    const targetUsd = Number.isFinite(c.setupRr) && c.setupRr > 0 ? c.riskUsd * c.setupRr * (c.tpPct / 100) : c.riskUsd * 1.0;
    const progPct = c.currentPnlUsd != null && targetUsd > 0 ? Math.max(0, Math.min(100, (c.currentPnlUsd / targetUsd) * 100)) : 0;
    const pnlCls = c.currentPnlUsd == null ? '' : (c.currentPnlUsd >= 0 ? 'pnl-pos' : 'pnl-neg');
    const execBadge = c.execModeTag === 'VANILLA' ? '<span class="badge badge-purple">VANILLA</span> ' : (c.execModeTag === 'INSIDER' ? '<span class="badge badge-warn">SIG_INSIDER</span> ' : (c.execModeTag === 'SYNTH_DH' ? '<span class="badge badge-info">SYNTH DH</span> ' : ''));
    const radarBadge = c.exitAlert
      ? '<span class="badge ' + (c.exitAlert.includes('TP') ? 'badge-pos' : 'badge-warn') + '">' + c.exitAlert + '</span>'
      : '<span class="badge badge-neutral">Monitoring (+2R / 14:30 ICT)</span>';

    return '<tr class="portfolio-row-click" onclick="jumpToIdeaFromPortfolio(\'' + c.strategyId + '\')" title="Click to jump directly to Idea #' + c.strategyId + ' in All Flow">' +
      '<td class="num"><strong style="color:#7ea3f4;text-decoration:underline">#' + c.strategyId + ' \u2197</strong></td>' +
      '<td><span class="badge ' + (c.mode === 'FADE' ? 'badge-cyan' : 'badge-pos') + '">' + c.mode + '</span> ' + execBadge + '<strong>' + c.strategyName + '</strong><div style="font-size:11px;color:var(--muted)">Exp: ' + (c.primaryExpiryKey || '-') + ' \u00B7 ' + (c.note || '') + '</div></td>' +
      '<td class="num">' + fmtUsd(c.riskUsd, 0) + '</td>' +
      '<td class="num ' + pnlCls + '">' + (c.currentPnlUsd != null ? formatUsdWithPct(c.currentPnlUsd, c.riskUsd, 2) : '-') + '</td>' +
      '<td style="min-width:160px"><div style="display:flex;justify-content:space-between;font-size:11px" class="num"><span>Goal: +' + fmtUsd(targetUsd, 0) + '</span><span>' + formatNumber(progPct, 0) + '%</span></div><div class="progress-track"><div class="progress-bar" style="width:' + progPct + '%"></div></div></td>' +
      '<td>' + radarBadge + '</td>' +
      '<td><button class="btn btn-xs btn-danger" type="button" onclick="event.stopPropagation();removeActiveCopy(\'' + c.strategyId + '\')">Close</button></td>' +
      '</tr>';
  }).join('');

  el.innerHTML =
    '<div class="inline-banner"><span><strong>V4.2 Portfolio Guardrails (Bankroll ' + fmtUsd(cap.bankroll, 0) + '):</strong> Total Open Risk: <strong>' + fmtUsd(cap.totalOpenUsd, 0) + ' (' + formatNumber(openPct, 1) + '% / ' + formatNumber(v2Settings.maxOpenCapPct, 0) + '%)</strong> \u00B7 Peak Friday Cluster: <strong>' + formatNumber(peakFriPct, 1) + '% / ' + formatNumber(v2Settings.maxExpiryCapPct, 1) + '%</strong></span></div>' +
    (expMeters ? '<div class="exec-grid" style="margin-bottom:12px">' + expMeters + '</div>' : '') +
    '<div class="data-table-wrap"><table class="data-table"><thead><tr><th>RFQ ID</th><th>Sleeve &amp; Action</th><th>Locked Risk</th><th>Live Ask/Bid PnL</th><th>Take-Profit Progress</th><th>Pre-Settlement &amp; +2R Radar</th><th>Action</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}

function renderBacktestView() {
  const el = document.getElementById('backtestView');
  if (!el) return;
  const slvRows = V3_SLEEVE_TABLE.map(r => '<tr><td><span class="badge ' + (r.mode === 'FADE' ? 'badge-cyan' : (r.sleeve.includes('INSIDER') ? 'badge-warn' : 'badge-pos')) + '">' + r.sleeve + '</span></td><td><strong>' + r.actionDesc + '</strong></td><td class="num">' + formatNumber(r.weight, 2) + 'x</td><td class="num">' + r.isSignals + '</td><td class="num">' + formatNumber(r.isWin, 1) + '%</td><td class="num ' + (r.isEv >= 0 ? 'pnl-pos' : 'pnl-neg') + '">' + (r.isEv >= 0 ? '+' : '') + formatNumber(r.isEv, 3) + 'R</td><td class="num">' + r.oosSignals + '</td><td class="num">' + formatNumber(r.oosWin, 1) + '%</td><td class="num pnl-pos">+' + formatNumber(r.oosEv, 3) + 'R</td><td class="num pnl-pos">+' + formatNumber(r.oosSumR, 2) + 'R</td></tr>').join('');
  const lbRows = V3_DUAL_LEADERBOARD.map(r => '<tr><td><strong>' + r.strategy + '</strong></td><td class="num">' + r.clips + ' &rarr; ' + r.ideas + '</td><td class="num">' + r.expiries + '</td><td class="num">' + formatNumber(r.copyWin, 1) + '%</td><td class="num ' + (r.grossCopyEv > 0 ? 'pnl-pos' : (r.grossCopyEv < 0 ? 'pnl-neg' : '')) + '">' + (r.grossCopyEv != null ? (r.grossCopyEv >= 0 ? '+' : '') + formatNumber(r.grossCopyEv, 3) + 'R' : 'Uncapped') + '</td><td class="num ' + (r.net1mCopyEv > 0 ? 'pnl-pos' : (r.net1mCopyEv < 0 ? 'pnl-neg' : '')) + '">' + (r.net1mCopyEv != null ? (r.net1mCopyEv >= 0 ? '+' : '') + formatNumber(r.net1mCopyEv, 3) + 'R' : '-') + '</td><td class="num ' + (r.grossFadeEv > 0 ? 'pnl-cyan' : (r.grossFadeEv < 0 ? 'pnl-neg' : '')) + '">' + (r.grossFadeEv != null ? (r.grossFadeEv >= 0 ? '+' : '') + formatNumber(r.grossFadeEv, 3) + 'R' : 'Uncapped') + '</td><td class="num ' + (r.net1mFadeEv > 0 ? 'pnl-cyan' : (r.net1mFadeEv < 0 ? 'pnl-neg' : '')) + '">' + (r.net1mFadeEv != null ? (r.net1mFadeEv >= 0 ? '+' : '') + formatNumber(r.net1mFadeEv, 3) + 'R' : '-') + '</td><td class="num ' + (r.copyPnlUsd >= 0 ? 'pnl-pos' : 'pnl-neg') + '">' + formatUsdSigned(r.copyPnlUsd, 0) + '</td><td><span class="badge badge-' + r.badge + '">' + r.verdict + '</span></td></tr>').join('');

  el.innerHTML =
    '<div class="inline-banner"><span><strong>Stage 1–4 V4.2 Empirical Audit (Synthetic DH + Plateau RR Insider Proof):</strong> Combined Core Sharpe: <strong>4.00</strong> \u00B7 Financed Multi-Leg <code>SIG_INSIDER</code> (DTE &le; 15d, &ge; 150 cts, Plateau RR &ge; 6x): <strong>83.3% OOS Win Rate &amp; PF 28.82</strong> (#60155 65.7x, #63220 21.6x).</span></div>' +
    '<h3 style="margin:8px 0">1. Validated Production Sleeves (S1A, S1B+Straddle, S2, S3, S5 Synthetic DH + Stage 4 SIG_INSIDER)</h3>' +
    '<div class="data-table-wrap"><table class="data-table"><thead><tr><th>Sleeve</th><th>Action &amp; Retail Translation</th><th>Weight</th><th>IS Signals</th><th>IS Win%</th><th>IS Net EV</th><th>OOS Signals</th><th>OOS Win%</th><th>OOS Net EV</th><th>OOS Sum R</th></tr></thead><tbody>' + slvRows + '</tbody></table></div>' +
    '<h3 style="margin:14px 0 8px">2. Stage 1C / 2B / 4 Strategy Structure Leaderboard</h3>' +
    '<div class="data-table-wrap"><table class="data-table"><thead><tr><th>Strategy Structure</th><th>Clips &rarr; Ideas</th><th>Expiries</th><th>Whale Win%</th><th>Gross Copy EV</th><th>Net 1m Copy EV</th><th>Gross Fade EV</th><th>Net 1m Fade EV</th><th>Whale Gross PnL</th><th>Walk-Forward Verdict</th></tr></thead><tbody>' + lbRows + '</tbody></table></div>';
}
