# Deribit Block RFQ Quant Terminal V3 — Technical Reference

Plain HTML, CSS, and vanilla JavaScript SPA for inspecting Deribit Block RFQ options & synthetic delta-hedged flows, live Ask/Bid pricing, dealer GEX walls, payoff modeling, and 4-tier V3 signal classification. **No Node.js, bundler, or build step is required.**

---

## 1. Architecture Overview

The app uses classic `<script>` tags sharing global scope in strict dependency order so that:
- Inline HTML handlers (`onclick`, `onchange`, `oninput`) and dynamically rendered template strings work natively without `window.*` re-export boilerplate.
- Opening `index.html` directly over `file://` works cleanly without ES module CORS errors.
- Any static file server (`python3 -m http.server`, GitHub Pages, Nginx, S3) can serve the repo root directly.

```mermaid
flowchart TD
  subgraph Sources["Data Sources"]
    API["Deribit Public REST<br/>get_block_rfq_trades<br/>get_book_summary_by_currency<br/>get_tradingview_chart_data<br/>get_delivery_prices"]
    WS["Deribit Public WS<br/>block_rfq.trades.*"]
    FILE["Local JSONL File<br/>or Sample Demo"]
    BRIDGE["Optional Cloud Run Bridge<br/>?mode=dashboard / ?mode=settings"]
  end

  subgraph Core["Core Pipeline (src/js)"]
    CFG["config.js & utils.js<br/>State, constants, formatting, tick/lot math"]
    PARSE["parsers.js<br/>Normalize legs, 60m clip merge"]
    PRICE["pricing.js<br/>BS/76, Greeks, fees, exact USD bounds,<br/>perp PnL, Retail Vanilla Twin"]
    REG["regime.js<br/>1h candles -> trend/RV,<br/>4-tier V3 sleeve classifier"]
    MKT["market-data.js<br/>Chain sync, Ask/Bid pricing,<br/>GEX & volume charts"]
  end

  subgraph UI["UI Layer (src/js)"]
    STRAT["ui-strategies.js<br/>Filter, sort, cards, drawer shell"]
    TABS["ui-drawer-tabs.js<br/>Payoff curve, Limit Pricer, Depth"]
    PORT["ui-portfolio.js<br/>Active copies, caps, playbook"]
    OVER["ui-overview.js<br/>Pulse strip, KPIs, tabs, ticket copy"]
    CTRL["controls.js & live-feed.js<br/>Modals, settings, WS, exports"]
  end

  API --> PARSE
  API --> MKT
  API --> REG
  WS --> CTRL
  FILE --> PARSE
  BRIDGE <--> MKT
  BRIDGE <--> CTRL

  CFG --> PARSE
  PARSE --> PRICE
  PARSE --> REG
  REG --> MKT
  PRICE --> MKT
  MKT --> STRAT
  MKT --> OVER
  STRAT --> TABS
  MKT --> PORT
```

---

## 2. Directory & Module Map

