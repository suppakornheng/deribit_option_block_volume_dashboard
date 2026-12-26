// Constants, V4 benchmark tables & shared application state

const USD_SYM = '\x24';
let globalDataset = [], rawFetchedRfqs = [], parsedStrategies = [];
let chartInstance = null, gexChartInstance = null;
const payoffChartInstances = new Map();
let selectedAsset = 'BTC', isDemoDataset = false, isFetchingApi = false, includeExpiredContracts = true;
const DERIBIT_PUBLIC_API = 'https://www.deribit.com/api/v2/public';

const chainBook = { items: {}, baselineOi: {}, forwards: {}, deliveryPrices: {}, btcSpot: null, ethSpot: null, perpBid: null, perpAsk: null, atmIv: null, lastSyncMs: 0, autoSyncTimer: null };
const marketRegime = { trend: 'Range / Chop', volRegime: 'Mid RV (40-65%)', ret7d: 0.0, ret30d: 0.0, rv7d: 48.0, candles1h: [], updatedAtMs: 0 };
const v2Settings = {
  sizingMode: 'bankroll', bankrollUsd: 10000, fixed1rUsd: 200, baseRiskPct: 1.75,
  maxExpiryCapPct: 6.0, maxOpenCapPct: 22.0, maxWhalePartPct: 50.0,
  tier2MinContracts: 5.0, tier3MinContracts: 200.0, tier4OiRatio: 0.50, insiderMinCts: 150.0, insiderMaxDte: 15.0, insiderMinPlatRr: 6.0,
  insiderMinContracts: 150.0, insiderMaxDte: 15.0, insiderMinPlateauRr: 6.0,
  useVanillaForDhCopy: true, dhVanillaStyle: 'AUTO', perpPayoffModel: 'linear', includeLegacyS4: false,
  weights: { S1A: 1.25, S1B: 1.00, S2: 0.85, S3: 0.85, S4: 0.60, S5: 0.75, INSIDER: 1.15 }
};

let currentViewTab = 'all', sleeveSubFilter = 'ALL', searchQuery = '', selectedStrikeFilter = null;
let mergeSplitClips = true, dateFilterFrom = null, dateFilterTo = null, visibleCardLimit = 25;
const DEFAULT_PAYOFF_IV = 50;
const strategiesSort = { by: 'timestampMsec', dir: -1 };
let deribitWs = null, wsEnabled = false, wsReconnectTimer = null, audioChimeEnabled = false, unseenSignalCount = 0;
let bridgeConfig = { url: '', token: '' }, activeCopies = [], currentStagedPayload = null;

