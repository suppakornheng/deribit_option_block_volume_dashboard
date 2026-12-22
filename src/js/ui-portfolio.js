// Active portfolio persistence, Track modal (Vanilla + Insider Spread), caps & Playbook views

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
    if (s.isInsider && s.insiderPlan) {
      dhWrap.classList.remove('hidden');
      dhSel.innerHTML =
        '<option value="insider_spread">\u{1F525} Copy Retail Front-Expiry Debit Spread (Zero Naked Short Margin)</option>' +
        '<option value="normal">\u{1F40B} Copy Full Multi-Leg Insider Structure</option>';
      dhSel.value = presetExecType === 'normal' ? 'normal' : 'insider_spread';
    } else if (s.hasHedge) {
      dhWrap.classList.remove('hidden');
      dhSel.innerHTML =
        '<option value="vanilla">\u{1F7E3} Copy Vanilla Equivalent (Straddle / Strangle Legs \u2014 No Perp Fee)</option>' +
        '<option value="normal">\u{1F6E1}\uFE0F Copy Normal Synthetic (Checked Option + Perp Hedge Legs)</option>';
      dhSel.value = presetExecType || (v2Settings.useVanillaForDhCopy ? 'vanilla' : 'normal');
    } else {
      dhWrap.classList.add('hidden');
      dhSel.value = 'normal';
    }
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
  if (s.isInsider && execType === 'insider_spread' && s.insiderPlan) {
    document.getElementById('copyModalNote').value = 'SIG_INSIDER Spread: ' + s.insiderPlan.label;
  } else if (s.hasHedge && execType === 'vanilla') {
    const twin = buildRetailVanillaTwin(s, polSign);
    document.getElementById('copyModalNote').value = twin ? 'Retail Vanilla: ' + twin.label : s.strategyName;
  } else {
    document.getElementById('copyModalNote').value = s.isInsider
      ? 'SIG_INSIDER (' + formatNumber(s.plateauRr, 1) + 'x) \u00B7 Close @ Front 14:30 ICT'
      : (s.hasHedge ? 'Normal Synthetic DH: ' + s.strategyName : (s.sleeve ? s.sleeve + ' (' + s.actionStructure + ')' : s.strategyName));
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

  const useInsSpread = Boolean(s.isInsider && execType === 'insider_spread' && s.insiderPlan);
  const useVanilla = Boolean(!useInsSpread && s.hasHedge && execType === 'vanilla');
  const twin = useVanilla ? buildRetailVanillaTwin(s, polSign) : null;

  let srcLegs = getCheckedLegs(s);
  let stratLabel = s.actionStructure || s.strategyName;
  let execTag = s.isInsider ? 'INSIDER' : (s.hasHedge ? 'SYNTH_DH' : 'NORMAL');
  let effPolarity = polSign;
  let refRisk = (polSign === -1 ? s.fadeMaxRiskUsd : (s.copyMaxRiskUsd || Math.abs(s.plateau?.plateauUsd || 0))) || riskAlloc;
  let refRr = (polSign === -1 ? s.fadeRr : (s.copyRr || s.plateauRr));

  if (useInsSpread) {
    srcLegs = s.insiderPlan.legs;
    stratLabel = s.insiderPlan.label;
    execTag = 'INSIDER_SPREAD';
    effPolarity = 1;
    refRisk = s.insiderPlan.metrics.maxRiskUsd || s.insiderPlan.unitCostUsd || riskAlloc;
    refRr = s.insiderPlan.metrics.rr;
  } else if (useVanilla && twin) {
    srcLegs = twin.legs;
    stratLabel = twin.label;
    execTag = 'VANILLA';
    effPolarity = 1;
    refRisk = twin.metrics.maxRiskUsd || twin.unitCostUsd || riskAlloc;
    refRr = twin.metrics.rr;
  }

  activeCopies = activeCopies.filter(c => c.strategyId !== s.id);
  activeCopies.unshift({
    strategyId: s.id,
    strategyName: stratLabel,
    execModeTag: execTag,
    isMultiExpiry: Boolean(s.isMultiExpiry && !useInsSpread),
    sleeve: s.isInsider ? 'SIG_INSIDER' : (s.sleeve || polMode),
    mode: polMode,
    polaritySign: effPolarity,
    primaryExpiryKey: s.primaryExpiryKey,
    copiedAtMs: Date.now(),
    riskUsd: riskAlloc,
    tpPct,
    note,
    refMaxRiskUsd: refRisk,
    setupRr: refRr,
    legs: srcLegs.map(l => ({ instrument: l.instrument, isFuture: Boolean(l.isFuture), usdNotional: l.usdNotional, side: l.side, size: l.size, strike: l.strike, type: l.type, expiry: l.expiry, entryPrice: l.entryPrice, entryPriceUsd: l.entryPriceUsd })),
    currentPnlUsd: null
  });
  saveActiveCopiesToStorage(); updateActiveCopiesRadar(); updatePulseAndKpis(); closeMarkCopiedModal(); renderCurrentView();
}