```text
.
├── index.html                    # HTML shell: DOM structure, modals, <link> and ordered <script> tags
├── README.md                     # This technical reference
├── .github/workflows/pages.yml   # Legacy CI workflow (see Section 10)
└── src/
    ├── css/
    │   ├── base.css              # :root CSS custom properties, box-sizing reset, .num, .hidden
    │   ├── layout.css            # .pulse-strip, .shell, setup screen, .dash-header, .kpi-grid, tabs, command bar
    │   ├── components.css        # .btn*, select/input, .badge*, .pnl-*, .data-table, .modal-*, banners, .guide-*
    │   ├── cards.css             # .strategy-card*, action banners, .tier-strip, .legs-table*, .drawer-*, payoff controls
    │   └── overrides.css         # V3.1 matte low-glare overrides, .dh-dual-grid, @keyframes flashTargetCard (MUST load last)
    └── js/
        ├── config.js             # Constants, V3 benchmark tables, and ALL global mutable state declarations
        ├── utils.js              # Safe localStorage, banners, formatters, Deribit tick/lot rounding, UTC/expiry helpers
        ├── pricing.js            # Black-Scholes/76, Greeks, combo fees, perp PnL, classifiers, exact bounds, IV inversion, vanilla twin
        ├── regime.js             # Regime API/eval, 4-tier V3 sleeve classifier, leg/polarity/risk/scale & net Greeks helpers
        ├── parsers.js            # JSONL & RFQ array parsers, delivery price fetcher, 60m clip merge & strategy builder
        ├── market-data.js        # Chain book sync (option + future), strict Ask/Bid applier, checkbox toggles, GEX & volume charts
        ├── ui-strategies.js      # Portfolio cap math, getFilteredStrategies(), card list renderer, pagination, drawer shell/toggles
        ├── ui-drawer-tabs.js     # Payoff timeline, insertZeroCrossings(), Chart.js payoff mount, Limit Pricer & Depth tabs
        ├── ui-portfolio.js       # localStorage activeCopies persistence, Mark Copied modal, exit radar, Portfolio & Playbook views
        ├── ui-overview.js        # Pulse strip & KPIs, tab/sleeve switches, view router, DH vanilla toggle, portfolio jump, ticket copy
        ├── live-feed.js          # WebSocket lifecycle/heartbeat, Web Audio chime, REST RFQ pagination, JSONL upload & demo data
        ├── controls.js           # Sizing/filter/sort handlers, Risk/Cloud/Date/Execution/Help modals, live order submit, CSV/JSONL export
        └── main.js               # Global visibilitychange/keydown listeners and initTerminalV3() IIFE bootstrap
```

---

## 3. Script Load Order & Global-Scope Contract

All JS files are classic scripts loaded at the end of `<body>` in `index.html`:

1. `config.js` **(MUST be first)** — defines `const`/`let` globals used by every downstream module.
2. `utils.js`
3. `pricing.js`
4. `regime.js`
5. `parsers.js`
6. `market-data.js`
7. `ui-strategies.js`
8. `ui-drawer-tabs.js`
9. `ui-portfolio.js`
10. `ui-overview.js`
11. `live-feed.js`
12. `controls.js`
13. `main.js` **(MUST be last)** — attaches global listeners and executes `initTerminalV3()` immediately on load.

**CSS cascade invariant:** `src/css/overrides.css` intentionally overrides colors and surfaces defined in `layout.css`, `components.css`, and `cards.css` (matte low-glare V3.1 theme). Keep it as the last `<link rel="stylesheet">` in `index.html`.

**Function hoisting rule:** Do not execute DOM queries or cross-module calls at the top level of any file other than `main.js`. Wrap initialization inside `initTerminalV3()`.

---

## 4. Core Data Flow & Pipeline

### 4.1 Ingestion Paths (`src/js/live-feed.js` + `src/js/parsers.js`)
Three sources populate `rawFetchedRfqs` and `globalDataset`:
1. **Live Deribit REST** (`startLiveApiEngine(deepLinkRfqId)`): paginates `/get_block_rfq_trades` for `selectedAsset` (`BTC` or `ETH`) over the lookback window.
2. **Local JSONL upload / drag-and-drop** (`handleFileLoading(event)` -> `parseRawJsonLines(rawText)`): strips trailing commas, accepts single objects or arrays per line, auto-detects `BTC`/`ETH` from `instrument_name`.
3. **Demo dataset** (`loadSampleDemoDataset()`): seeds 8 synthetic RFQ clips covering DH synthetic straddles and vanilla structures.

### 4.2 Normalization & 60-Minute Split-Clip Merging (`processAndRenderPositions()`)
1. Splits each RFQ's `legs[]` into:
   - Option legs matching `/^(BTC|ETH)-([0-9A-Z]+)-(\d+)-([CP])$/`
   - Inline Future/Perp legs (`inst.includes('PERP')` or `/^(BTC|ETH)-\d{1,2}[A-Z]{3}\d{2}$/i`)
