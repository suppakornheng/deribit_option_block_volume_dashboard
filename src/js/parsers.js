// Raw JSONL / Block RFQ array parsers, delivery fetcher & strategy aggregation pipeline

function parseRawJsonLines(rawText) {
  const lines = rawText.split('\n'), records = [];
  rawFetchedRfqs = [];
  let detectedAsset = null;
  lines.forEach(line => {
    const trimmed = line.trim().replace(/,$/, '');
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      items.forEach(rfq => {
        rawFetchedRfqs.push(rfq);
        const amount = Number(rfq.amount) || 0;
        if (amount <= 0) return;
        (rfq.legs || []).forEach(leg => {
          const inst = leg.instrument_name || '';
          const match = inst.match(/^(BTC|ETH)-([0-9A-Z]+)-(\d+)-([CP])$/);
          if (!match) return;
          if (!detectedAsset) detectedAsset = match[1];
          const expiry = match[2];
          if (isContractExpired(expiry)) return;
          const effSide = getEffectiveLegSide(rfq.direction, leg.direction);
          const ratio = Number(leg.ratio) > 0 ? Number(leg.ratio) : 1;
          records.push({ asset: match[1], expiry, strike: parseInt(match[3], 10), category: (match[4] === 'C' ? 'Call' : 'Put') + ' ' + (effSide === 'buy' ? 'Buy' : 'Sell') + ' Blocked', volume: amount * ratio });
        });
      });
    } catch (err) { }
  });
  if (detectedAsset) selectedAsset = detectedAsset;
  return records;
}

function parseBlockRfqTradesArray(rfqArray, assetTicker) {
  const records = [];
  rfqArray.forEach(rfq => {
    const amount = Number(rfq.amount) || 0;
    if (amount <= 0) return;
    (rfq.legs || []).forEach(leg => {
      const inst = leg.instrument_name || '';
      const parts = inst.split('-');
      if (parts.length !== 4 || parts[0] !== assetTicker || (parts[3] !== 'C' && parts[3] !== 'P')) return;
      const strikeNum = parseInt(parts[2], 10);
      if (!Number.isFinite(strikeNum)) return;
      const expiry = parts[1];
      if (isContractExpired(expiry)) return;
      const effSide = getEffectiveLegSide(rfq.direction, leg.direction);
      const ratio = Number(leg.ratio) > 0 ? Number(leg.ratio) : 1;
      records.push({ asset: assetTicker, expiry, strike: strikeNum, category: (parts[3] === 'C' ? 'Call' : 'Put') + ' ' + (effSide === 'buy' ? 'Buy' : 'Sell') + ' Blocked', volume: amount * ratio });
    });
  });
  return records;
}

async function fetchMissingDeliveryPrices(expiredDateKeys) {
  const missing = expiredDateKeys.filter(k => k && chainBook.deliveryPrices[k] == null);
  if (!missing.length) return;
  const indexName = selectedAsset === 'ETH' ? 'eth_usd' : 'btc_usd';
  try {
    let offset = 0;
    while (offset < 300) {
      const url = DERIBIT_PUBLIC_API + '/get_delivery_prices?index_name=' + indexName + '&offset=' + offset + '&count=100';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) break;
      const json = await res.json();
      const data = json.result?.data || [];
      if (!data.length) break;
      data.forEach(row => { if (row.date && row.delivery_price > 0) chainBook.deliveryPrices[row.date] = Number(row.delivery_price); });
      if (missing.every(d => chainBook.deliveryPrices[d] != null)) break;
      offset += 100;
    }
  } catch (e) { }
}