function removeActiveCopy(strategyId) {
  activeCopies = activeCopies.filter(c => c.strategyId !== String(strategyId));
  saveActiveCopiesToStorage(); updateActiveCopiesRadar(); updatePulseAndKpis(); renderCurrentView();
}

function updateActiveCopiesRadar() {
  activeCopies.forEach(copy => {
    const pol = copy.polaritySign || (copy.mode === 'FADE' ? -1 : 1);
    const scale = copy.refMaxRiskUsd > 0 ? (copy.riskUsd / copy.refMaxRiskUsd) : 1;
    let allPriced = true, pnlSum = 0;
    copy.legs.forEach(leg => {
      const book = chainBook.items[leg.instrument];
      if (!book) { allPriced = false; return; }
      const spot = book.underlyingPrice || chainBook.btcSpot || 65000;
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
    el.innerHTML = '<div class="empty-state"><div style="font-size:15px;font-weight:600;color:var(--ink);margin-bottom:6px">No active positions pinned</div><div>Click <strong>"\u{1F4CC} Pin Portfolio"</strong> on any card to track your 6% Friday cluster caps, 22% total open cap, and +2R TP targets.</div></div>';
    return;
  }

  const rows = activeCopies.map(c => {
    const targetUsd = Number.isFinite(c.setupRr) && c.setupRr > 0 ? c.riskUsd * Math.min(c.setupRr, 4.0) * (c.tpPct / 100) : c.riskUsd * 2.0;
    const progPct = c.currentPnlUsd != null && targetUsd > 0 ? Math.max(0, Math.min(100, (c.currentPnlUsd / targetUsd) * 100)) : 0;
    const pnlCls = c.currentPnlUsd == null ? '' : (c.currentPnlUsd >= 0 ? 'pnl-pos' : 'pnl-neg');
    const execBadge = (c.execModeTag === 'VANILLA' || c.execModeTag === 'INSIDER_SPREAD')
      ? '<span class="badge badge-purple">' + c.execModeTag.replace('_', ' ') + '</span> '
      : (c.execModeTag === 'INSIDER' ? '<span class="badge badge-warn">SIG_INSIDER</span> ' : (c.execModeTag === 'SYNTH_DH' ? '<span class="badge badge-info">SYNTH DH</span> ' : ''));
    const exitRuleBadge = c.isMultiExpiry
      ? '<span class="badge badge-warn">\u23F0 Exit @ Front 14:30 ICT</span>'
      : (c.currentPnlUsd != null && c.currentPnlUsd >= 2.0 * c.riskUsd ? '<span class="badge badge-pos">\u{1F4B0} +2R Reached!</span>' : '<span class="badge badge-neutral">Hold / +2R Radar</span>');

    return '<tr class="portfolio-row-click" onclick="jumpToIdeaFromPortfolio(\'' + c.strategyId + '\')" title="Click to jump directly to Idea #' + c.strategyId + ' in All Flow">' +
      '<td class="num"><strong style="color:#7ea3f4;text-decoration:underline">#' + c.strategyId + ' \u2197</strong></td>' +
      '<td><span class="badge ' + (c.mode === 'FADE' ? 'badge-cyan' : 'badge-pos') + '">' + c.mode + '</span> ' + execBadge + '<strong>' + c.strategyName + '</strong><div style="font-size:11px;color:var(--muted)">Front Exp: ' + (c.primaryExpiryKey || '-') + ' \u00B7 ' + (c.note || '') + '</div></td>' +
      '<td class="num">' + fmtUsd(c.riskUsd, 0) + '</td>' +
      '<td class="num ' + pnlCls + '">' + (c.currentPnlUsd != null ? formatUsdWithPct(c.currentPnlUsd, c.riskUsd, 2) : '-') + '</td>' +
      '<td style="min-width:160px"><div style="display:flex;justify-content:space-between;font-size:11px" class="num"><span>Goal: +' + fmtUsd(targetUsd, 0) + '</span><span>' + formatNumber(progPct, 0) + '%</span></div><div class="progress-track"><div class="progress-bar" style="width:' + progPct + '%"></div></div></td>' +
      '<td>' + exitRuleBadge + '</td>' +
      '<td><button class="btn btn-xs btn-danger" type="button" onclick="event.stopPropagation();removeActiveCopy(\'' + c.strategyId + '\')">Close</button></td>' +
      '</tr>';
  }).join('');

  el.innerHTML =
    '<div class="inline-banner"><span><strong>V4 Portfolio Guardrails (Bankroll ' + fmtUsd(cap.bankroll, 0) + '):</strong> Total Open Risk: <strong>' + fmtUsd(cap.totalOpenUsd, 0) + ' (' + formatNumber(openPct, 1) + '% / ' + formatNumber(v2Settings.maxOpenCapPct, 0) + '%)</strong> \u00B7 Peak Friday Cluster: <strong>' + formatNumber(peakFriPct, 1) + '% / ' + formatNumber(v2Settings.maxExpiryCapPct, 1) + '%</strong></span></div>' +
    (expMeters ? '<div class="exec-grid" style="margin-bottom:12px">' + expMeters + '</div>' : '') +
    '<div class="data-table-wrap"><table class="data-table"><thead><tr><th>RFQ ID</th><th>Sleeve &amp; Action</th><th>Locked Risk</th><th>Live Ask/Bid PnL</th><th>Take-Profit Progress</th><th>Exit / +2R Rule</th><th>Action</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}

function renderBacktestView() {
  const el = document.getElementById('backtestView');
  if (!el) return;
  const slvRows = V3_SLEEVE_TABLE.map(r => '<tr><td><span class="badge ' + (String(r.sleeve).includes('INSIDER') ? 'badge-warn' : (r.mode === 'FADE' ? 'badge-cyan' : 'badge-pos')) + '">' + r.sleeve + '</span></td><td><strong>' + r.actionDesc + '</strong></td><td class="num">' + formatNumber(r.weight, 2) + 'x</td><td class="num">' + r.isSignals + '</td><td class="num">' + formatNumber(r.isWin, 1) + '%</td><td class="num ' + (r.isEv >= 0 ? 'pnl-pos' : 'pnl-neg') + '">' + (r.isEv >= 0 ? '+' : '') + formatNumber(r.isEv, 3) + 'R</td><td class="num">' + r.oosSignals + '</td><td class="num">' + formatNumber(r.oosWin, 1) + '%</td><td class="num pnl-pos">+' + formatNumber(r.oosEv, 3) + 'R</td><td class="num pnl-pos">+' + formatNumber(r.oosSumR, 2) + 'R</td></tr>').join('');
  const lbRows = V3_DUAL_LEADERBOARD.map(r => '<tr><td><strong>' + r.strategy + '</strong></td><td class="num">' + r.clips + ' &rarr; ' + r.ideas + '</td><td class="num">' + r.expiries + '</td><td class="num">' + formatNumber(r.copyWin, 1) + '%</td><td class="num ' + (r.grossCopyEv > 0 ? 'pnl-pos' : (r.grossCopyEv < 0 ? 'pnl-neg' : '')) + '">' + (r.grossCopyEv != null ? (r.grossCopyEv >= 0 ? '+' : '') + formatNumber(r.grossCopyEv, 3) + 'R' : 'Uncapped') + '</td><td class="num ' + (r.net1mCopyEv > 0 ? 'pnl-pos' : (r.net1mCopyEv < 0 ? 'pnl-neg' : '')) + '">' + (r.net1mCopyEv != null ? (r.net1mCopyEv >= 0 ? '+' : '') + formatNumber(r.net1mCopyEv, 3) + 'R' : '-') + '</td><td class="num ' + (r.grossFadeEv > 0 ? 'pnl-cyan' : (r.grossFadeEv < 0 ? 'pnl-neg' : '')) + '">' + (r.grossFadeEv != null ? (r.grossFadeEv >= 0 ? '+' : '') + formatNumber(r.grossFadeEv, 3) + 'R' : 'Uncapped') + '</td><td class="num ' + (r.net1mFadeEv > 0 ? 'pnl-cyan' : (r.net1mFadeEv < 0 ? 'pnl-neg' : '')) + '">' + (r.net1mFadeEv != null ? (r.net1mFadeEv >= 0 ? '+' : '') + formatNumber(r.net1mFadeEv, 3) + 'R' : '-') + '</td><td class="num ' + (r.copyPnlUsd >= 0 ? 'pnl-pos' : 'pnl-neg') + '">' + formatUsdSigned(r.copyPnlUsd, 0) + '</td><td><span class="badge badge-' + r.badge + '">' + r.verdict + '</span></td></tr>').join('');

  el.innerHTML =
    '<div class="inline-banner"><span><strong>Stage 1–4 Complete Proof (3,811 Raw RFQs &rarr; 3,214 Front-Settled Prints):</strong> Validated <strong>SIG_INSIDER (R6)</strong> achieved <strong>PF 28.82 &amp; 83.3% Unseen OOS Win Rate (+$4.26M)</strong> alongside Core S1–S5 Sharpe <strong>4.00</strong>.</span></div>' +
    '<h3 style="margin:8px 0">1. Production Sleeves &amp; SIG_INSIDER Radar (Aligned with function.go V4)</h3>' +
    '<div class="data-table-wrap"><table class="data-table"><thead><tr><th>Sleeve / Radar</th><th>Action &amp; Retail Translation</th><th>Weight</th><th>IS Signals</th><th>IS Win%</th><th>IS Net EV</th><th>OOS Signals</th><th>OOS Win%</th><th>OOS Net EV</th><th>OOS Sum R</th></tr></thead><tbody>' + slvRows + '</tbody></table></div>' +
    '<h3 style="margin:14px 0 8px">2. Stage 1C / 2B / 4D Leaderboard</h3>' +
    '<div class="data-table-wrap"><table class="data-table"><thead><tr><th>Strategy Structure</th><th>Clips &rarr; Ideas</th><th>Expiries</th><th>Whale Win%</th><th>Gross Copy EV</th><th>Net 1m Copy EV</th><th>Gross Fade EV</th><th>Net 1m Fade EV</th><th>Whale Gross PnL</th><th>Walk-Forward Verdict</th></tr></thead><tbody>' + lbRows + '</tbody></table></div>';
}