2. Effective leg side is resolved via `getEffectiveLegSide(rfq.direction, leg.direction)` (`buy`×`sell` or `sell`×`buy` -> `sell`; same signs -> `buy`).
3. Builds a canonical `structureSig` from sorted `instrument:side:normalizedRatio` plus `|DH:<sides>` or `|UNHEDGED`.
4. When `mergeSplitClips === true`, adjacent clips with identical `structureSig`, equal leg count, and `|t1 - t2| <= 3,600,000 ms` (60 min) are merged into one idea with size-weighted average entry prices (`entryPrice`, `entryPriceUsd`).
5. Computes both `copyMetrics` (`polaritySign = +1`) and `fadeMetrics` (`polaritySign = -1`) using `computeExactUsdMetrics()`.
6. Evaluates historical regime at entry timestamp (`evaluateRegimeAtTimestamp(lead.timestamp)`), session tag (`getUtcSessionTag()`), optional `retailTwin` (`buildRetailVanillaTwin()`), and 4-tier V3 classification (`evaluateStage3V3SleeveAndTiers()`).
   - Tracks `promotedByClips` when the individual lead clip wasn't a signal but the merged idea is.

### 4.3 Live Pricing & Reactivity (`src/js/market-data.js`)
`syncEntireOptionChain()` updates `chainBook` (optional Cloud Bridge pull -> `kind=future` -> `kind=option` for both `BTC` and `ETH`), refreshes regime if stale (`> 10 min`), and calls:
```text
applyChainBookToStrategies()
  -> updateActiveCopiesRadar()
  -> updatePulseAndKpis()
  -> renderGexChart()
  -> renderCurrentView()
```

---

## 5. Key Data Structures & Global State (`src/js/config.js`)

| Global | Type | Purpose |
| --- | --- | --- |
| `USD_SYM` | `const string` | `'\x24'` (`$`), kept as constant for template safety |
| `DERIBIT_PUBLIC_API` | `const string` | `'https://www.deribit.com/api/v2/public'` |
| `DEFAULT_PAYOFF_IV` | `const number` | `50` (percent fallback when no live `mark_iv` exists) |
| `rawFetchedRfqs` | `Array<object>` | Raw RFQ objects as fetched or loaded from JSONL (used for JSONL export) |
| `globalDataset` | `Array<object>` | Flattened non-expired option strike-volume records for `optionsChart` |
| `parsedStrategies` | `Array<object>` | De-duplicated strategy idea objects (primary UI model) |
| `chainBook` | `object` | `{ items, baselineOi, deliveryPrices, btcSpot, ethSpot, perpBid, perpAsk, atmIv, lastSyncMs, autoSyncTimer }` |
| `marketRegime` | `object` | `{ trend, volRegime, ret7d, ret30d, rv7d, candles1h, updatedAtMs }` |
| `v2Settings` | `object` | Sizing, risk caps, Tier 3/4 thresholds, DH vanilla mode, perp model, sleeve weights |
| `strategiesSort` | `object` | `{ by: 'timestampMsec', dir: -1 }` |
| `payoffChartInstances` | `Map<string, Chart>` | Active per-card Chart.js payoff instances (destroyed on re-render via `destroyAllPayoffCharts()`) |
| `chartInstance`, `gexChartInstance` | `Chart \| null` | Main strike volume profile and dealer net GEX charts |
| `bridgeConfig` | `object` | `{ url: '', token: '' }` (token is kept in memory only, never written to `localStorage`) |
| `activeCopies` | `Array<object>` | Tracked positions persisted under `rfqActiveCopiesV3` |
| `currentStagedPayload` | `object \| null` | Staged orders ready for `submitStagedOrders()` |
| `V3_DUAL_LEADERBOARD`, `V3_SLEEVE_TABLE` | `const Array` | Static V3 backtest reference tables rendered in the Playbook tab |

### `chainBook.items[instrument_name]`
```js
// Option
{ isFuture: false, openInterest, bidPrice, askPrice, markIv, underlyingPrice }
// Future / Perp
{ isFuture: true, openInterest, bidPrice, askPrice, underlyingPrice }
```
`chainBook.baselineOi[inst]` stores the first observed OI (or Cloud Bridge OI) so `deltaOi = openInterest - baselineOi` powers Tier 4 new-open detection.