function processAndRenderPositions() {
  const rawClips = [];
  const fallbackSpot = selectedAsset === 'ETH' ? chainBook.ethSpot : chainBook.btcSpot;
  const expiredDatesNeeded = new Set();

  rawFetchedRfqs.forEach((rfq, idx) => {
    const amount = Number(rfq.amount) || 0, rawLegs = rfq.legs || [];
    if (rawLegs.length === 0 || amount <= 0) return;

    const indexSpot = Number(rfq.index_prices?.btc_usd ?? rfq.index_prices?.eth_usd ?? fallbackSpot) || null;
    const optLegs = [];
    const inlineFutLegs = [];

    rawLegs.forEach(leg => {
      const inst = String(leg.instrument_name || '').trim();
      const m = inst.match(/^(BTC|ETH)-([0-9A-Z]+)-(\d+)-([CP])$/);
      const ratio = Number(leg.ratio) > 0 ? Number(leg.ratio) : 1;
      const side = getEffectiveLegSide(rfq.direction, leg.direction);
      if (m) {
        const expiry = m[2], expMs = parseExpiryToDate(expiry).getTime(), dateKey = parseExpiryToDateKey(expiry);
        const isExp = expMs <= 0 || expMs < Date.now();
        if (isExp && dateKey) expiredDatesNeeded.add(dateKey);
        const strike = parseInt(m[3], 10), type = m[4] === 'C' ? 'Call' : 'Put';
        const size = amount * ratio, entryPrice = Number(leg.price ?? 0) || 0;
        optLegs.push({
          instrument: inst, asset: m[1], strike, expiry, dateKey, expMs, isExpired: isExp,
          type, side, ratio, size, entryPrice, entryIndexPrice: indexSpot,
          entryPriceUsd: indexSpot != null ? entryPrice * indexSpot : null,
          isFuture: false, usdNotional: null, checked: true,
          currentPrice: null, currentPriceUsd: null, quoteSideUsed: null, currentIndexPrice: null,
          liveEntryQuote: null, openInterest: null, deltaOi: null, markIv: null, pnl: null, pnlUsd: null, actionPnlUsd: null
        });
      } else if (inst.includes('PERP') || /^(BTC|ETH)-\d{1,2}[A-Z]{3}\d{2}$/i.test(inst)) {
        const asset = inst.startsWith('ETH') ? 'ETH' : 'BTC';
        const fPxUsd = Number(leg.price) > 100 ? Number(leg.price) : (indexSpot || 65000);
        const btcQty = amount * ratio;
        inlineFutLegs.push({
          instrument: inst, asset, strike: Math.round(fPxUsd), expiry: inst.includes('PERP') ? 'PERP' : inst.split('-')[1],
          dateKey: '', expMs: 0, isExpired: false, type: inst.includes('PERP') ? 'Perp' : 'Future',
          side, ratio, size: btcQty, usdNotional: btcQty * fPxUsd,
          entryPrice: 1.0, entryPriceUsd: fPxUsd, entryIndexPrice: indexSpot || fPxUsd,
          isFuture: true, checked: true,
          currentPrice: null, currentPriceUsd: null, quoteSideUsed: null, currentIndexPrice: null,
          liveEntryQuote: null, openInterest: null, deltaOi: null, markIv: null, pnl: null, pnlUsd: null, actionPnlUsd: null
        });
      }
    });

    if (optLegs.length === 0) return;
    if (!includeExpiredContracts && optLegs.every(l => l.isExpired)) return;

    const spot0 = indexSpot || optLegs[0].strike || 65000;
    const primaryOptExp = optLegs.reduce((minL, l) => (!minL || l.expMs < minL.expMs ? l : minL), null);

    let hedgeNotionalUsd = 0;
    if (rfq.hedge && typeof rfq.hedge === 'object' && rfq.hedge.instrument_name && Number(rfq.hedge.amount) > 0) {
      const hInst = String(rfq.hedge.instrument_name);
      const hSide = getEffectiveLegSide(rfq.direction, rfq.hedge.direction);
      const hPxUsd = Number(rfq.hedge.price) > 0 ? Number(rfq.hedge.price) : spot0;
      const hUsdAmt = Number(rfq.hedge.amount);
      const hBtcSize = hUsdAmt / hPxUsd;
      hedgeNotionalUsd += hUsdAmt;
      inlineFutLegs.push({
        instrument: hInst, asset: hInst.startsWith('ETH') ? 'ETH' : 'BTC',
        strike: Math.round(hPxUsd), expiry: hInst.includes('PERP') ? 'PERP' : (hInst.split('-')[1] || 'FUT'),
        dateKey: primaryOptExp?.dateKey || '', expMs: primaryOptExp?.expMs || 0, isExpired: primaryOptExp?.isExpired || false,
        type: hInst.includes('PERP') ? 'Perp Hedge' : 'Fut Hedge',
        side: hSide, ratio: hBtcSize / amount, size: hBtcSize, usdNotional: hUsdAmt,
        entryPrice: 1.0, entryPriceUsd: hPxUsd, entryIndexPrice: spot0,
        isFuture: true, checked: true,
        currentPrice: null, currentPriceUsd: null, quoteSideUsed: null, currentIndexPrice: null,
        liveEntryQuote: null, openInterest: null, deltaOi: null, markIv: null, pnl: null, pnlUsd: null, actionPnlUsd: null
      });
    }

    const allLegs = optLegs.concat(inlineFutLegs);
    const id = String(rfq.id ?? rfq.request_id ?? ('rfq_' + idx));
    const tsMs = Number(rfq.timestamp || rfq.created || Date.now());
    const minExpMs = Math.min(...optLegs.map(l => l.expMs));
    const maxExpMs = Math.max(...optLegs.map(l => l.expMs));
    const entryDte = Math.max(0, (minExpMs - tsMs) / 86400000);
    const backEntryDte = Math.max(0, (maxExpMs - tsMs) / 86400000);
    const liveDte = Math.max(0, (minExpMs - Date.now()) / 86400000);
    const primaryExpiryKey = primaryOptExp?.dateKey || '';

    const hasHedge = inlineFutLegs.length > 0;
    const hedgeSummary = hasHedge
      ? inlineFutLegs.map(f => f.side.toUpperCase() + ' ' + formatNumber(f.size, 2) + ' ' + f.asset + ' (' + fmtUsd(f.usdNotional, 0) + ') ' + f.instrument + ' @ ' + fmtUsd(f.entryPriceUsd, 0)).join(' + ')
      : null;

    const minLegAmt = Math.min(...optLegs.map(l => l.size).filter(v => v > 0)) || 1;
    const sigOpt = optLegs.map(l => l.instrument + ':' + l.side + ':' + (l.size / minLegAmt).toFixed(4)).sort().join('|');
    const structureSig = sigOpt + (hasHedge ? '|DH:' + inlineFutLegs.map(f => f.side).join(',') : '|UNHEDGED');

    rawClips.push({
      id, numericId: Number(rfq.id) || idx, comboId: (typeof rfq.combo_id === 'string' ? rfq.combo_id.trim() : ''),
      timestamp: tsMs, amount, rfqDirection: String(rfq.direction || 'buy').toLowerCase(),
      rawMarkPrice: rfq.mark_price != null && Number.isFinite(Number(rfq.mark_price)) ? Number(rfq.mark_price) : null,
      hedgeNotionalUsd, entryDte, backEntryDte, liveDte, primaryExpiryKey,
      btcPriceAtEntry: spot0, hasHedge, hedgeSummary, structureSig, legs: allLegs, rawRfqObj: rfq
    });
  });

  rawClips.sort((a, b) => a.structureSig.localeCompare(b.structureSig) || (a.timestamp - b.timestamp));
  const ideaGroups = [];
  rawClips.forEach(clip => {
    if (!mergeSplitClips || ideaGroups.length === 0) { ideaGroups.push([clip]); return; }
    const prevGrp = ideaGroups[ideaGroups.length - 1], lastClip = prevGrp[prevGrp.length - 1];
    if (clip.structureSig === lastClip.structureSig && Math.abs(clip.timestamp - lastClip.timestamp) <= 3600000 && clip.legs.length === lastClip.legs.length) {
      prevGrp.push(clip);
    } else {
      ideaGroups.push([clip]);
    }
  });

  let multiClipCount = 0;
  parsedStrategies = ideaGroups.map(grp => {
    if (grp.length > 1) multiClipCount++;
    grp.sort((a, b) => b.timestamp - a.timestamp);
    const lead = grp[0], totalAmount = grp.reduce((s, c) => s + c.amount, 0), clipIds = grp.map(c => c.id);
    const rawClipObjects = grp.map(c => c.rawRfqObj).filter(Boolean);

    const mergedLegs = lead.legs.map((legTpl, legIdx) => {
      let totSize = 0, totUsdNotional = 0, weightedBtc = 0, weightedUsd = 0;
      grp.forEach(c => {
        const cl = c.legs[legIdx];
        if (!cl) return;
        totSize += cl.size;
        totUsdNotional += (cl.usdNotional || 0);
        weightedBtc += cl.entryPrice * cl.size;
        weightedUsd += (cl.entryPriceUsd || cl.entryPrice * c.btcPriceAtEntry) * cl.size;
      });
      return Object.assign({}, legTpl, {
        size: totSize,
        usdNotional: legTpl.isFuture ? totUsdNotional : null,
        entryPrice: totSize > 0 ? weightedBtc / totSize : legTpl.entryPrice,
        entryPriceUsd: totSize > 0 ? weightedUsd / totSize : legTpl.entryPriceUsd,
        checked: true
      });
    });

    const spot0 = lead.btcPriceAtEntry;
    const synthInfo = classifySyntheticOrVanillaStructure(mergedLegs, spot0, lead.entryDte);
    const strategyName = synthInfo.strategyName;
    const subStructures = getMultiExpiryBreakdown(mergedLegs);
    const comboFeeUsd = computeDeribitComboFeeUsd(mergedLegs, spot0);
    const perpModel = v2Settings.perpPayoffModel || 'linear';
    const ivFallback = chainBook.atmIv || DEFAULT_PAYOFF_IV;

    const copyMetrics = computeUnifiedStrategyMetrics(mergedLegs, null, 1, 0, spot0, perpModel, ivFallback);
    const fadeMetrics = computeUnifiedStrategyMetrics(mergedLegs, null, -1, 0, spot0, perpModel, ivFallback);
    const regAtEntry = evaluateRegimeAtTimestamp(lead.timestamp);
    const sessionTag = getUtcSessionTag(lead.timestamp);

    const tempObj = { legs: mergedLegs, btcPriceAtEntry: spot0, dte: lead.liveDte, entryDte: lead.entryDte, liveAvgIv: chainBook.atmIv };
    const retailTwin = lead.hasHedge ? buildRetailVanillaTwin(tempObj) : null;

    const singleInfo = evaluateStage3V3SleeveAndTiers(strategyName, synthInfo.baseOptStrategy, lead.entryDte, copyMetrics, fadeMetrics, lead.amount, 1, sessionTag, lead.hasHedge, regAtEntry, retailTwin);
    const ideaInfo = evaluateStage3V3SleeveAndTiers(strategyName, synthInfo.baseOptStrategy, lead.entryDte, copyMetrics, fadeMetrics, totalAmount, grp.length, sessionTag, lead.hasHedge, regAtEntry, retailTwin);
    const insiderInfo = evaluateSigInsider(strategyName, mergedLegs, totalAmount, lead.entryDte, spot0, ivFallback);

    const promotedByClips = !singleInfo.isSignal && ideaInfo.isSignal && grp.length > 1;
    const pol = ideaInfo.polaritySign, actionMetrics = pol === -1 ? fadeMetrics : copyMetrics;
    const totalHedgeUsd = grp.reduce((s, c) => s + (c.hedgeNotionalUsd || 0), 0);
    const optLegsOnly = mergedLegs.filter(l => !l.isFuture);
    const whaleNetEntryUsd = optLegsOnly.reduce((s, l) => s + (l.side === 'buy' ? 1 : -1) * (l.entryPriceUsd || 0) * l.size, 0);
    const isMultiExp = new Set(optLegsOnly.map(l => l.expiry)).size > 1;

    const effRr = (actionMetrics.rr != null && Number.isFinite(actionMetrics.rr))
      ? actionMetrics.rr
      : (insiderInfo.plateauRr > 0 && insiderInfo.plateauRr < 99 ? insiderInfo.plateauRr : null);
    const tentPeakUsd = (actionMetrics.maxRewardUsd != null && Number.isFinite(actionMetrics.maxRewardUsd))
      ? actionMetrics.maxRewardUsd
      : (insiderInfo.peakProfitUsd || null);

    const stratObj = {
      id: lead.id, numericId: lead.numericId, ...(function () {
        const rawCid = (typeof grp !== 'undefined' && Array.isArray(grp) ? (grp.find(c => c.comboId)?.comboId || lead.comboId) : lead.comboId) || '';
        const parsed = parseDeribitComboId(rawCid);
        return {
          comboId: parsed.comboId,
          comboCode: parsed.comboCode,
          comboType: parsed.comboType,
          comboIdSort: parsed.comboId,
          comboTypeSort: parsed.comboType
        };
      })(),
      clipIds, campaignClips: grp.length, rawClipObjects, promotedByClips, timestamp: lead.timestamp, timestampMsec: lead.timestamp,
      sessionTag, amount: totalAmount, totalLegQty: optLegsOnly.reduce((s, l) => s + l.size, 0),
      legCount: mergedLegs.length, rawMarkPrice: lead.rawMarkPrice, hedgeNotionalUsd: totalHedgeUsd,
      rfqDirection: lead.rfqDirection, rfqDirCode: lead.rfqDirection === 'buy' ? 0 : 1,
      whaleNetEntryUsd: Math.abs(whaleNetEntryUsd),
      strategyName, baseOptStrategy: synthInfo.baseOptStrategy, hedgeRole: synthInfo.hedgeRole,
      subStructures, isMultiExpiry: isMultiExp, frontExpiry: actionMetrics.frontExpiry, frontExpMs: actionMetrics.frontExpMs,
      entryDte: lead.entryDte, backEntryDte: lead.backEntryDte, dte: lead.liveDte, primaryExpiryKey: lead.primaryExpiryKey,
      btcPriceAtEntry: spot0, hasHedge: grp.some(c => c.hasHedge), hedgeSummary: lead.hedgeSummary,
      comboFeeUsd, regimeAtEntry: regAtEntry,
      copyMaxRiskUsd: copyMetrics.maxRiskUsd, copyRr: copyMetrics.rr, fadeMaxRiskUsd: fadeMetrics.maxRiskUsd, fadeRr: fadeMetrics.rr,
      beMovePct: actionMetrics.beMovePct, breakevens: actionMetrics.breakevens, peakSpot: actionMetrics.peakSpot,
      isSignal: ideaInfo.isSignal, sleeve: ideaInfo.sleeve, sleeveFull: ideaInfo.sleeveFull,
      mode: ideaInfo.mode, polaritySign: pol, convictionWeight: ideaInfo.weight,
      actionStructure: ideaInfo.actionStructure, sleeveExpectedR: ideaInfo.expectedNetR,
      sleeveOosWinPct: ideaInfo.oosWinPct, sleeveReason: ideaInfo.reason,
      sizeBucket: ideaInfo.sizeBucket, t2SizeHint: ideaInfo.t2SizeHint, t2SizeCls: ideaInfo.t2SizeCls,
      t2SessTxt: ideaInfo.t2SessTxt, t2SessCls: ideaInfo.t2SessCls,
      burstType: ideaInfo.burstType, t2BurstTxt: ideaInfo.t2BurstTxt, t2BurstCls: ideaInfo.t2BurstCls,
      isTier3Mega: ideaInfo.isTier3Mega,
      isInsider: insiderInfo.isInsider, plateauRr: insiderInfo.plateauRr, plateauLossUsd: insiderInfo.plateauLossUsd,
      plateauPeakUsd: insiderInfo.peakProfitUsd, isCreditConvex: insiderInfo.isCreditConvex, retailInsiderGuard: insiderInfo.retailGuardNote,
      retailTwin, showRetailTwinOverlay: false,
      actionMaxRiskUsd: actionMetrics.maxRiskUsd, actionMaxRewardUsd: actionMetrics.maxRewardUsd,
      actionRr: actionMetrics.rr, actionHasCappedRr: actionMetrics.hasCappedRr,
      effectiveRr: effRr, tentPeakUsd,
      liveActionRr: null, liveActionRiskUsd: null, liveBeMovePct: null, rrSlipPct: null, liveDiscountPct: null,
      liveAvgIv: null, avgIvSort: ivFallback, netPopPct: null,
      isSettledHistorical: optLegsOnly.every(l => l.isExpired),
      whaleMtmPnlUsd: null, whaleMtmPnlPct: null, actionPnlUsd: null, actionPnlPct: null,
      pricedLegCount: 0, payoffScaleMode: 'unit1', payoffCostBasis: 'whale',
      payoffDays: 0, payoffExactTsMs: null, ivShockMode: isMultiExp ? 'near_more' : 'alike', settledAssumptions: {},
      payoffRangeMode: 'be10k', payoffMinX: null, payoffMaxX: null,
      perpModel: grp.some(c => c.hasHedge) ? 'delta_removed' : perpModel,
      drawerPolarity: 'auto', drawerOpen: false, drawerTab: 'payoff', limitSliderPct: 50,
      legs: mergedLegs
    };
    const expSt = computeTerminalExpectation(stratObj, spot0, ivFallback, pol, mergedLegs);
    stratObj.netPopPct = expSt.popPct;
    return stratObj;
  });

  const campBadge = document.getElementById('campaignSummaryBadge');
  if (campBadge) {
    if (multiClipCount > 0) { campBadge.textContent = '🔗 ' + multiClipCount + ' Merged Whale Idea' + (multiClipCount > 1 ? 's' : ''); campBadge.classList.remove('hidden'); }
    else campBadge.classList.add('hidden');
  }

  if (expiredDatesNeeded.size > 0) {
    fetchMissingDeliveryPrices([...expiredDatesNeeded]).then(() => { applyChainBookToStrategies(); updatePulseAndKpis(); renderCurrentView(); });
  }
  if (Object.keys(chainBook.items).length > 0 || Object.keys(chainBook.deliveryPrices).length > 0) applyChainBookToStrategies();
  else syncEntireOptionChain(false);

  updatePulseAndKpis();
  renderCurrentView();
}