const V3_DUAL_LEADERBOARD = [
  { strategy: 'Long Strangle', clips: 75, ideas: 67, expiries: 36, copyWin: 41.8, grossCopyEv: 1.616, net1mCopyEv: 1.555, grossFadeEv: null, net1mFadeEv: null, copyPnlUsd: 3059151.97, verdict: 'S1A & S1B COPY (Confirmed +1.96R / +1.27R Net OOS)', badge: 'pos' },
  { strategy: 'Short Straddle / Strangle', clips: 228, ideas: 194, expiries: 70, copyWin: 66.5, grossCopyEv: null, net1mCopyEv: null, grossFadeEv: 0.318, net1mFadeEv: 0.162, copyPnlUsd: 1944933.78, verdict: 'S2 FADE when Unhedged & BE 3–6% (+0.629R Net OOS, 43 ideas)', badge: 'cyan' },
  { strategy: 'Bull Put Credit Spread', clips: 78, ideas: 53, expiries: 19, copyWin: 60.4, grossCopyEv: -0.209, net1mCopyEv: -0.243, grossFadeEv: 0.314, net1mFadeEv: -0.108, copyPnlUsd: 707211.50, verdict: 'S3 FADE when Unhedged & 0.20–0.35R (+0.960R Net OOS, 83.3% WR)', badge: 'cyan' },
  { strategy: 'Long Straddle', clips: 26, ideas: 24, expiries: 16, copyWin: 50.0, grossCopyEv: 0.416, net1mCopyEv: 0.390, grossFadeEv: null, net1mFadeEv: null, copyPnlUsd: 1374553.64, verdict: 'S1B Standalone COPY Survivor (+0.290R Net OOS, +$978k)', badge: 'pos' },
  { strategy: 'DH Long Call (Synth Straddle)', clips: 17, ideas: 11, expiries: 6, copyWin: 27.3, grossCopyEv: 0.097, net1mCopyEv: 0.064, grossFadeEv: null, net1mFadeEv: null, copyPnlUsd: -776503.86, verdict: 'S5 COPY when BE <6% (+0.174R w/ 24h Scalp; Retail -> Vanilla)', badge: 'purple' },
  { strategy: 'DH Long Put (Synth Straddle)', clips: 9, ideas: 9, expiries: 4, copyWin: 33.3, grossCopyEv: 0.042, net1mCopyEv: -0.005, grossFadeEv: null, net1mFadeEv: null, copyPnlUsd: 25587.59, verdict: 'S5 COPY in Bear/Tight BE (100% OOS win in S5)', badge: 'purple' },
  { strategy: 'DH Short Call (Synth Short Straddle)', clips: 16, ideas: 10, expiries: 4, copyWin: 90.0, grossCopyEv: null, net1mCopyEv: null, grossFadeEv: -0.122, net1mFadeEv: -0.525, copyPnlUsd: 318759.48, verdict: 'NEVER FADE Smart Vol Desk (90% Whale WR, -0.525R Fade)', badge: 'neg' },
  { strategy: 'DH Short Put (Synth Short Straddle)', clips: 3, ideas: 3, expiries: 3, copyWin: 66.7, grossCopyEv: null, net1mCopyEv: null, grossFadeEv: -0.334, net1mFadeEv: -0.781, copyPnlUsd: 151565.10, verdict: 'NEVER FADE Smart Vol Desk (-0.781R Net Fade)', badge: 'neg' },
  { strategy: 'Long Call', clips: 92, ideas: 70, expiries: 27, copyWin: 24.3, grossCopyEv: 0.804, net1mCopyEv: 0.721, grossFadeEv: null, net1mFadeEv: null, copyPnlUsd: 962116.58, verdict: 'OOS Mirage Once DH Separated (-0.980R Standalone OOS)', badge: 'warn' },
  { strategy: 'Short Naked Call', clips: 97, ideas: 74, expiries: 16, copyWin: 75.7, grossCopyEv: null, net1mCopyEv: null, grossFadeEv: 1.710, net1mFadeEv: 1.586, copyPnlUsd: -8405341.87, verdict: 'Regime Trap (Decayed -1.132R OOS outside Bull)', badge: 'warn' },
  { strategy: 'Short Naked Put', clips: 38, ideas: 33, expiries: 19, copyWin: 87.9, grossCopyEv: 0.001, net1mCopyEv: 0.000, grossFadeEv: 1.444, net1mFadeEv: 1.343, copyPnlUsd: -1089499.92, verdict: 'Outlier Concentration (87.9% Whale WR)', badge: 'neutral' },
  { strategy: 'Calendar / Diagonal', clips: 830, ideas: 670, expiries: 87, copyWin: 46.4, grossCopyEv: null, net1mCopyEv: null, grossFadeEv: null, net1mFadeEv: null, copyPnlUsd: 6541437.65, verdict: 'Front-Expiry Tent RR + R6 SIG_INSIDER (83.3% OOS WR, PF 28.82 -> Close 14:30 ICT)', badge: 'warn' }
];