### `leg` object (inside `strategy.legs[]`)
```js
{
  instrument, asset, strike, expiry, dateKey, expMs, isExpired,
  type,               // 'Call' | 'Put' | 'Perp' | 'Future'
  side,               // effective whale side: 'buy' | 'sell'
  ratio, size,        // amount * ratio
  entryPrice,         // option price in BTC (1.0 for futures)
  entryPriceUsd,      // entry price in USD
  entryIndexPrice,    // BTC/ETH index spot at entry
  isFuture, usdNotional,
  checked,            // controls inclusion in payoff chart, max risk, and order staging
  currentPrice, currentPriceUsd, quoteSideUsed, currentIndexPrice,
  liveEntryQuote, openInterest, deltaOi, markIv,
  pnl, pnlUsd, actionPnlUsd
}
```

---

## 6. Pricing, Quant & Classification Invariants

### 6.1 Strict Whale-Side Ask/Bid Pricing (Zero Mark Fallback)
In `applyChainBookToStrategies()` (`src/js/market-data.js`):
- **Never** substitute `mark_price` for missing option/future leg quotes.
- `BUY` legs quote from **Ask**; `SELL` legs quote from **Bid**.
- Expired contracts with a fetched 08:00 UTC delivery price (`chainBook.deliveryPrices[dateKey]`) settle to intrinsic value (`quoteSideUsed = 'EXP'`).

### 6.2 Futures / Perpetual Payoff Models (`evaluateFutureLegPnlUsd` in `src/js/pricing.js`)
Per-strategy override (`strategy.perpModel`) falls back to `v2Settings.perpPayoffModel`:
- **`linear`**: `size * (S - entryUsd) * sign`
- **`inverse`**: Deribit coin-margined USD-equivalent PnL using `usdNotional * (1 - entryUsd / S) * (S / entryUsd) * sign`

### 6.3 Exact Piecewise-Linear USD Metrics (`computeExactUsdMetrics`)
Computes exact expiry PnL bounds (max profit, max loss, break-even % move, reward/risk `rr`, `hasCappedRr`) across **both** option legs and future/perp legs by evaluating kinks at all strikes plus boundary spot probes.

### 6.4 Delta-Removed Volatility View & Zero-Crossing Payoff Curve
- `invertOptionImpliedVol()` solves IV from USD option price so delta-removed PnL has no discontinuity at entry spot.
- `evaluateDeltaRemovedOptionPnlUsd()` subtracts Black-76 `Delta * (S - S_ref)` to isolate pure Gamma + Theta.
- `insertZeroCrossings(pts)` in `src/js/ui-drawer-tabs.js` inserts exact interpolated `y = 0` points between adjacent samples so Chart.js segment coloring flips cleanly between green (`>= 0`) and red (`< 0`).

### 6.5 Deribit Tick & Lot Rounding (`src/js/utils.js`)
- `roundDeribitOptionTick(px)` enforces Deribit option tick increments.
- `roundDeribitLots(rawQty, asset, isFuture)` rounds contract quantities appropriately for options vs futures.
- Live order staging (`submitStagedOrders()`) snaps futures prices to `0.5` USD ticks and transmits **BUY legs before SELL legs** with `post_only=true`.

### 6.6 4-Tier V3 Signal Rules (`evaluateStage3V3SleeveAndTiers` in `src/js/regime.js`)
Requires `entryDte > 0`. Evaluates in priority order:

| Sleeve | Mode | Polarity | Default Weight | Trigger Condition |
| --- | --- | --- | --- | --- |
| `S1A` | `COPY` | `+1` | `1.25` | `Long Strangle`, `Low RV (<40%)`, `trend !== 'Bull Trend'` |
| `S1B` | `COPY` | `+1` | `1.00` | `Long Strangle` (`10–50 cts` or `BE < 3%`) or `Long Straddle` (`BE < 10%` or null), `trend !== 'Bull Trend'` |
| `S2` | `FADE` | `-1` | `0.85` | Unhedged `Short Straddle / Strangle`, `3% <= BE < 6%` |
| `S3` | `FADE` | `-1` | `0.85` | Unhedged `Bull Put Credit Spread`, `hasCappedRr`, `0.20 <= whaleRr < 0.35` |
| `S5` | `COPY` | `+1` | `0.75` | `DH Long Call / Put (Synth Straddle)` or `DH Long Straddle / Strangle`, `BE < 6%` (auto-maps to Retail Vanilla Twin when `useVanillaForDhCopy` is `true`) |
| `S4` | `COPY` | `+1` | `0.60` | Legacy only (gated by `v2Settings.includeLegacyS4`): unhedged `Long Call`, `3% <= BE < 6%` |

