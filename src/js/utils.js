// Storage, notifications, number/USD formatting, tick/lot rounding & date helpers

function safeGetStorage(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
function safeSetStorage(key, val) { try { localStorage.setItem(key, val); } catch (e) { } }
function showBanner(message, level = 'info') {
  const box = document.getElementById('globalBanner'), txt = document.getElementById('globalBannerText');
  if (!box || !txt) return;
  txt.textContent = message;
  box.classList.remove('hidden', 'error', 'warn');
  if (level === 'error') box.classList.add('error');
  else if (level === 'warn') box.classList.add('warn');
}
function hideBanner() { document.getElementById('globalBanner')?.classList.add('hidden'); }

function formatNumber(value, decimals = 0) {
  const number = Number(value);
  if (value == null || value === '' || !Number.isFinite(number)) return '-';
  const fixed = number.toFixed(decimals);
  const [integer, fraction] = fixed.split('.');
  const sign = integer.startsWith('-') ? '-' : '';
  const absInt = integer.replace('-', '');
  const formattedInteger = absInt.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction == null ? sign + formattedInteger : sign + formattedInteger + '.' + fraction;
}
function fmtUsd(value, decimals = 0) {
  const num = Number(value);
  if (value == null || !Number.isFinite(num)) return '-';
  return USD_SYM + formatNumber(num, decimals);
}
function formatUsdSigned(value, decimals = 0) {
  const num = Number(value);
  if (value == null || !Number.isFinite(num)) return '-';
  return (num < 0 ? '-' : '+') + USD_SYM + formatNumber(Math.abs(num), decimals);
}
function formatUsdWithPct(value, basisUsd, decimals = 0) {
  const num = Number(value);
  if (value == null || !Number.isFinite(num)) return '-';
  const usdStr = formatUsdSigned(num, decimals);
  const base = Number(basisUsd);
  if (!base || !Number.isFinite(base) || Math.abs(base) < 1e-6) return usdStr;
  const pct = (num / Math.abs(base)) * 100.0;
  return usdStr + ' (' + (pct >= 0 ? '+' : '') + formatNumber(pct, 1) + '%)';
}

function roundDeribitOptionTick(px) {
  const p = Number(px);
  if (!Number.isFinite(p) || p <= 0) return 0.0001;
  if (p < 0.0050) return Math.max(0.0001, Math.round(p * 10000) / 10000);
  return Math.round(p * 2000) / 2000;
}
function roundDeribitLots(rawQty, asset = selectedAsset, isFuture = false) {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  if (isFuture) return Math.max(10, Math.round(rawQty / 10) * 10);
  if (asset === 'ETH') return Math.max(1.0, Math.round(rawQty));
  return Math.max(0.1, Math.round(rawQty * 10) / 10);
}
function getUtcSessionTag(tsMs) {
  if (!tsMs) return 'Unknown';
  const hr = new Date(Number(tsMs)).getUTCHours();
  if (hr < 8) return 'Asia';
  if (hr < 14) return 'Europe';
  if (hr < 22) return 'US';
  return 'Late';
}
function formatTimestampWithSession(tsMs) {
  if (!tsMs) return { fullHtml: '-', plainText: '-', shortSession: 'Unknown' };
  const d = new Date(Number(tsMs)), ict = new Date(Number(tsMs) + 7 * 3600 * 1000);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dayStr = String(ict.getUTCDate()).padStart(2, '0'), monStr = months[ict.getUTCMonth()];
  const ictClock = ict.toISOString().slice(11, 19), utcClock = d.toISOString().slice(11, 16);
  const sess = getUtcSessionTag(tsMs);
  return {
    fullHtml: '<div class="num" style="font-weight:600">' + dayStr + ' ' + monStr + ' ' + ictClock + ' ICT</div><div class="num" style="font-size:11px;color:var(--ink-secondary)">' + utcClock + ' UTC <strong>(' + sess + ')</strong></div>',
    plainText: dayStr + ' ' + monStr + ' ' + ictClock + ' ICT | ' + utcClock + ' UTC (' + sess + ')',
    shortSession: sess
  };
}

function parseExpiryToDate(expiryStr) {
  if (!expiryStr || expiryStr === 'PERP') return new Date(0);
  const match = String(expiryStr).trim().match(/^(\d{1,2})([A-Z]{3})(\d{2})$/i);
  if (!match) return new Date(0);
  const day = parseInt(match[1], 10);
  const months = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  const month = months[match[2].toUpperCase()];
  if (month == null) return new Date(0);
  const year = 2000 + parseInt(match[3], 10);
  return new Date(Date.UTC(year, month, day, 8, 0, 0));
}
function parseExpiryToDateKey(expiryStr) {
  const dt = parseExpiryToDate(expiryStr);
  return dt.getTime() > 0 ? dt.toISOString().slice(0, 10) : '';
}
function isContractExpired(expiryStr) {
  if (includeExpiredContracts) return false;
  const t = parseExpiryToDate(expiryStr).getTime();
  return t <= 0 || t < Date.now();
}
function getEffectiveLegSide(rfqDirection, legDirection) {
  const rawSide = String(legDirection || 'buy').toLowerCase();
  const isPackageSell = String(rfqDirection || 'buy').toLowerCase() === 'sell';
  if (!isPackageSell) return rawSide === 'sell' ? 'sell' : 'buy';
  return rawSide === 'buy' ? 'sell' : 'buy';
}