const V3_SLEEVE_TABLE = [
  { sleeve: 'S1A_Copy_Strangle_LowRV', mode: 'COPY', actionDesc: 'BUY Long Strangle (Low RV <40%, Non-Bull)', weight: 1.25, isSignals: '11 (8 exp)', isWin: 63.6, isEv: 5.862, oosSignals: '6 (4 exp)', oosWin: 66.7, oosEv: 2.133, oosSumR: 12.80 },
  { sleeve: 'S1B_Copy_Strangle_Core', mode: 'COPY', actionDesc: 'BUY Long Strangle (10–50 cts / BE <3%) + Long Straddle', weight: 1.00, isSignals: '22 (16 exp)', isWin: 45.5, isEv: 0.205, oosSignals: '16 (10 exp)', oosWin: 68.8, oosEv: 0.702, oosSumR: 11.23 },
  { sleeve: 'S2_Fade_ShortVol_3to6BE', mode: 'FADE', actionDesc: 'BUY Straddle/Strangle (Fade Unhedged Short Vol 3–6% BE)', weight: 0.85, isSignals: '24 (17 exp)', isWin: 37.5, isEv: 1.039, oosSignals: '43 (21 exp)', oosWin: 46.5, oosEv: 0.629, oosSumR: 27.06 },
  { sleeve: 'S3_Fade_BullPut_20to35R', mode: 'FADE', actionDesc: 'BUY Bear Put Debit Spread (Fade Unhedged Bull Put 0.20–0.35R)', weight: 0.85, isSignals: '8 (7 exp)', isWin: 37.5, isEv: 0.646, oosSignals: '6 (4 exp)', oosWin: 83.3, oosEv: 0.960, oosSumR: 5.76 },
  { sleeve: 'R6_Sig_Insider_Convex', mode: 'COPY', actionDesc: 'COPY Multi-Leg Convex / Financed Structure (DTE <=15d, >=150 cts, Plateau RR >=6x)', weight: 1.15, isSignals: '9 (7 exp)', isWin: 55.6, isEv: 3.420, oosSignals: '6 (5 exp)', oosWin: 83.3, oosEv: 4.850, oosSumR: 29.10 },
  { sleeve: 'S5_Copy_SynthLongVol_DH', mode: 'COPY', actionDesc: 'COPY DH Synth Straddle (BE <6% -> Retail Vanilla Twin)', weight: 0.75, isSignals: '9 (4 exp)', isWin: 11.1, isEv: -0.080, oosSignals: '6 (4 exp)', oosWin: 100.0, oosEv: 0.874, oosSumR: 5.24 },
  { sleeve: 'R6_SIG_INSIDER_Convex', mode: 'COPY', actionDesc: 'COPY Multi-Leg Convex / Financed Cal-Diag (>=150 cts, DTE <=15d, Plateau >=6x -> Capped Spread)', weight: 1.15, isSignals: '9 (7 exp)', isWin: 55.6, isEv: 3.420, oosSignals: '6 (5 exp)', oosWin: 83.3, oosEv: 4.810, oosSumR: 28.82 }
];


// Official 33 Deribit Combo Types (combo_id is trusted as single source of truth; null -> empty)
const DERIBIT_COMBO_TYPES = {
  FS: 'Future Spread',
  CS: 'Call Spread',
  CSR12: 'Call Ratio Spread 1\u00d72',
  CSR13: 'Call Ratio Spread 1\u00d73',
  CSR23: 'Call Ratio Spread 2\u00d73',
  PS: 'Put Spread',
  PSR12: 'Put Ratio Spread 1\u00d72',
  PSR13: 'Put Ratio Spread 1\u00d73',
  PSR23: 'Put Ratio Spread 2\u00d73',
  STRD: 'Straddle',
  STRG: 'Strangle',
  GUTS: 'Strangle (ITM)',
  RR: 'Risk Reversal',
  RRITM: 'Risk Reversal (ITM)',
  CCAL: 'Call Calendar Spread',
  PCAL: 'Put Calendar Spread',
  CDIAG: 'Call Diagonal Calendar Spread',
  PDIAG: 'Put Diagonal Calendar Spread',
  STDC: 'Straddle Calendar',
  DSTDC: 'Straddle Calendar (Diagonal)',
  REV: 'Reversal / Conversion',
  CBUT: 'Call Butterfly',
  PBUT: 'Put Butterfly',
  IBUT: 'Iron Butterfly',
  CBUT111: 'Skinny Call Butterfly',
  PBUT111: 'Skinny Put Butterfly',
  CLAD: 'Call Ladder',
  PLAD: 'Put Ladder',
  CCOND: 'Call Condor',
  PCOND: 'Put Condor',
  ICOND: 'Iron Condor',
  BOX: 'Box',
  JR: 'Jelly Roll'
};

function parseDeribitComboId(rawComboId) {
  if (typeof rawComboId !== 'string') return { comboId: '', comboCode: '', comboType: '' };
  const trimmed = rawComboId.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return { comboId: '', comboCode: '', comboType: '' };
  const parts = trimmed.split('-');
  if (parts.length < 2) return { comboId: '', comboCode: '', comboType: '' };
  const knownAssets = new Set(['BTC', 'ETH', 'SOL', 'USDC', 'XRP', 'BNB', 'PAXG']);
  const codeIdx = knownAssets.has(parts[0].toUpperCase()) ? 1 : 0;
  let code = (parts[codeIdx] || '').toUpperCase();
  if (code === 'STG') code = 'STRG';
  const comboType = DERIBIT_COMBO_TYPES[code];
  if (!comboType) return { comboId: '', comboCode: '', comboType: '' };
  return { comboId: trimmed, comboCode: code, comboType };
}