- **Tier 2.1 (Size):** `<10 cts`, `10-50 cts`, `50-200 cts`, `200+ cts`; overridden with purple `Smart Vol Desk (No Fade!)` when `hasHedge` is true.
- **Tier 2.2 (UTC Session):** `US` (14–22), `Asia` (00–08), `Europe` (08–14), `Late` (22–24).
- **Tier 2.3 (Burst):** `Single Ticket`, `Split Clip (2-4)`, `Whale Sweep (5+)`.
- **Tier 3 (Mega):** `ideaContracts >= v2Settings.tier3MinContracts` (default `200`).
- **Tier 4 (New Open):** positive `deltaOi` vs `chainBook.baselineOi` relative to `v2Settings.tier4OiRatio` (default `0.50`).

---

## 7. External Integrations & Contracts

### 7.1 Deribit Public REST (`DERIBIT_PUBLIC_API`)
- `GET /get_block_rfq_trades?currency={BTC|ETH}...` — RFQ history (`src/js/live-feed.js`)
- `GET /get_book_summary_by_currency?currency={BTC|ETH}&kind={future|option}` — live Ask/Bid/OI/markIV (`src/js/market-data.js`)
- `GET /get_tradingview_chart_data?instrument_name=...&start_timestamp=...&end_timestamp=...` — 1h candles for regime/RV (`src/js/regime.js`)
- `GET /get_delivery_prices?index_name={btc_usd|eth_usd}&offset=...&count=100` — settled expiry prices up to offset 300 (`src/js/parsers.js`)
- `GET /get_order_book?instrument_name=...&depth=3` — drawer Depth tab (`src/js/ui-drawer-tabs.js`)

### 7.2 Deribit Public WebSocket (`wss://www.deribit.com/ws/api/v2`)
Managed in `src/js/live-feed.js`:
- Heartbeat: `public/set_heartbeat` (`interval: 30`) and responds to heartbeat test requests with `public/test`.
- Subscription: `public/subscribe` on `block_rfq.trades.<selectedAsset>`.

### 7.3 Deribit Private Execution (`submitStagedOrders` in `src/js/controls.js`)
- Authenticates via `GET https://www.deribit.com/api/v2/public/auth?...&grant_type=client_credentials`.
- Submits orders sequentially via `GET /api/v2/private/buy` or `private/sell` with `type=limit&post_only=true`.
- Credentials are read directly from password inputs and **never persisted**.

### 7.4 Optional Cloud Run Bridge (`function.go` v3 contract)
Optional Bearer token via `Authorization: Bearer <token>`.
- `GET <bridgeUrl>?mode=dashboard` — expects optional `{ oi: { [inst]: number }, regime: { trend, volRegime, ret7d, ret30d, rv7d }, settings: { ... } }`.
- `POST <bridgeUrl>?mode=settings` — sends JSON:
  ```json
  {
    "bankrollUsd": 10000,
    "baseRiskPct": 0.0175,
    "maxExpiryCapPct": 0.06,
    "maxOpenCapPct": 0.22,
    "tier3MinContracts": 200,
    "oiIncreaseRatio": 0.5,
    "useVanillaForDhCopy": true,
    "dhVanillaStyle": "AUTO"
  }
  ```
  > **Unit mismatch to watch:** In-memory `v2Settings` stores percentages as `1.75`, `6.0`, `22.0`, while the Cloud Run bridge expects decimals (`0.0175`, `0.06`, `0.22`). Conversion (`* 100` / `/ 100`) happens in `pullCloudSettingsNow()` and `saveRiskSettingsAndSync()`.

---

## 8. Persistence, URL Params & Keyboard Shortcuts

