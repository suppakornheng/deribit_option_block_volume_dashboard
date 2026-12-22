// Constants, V4 benchmark tables & shared application state

const USD_SYM = '\x24';
let globalDataset = [], rawFetchedRfqs = [], parsedStrategies = [];
let chartInstance = null, gexChartInstance = null;
const payoffChartInstances = new Map();
let selectedAsset = 'BTC', isDemoDataset = false, isFetchingApi = false, includeExpiredContracts = true;
const DERIBIT_PUBLIC_API = 'https://www.deribit.com/api/v2/public';

const chainBook = { items: {}, baselineOi: {}, deliveryPrices: {}, btcSpot: null, ethSpot: null, perpBid: null, perpAsk: null, atmIv: null, lastSyncMs: 0, autoSyncTimer: null };
const marketRegime = { trend: 'Range / Chop', volRegime: 'Mid RV (40-65%)', ret7d: 0.0, ret30d: 0.0, rv7d: 48.0, candles1h: [], updatedAtMs: 0 };
const v2Settings = {
  sizingMode: 'bankroll', bankrollUsd: 10000, fixed1rUsd: 200, baseRiskPct: 1.75,
  maxExpiryCapPct: 6.0, maxOpenCapPct: 22.0, maxWhalePartPct: 50.0,
  megaWhaleMinContracts: 200.0, tier3MinContracts: 200.0,
  enableInsiderAlerts: true, insiderMinContracts: 150.0, insiderMaxFrontDte: 15.0, insiderMinPlateauRr: 6.0,
  useVanillaForDhCopy: true, dhVanillaStyle: 'AUTO', perpPayoffModel: 'linear', includeLegacyS4: false,
  weights: { S1A: 1.25, S1B: 1.00, S2: 0.85, S3: 0.85, S4: 0.60, S5: 0.75, INSIDER: 1.00 }
};

let currentViewTab = 'all', sleeveSubFilter = 'ALL', searchQuery = '', selectedStrikeFilter = null;
let mergeSplitClips = true, dateFilterFrom = null, dateFilterTo = null, visibleCardLimit = 25;
const DEFAULT_PAYOFF_IV = 50;
const strategiesSort = { by: 'timestampMsec', dir: -1 };
let deribitWs = null, wsEnabled = false, wsReconnectTimer = null, audioChimeEnabled = false, unseenSignalCount = 0;
let bridgeConfig = { url: '', token: '' }, activeCopies = [], currentStagedPayload = null;

const V3_DUAL_LEADERBOARD = [
  { strategy: 'Financed Cal/Diag (SIG_INSIDER R6)', clips: 18, ideas: 15, expiries: 9, copyWin: 66.7, grossCopyEv: 6.360, net1mCopyEv: 6.120, grossFadeEv: null, net1mFadeEv: null, copyPnlUsd: 4263308.09, verdict: 'SIG_INSIDER COPY (>=150 cts, DTE<=15d, Plateau>=6x · PF 28.82, 83.3% OOS WR)', badge: 'warn' },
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
  { strategy: 'Calendar / Diagonal', clips: 830, ideas: 670, expiries: 87, copyWin: 46.4, grossCopyEv: null, net1mCopyEv: null, grossFadeEv: null, net1mFadeEv: null, copyPnlUsd: 6541437.65, verdict: 'Close Term 21d+ at Front Expiry (-$2.90M -> +$1.55M)', badge: 'info' }
];

const V3_SLEEVE_TABLE = [
  { sleeve: 'SIG_INSIDER (R6 Financed)', mode: 'COPY', actionDesc: 'COPY Multi-Leg/CalDiag >=150 cts, Front DTE <=15d, Plateau >=6x (Exit @ Front 14:30 ICT)', weight: 1.00, isSignals: '9 (6 exp)', isWin: 55.6, isEv: 5.420, oosSignals: '6 (4 exp)', oosWin: 83.3, oosEv: 6.360, oosSumR: 38.16 },
  { sleeve: 'S1A_Copy_Strangle_LowRV', mode: 'COPY', actionDesc: 'BUY Long Strangle (Low RV <40%, Non-Bull)', weight: 1.25, isSignals: '11 (8 exp)', isWin: 63.6, isEv: 5.862, oosSignals: '6 (4 exp)', oosWin: 66.7, oosEv: 2.133, oosSumR: 12.80 },
  { sleeve: 'S1B_Copy_Strangle_Core', mode: 'COPY', actionDesc: 'BUY Long Strangle (10–50 cts / BE <3%) + Long Straddle', weight: 1.00, isSignals: '22 (16 exp)', isWin: 45.5, isEv: 0.205, oosSignals: '16 (10 exp)', oosWin: 68.8, oosEv: 0.702, oosSumR: 11.23 },
  { sleeve: 'S2_Fade_ShortVol_3to6BE', mode: 'FADE', actionDesc: 'BUY Straddle/Strangle (Fade Unhedged Short Vol 3–6% BE)', weight: 0.85, isSignals: '24 (17 exp)', isWin: 37.5, isEv: 1.039, oosSignals: '43 (21 exp)', oosWin: 46.5, oosEv: 0.629, oosSumR: 27.06 },
  { sleeve: 'S3_Fade_BullPut_20to35R', mode: 'FADE', actionDesc: 'BUY Bear Put Debit Spread (Fade Unhedged Bull Put 0.20–0.35R)', weight: 0.85, isSignals: '8 (7 exp)', isWin: 37.5, isEv: 0.646, oosSignals: '6 (4 exp)', oosWin: 83.3, oosEv: 0.960, oosSumR: 5.76 },
  { sleeve: 'S5_Copy_SynthLongVol_DH', mode: 'COPY', actionDesc: 'COPY DH Synth Straddle (BE <6% -> Retail Vanilla Twin)', weight: 0.75, isSignals: '9 (4 exp)', isWin: 11.1, isEv: -0.080, oosSignals: '6 (4 exp)', oosWin: 100.0, oosEv: 0.874, oosSumR: 5.24 }
];