### `localStorage` Keys (via `safeGetStorage` / `safeSetStorage`)
| Key | Read/Write | Notes |
| --- | --- | --- |
| `rfqActiveCopiesV3` | `ui-portfolio.js` | Array of pinned portfolio positions |
| `rfqActiveCopiesV2` | `ui-portfolio.js` | Legacy fallback read only (migration) |
| `rfqSizingMode` | `controls.js`, `main.js` | `'bankroll'` or `'fixed1r'` |
| `rfqBankrollUsd` | `controls.js`, `main.js` | Numeric USD (`>= 500`) |
| `rfqUserRiskUsd` | `controls.js`, `main.js` | Numeric USD fixed 1R (`>= 10`) |
| `rfqBridgeUrl` | `controls.js`, `main.js` | Cloud Run URL (`bridgeConfig.token` is intentionally NOT stored) |

### URL Query Params (handled in `initTerminalV3()` in `src/js/main.js`)
- `?asset=BTC|ETH` — pre-selects `#apiCurrency`
- `?rfq=<id>` — auto-starts `startLiveApiEngine(rfqParam)` on page load

### Keyboard Shortcuts (`src/js/main.js`)
Ignored while focused inside `INPUT`, `SELECT`, or `TEXTAREA` (except `Escape`, which blurs the active input).
- `/` — focus search input
- `s` — toggle `signals` tab
- `m` — toggle `mega` tab
- `d` — toggle `hedged` tab
- `r` — trigger `syncEntireOptionChain(true)` when dashboard is visible
- `Escape` — clear search and strike filter

---

## 9. Local Development & Validation

### Run Locally
```bash
# Recommended: local static server
python3 -m http.server 4173
# Open http://localhost:4173
```
Or double-click `index.html` directly in a browser.

### Quick Syntax Check (Optional)
Even though the app does not depend on Node.js at runtime, if `node` is available locally you can validate syntax across all modules:
```bash
for f in src/js/*.js; do node --check "$f" || exit 1; done
```

### Common Maintenance Recipes
- **Add a new Tier 1 sleeve rule:** Update `evaluateStage3V3SleeveAndTiers()` in `src/js/regime.js`, add its default weight in `v2Settings.weights` (`src/js/config.js`), add a pill in `#sleeveSubFilterBar` (`index.html`), and update `V3_SLEEVE_TABLE` (`src/js/config.js`).
- **Add a new strategy structure classifier:** Update `classifySingleExpiryStructure()` or `classifySyntheticOrVanillaStructure()` in `src/js/pricing.js`, add an `<option>` inside `#strategyFilter` (`index.html`), and optionally add a row to `V3_DUAL_LEADERBOARD` (`src/js/config.js`).
- **Add a new sort metric:** Add an `<option value="<field>:<dir>">` in `#sortSelect` (`index.html`) and ensure `<field>` is populated on each strategy object in `processAndRenderPositions()` (`src/js/parsers.js`) or `applyChainBookToStrategies()` (`src/js/market-data.js`).
- **Add a new drawer tab:** Add tab button + state handling in `renderCardDrawerContent()` (`src/js/ui-strategies.js`) and its renderer function in `src/js/ui-drawer-tabs.js`.
- **Modify styling/theme:** Edit the relevant file in `src/css/`. Check `src/css/overrides.css` first if a color/background change appears ignored—it holds V3.1 matte overrides loaded last (some with `!important`).

---

## 10. Known Gaps & Operational Notes

- **Legacy CI workflow:** `.github/workflows/pages.yml` still runs `npm ci`, `npm run check`, `npm test`, and `npm run build` targeting `dist/`, which do not exist in this plain static repo. Update it to upload `.` directly via `actions/upload-pages-artifact` if deploying via GitHub Pages.
- **External CDN dependency:** Chart.js `4.4.1` is loaded from `https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js`. Offline use requires vendoring Chart.js locally.
- **Browser CORS & API rate limits:** Direct browser calls to `deribit.com` and optional Cloud Run endpoints depend on network connectivity, CORS headers, and Deribit rate limits.
- **Global scope caution:** Because scripts share one global namespace, check existing names in `src/js/` before adding new top-level `const`/`let`/`function` declarations to avoid collisions.
