/* ============================================================================
 * AlphaTW Institutional Flagship 2.0 — Core Terminal Engine
 * ========================================================================== */

const STATE = {
  summary: null,
  allStocks: [],
  allStocksUpdatedAt: "",
  stockMap: new Map(),
  allLoaded: false,
  allLoading: null,
  indexLoading: null,
  indexState: "idle",
  quoteMeta: new Map(),
  quoteStamp: new Map(),
  taiexQuoteStamp: 0,
  lastLivePayload: null,
  indexQuote: null,
  breadthSnapshot: null,
  currentView: "dashboard",
  dashPillar: "early",

  // Alpha Picks
  alphaTab: "alphaBuy",

  // Smart Money Radar
  smFilter: "ALL",

  // Dividend Simulator
  divMode: "target",
  divList: "dividendVault",
  etfCat: "ALL",
  simSelected: new Set(),

  // Screener
  scrSortKey: "totalScore",
  scrSortDir: "desc",
  scrPage: 1,
  scrPageSize: 50,

  // Deep Dive
  ddCode: "2330",
  ddTf: "1d",
  ddTfCache: {},
  ddData: null,
  ddChart: null,
  ddCandleSeries: null,
  ddShowLegend: null,
  ddSeries: {},
  ddRadarChart: null,

  // Dashboard TAIEX Chart
  taiexTf: "1d",
  taiexTfCache: {},
  taiexChart: null,
  taiexCandleSeries: null,
  taiexShowLegend: null,

  // Live Intraday Auto-Refresh Engine
  liveIntervalMs: 15000,
  liveLastActiveIntervalMs: 15000,
  liveTimer: null,
  liveCountdownTimer: null,
  liveNextAt: 0,
  liveLastFetchTs: 0,
  snapshotTimer: null,
  intradayTickTimer: null,
  liveViewSyncTimer: null,
  liveVisibleScreenerCodes: [],
  liveFetching: false,
  liveLastSnapshotAt: 0,
  liveLastQuoteAt: "",
  liveSource: "",
  liveRetryCount: 0,
  providerStatus: null,

  // Independent Global & Foreign Indices Engine (/api/indices)
  asiaEuropeMarkets: [],
  idxIntervalMs: 15000,
  idxLastActiveIntervalMs: 15000,
  idxTimer: null,
  idxNextAt: 0,
  idxLastFetchTs: 0,
  idxFetching: false,
  idxRetryCount: 0,
  idxLastFetchedAt: "",
  idxDataStatus: "init",

  // Watchlist, Portfolio & Paper Trading (localStorage)
  watchlist: [],
  weights: {},
  watchGuards: {}, // { [code]: { targetBuy, stopLoss } }
  paperTrades: [],
  priceAlerts: [],
  notifSound: true,
  deferredPwaPrompt: null,
  portChartMode: "stock",
  portPieChart: null,

  // AI Portfolio Builder
  bldStrategy: "balanced",
  bldUnit: "odd", // 'odd' | 'lot'
  bldExcluded: new Set(),
  bldWishOverride: null,
  bldResult: null,
  bldRolePieChart: null,
  bldSectorBarChart: null,

  // Stock PK Arena
  pkRadarChart: null,
  pkReturnChart: null,
  pkLoadedOnce: false,

  // Omni Search
  searchResults: [],
  searchIndex: 0,
};

const STORAGE_WATCH = "alphatw_watchlist_v2";
const STORAGE_WEIGHTS = "alphatw_weights_v2";
const STORAGE_GUARDS = "alphatw_watch_guards_v1";
const STORAGE_PAPER = "alphatw_paper_trades_v1";
const STORAGE_ALERTS = "alphatw_price_alerts_v1";
const STORAGE_SOUND = "alphatw_notif_sound_v1";
const STORAGE_LAST_NOTIF = "alphatw_last_notif_sig_v1";
const STORAGE_LARGE_FONT = "alphatw_large_font_v1";
const STORAGE_TG_TEST = "alphatw_tg_test_creds_v1";
const STORAGE_LIVE_INTERVAL = "alphatw_live_interval_v1";
const STORAGE_IDX_INTERVAL = "alphatw_idx_interval_v1";

function renderRiskBadges(flags, riskDetail = "", nextExDiv = null) {
  const parts = [];
  if (Array.isArray(flags) && flags.length) {
    const tip = riskDetail
      ? escapeHtml(riskDetail)
      : "留意處置分盤撮合、預收款券、暫停當沖或短線劇烈波動風險";
    flags.slice(0, 2).forEach((f) => {
      parts.push(`<span class="risk-badge" title="${tip}">${escapeHtml(f)}</span>`);
    });
  }
  if (nextExDiv && nextExDiv.exDate) {
    const md = String(nextExDiv.exDate).slice(5);
    const cashTxt = nextExDiv.cashDividend > 0 ? ` 現金 $${fmtNum(nextExDiv.cashDividend, 2)}` : "";
    const tip = `預計 ${nextExDiv.exDate} 除${nextExDiv.exType || "息"}${cashTxt}${nextExDiv.singleYieldPct > 0 ? `（單次殖利率 ${fmtNum(nextExDiv.singleYieldPct, 2)}%）` : ""}`;
    parts.push(
      `<span class="badge badge-gold mono" style="font-size:10px;padding:1px 6px;" title="${escapeHtml(tip)}">📅 除${escapeHtml(nextExDiv.exType || "息")} ${escapeHtml(md)}</span>`
    );
  }
  return parts.join(" ");
}

function updateMarketStatusIndicator() {
  const now = new Date();
  let isOpen = false;
  if (window.AlphaTWLamp && typeof window.AlphaTWLamp.inTradingHours === "function") {
    isOpen = window.AlphaTWLamp.inTradingHours(now);
  } else {
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    const tw = new Date(utcMs + 8 * 3600000);
    const day = tw.getDay(); // 0=Sun, 6=Sat
    const hm = tw.getHours() * 100 + tw.getMinutes();
    isOpen = day >= 1 && day <= 5 && hm >= 900 && hm <= 1330;
  }

  const dot = document.getElementById("marketStatusDot");
  const txt = document.getElementById("marketStatusText");
  if (!dot || !txt) return;
  if (isOpen) {
    dot.classList.remove("closed");
    txt.textContent = "🟢 台股開盤交易中";
  } else {
    dot.classList.add("closed");
    txt.textContent = "⚪ 台股休市中（最新收盤結算）";
  }
}

function initFontSizeToggle() {
  const isLarge = localStorage.getItem(STORAGE_LARGE_FONT) === "true";
  document.documentElement.classList.toggle("font-large", isLarge);
  const btn = document.getElementById("fontSizeToggleBtn");
  if (btn) {
    btn.classList.toggle("btn-primary", isLarge);
    btn.classList.toggle("btn-ghost", !isLarge);
    btn.textContent = isLarge ? "A+ 大字中" : "A+";
  }
}

/* ---------- Formatting Utilities ---------- */
function fmtNum(n, dec = 2) {
  if (n == null || Number.isNaN(Number(n))) return "--";
  return Number(n).toLocaleString("zh-TW", {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

function fmtInt(n) {
  if (n == null || Number.isNaN(Number(n))) return "--";
  return Math.round(Number(n)).toLocaleString("zh-TW");
}

function fmtPrice(p) {
  const n = Number(p);
  if (!n && n !== 0) return "--";
  if (n >= 1000) return fmtNum(n, 1);
  return fmtNum(n, 2);
}

function chgClass(val) {
  const n = Number(val) || 0;
  if (n > 0) return "text-up";
  if (n < 0) return "text-down";
  return "text-flat";
}

function fmtSignedPct(val) {
  const n = Number(val) || 0;
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

function fmtSignedNum(val, dec = 2) {
  const n = Number(val) || 0;
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(dec)}`;
}

function ratingClass(rating) {
  if (rating === "強力買進") return "rating-strong";
  if (rating === "偏多買進" || rating === "逢低買進") return "rating-buy";
  if (rating === "區間持有") return "rating-hold";
  return "rating-watch";
}

function scoreColor(score) {
  const s = Number(score) || 0;
  if (s >= 80) return "#f43f5e";
  if (s >= 70) return "#f59e0b";
  if (s >= 58) return "#38bdf8";
  return "#64748b";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    window.lucide.createIcons();
  }
}

/* ---------- Watchlist Persistence ---------- */
function loadLocalWatchlist() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_WATCH) || "null");
    STATE.watchlist = Array.isArray(saved) ? saved : ["2330", "2317", "2454", "0050", "00878"];
  } catch {
    STATE.watchlist = ["2330", "2317", "2454", "0050", "00878"];
  }
  try {
    STATE.weights = JSON.parse(localStorage.getItem(STORAGE_WEIGHTS) || "{}") || {};
  } catch {
    STATE.weights = {};
  }
  try {
    STATE.watchGuards = JSON.parse(localStorage.getItem(STORAGE_GUARDS) || "{}") || {};
  } catch {
    STATE.watchGuards = {};
  }
  try {
    STATE.paperTrades = JSON.parse(localStorage.getItem(STORAGE_PAPER) || "[]") || [];
  } catch {
    STATE.paperTrades = [];
  }
  try {
    STATE.priceAlerts = JSON.parse(localStorage.getItem(STORAGE_ALERTS) || "[]") || [];
  } catch {
    STATE.priceAlerts = [];
  }
  try {
    const snd = localStorage.getItem(STORAGE_SOUND);
    STATE.notifSound = snd == null ? true : snd === "true";
  } catch {
    STATE.notifSound = true;
  }
  updateWatchlistCountBadge();
}

function savePaperTrades() {
  localStorage.setItem(STORAGE_PAPER, JSON.stringify(STATE.paperTrades));
}

function savePriceAlerts() {
  localStorage.setItem(STORAGE_ALERTS, JSON.stringify(STATE.priceAlerts));
}

function saveLocalWatchlist() {
  localStorage.setItem(STORAGE_WATCH, JSON.stringify(STATE.watchlist));
  localStorage.setItem(STORAGE_WEIGHTS, JSON.stringify(STATE.weights));
  localStorage.setItem(STORAGE_GUARDS, JSON.stringify(STATE.watchGuards));
  updateWatchlistCountBadge();
}

function updateWatchlistCountBadge() {
  const el = document.getElementById("navWatchCount");
  if (el) el.textContent = String(STATE.watchlist.length);
}

function isStarred(code) {
  return STATE.watchlist.includes(code);
}

function toggleWatchlist(code, ev) {
  if (ev) ev.stopPropagation();
  if (isStarred(code)) {
    STATE.watchlist = STATE.watchlist.filter((c) => c !== code);
    delete STATE.weights[code];
  } else {
    STATE.watchlist.push(code);
  }
  saveLocalWatchlist();
  // Sync visible star UI without breaking layout
  if (STATE.currentView === "smartmoney") renderSmartMoneyView();
  if (STATE.currentView === "alpha") renderAlphaView();
  if (STATE.currentView === "dividend") renderDividendTable();
  if (STATE.currentView === "screener") renderScreenerTable();
  if (STATE.currentView === "deepdive" && STATE.ddCode === code) updateDdStarButton();
  if (STATE.currentView === "portfolio") renderPortfolioView();
}

/* ---------- Data Loading ---------- */
async function bootstrap() {
  loadLocalWatchlist();
  initFontSizeToggle();
  updateMarketStatusIndicator();
  setInterval(updateMarketStatusIndicator, 60000);
  registerPwa();
  bindGlobalEvents();
  bindHomePresets();
  updateWebNotifStatusUI();
  refreshIcons();
  const goHash = () => {
    const page = location.hash.slice(1);
    if (["journal","news","aiteam"].includes(page)) switchView(page, false);
    else if (["journal","news","aiteam"].includes(STATE.currentView)) switchView("dashboard", false);
  };
  goHash();
  window.addEventListener("popstate", goHash);

  try {
    const sumRes = await fetch(`/data/market_summary.json?t=${Date.now()}`, { cache: "no-store" });
    if (!sumRes.ok) throw new Error("無法讀取 market_summary.json");
    STATE.summary = await sumRes.json();
    STATE.breadthSnapshot = {...STATE.summary.breadth};
    STATE.liveLastSnapshotAt = Date.now();

    const pickGroups = STATE.summary.picks || {};
    Object.values(pickGroups).forEach((arr) => {
      (arr || []).forEach((s) => STATE.stockMap.set(s.code, s));
    });
    (STATE.summary.smartMoneyPicks || []).forEach((s) => STATE.stockMap.set(s.code, s));

    const divVault = pickGroups.dividendVault || [];
    divVault.slice(0, 3).forEach((s) => STATE.simSelected.add(s.code));

    renderHeaderAndTicker();
    renderDataHealth();
    renderNotificationBell();
    renderDashboard();
    renderResearchHome();
    renderSmartMoneyView();
    renderAlphaView();
    renderDividendView();
    renderPriceAlertsList();

    initGlobalIndicesEngine();
    initLiveRefreshEngine();
    loadSearchIndex();
    loadCompanyCoverage();
  } catch (err) {
    console.error(err);
    document.getElementById("updatedAtText").textContent = "載入失敗";
  }
}

let universeSnapshot, universeLoading;
const directoryRows = new Map();
const scopeOrder = ["上市","上櫃","興櫃"];

function loadCompanyCoverage() {
  if (universeLoading) return universeLoading;
  universeLoading = fetchWithAbort("/data/security_roster.json", {cache:"no-store"}, 8000).then(async res => {
    if (!res.ok) throw new Error("stock directory unavailable");
    const raw = await res.json();
    if (raw?.schemaVersion !== 1 || !raw.markets) throw new Error("invalid directory");
    const report = raw.emergingQuotes;
    const quotes = new Map((report?.rows || []).map(row => [row.code,row]));
    for (const market of scopeOrder) {
      for (const row of raw.markets[market]?.rows || []) {
        if (!/^(?:[0-9]{4}|[0-9]{6})$/.test(row.code) || typeof row.name !== "string") continue;
        const asOf = raw.markets[market].asOf;
        if (directoryRows.has(row.code) && directoryRows.get(row.code).directoryAsOf >= asOf) continue;
        const quote = market === "興櫃" ? quotes.get(row.code) : null;
        directoryRows.set(row.code, {code:row.code,name:row.name,market,exchange:market,directoryOnly:true,
          directoryAsOf:asOf, price:quote?.latestPrice ?? null, volumeShares:quote?.volumeShares ?? null,
          quoteAsOf:quote ? report.asOf : null, quoteStatus:quote?.status,
          quoteCached:report?.status === "cache"});
      }
    }
    universeSnapshot = raw;
    renderDataHealth();
    if (document.getElementById("searchModal")?.classList.contains("open"))
      renderOmniResults(document.getElementById("omniSearchInput").value);
  }).catch(() => {
    universeLoading = null;
    renderDataHealth();
  });
  return universeLoading;
}

function loadSearchIndex() {
  if (STATE.indexLoading) return STATE.indexLoading;
  STATE.indexState = "loading";
  STATE.indexLoading = fetchWithAbort("/data/search_index.json", {}, 8000).then(async res => {
    if (!res.ok) throw new Error("search index unavailable");
    const { stocks } = await res.json();
    if (!Array.isArray(stocks)) throw new Error("search index invalid");
    STATE.indexState = "ready";
    for (const stock of stocks) {
      if (!STATE.stockMap.has(stock.code)) STATE.stockMap.set(stock.code, stock);
    }
    if (document.getElementById("searchModal")?.classList.contains("open")) {
      renderOmniResults(document.getElementById("omniSearchInput").value);
    }
  }).catch(() => {
    STATE.indexLoading = null;
    STATE.indexState = "failed";
    if (document.getElementById("searchModal")?.classList.contains("open")) {
      renderOmniResults(document.getElementById("omniSearchInput").value);
    }
  });
  return STATE.indexLoading;
}

function loadAllStocks() {
  if (STATE.allLoaded) return Promise.resolve();
  if (!STATE.allLoading) STATE.allLoading = loadFullStockSnapshot().finally(() => { STATE.allLoading = null; });
  return STATE.allLoading;
}

async function loadFullStockSnapshot() {
  try {
    const res = await fetch(`/data/all_stocks.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new Error("無法讀取 all_stocks.json");
    const json = await res.json();
    STATE.allStocks = json.stocks || [];
    STATE.allStocksHealth = json.dataHealth || null;
    STATE.allLoaded = true;
    if (typeof renderMarketDateBar === "function") renderMarketDateBar();
    STATE.allStocksUpdatedAt = json.updatedAt || json.dataHealth?.fullMarketUpdatedAt || json.dataHealth?.updatedAt || "";
    STATE.allStocks.forEach((s) => {
      const existing = STATE.stockMap.get(s.code);
      if (existing && existing._livePatched) {
        s.price = existing.price;
        s.change = existing.change;
        s.changePct = existing.changePct;
        if (existing.volLots > 0) s.volLots = existing.volLots;
        s._livePatched = true;
      }
      STATE.stockMap.set(s.code, s);
    });

    document.getElementById("navTotalCount").textContent = fmtInt(STATE.allStocks.length);
    document.getElementById("topbarSubtitle").textContent = `全市場 ${fmtInt(STATE.allStocks.length)} 檔上市櫃與 ETF 量化引擎`;

    populateScreenerSectors();
    renderScreenerTable();
    renderPortfolioView();
    renderBuilderView();
    renderNotificationBell();
    renderPriceAlertsList();
    evaluateBrowserNotifications();
  } catch (err) {
    console.error("Failed loading all_stocks.json:", err);
  }
}

/* ---------- Navigation ---------- */
function setJournalRoute(viewName) {
  const hash = location.hash;
  const routed = ["journal","news","aiteam"];
  if (routed.includes(viewName) && hash !== "#"+viewName) history.pushState(null,"","#"+viewName);
  if (!routed.includes(viewName) && routed.includes(hash.slice(1))) history.pushState(null,"",location.pathname+location.search);
}

function openWatchlistEvents() {
  switchView("portfolio", true, false);
  const heading = document.getElementById("eventRadarHeading");
  heading?.focus({preventScroll:true});
  document.getElementById("eventRadarPanel")?.scrollIntoView({block:"start"});
}

function switchView(viewName, updateRoute = true, scroll = true) {
  if (viewName !== "aiteam" && STATE.aiTeamTimer) {
    clearInterval(STATE.aiTeamTimer);
    STATE.aiTeamTimer = null;
  }
  if (updateRoute) setJournalRoute(viewName);
  STATE.currentView = viewName;
  if (["screener", "portfolio", "builder", "pk"].includes(viewName)) loadAllStocks();
  updateMobileNav(viewName);
  const pop = document.getElementById("notifPopover");
  const bell = document.getElementById("notifBellBtn");
  const dhPop = document.getElementById("dataHealthPopover");
  if (pop) pop.classList.remove("open");
  if (bell) bell.classList.remove("active");
  if (dhPop) dhPop.classList.remove("open");

  document.querySelectorAll(".view-panel").forEach((p) => p.classList.remove("active"));
  const target = document.getElementById(`view-${viewName}`);
  if (target) target.classList.add("active");

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });

  if (scroll) window.scrollTo({ top: 0, behavior: "instant" });

  if (viewName === "dashboard") {
    renderHomePresets();
    if (STATE.taiexChart) setTimeout(() => STATE.taiexChart.timeScale().fitContent(), 60);
  } else if (viewName === "smartmoney") {
    renderSmartMoneyView();
  } else if (viewName === "alpha") {
    renderAlphaView();
  } else if (viewName === "dividend") {
    renderDividendView();
  } else if (viewName === "screener") {
    renderScreenerTable();
  } else if (viewName === "deepdive") {
    if (!STATE.ddData || STATE.ddData.code !== STATE.ddCode) {
      openStockDeepDive(STATE.ddCode);
    } else if (STATE.ddChart) {
      setTimeout(() => STATE.ddChart.timeScale().fitContent(), 60);
    }
  } else if (viewName === "pk") {
    if (!STATE.pkLoadedOnce) {
      STATE.pkLoadedOnce = true;
      runStockPk();
    }
  } else if (viewName === "builder") {
    renderBuilderView();
  } else if (viewName === "portfolio") {
    renderPortfolioView();
  } else if (viewName === "aiteam") {
    renderAiTeam();
  } else if (viewName === "journal") {
    window.AlphaTWJournal?.open(document.getElementById("view-journal"), openStockDeepDive);
  } else if (viewName === "news") {
    window.AlphaTWNews?.open(target, {watchlist:()=>STATE.watchlist, openStock:openStockDeepDive});
  }
  if (!["news","journal"].includes(viewName)) triggerViewLiveSync();
  refreshIcons();
}

/* ---------- Header & Marquee Ticker ---------- */
function updateMobileNav(viewName) {
  document.querySelectorAll(".mobile-dock [data-mobile-view]").forEach(btn => {
    if (btn.dataset.mobileView === viewName) btn.setAttribute("aria-current","page");
    else btn.removeAttribute("aria-current");
  });
  document.getElementById("mobileMoreMenu").hidden = true;
  document.getElementById("mobileMoreBtn").setAttribute("aria-expanded","false");
}

function setQuoteStatus(id, info, fallback) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = info ? info.label : fallback;
  el.dataset.kind = info?.fresh ? "fresh" : "check";
}
function taipeiSession(now = new Date()) {
  if (window.AlphaTWLamp && typeof window.AlphaTWLamp.inTradingHours === "function") {
    return { open: window.AlphaTWLamp.inTradingHours(now) };
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  const weekday = get("weekday");
  const hm = Number(get("hour")) * 60 + Number(get("minute"));
  const open = !["Sat", "Sun"].includes(weekday) && hm >= 9 * 60 && hm <= 13 * 60 + 30;
  return { open };
}
function renderResearchQuoteStatus() {
  const day = STATE.summary?.dataHealth?.tradeDate;
  const fallback = taipeiSession().open
    ? "正在讀取今天的盤中報價"
    : (day ? `收盤資料 · 交易日 ${day}` : "報價時間未確認");
  setQuoteStatus("researchQuoteStatus", STATE.indexQuote, fallback);
  setQuoteStatus("taiexQuoteStatus", STATE.indexQuote, fallback);
  setQuoteStatus("ddQuoteStatus", STATE.quoteMeta.get(STATE.ddCode), fallback);
}

function researchEvidence(st, list = "alphaBuy") {
  const reasons = [];
  if (st.market === "ETF") {
    if (st.tradeValue > 0) reasons.push(`成交額 ${fmtNum(st.tradeValue, 2)} 億元`);
    if (st.etfCategory) reasons.push(`分類：${st.etfCategory}`);
  } else {
    if (Number(st.revYoY) > 0) reasons.push(`月營收年增 ${fmtNum(st.revYoY,1)}%`);
    if (st.pe > 0 && list === "hiddenGems") reasons.push(`本益比 ${fmtNum(st.pe,1)} 倍`);
    else if (st.volLots > 0) reasons.push(`成交量 ${fmtInt(st.volLots)} 張`);
  }
  const flags = (st.riskFlags || []).map(x => String(x)).join("、");
  const counter = flags || (st.revYoY > 100 ? AlphaTWResearch.revenueBase(st,fmtInt) :
    st.market === "ETF" ? "成交熱不代表會賺錢，請再查這檔基金追蹤什麼。" :
    st.pe > 30 ? `本益比 ${fmtNum(st.pe,1)} 倍，估值風險需查證。` :
    "排名未驗證未來報酬；須核對估值、流動性及最新公告。");
  const date = STATE.summary?.dataHealth?.tradeDate || "未標記";
  const esc = escapeHtml;
  return `<p>篩選線索：${esc(reasons.join(" · ") || "資料不足")}</p>
    <p>反證／風險：${esc(counter)}</p>
    <p>名單交易日 ${esc(date)} · ${esc(st.exchange === "上櫃" ? "櫃買中心" : "證交所")}，依公開資料計算</p>`;
}
/* WHY_1213：今日重點每一檔直接寫一句白話理由。只用名單當天已有的數字與已通過的條件，沒有的就不寫；
 * 風險提醒沿用名單自己的標記（riskFlags）。 */
function plainWhy(st) {
  const parts = [];
  if (st.market === "ETF") {
    if (st.tradeValue > 0) parts.push(`成交額 ${fmtNum(st.tradeValue, 2)} 億元`);
    if (st.etfCategory) parts.push(String(st.etfCategory));
  } else {
    if (Number(st.revYoY) > 0) parts.push(`月營收年增 ${fmtNum(st.revYoY, Number(st.revYoY) >= 10 ? 0 : 1)}%`);
    for (const key of ["revenueGrowth", "trendUp", "instStreak", "profitQuality", "noChase"]) {
      if ((st.screenPassed || []).includes(key) && FILTER_BADGE[key]) parts.push(FILTER_BADGE[key]);
    }
    if (parts.length < 3 && st.pe > 0 && (st.tags || []).includes("低本益比黑馬")) parts.push(`本益比 ${fmtNum(st.pe, 1)} 倍`);
  }
  const flags = (st.riskFlags || []).map((x) => String(x)).filter(Boolean);
  const line = parts.slice(0, 4).join("、");
  return { line: line || "綜合評分居前", warn: flags.slice(0, 1).join("") };
}

function renderResearchHome() {
  renderResearchQuoteStatus();
  const s = STATE.summary;
  if (!s) return;
  const b = STATE.breadthSnapshot || s.breadth || {};
  const denom = (+b.up || 0) + (+b.down || 0) + (+b.flat || 0);
  const breadth = denom ? Math.round(100 * (+b.up || 0) / denom) : null;
  const pct = s.taiex?.changePct == null ? NaN : Number(s.taiex.changePct);
  const reading = window.RetailNotes?.marketReading({ ...s, breadth: b }) || { changePct: Number.isFinite(pct) ? pct : null, upShare: breadth, best: null, worst: null };
  const move = reading.changePct == null ? "加權漲跌未知" : `加權 ${fmtSignedPct(reading.changePct)}`;
  const crowd = reading.upShare == null ? "" : `，上漲的股票約 ${reading.upShare}%`;
  const labels = window.RetailNotes?.sectorLabels(reading.best, reading.worst);
  const sectors = labels
    ? `。${labels.best}是${reading.best.sector}（平均 ${fmtSignedPct(reading.best.avgChangePct)}），${labels.worst}是${reading.worst.sector}（平均 ${fmtSignedPct(reading.worst.avgChangePct)}）`
    : "";
  document.getElementById("researchMarketSummary").textContent = `${move}${crowd}${sectors}`;
  renderHomePresets();
  renderPresetTrack();   // TRACK_1213
  const holder = document.getElementById("researchHomePicks");
  if (!holder) return;
  const picks = s.picks?.alphaBuy || [];
  const key = picks.slice(0, 3).map((x) => `${x.code}:${x.price}:${x.changePct}`).join(",");
  if (holder.dataset.snapshot === key) return;
  holder.dataset.snapshot = key;
  holder.innerHTML = picks.slice(0,3).filter(st => /^[0-9A-Z]{4,6}$/.test(st.code)).map(st =>
    `<article class="research-card">
       <button class="research-open" onclick="openStockDeepDive('${st.code}')"><span class="mono">${st.code}</span> ${escapeHtml(st.name)} <span class="mono">${fmtPrice(st.price)} ${fmtSignedPct(st.changePct)}</span> <span class="mono home-mini-score">${st.totalScore ?? ""}</span></button>
       <details class="research-why"><summary>${escapeHtml(plainWhy(st).line)}${plainWhy(st).warn ? ` <em class="research-warn">${escapeHtml(plainWhy(st).warn)}</em>` : ""}</summary>${researchEvidence(st)}</details>
     </article>`).join("") || '<p class="text-muted">目前沒有今日重點。</p>';
}

function passedBadgeHtml(stock) {
  return (stock.screenPassed || [])
    .filter((key) => FILTER_BADGE[key])
    .map((key) => `<span class="badge badge-accent screen-pass">${FILTER_BADGE[key]}</span>`)
    .join("");
}

function openHomePreset(name) {
  const keys = SCREEN_PRESET_KEYS[name];
  if (!keys) return;
  STATE.screenFilters = [...keys];
  switchView("alpha");
  loadAllStocks().then(() => renderAlphaView());
}

/* TRACK_1213：潛力股／優質好股入選後的實際表現。資料來自選股成績簿（每天收盤凍結的名單，用第 5 個交易日收盤結算）。
 * 已結算的檔數不到 20 檔就只寫「累積中」，不給平均數字。 */
const PRESET_TRACK_MIN = 20;
let presetTrackModel;
function renderPresetTrack() {
  const els = { potentialScreen: document.getElementById("homePotentialTrack"), qualityScreen: document.getElementById("homeQualityTrack") };
  if (!els.potentialScreen && !els.qualityScreen) return;
  const draw = () => {
    for (const [group, el] of Object.entries(els)) {
      if (!el) continue;
      const t = window.AlphaTWJournal?.presetTrack?.(presetTrackModel, group, PRESET_TRACK_MIN);
      if (!t) { el.hidden = true; continue; }
      el.hidden = false;
      if (!t.enough) {
        el.textContent = t.listed
          ? `入選後表現：累積中（已存 ${t.listed} 檔、已結算 ${t.done} 檔，滿 ${t.min} 檔才算）`
          : `入選後表現：累積中（已結算 0 檔，滿 ${t.min} 檔才算）`;
      } else {
        const sg = (x) => (x > 0 ? "+" : "") + x.toFixed(2);
        el.textContent = `入選後第 5 個交易日（已扣費用）：平均 ${sg(t.mean)}%，${t.excess == null ? "" : Math.abs(t.excess) < 0.005 ? "和大盤差不多，" : "比大盤" + (t.excess > 0 ? "多 " : "少 ") + Math.abs(t.excess).toFixed(2) + " 個百分點，"}共 ${t.done} 檔。不代表未來`;
      }
    }
  };
  if (presetTrackModel !== undefined) return draw();
  presetTrackModel = null;
  fetch("/data/pick_journal.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      presetTrackModel = j && Array.isArray(j.cohorts) ? j : null;
      STATE.pickJournal = presetTrackModel;
      draw();
      renderHomePresets();
      if (STATE.currentView === "alpha") renderAlphaView();
    })
    .catch(() => { presetTrackModel = null; });
}

function renderUpcoming48hInto(el, items, headingPrefix = "未來 48 小時重點事件") {
  if (!el) return;
  if (!Array.isArray(items) || !items.length) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  el.innerHTML = `
    <div class="upcoming-48h-title">${escapeHtml(headingPrefix)}（${items.length} 筆）</div>
    <ul class="upcoming-48h-list">
      ${items.map((item) => `
        <li>
          <span class="badge upcoming-48h-when">${escapeHtml(item.whenLabel)}</span>
          <span class="badge badge-accent">${escapeHtml(item.type)}</span>
          <button type="button" class="screen-diff-stock" onclick="openStockDeepDive('${escapeHtml(item.code)}')">${escapeHtml(item.code)} ${escapeHtml(item.name)}</button>
          <span>${escapeHtml(item.date)}・${escapeHtml(item.detail)}</span>
        </li>`).join("")}
    </ul>`;
}

function localDivEventsForCodes(codes) {
  const wanted = new Set((codes || []).map((c) => String(c)));
  const out = [];
  for (const row of STATE.summary?.exDividendCalendar || []) {
    const code = String(row?.code || "");
    if (!wanted.has(code) || !row?.exDate) continue;
    const cash = Number(row.cashDividend);
    const stock = Number(row.stockDividend);
    const desc = [cash > 0 ? `每股現金 ${fmtNum(cash, 2)} 元` : "", stock > 0 ? `股票股利 ${fmtNum(stock, 2)}` : ""].filter(Boolean).join("・");
    out.push({
      code,
      name: row.name || code,
      type: "除權息",
      title: row.exType ? `除權息（${row.exType}）` : "除權息",
      date: row.exDate,
      scheduled: row.exDate,
      detail: desc || "除權息日",
    });
  }
  return out;
}

let homeUpcomingFetchedKey = "";
let homeUpcomingRadarEvents = [];
let homeUpcomingFetchInFlight = "";
function renderHomeUpcoming48h() {
  const el = document.getElementById("homeUpcoming48h");
  const insights = window.AlphaTWStudyInsights;
  if (!el || !insights?.collectUpcoming48hEvents) return;
  if (!STATE.aiBook && !STATE._loadingBookForUpcoming) {
    STATE._loadingBookForUpcoming = true;
    fetch(`/data/ai_team_book.json?t=${Date.now()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((book) => {
        STATE._loadingBookForUpcoming = false;
        if (book && typeof book === "object") {
          if (!STATE.aiBook) STATE.aiBook = book;
          renderHomeUpcoming48h();
        }
      })
      .catch(() => { STATE._loadingBookForUpcoming = false; });
  }
  const watchCodes = (STATE.watchlist || []).map((c) => String(c?.code ?? c));
  const bookCodes = (STATE.aiBook?.holdings || []).map((h) => String(h.code));
  const codes = [...new Set([...watchCodes, ...bookCodes])].filter((c) => /^[0-9]{4,6}[A-Z]?$/.test(c)).slice(0, 40);
  if (!codes.length) { el.hidden = true; el.innerHTML = ""; return; }
  const localEvents = localDivEventsForCodes(codes);
  const key = codes.slice().sort().join(",");
  const radarEvents = homeUpcomingFetchedKey === key ? homeUpcomingRadarEvents : [];
  renderUpcoming48hInto(el, insights.collectUpcoming48hEvents([...localEvents, ...radarEvents]), "自選與持股・未來 48 小時重點事件");
  if (homeUpcomingFetchedKey === key || homeUpcomingFetchInFlight === key) return;
  homeUpcomingFetchInFlight = key;
  fetch("/api/event-radar?codes=" + encodeURIComponent(key), { signal: AbortSignal.timeout(15000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (homeUpcomingFetchInFlight === key) homeUpcomingFetchInFlight = "";
      if (!data || !Array.isArray(data.events)) return;
      homeUpcomingFetchedKey = key;
      homeUpcomingRadarEvents = data.events;
      const latestCodes = [...new Set([
        ...(STATE.watchlist || []).map((c) => String(c?.code ?? c)),
        ...((STATE.aiBook?.holdings || []).map((h) => String(h.code))),
      ])].filter((c) => /^[0-9]{4,6}[A-Z]?$/.test(c)).slice(0, 40);
      if (latestCodes.slice().sort().join(",") !== key) {
        renderHomeUpcoming48h();
        return;
      }
      renderUpcoming48hInto(el, insights.collectUpcoming48hEvents([...localDivEventsForCodes(latestCodes), ...data.events]), "自選與持股・未來 48 小時重點事件");
    })
    .catch(() => { if (homeUpcomingFetchInFlight === key) homeUpcomingFetchInFlight = ""; });
}

function renderHomePresets() {
  const screen = STATE.summary?.screen || {};
  const potentialCount = document.getElementById("homePotentialCount");
  const qualityCount = document.getElementById("homeQualityCount");
  if (potentialCount) potentialCount.textContent = `${screen.potentialCount ?? "--"} 檔`;
  if (qualityCount) qualityCount.textContent = `${screen.qualityCount ?? "--"} 檔`;
  const insights = window.AlphaTWStudyInsights;
  const potDiff = insights?.computeScreenDiff?.("potential", STATE.summary, STATE.pickJournal, STATE.allStocks);
  const qualDiff = insights?.computeScreenDiff?.("quality", STATE.summary, STATE.pickJournal, STATE.allStocks);
  const shortDay = (d) => (d ? String(d).slice(5).replace("-", "/") : "");
  const paintDiffLine = (id, diff) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (!diff) { el.hidden = true; return; }
    el.hidden = false;
    el.textContent = diff.added.length || diff.removed.length
      ? `名單變動（對照 ${shortDay(diff.prevDate)}）：今日新進 ${diff.added.length} 檔・掉出 ${diff.removed.length} 檔`
      : `名單變動（對照 ${shortDay(diff.prevDate)}）：與前一日相同`;
  };
  const draw = (id, rows, diff) => {
    const list = document.getElementById(id);
    if (!list) return;
    const items = (rows || []).slice(0, 5);
    list.innerHTML = items.length ? items.map((stock) => `
      <li>
        <button type="button" class="home-mini-open" onclick="openStockDeepDive('${stock.code}')">
          <span class="mono">${stock.code}</span>
          <span class="home-mini-name">${escapeHtml(stock.name || "")}${diff?.addedCodes?.has(String(stock.code)) ? `<span class="badge-new-in">新進</span>` : ""}</span>
          <span class="mono home-mini-px ${chgClass(stock.changePct)}">${fmtPrice(stock.price)} ${fmtSignedPct(stock.changePct)}</span>
          <span class="mono home-mini-score">${stock.totalScore ?? "--"}</span>
        </button>
        <div class="home-mini-badges">${passedBadgeHtml(stock)}</div>
      </li>`).join("") : `<li class="home-mini-empty">目前沒有符合的股票</li>`;
  };
  draw("homePotentialList", screen.potential, potDiff);
  draw("homeQualityList", screen.quality, qualDiff);
  paintDiffLine("homePotentialDiff", potDiff);
  paintDiffLine("homeQualityDiff", qualDiff);
  renderHomeUpcoming48h();
}

function bindHomePresets() {
  const root = document.getElementById("view-dashboard");
  if (!root || root.dataset.presetBound) return;
  root.dataset.presetBound = "1";
  root.addEventListener("click", (event) => {
    const button = event.target.closest("[data-home-preset]");
    if (!button || !root.contains(button)) return;
    openHomePreset(button.dataset.homePreset);
  });
  document.querySelectorAll(".home-fold").forEach((fold) => {
    fold.addEventListener("toggle", () => {
      if (fold.open && STATE.taiexChart) STATE.taiexChart.timeScale().fitContent();
    });
  });
}

function renderHeaderAndTicker() {
  const s = STATE.summary;
  if (!s) return;

  document.getElementById("updatedAtText").textContent = s.updatedAt || "--";
  renderMarketDateBar();
  const b = s.breadth || {};
  document.getElementById("navTotalCount").textContent = fmtInt(b.total || 0);

  const items = [];
  if (s.taiex && s.taiex.price) {
    items.push({
      key: "TAIEX",
      name: "台股加權 TAIEX",
      price: fmtNum(s.taiex.price, 2),
      pct: s.taiex.changePct,
      onClick: "switchView('dashboard')",
    });
  }
  (s.globalMarkets || []).forEach((g) => {
    items.push({
      key: `G:${g.symbol}`,
      name: g.name,
      price: fmtNum(g.price, 2),
      pct: g.changePct,
      onClick: "switchView('dashboard')",
    });
  });
  (STATE.asiaEuropeMarkets || []).forEach((g) => {
    items.push({
      key: `AE:${g.symbol}`,
      name: g.name,
      price: fmtNum(g.price, 2),
      pct: g.changePct,
      onClick: "switchView('dashboard')",
    });
  });
  (s.picks?.alphaBuy || []).slice(0, 8).forEach((st) => {
    items.push({
      key: `S:${st.code}`,
      name: `${st.code} ${st.name}`,
      price: fmtPrice(st.price),
      pct: st.changePct,
      onClick: `openStockDeepDive('${st.code}')`,
    });
  });

  const html = items
    .map(
      (it) => `
      <span class="ticker-item" data-tk-key="${escapeHtml(it.key)}" onclick="${it.onClick}">
        <span class="ticker-name">${escapeHtml(it.name)}</span>
        <span class="ticker-price mono">${it.price}</span>
        <span class="ticker-chg mono ${chgClass(it.pct)}">${fmtSignedPct(it.pct)}</span>
      </span>`
    )
    .join("");

  // Duplicate track for seamless infinite marquee
  document.getElementById("tickerTrack").innerHTML = html + html;
}

/* ---------- Dual-Track Live Intraday Refresh Engine ---------- */
function setLiveStatusUI(mode, labelText, titleText) {
  const dot = document.getElementById("liveRefreshDot");
  const statusEl = document.getElementById("liveRefreshStatus");
  const btn = document.getElementById("liveRefreshNowBtn");
  const ctrl = document.getElementById("liveRefreshControl");
  if (dot) {
    dot.classList.remove("syncing", "fallback", "paused");
    if (mode === "syncing") dot.classList.add("syncing");
    else if (mode === "fallback") dot.classList.add("fallback");
    else if (mode === "paused") dot.classList.add("paused");
  }
  if (statusEl) {
    statusEl.textContent = labelText;
    statusEl.style.color =
      mode === "live"
        ? "#34d399"
        : mode === "syncing"
        ? "#7dd3fc"
        : mode === "fallback"
        ? "#fbbf24"
        : "#94a3b8";
  }
  if (btn) btn.classList.toggle("spinning", mode === "syncing");
  if (ctrl && titleText) ctrl.title = titleText;
}

function syncStockQuoteEverywhere(code, q) {
  if (!code || !q || !(Number(q.price) > 0)) return;
  const price = Number(q.price);
  const change = Number(q.change ?? 0);
  const changePct = Number(q.changePct ?? 0);
  const volLots = Number(q.volLots ?? 0);

  const patch = (st) => {
    if (!st) return;
    st.price = price;
    st.change = change;
    st.changePct = changePct;
    if (volLots > 0) st.volLots = volLots;
    st._livePatched = true;
  };

  patch(STATE.stockMap.get(code));
  for (let i = 0; i < STATE.allStocks.length; i++) {
    if (STATE.allStocks[i].code === code) {
      patch(STATE.allStocks[i]);
      break;
    }
  }
  const s = STATE.summary;
  if (s) {
    Object.values(s.picks || {}).forEach((arr) => {
      (arr || []).forEach((item) => {
        if (item.code === code) patch(item);
      });
    });
    (s.smartMoneyPicks || []).forEach((item) => {
      if (item.code === code) patch(item);
    });
    (s.ignitionPicks || []).forEach((item) => {
      if (item.code === code) patch(item);
    });
    const rp = s.researchPillars;
    if (rp) {
      [
        ...(rp.earlyPositioning || []),
        ...(rp.steadyDividend || []),
        ...(rp.curatedEtfs?.marketCap || []),
        ...(rp.curatedEtfs?.highDivStrategy || []),
        ...(rp.smartMoneyRadar?.items || []),
      ].forEach((item) => {
        if (item.code === code) patch(item);
      });
    }
    (s.screen?.potential || []).forEach((item) => {
      if (item.code === code) patch(item);
    });
    (s.screen?.quality || []).forEach((item) => {
      if (item.code === code) patch(item);
    });
    (s.exDividendCalendar || []).forEach((ev) => {
      if (ev.code === code) {
        ev.price = price;
        if (ev.cashDividend > 0 && price > 0) {
          ev.singleYieldPct = Math.round((ev.cashDividend / price) * 10000) / 100;
        }
      }
    });
  }
  if (STATE.ddData && STATE.ddCode === code) {
    STATE.ddData.price = price;
    STATE.ddData.change = change;
    STATE.ddData.changePct = changePct;
    if (STATE.ddData.base) patch(STATE.ddData.base);
  }
}

function triggerViewLiveSync() {
  if (STATE.liveIntervalMs <= 0) return;
  if (STATE.liveViewSyncTimer) clearTimeout(STATE.liveViewSyncTimer);
  STATE.liveViewSyncTimer = setTimeout(() => {
    refreshLiveQuotes(false);
  }, 320);
}

function collectPriorityLiveCodes() {
  const tseSet = new Set();
  const otcSet = new Set();
  // Keep Dashboard/Portfolio/DeepDive within 1 blazing-fast TWSE MIS batch (<=28 codes, ~1.2-2.2s);
  // expand to 56 codes only on dense table views (screener/alpha/smartmoney/dividend)
  const denseViews = new Set(["screener", "alpha", "smartmoney", "dividend"]);
  const totalCap = denseViews.has(STATE.currentView) ? 56 : 28;
  const addCode = (code, hint) => {
    if (!code || tseSet.size + otcSet.size >= totalCap) return;
    const c = String(code).trim().toUpperCase();
    if (!/^[0-9A-Z]{4,6}$/.test(c)) return;
    const st = STATE.stockMap.get(c);
    const market = st?.exchange || st?.market || hint || "";
    if (market === "上櫃") otcSet.add(c);
    else tseSet.add(c);
  };

  const s = STATE.summary || {};

  // Priority 1: 100% of securities currently visible on the user's active tab!
  if (STATE.currentView === "screener") {
    (STATE.liveVisibleScreenerCodes || []).forEach(addCode);
  } else if (STATE.currentView === "alpha") {
    (s.picks?.[STATE.alphaTab] || []).forEach((x) => addCode(x.code));
  } else if (STATE.currentView === "smartmoney") {
    (s.smartMoneyPicks || []).forEach((x) => addCode(x.code));
    (s.ignitionPicks || []).forEach((x) => addCode(x.code));
  } else if (STATE.currentView === "dividend") {
    (s.picks?.[STATE.divList] || []).forEach((x) => addCode(x.code));
    (s.exDividendCalendar || []).slice(0, 15).forEach((x) => addCode(x.code));
  } else if (STATE.currentView === "builder") {
    (STATE.bldResult?.items || []).forEach((x) => addCode(x.code));
  } else if (STATE.currentView === "portfolio") {
    (STATE.watchlist || []).forEach(addCode);
    (STATE.paperTrades || []).forEach((t) => addCode(t.code));
  } else if (STATE.currentView === "deepdive") {
    if (STATE.ddCode) addCode(STATE.ddCode);
  } else if (STATE.currentView === "pk") {
    ["pkCode1", "pkCode2", "pkCode3"].forEach((id) => {
      const el = document.getElementById(id);
      if (el && el.value) addCode(el.value);
    });
  }

  // Priority 2: User's own watchlist, paper trades & active Deep Dive stock
  if (STATE.ddCode) addCode(STATE.ddCode);
  (STATE.watchlist || []).forEach(addCode);
  (STATE.paperTrades || []).forEach((t) => addCode(t.code));

  // 首頁看得到的名單先抓，避免名額被大型權值股占滿後，名單還停在上一份快照。
  if (!denseViews.has(STATE.currentView)) {
    (s.screen?.potential || []).slice(0, 8).forEach((x) => addCode(x.code, x.exchange || x.market));
    (s.screen?.quality || []).slice(0, 8).forEach((x) => addCode(x.code, x.exchange || x.market));
  }
  if (STATE.currentView === "aiteam") {
    (STATE.aiBook?.holdings || []).forEach((x) => addCode(x.code, x.exchange || x.market));
  }
  // Priority 3: Core Taiwan weighted + OTC leaders & top curated picks for marquee/dashboard
  ["2330", "2317", "2454", "2308", "2382", "6669", "0050", "0056", "00878", "00919", "6488", "8069"].forEach(addCode);
  (s.picks?.alphaBuy || []).slice(0, 12).forEach((x) => addCode(x.code));
  (s.picks?.hiddenGems || []).slice(0, 8).forEach((x) => addCode(x.code));
  (s.smartMoneyPicks || []).slice(0, 8).forEach((x) => addCode(x.code));
  (s.picks?.hotEtfs || []).slice(0, 6).forEach((x) => addCode(x.code));

  return { tse: Array.from(tseSet), otc: Array.from(otcSet) };
}

function patchLiveTickerDOM() {
  const s = STATE.summary;
  if (!s) return;
  const track = document.getElementById("tickerTrack");
  if (!track) return;

  const updateKey = (key, priceStr, pctVal) => {
    track.querySelectorAll(`[data-tk-key="${key}"]`).forEach((el) => {
      const pEl = el.querySelector(".ticker-price");
      const cEl = el.querySelector(".ticker-chg");
      if (pEl) pEl.textContent = priceStr;
      if (cEl) {
        cEl.textContent = fmtSignedPct(pctVal);
        cEl.className = `ticker-chg mono ${chgClass(pctVal)}`;
      }
    });
  };

  if (s.taiex && s.taiex.price) {
    updateKey("TAIEX", fmtNum(s.taiex.price, 2), s.taiex.changePct);
  }
  (s.globalMarkets || []).forEach((g) => {
    updateKey(`G:${g.symbol}`, fmtNum(g.price, 2), g.changePct);
  });
  (STATE.asiaEuropeMarkets || []).forEach((g) => {
    updateKey(`AE:${g.symbol}`, fmtNum(g.price, 2), g.changePct);
  });
  (s.picks?.alphaBuy || []).slice(0, 8).forEach((st) => {
    updateKey(`S:${st.code}`, fmtPrice(st.price), st.changePct);
  });
}

function quoteStampMs(quote) {
  if (!quote) return NaN;
  const day = String(quote.date || "").replace(/-/g, "");
  let time = String(quote.time || "").trim();
  if (/^\d{2}:\d{2}$/.test(time)) time += ":00";
  if (!/^\d{8}$/.test(day) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) return NaN;
  return Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T${time}+08:00`);
}

function isOlderQuoteStamp(incoming, currentStamp) {
  const next = quoteStampMs(incoming);
  if (!Number.isFinite(currentStamp) || currentStamp <= 0) return false;
  if (!Number.isFinite(next)) return true;
  return next < currentStamp;
}

function enforceLiveQuoteFreshness(data) {
  if (!data || !window.AlphaTWLamp) return data;
  const quality = window.AlphaTWLamp.liveQuoteStatus(data.taiex, new Date());
  const delayedStocks = Object.entries(data.quotes || {}).filter(([code, q]) => {
    if (!q) return false;
    const status = window.AlphaTWLamp.liveQuoteStatus(q, new Date());
    const confirmed = q.lastTradeConfirmed && q.lastTradeConfirmedAt
      && Date.now() - Number(q.lastTradeConfirmedAt) <= 60000
      && String(q.date || "").replace(/-/g, "") === statusDay();
    if (status.trading) q.isDelayed = !status.fresh && !confirmed || ["bidask", "open", "prev"].includes(q.quoteType);
    else q.isDelayed = false;
    return status.trading && q.isDelayed;
  }).map(([code]) => code);
  function statusDay() {
    return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, "");
  }
  if (quality.trading && (!quality.fresh || delayedStocks.length) && data.dataStatus !== "cache_fallback") {
    data.dataStatus = "delayed_fallback";
    data.misLive = false;
    data.delayedCodes = [...new Set([...(data.delayedCodes || []), ...delayedStocks])];
  } else if (!quality.trading && data.dataStatus === "realtime") {
    data.dataStatus = "closed";
  }
  return data;
}

function latestDisplayQuote(quotes) {
  let best = null;
  for (const q of quotes) {
    const stamp = quoteStampMs(q);
    if (!q || !(Number(q.price) > 0) || !Number.isFinite(stamp)) continue;
    if (!best || stamp > quoteStampMs(best)) best = q;
  }
  return best;
}

function displayTime(stamp) {
  return new Date(stamp + 8 * 3600000).toISOString().slice(11, 19);
}

// 回應缺少時間時，以瀏覽器保留的同一交易日完整報價補回整筆資料。
function retainCompleteLiveQuotes(data) {
  if (!data) return data;
  const previous = STATE.lastLivePayload || {};
  const restore = (incoming, saved) => {
    if (!saved || !Number.isFinite(quoteStampMs(saved))) return incoming;
    if (incoming && Number.isFinite(quoteStampMs(incoming))) {
      const sameDay = String(incoming.date).replace(/-/g, "") === String(saved.date).replace(/-/g, "");
      // 同一交易日較舊的快取不得讓畫面時間倒退；保留整筆較新的報價。
      if (sameDay && quoteStampMs(incoming) < quoteStampMs(saved)) return saved;
      return incoming;
    }
    const incomingDay = String(incoming?.date || "").replace(/-/g, "");
    const savedDay = String(saved.date || "").replace(/-/g, "");
    const summaryDay = String(STATE.summary?.dataHealth?.tradeDate || "").replace(/-/g, "");
    if (incomingDay && incomingDay !== savedDay) return incoming;
    if (!incomingDay && summaryDay && savedDay < summaryDay) return incoming;
    return saved;
  };
  const hadTaiex = data.taiex;
  data.taiex = restore(data.taiex, previous.taiex) || null;
  data.quotes = { ...(data.quotes || {}) };
  for (const [code, q] of Object.entries(data.quotes)) {
    data.quotes[code] = restore(q, previous.quotes?.[code]);
  }
  const indexStamp = quoteStampMs(data.taiex);
  if (Number.isFinite(indexStamp)) {
    const incomingTime = String(data.quoteTime || "").trim();
    const incomingDate = String(hadTaiex?.date || data.taiex.date || "").replace(/-/g, "");
    const topStamp = quoteStampMs({ date: incomingDate, time: incomingTime });
    const latestStock = latestDisplayQuote(Object.values(data.quotes));
    if (latestStock && String(latestStock.date).replace(/-/g, "") > String(data.taiex.date).replace(/-/g, "")) {
      data.quoteTime = displayTime(quoteStampMs(latestStock));
    } else if (!Number.isFinite(topStamp) || topStamp < indexStamp
        || (hadTaiex && incomingDate !== String(data.taiex.date).replace(/-/g, ""))) {
      data.quoteTime = displayTime(indexStamp);
    }
  } else {
    const latest = latestDisplayQuote(Object.values(data.quotes));
    if (latest) data.quoteTime = displayTime(quoteStampMs(latest));
  }
  return data;
}

function displayedQuoteClock(data) {
  return String(data?.taiex?.time || data?.quoteTime || "--");
}

function liveStatusLabel(status, time, data) {
  if (status === "realtime") {
    if (data?.fallback) return "備援即時 " + time;
    return (data?.providerStatus?.mode === "commercial_api" ? "API " : "即時 ") + time;
  }
  if (status === "delayed_fallback") return "報價延遲 " + time;
  if (status === "closed") return "非交易時段 " + time;
  return "快取 " + time;
}

function applyLiveQuotesPayload(data) {
  retainCompleteLiveQuotes(data);
  enforceLiveQuoteFreshness(data);
  const s = STATE.summary;
  if (!s || !data) return;

  // 1. Update TAIEX & live candle on Dashboard chart
  if (data.taiex && data.taiex.price > 0 && !isOlderQuoteStamp(data.taiex, STATE.taiexQuoteStamp)) {
    const tx = data.taiex;
    const txStamp = quoteStampMs(tx);
    if (Number.isFinite(txStamp)) STATE.taiexQuoteStamp = txStamp;
    s.taiex = s.taiex || {};
    s.taiex.price = tx.price;
    STATE.indexQuote = AlphaTWResearch.quoteInfo(tx, data.dataStatus, tx.quoteSource || (["trade","bidask"].includes(tx.quoteType) ? "TWSE MIS" : data.source));
    s.taiex.change = tx.change;
    s.taiex.changePct = tx.changePct;

    const txPriceEl = document.getElementById("taiexPriceBadge");
    const txChgEl = document.getElementById("taiexChgBadge");
    if (txPriceEl) {
      txPriceEl.textContent = fmtNum(tx.price, 2);
      txPriceEl.className = `mono ${chgClass(tx.changePct)}`;
    }
    if (txChgEl) {
      txChgEl.textContent = `${fmtSignedNum(tx.change, 2)} (${fmtSignedPct(tx.changePct)})`;
      txChgEl.className = `badge mono ${tx.changePct >= 0 ? "badge-up" : "badge-down"}`;
    }

    // Update or append today's live candle smoothly without resetting zoom
    const dStr = String(tx.date || "");
    if (dStr.length === 8 && Array.isArray(s.taiex.candles) && s.taiex.candles.length) {
      const isoDate = `${dStr.slice(0, 4)}-${dStr.slice(4, 6)}-${dStr.slice(6, 8)}`;
      const candles = s.taiex.candles;
      const lastC = candles[candles.length - 1];
      const sameC = isoDate === lastC.time ? lastC : null;
      const positive = (v) => Number.isFinite(Number(v)) && Number(v) > 0;
      const open = Number((sameC && positive(sameC.open) && sameC.open) || (positive(tx.open) && tx.open) || tx.price);
      const highs = [sameC && sameC.high, tx.high, open, tx.price].filter(positive).map(Number);
      const lows = [sameC && sameC.low, tx.low, open, tx.price].filter(positive).map(Number);
      const liveBar = {
        time: isoDate,
        open,
        high: Math.max(...highs),
        low: Math.min(...lows),
        close: tx.price,
        volume: Number((positive(tx.volume) && tx.volume) || (sameC && positive(sameC.volume) && sameC.volume) || 0),
        ma5: lastC.ma5,
        ma20: lastC.ma20,
        ma60: lastC.ma60,
      };
      if (isoDate > lastC.time) {
        candles.push(liveBar);
      } else if (sameC) {
        Object.assign(lastC, liveBar);
      }
      const currentC = candles[candles.length - 1];
      if (currentC && currentC.time === isoDate) {
        s.taiex.high = currentC.high;
        s.taiex.low = currentC.low;
        s.taiex.volume = Number(currentC.volume) || 0;
      }
      if (STATE.taiexCandleSeries && STATE.taiexTf === "1d") {
        try {
          STATE.taiexCandleSeries.update({
            time: currentC.time,
            open: currentC.open,
            high: currentC.high,
            low: currentC.low,
            close: currentC.close,
          });
          if (typeof STATE.taiexShowLegend === "function") {
            STATE.taiexShowLegend(candles[candles.length - 1]);
          }
        } catch {}
      }
    }

    // Update Market Regime MA20 bias live
    if (s.marketRegime && s.marketRegime.taiexMa20 > 0) {
      s.marketRegime.bias20Pct = Math.round(((tx.price / s.marketRegime.taiexMa20) - 1) * 10000) / 100;
      renderMarketRegime();
    }
  }

  // 2. Update Global 8 Macro Cards
  if (Array.isArray(data.globalMarkets) && data.globalMarkets.length) {
    const liveGMap = new Map(data.globalMarkets.map((g) => [g.symbol, g]));
    (s.globalMarkets || []).forEach((g) => {
      const lg = liveGMap.get(g.symbol);
      if (lg && lg.price > 0) {
        g.price = lg.price;
        g.change = lg.change;
        g.changePct = lg.changePct;
      }
    });
    const macroEl = document.getElementById("globalMacroGrid");
    if (macroEl && s.globalMarkets) {
      macroEl.innerHTML = s.globalMarkets
        .map(
          (g) => `
          <div class="macro-card">
            <div class="macro-top">
              <span>${escapeHtml(g.name)}</span>
              <span class="macro-group">${escapeHtml(g.group)}</span>
            </div>
            <div class="macro-price mono">${fmtNum(g.price, 2)}</div>
            <div class="macro-chg mono ${chgClass(g.changePct)}">
              ${fmtSignedNum(g.change, 2)} (${fmtSignedPct(g.changePct)})
            </div>
          </div>`
        )
        .join("");
    }
  }

  // 3. Patch Taiwan Stock Quotes atomically across stockMap, allStocks, picks, exDividendCalendar & Deep Dive
  const qMap = data.quotes || {};
  const snapDay = s.dataHealth?.tradeDate || "";
  const acceptedQuotes = {};
  Object.entries(qMap).forEach(([code, q]) => {
    const rawDay = String(q.date || "");
    const isoDay = rawDay.length === 8 ? `${rawDay.slice(0, 4)}-${rawDay.slice(4, 6)}-${rawDay.slice(6, 8)}` : "";
    if (isoDay && snapDay && isoDay < snapDay) return;
    if (isOlderQuoteStamp(q, STATE.quoteStamp.get(code))) return;
    const stamp = quoteStampMs(q);
    if (Number.isFinite(stamp)) STATE.quoteStamp.set(code, stamp);
    const meta = AlphaTWResearch.quoteInfo(q, data.dataStatus, q.quoteSource || (q.quoteType === "trade" || q.quoteType === "bidask" ? "TWSE MIS" : data.source));
    if (!data.isMarketOpen) meta.fresh = false;
    STATE.quoteMeta.set(code, meta);
    syncStockQuoteEverywhere(code, q);
    acceptedQuotes[code] = q;
  });
  STATE.lastLivePayload = {
    ...(STATE.lastLivePayload || {}),
    ...data,
    taiex: !isOlderQuoteStamp(data.taiex, STATE.taiexQuoteStamp) && data.taiex ? data.taiex : STATE.lastLivePayload?.taiex,
    quotes: { ...(STATE.lastLivePayload?.quotes || {}), ...acceptedQuotes },
  };

  // 4. Update US-TW Supply Chain & live TSM ADR Premium against live 2330 price
  if (s.usSupplyChain) {
    if (data.usdTwd && data.usdTwd > 20) {
      s.usSupplyChain.usdTwd = data.usdTwd;
    }
    if (Array.isArray(data.usLeaders) && data.usLeaders.length) {
      const uMap = new Map(data.usLeaders.map((u) => [u.symbol, u]));
      (s.usSupplyChain.usLeaders || []).forEach((u) => {
        const lu = uMap.get(u.symbol);
        if (lu && lu.price > 0) {
          u.price = lu.price;
          u.change = lu.change;
          u.changePct = lu.changePct;
        }
      });
      const liveTsm = uMap.get("TSM");
      if (liveTsm && s.usSupplyChain.tsmAdr) {
        s.usSupplyChain.tsmAdr.usdPrice = liveTsm.price;
        s.usSupplyChain.tsmAdr.changePct = liveTsm.changePct;
      }
    }
    const tsm2330 = STATE.stockMap.get("2330");
    if (tsm2330 && s.usSupplyChain.tsmAdr && s.usSupplyChain.tsmAdr.usdPrice > 0) {
      const fx = s.usSupplyChain.usdTwd || 32.5;
      const equiv = Math.round(((s.usSupplyChain.tsmAdr.usdPrice * fx) / 5) * 10) / 10;
      s.usSupplyChain.tsmAdr.twEquivPrice = equiv;
      s.usSupplyChain.tsmAdr.tw2330Price = tsm2330.price;
      s.usSupplyChain.tsmAdr.premiumPct =
        tsm2330.price > 0 ? Math.round(((equiv / tsm2330.price) - 1) * 10000) / 100 : 0;
    }
    renderUsSupplyChain();
  }

  // 5. Update Dashboard Top 5 & smooth in-place Ticker Marquee
  patchLiveTickerDOM();
  const dashTop5 = document.getElementById("dashTop5List");
  if (dashTop5 && s.picks?.alphaBuy) {
    const top5 = s.picks.alphaBuy.slice(0, 5);
    dashTop5.innerHTML = top5
      .map(
        (st) => `
        <div onclick="openStockDeepDive('${st.code}')" style="display:flex;align-items:center;justify-content:space-between;padding:7px 10px;border-radius:8px;background:rgba(10,16,30,0.75);border:1px solid rgba(30,41,59,0.75);cursor:pointer;transition:border-color 0.15s;" onmouseover="this.style.borderColor='rgba(56,189,248,0.45)'" onmouseout="this.style.borderColor='rgba(30,41,59,0.75)'">
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="mono" style="font-weight:700;color:#38bdf8;">${st.code}</span>
            <span style="font-weight:600;">${escapeHtml(st.name)}</span>
            <span class="badge badge-muted" style="font-size:10px;">${escapeHtml(st.sector)}</span>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <span class="mono" style="font-weight:700;">${fmtPrice(st.price)}</span>
            <span class="mono ${chgClass(st.changePct)}" style="min-width:58px;text-align:right;font-weight:600;">${fmtSignedPct(st.changePct)}</span>
            <span class="badge badge-up mono">${st.totalScore}分</span>
          </div>
        </div>`
      )
      .join("");
  }

  renderResearchHome();

  // 6. Synchronously refresh whichever view is currently active
  if (STATE.currentView === "dashboard") {
    renderFourPillarsHub();
  } else if (STATE.currentView === "alpha") {
    renderAlphaView();
  } else if (STATE.currentView === "smartmoney") {
    renderSmartMoneyView();
  } else if (STATE.currentView === "dividend") {
    renderDividendTable();
    renderDividendSim();
    renderExDividendCalendar(s.exDividendCalendar || []);
  } else if (STATE.currentView === "screener") {
    renderScreenerTable();
  } else if (STATE.currentView === "builder") {
    renderBuilderView();
  } else if (STATE.currentView === "portfolio") {
    const focused = document.activeElement;
    if (!focused?.matches("#view-portfolio input, #view-portfolio textarea, #view-portfolio select")) renderPortfolioView();
  } else if (STATE.currentView === "deepdive" && STATE.ddCode && acceptedQuotes[STATE.ddCode]) {
    const q = acceptedQuotes[STATE.ddCode];
    const pEl = document.getElementById("ddPrice");
    const cEl = document.getElementById("ddChange");
    if (pEl) {
      pEl.textContent = fmtPrice(q.price);
      pEl.className = `mono ${chgClass(q.changePct)}`;
      flashElement(pEl, q.changePct > 0 ? "up" : q.changePct < 0 ? "down" : "pulse");
    }
    if (cEl) {
      cEl.textContent = `${fmtSignedNum(q.change, 2)} (${fmtSignedPct(q.changePct)})`;
      cEl.className = `mono ${chgClass(q.changePct)}`;
    }
    // Live-patch Deep Dive daily candlestick bar if currently viewing 1d
    const dStr = String(q.date || "");
    if (STATE.ddTf === "1d" && STATE.ddCandleSeries && dStr.length === 8 && STATE.ddData?.candles?.length) {
      const isoDate = `${dStr.slice(0, 4)}-${dStr.slice(4, 6)}-${dStr.slice(6, 8)}`;
      const candles = STATE.ddData.candles;
      const lastC = candles[candles.length - 1];
      const liveBar = {
        time: isoDate,
        open: q.open || lastC.open || q.price,
        high: Math.max(q.high || q.price, lastC.time === isoDate ? lastC.high : q.price, q.price),
        low: Math.min(q.low || q.price, lastC.time === isoDate ? lastC.low : q.price, q.price),
        close: q.price,
        volume: q.volLots > 0 ? q.volLots * 1000 : lastC.volume || 0,
        ma5: lastC.ma5,
        ma20: lastC.ma20,
        ma60: lastC.ma60,
      };
      if (isoDate > lastC.time) candles.push(liveBar);
      else if (isoDate === lastC.time) Object.assign(lastC, liveBar);
      try {
        STATE.ddCandleSeries.update({
          time: liveBar.time,
          open: liveBar.open,
          high: liveBar.high,
          low: liveBar.low,
          close: liveBar.close,
        });
        if (typeof STATE.ddShowLegend === "function") {
          STATE.ddShowLegend(candles[candles.length - 1]);
        }
      } catch {}
    }
  }

  renderNotificationBell();
  renderPriceAlertsList();
  evaluateBrowserNotifications();

  // 盤中日期列跟這次報價走，不讓快照上的上一個收盤日一直掛著。
  const latestAccepted = latestDisplayQuote(Object.values(acceptedQuotes));
  const sessionQuote = Number.isFinite(quoteStampMs(data.taiex))
    && !(latestAccepted && String(latestAccepted.date).replace(/-/g, "") > String(data.taiex.date).replace(/-/g, ""))
    ? data.taiex
    : latestAccepted;
  const previousSession = STATE.liveSession;
  const previousStamp = previousSession
    ? quoteStampMs({ date: previousSession.date, time: previousSession.time }) : NaN;
  const sessionStamp = quoteStampMs(sessionQuote);
  if (Number.isFinite(sessionStamp)) {
    const raw = String(sessionQuote.date).replace(/-/g, "");
    const date = raw.slice(0, 4) + "-" + raw.slice(4, 6) + "-" + raw.slice(6, 8);
    if (!previousSession || date > previousSession.date
        || (date === previousSession.date && (!Number.isFinite(previousStamp) || sessionStamp >= previousStamp))) {
      STATE.liveSession = {
        date,
        time: displayTime(sessionStamp),
        open: Boolean(data.isMarketOpen),
        delayed: data.dataStatus === "delayed_fallback",
      };
      renderMarketDateBar();
    }
  }
}

/* ---------- AbortController Timeout Helper & Unified MarketDataClient ---------- */
async function fetchWithAbort(url, opts = {}, timeoutMs = 8500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, cache: "no-store", signal: ctrl.signal });
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`請求逾時 (${Math.round(timeoutMs / 1000)}秒)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const MarketDataClient = {
  async fetchSnapshots() {
    const ts = Date.now();
    const [sumRes, allRes] = await Promise.all([
      fetchWithAbort(`/data/market_summary.json?t=${ts}`, {}, 10000),
      STATE.allLoaded ? fetchWithAbort(`/data/all_stocks.json?t=${ts}`, {}, 10000) : null,
    ]);
    const summary = sumRes.ok ? await sumRes.json() : null;
    const all = allRes?.ok ? await allRes.json() : null;
    return { summary, all };
  },

  async fetchFocusedQuotes({ tse = [], otc = [], scope = "screen", includeGlobal = true, force = false } = {}) {
    const qs = new URLSearchParams({
      tse: tse.join(","),
      otc: otc.join(","),
      scope,
      includeGlobal: includeGlobal ? "1" : "0",
      force: force ? "1" : "0",
      _t: String(Date.now()),
    });
    const resp = await fetchWithAbort(`/api/quotes?${qs.toString()}`, {}, 9500);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    if (!data.ok) throw new Error(data.error || "報價回應為空");
    return data;
  },

  async fetchSingleStock(params) {
    const qs = new URLSearchParams({ ...params, _t: String(Date.now()) });
    const resp = await fetchWithAbort(`/api/stock?${qs.toString()}`, {}, 10000);
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "API 讀取失敗");
    return data;
  },

  async fetchGlobalIndices({ force = false, includeLeaders = true } = {}) {
    const qs = new URLSearchParams({
      includeLeaders: includeLeaders ? "1" : "0",
      force: force ? "1" : "0",
      _t: String(Date.now()),
    });
    const resp = await fetchWithAbort(`/api/indices?${qs.toString()}`, {}, 7500);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    if (!data.ok) throw new Error(data.error || "國外指數回應為空");
    return data;
  },
};

function renderProviderStatusUI() {
  const ps = STATE.providerStatus;
  const modeBadge = document.getElementById("dsModeBadge");
  const dhBadge = document.getElementById("dhProviderBadge");
  const activeEl = document.getElementById("dsActiveProvider");
  const keyEl = document.getElementById("dsApiKeyStatus");
  const focusEl = document.getElementById("dsFocusStats");
  const checkedEl = document.getElementById("dsLastCheckedAt");
  const fbEl = document.getElementById("dsFallbackNote");

  const mode = ps?.mode || "snapshot_fallback";
  let badgeText = "既有定時資料／快照";
  let badgeClass = "badge badge-gold mono";
  if (mode === "commercial_api") {
    badgeText = "🟢 已連線即時行情 API";
    badgeClass = "badge badge-down mono";
  } else if (mode === "public_live") {
    badgeText = "🔵 既有公開即時行情／定時快照";
    badgeClass = "badge badge-accent mono";
  } else {
    badgeText = "🟠 既有定時資料／快照（備援）";
    badgeClass = "badge badge-gold mono";
  }

  if (modeBadge) {
    modeBadge.textContent = badgeText;
    modeBadge.className = badgeClass;
  }
  if (dhBadge) {
    dhBadge.textContent =
      mode === "commercial_api"
        ? "已連線即時行情 API"
        : mode === "public_live"
        ? "既有公開即時／快照"
        : "既有定時快照";
    dhBadge.className = badgeClass;
  }
  if (activeEl) {
    activeEl.textContent = ps?.activeProvider || STATE.liveSource || "既有定時快照（data/*.json）";
  }
  if (keyEl) {
    if (ps?.commercialConnected) {
      keyEl.textContent = `已設定並連線 ✓（${ps.configuredProvider}）`;
      keyEl.style.color = "#34d399";
    } else if (ps?.apiKeyConfigured || ps?.apiUrlConfigured) {
      keyEl.textContent = "已設定金鑰，目前自動回退既有公開來源";
      keyEl.style.color = "#fbbf24";
    } else {
      keyEl.textContent = "未設定（自動安全回退既有資料來源，不報錯）";
      keyEl.style.color = "#fde68a";
    }
  }
  if (focusEl) {
    const watchCnt = (STATE.watchlist || []).length;
    const ptCnt = (STATE.paperTrades || []).length;
    focusEl.textContent = `聚焦更新：自選 ${watchCnt} 檔 + 模擬 ${ptCnt} 筆 + 當頁標的（免重載 1.8MB 全站檔）`;
  }
  if (checkedEl) {
    checkedEl.textContent = ps?.lastCheckedAt || STATE.liveLastQuoteAt || STATE.summary?.updatedAt || "--";
  }
  if (fbEl) {
    if (ps?.fallbackReason) {
      fbEl.style.display = "block";
      fbEl.textContent = `ℹ️ 回退說明：${ps.fallbackReason}`;
    } else {
      fbEl.style.display = "none";
    }
  }
}

async function refreshStaticSnapshotSilent() {
  try {
    const { summary: freshSum, all: freshAll } = await MarketDataClient.fetchSnapshots();
    if (freshSum && freshSum.taiex) {
      STATE.summary = freshSum;
      STATE.indexQuote = null;
      // Retain displayed prices with a non-live label unless replaced by this snapshot.
      STATE.quoteMeta.forEach((meta, code) => STATE.quoteMeta.set(code, {
        label: "上一筆參考報價 · 非即時", fresh: false, stamp: meta.stamp,
      }));
      STATE.breadthSnapshot = {...freshSum.breadth};
      STATE.liveLastSnapshotAt = Date.now();
      Object.values(freshSum.picks || {}).forEach((arr) =>
        (arr || []).forEach((s) => STATE.stockMap.set(s.code, s))
      );
      (freshSum.smartMoneyPicks || []).forEach((s) => STATE.stockMap.set(s.code, s));
      // Snapshot reload must not paint an older overlay price over a newer live tick.
      if (STATE.lastLivePayload) applyLiveQuotesPayload(STATE.lastLivePayload);
    }
    if (freshAll && Array.isArray(freshAll.stocks) && freshAll.stocks.length) {
      STATE.allStocks = freshAll.stocks;
      STATE.allStocksHealth = freshAll.dataHealth || null;
      STATE.allLoaded = true;
      STATE.allStocksUpdatedAt = freshAll.updatedAt || freshAll.dataHealth?.fullMarketUpdatedAt || freshAll.dataHealth?.updatedAt || STATE.allStocksUpdatedAt;
      STATE.allStocks.forEach((s) => {
        const existing = STATE.stockMap.get(s.code);
        if (existing && existing._livePatched) {
          const liveStamp = STATE.quoteStamp.get(s.code);
          if (!Number.isFinite(liveStamp) || liveStamp >= Date.now() - 20 * 60 * 1000) {
            s.price = existing.price;
            s.change = existing.change;
            s.changePct = existing.changePct;
            if (existing.volLots > 0) s.volLots = existing.volLots;
            s._livePatched = true;
          }
        }
        STATE.stockMap.set(s.code, s);
      });
      if (STATE.lastLivePayload) applyLiveQuotesPayload(STATE.lastLivePayload);
    }
    if (freshSum?.taiex) {
      const snapshotDay = freshSum.dataHealth?.tradeDate;
      const candidates = freshAll?.dataHealth?.tradeDate === snapshotDay ? freshAll.stocks
        : Object.values(freshSum.picks || {}).flat().concat(freshSum.smartMoneyPicks || []);
      const item = candidates?.find(x=>x.code===STATE.ddCode);
      if (STATE.currentView === "deepdive" && item?.price > 0) {
        const p = document.getElementById("ddPrice");
        const c = document.getElementById("ddChange");
        p.textContent = fmtPrice(item.price);
        p.className = `mono ${chgClass(item.changePct)}`;
        c.textContent = `${fmtSignedNum(item.change,2)} (${fmtSignedPct(item.changePct)})`;
        c.className = `mono ${chgClass(item.changePct)}`;
        STATE.quoteMeta.set(STATE.ddCode,{label:`盤後快照 · 交易日 ${snapshotDay || "未確認"} · 非即時`,fresh:false});
      }
    }
    renderDataHealth();
    renderHeaderAndTicker();
    renderResearchHome();
    renderProviderStatusUI();
  } catch {}
}

function flashElement(el, direction = "pulse") {
  if (!el) return;
  const cls =
    direction === "up"
      ? "tick-flash-up"
      : direction === "down"
      ? "tick-flash-down"
      : "tick-flash-pulse";
  el.classList.remove("tick-flash-up", "tick-flash-down", "tick-flash-pulse");
  void el.offsetWidth;
  el.classList.add(cls);
}

function updateLiveControlsUI() {
  const isOn = Number(STATE.liveIntervalMs) > 0;
  const toggleBtn = document.getElementById("liveToggleBtn");
  const sel = document.getElementById("liveIntervalSelect");
  const cdEl = document.getElementById("liveCountdownBadge");
  const dsToggleBtn = document.getElementById("dsAutoToggleBtn");
  const dsSel = document.getElementById("dsIntervalSelect");

  if (toggleBtn) {
    toggleBtn.textContent = isOn ? "自動中" : "已暫停";
    toggleBtn.classList.toggle("off", !isOn);
  }
  if (sel && sel.value !== String(STATE.liveIntervalMs)) {
    sel.value = String(STATE.liveIntervalMs);
  }
  if (dsToggleBtn) {
    dsToggleBtn.textContent = isOn ? "自動更新：開啟中" : "自動更新：已暫停";
    dsToggleBtn.className = isOn ? "btn btn-primary btn-sm" : "btn btn-ghost btn-sm";
  }
  if (dsSel && dsSel.value !== String(STATE.liveIntervalMs)) {
    dsSel.value = String(STATE.liveIntervalMs);
  }
  if (cdEl) {
    cdEl.classList.toggle("paused", !isOn);
    if (!isOn) {
      cdEl.textContent = "手動";
    } else if (STATE.liveFetching) {
      cdEl.textContent = "同步";
    } else if (document.hidden) {
      cdEl.textContent = "待命";
    } else {
      const remSec = Math.max(1, Math.ceil((STATE.liveNextAt - Date.now()) / 1000));
      cdEl.textContent = `${remSec}s`;
    }
  }
}

async function refreshFocusedWatchlistOnly() {
  const statusEl = document.getElementById("dsManualStatus");
  if (statusEl) statusEl.textContent = "正在僅針對自選／重點標的即時查詢...";
  const tseSet = new Set();
  const otcSet = new Set();
  const addC = (code) => {
    const c = String(code || "").trim().toUpperCase();
    if (!/^[0-9A-Z]{4,6}$/.test(c)) return;
    const st = STATE.stockMap.get(c);
    if (st && (st.exchange === "上櫃" || st.market === "上櫃")) otcSet.add(c);
    else tseSet.add(c);
  };
  if (STATE.ddCode) addC(STATE.ddCode);
  (STATE.watchlist || []).forEach(addC);
  (STATE.paperTrades || []).forEach((t) => addC(t.code));
  if (tseSet.size + otcSet.size === 0) {
    ["2330", "2317", "2454", "0050", "00878"].forEach(addC);
  }

  try {
    const data = await MarketDataClient.fetchFocusedQuotes({
      tse: Array.from(tseSet),
      otc: Array.from(otcSet),
      scope: "focus",
      includeGlobal: false,
      force: true,
    });
    if (data.providerStatus) STATE.providerStatus = data.providerStatus;
    applyLiveQuotesPayload(data);
    const shortClock = String(data.fetchedAt || "").slice(11, 19);
    STATE.liveLastQuoteAt = data.fetchedAt || shortClock;
    STATE.liveSource = data.source || "即時行情";
    const updEl = document.getElementById("updatedAtText");
    const sourceLabel = data.dataStatus === "delayed_fallback" ? "延遲備援" : data.dataStatus === "cache_fallback" ? "快取備援" : "行情查詢";
    if (updEl) updEl.textContent = `${sourceLabel} · 抓取 ${shortClock || "時間未回傳"}`;
    renderProviderStatusUI();
    if (statusEl) {
      statusEl.textContent = `${sourceLabel}：${data.quoteCount || 0} 檔 · 抓取 ${shortClock || "時間未回傳"}`;
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `⚠️ 查詢暫時逾時，已保留快取（${err.message}）`;
  }
}

async function refreshLiveQuotes(manual = false) {
  if (STATE.liveFetching) return;
  if (!manual && document.hidden) return;
  STATE.liveFetching = true;
  STATE.liveLastFetchTs = Date.now();
  setLiveStatusUI("syncing", "同步中...", "正在透過統一介面 /api/quotes 取得聚焦即時報價...");
  updateLiveControlsUI();

  const prevTaiex = Number(STATE.summary?.taiex?.price || 0);

  try {
    const { tse, otc } = collectPriorityLiveCodes();
    const data = await MarketDataClient.fetchFocusedQuotes({
      tse,
      otc,
      scope: STATE.currentView === "portfolio" || STATE.currentView === "deepdive" ? "focus" : "screen",
      includeGlobal: STATE.idxIntervalMs <= 0,
      force: manual,
    });

    if (data.providerStatus) STATE.providerStatus = data.providerStatus;
    applyLiveQuotesPayload(data);
    const shortClock = String(data.fetchedAt || "").slice(11, 19) || new Date().toTimeString().slice(0, 8);
    STATE.liveLastQuoteAt = data.fetchedAt || shortClock;
    STATE.liveSource = data.source || "即時行情";

    const updEl = document.getElementById("updatedAtText");
    enforceLiveQuoteFreshness(data);
    STATE.lastLiveStatusPayload = data;
    const ds = data.dataStatus || (data.fallback ? "cache_fallback" : "delayed_fallback");
    const displayedClock = displayedQuoteClock(data);
    if (updEl) {
      updEl.textContent = liveStatusLabel(ds, displayedClock, data);
    }

    // Subtle visual tick confirmation so user sees live movement without refreshing
    const newTaiex = Number(data.taiex?.price || 0);
    const txPriceEl = document.getElementById("taiexPriceBadge");
    if (txPriceEl && newTaiex > 0) {
      const dir = prevTaiex > 0 && newTaiex !== prevTaiex ? (newTaiex > prevTaiex ? "up" : "down") : "pulse";
      flashElement(txPriceEl, dir);
    }
    flashElement(document.getElementById("liveRefreshStatus"), "pulse");

    STATE.liveRetryCount = 0;
    const isComm = data.providerStatus?.mode === "commercial_api";
    const mode = ds === "realtime" ? "live" : "fallback";
    const modeLabel = liveStatusLabel(ds, displayedClock, data);
    const marketNote = data.isMarketOpen ? "盤中交易中" : "非交易時段（最新收盤／全球）";
    const tip =
      `抓取時間：${data.fetchedAt}` +
      `\n成交時間：${data.quoteTime || "--"}（回應 ${data.latencyMs || 0}ms）` +
      `\n資料來源：${data.source}` +
      `\n狀態：${marketNote} · 已同步 ${data.quoteCount || 0} 檔`;
    setLiveStatusUI(mode, modeLabel, tip);
    renderProviderStatusUI();
  } catch (err) {
    console.warn("[LiveRefresh] fallback to cached snapshot:", err.message);
    STATE.liveRetryCount = (STATE.liveRetryCount || 0) + 1;
    const willFastRetry = STATE.liveIntervalMs > 0 && STATE.liveRetryCount <= 2;
    STATE.providerStatus = {
      ...(STATE.providerStatus || {}),
      mode: "snapshot_fallback",
      label: "既有定時資料／快照（備援）",
      fallbackReason: `${err.message}${willFastRetry ? "（4 秒後自動重試）" : ""}`,
      lastCheckedAt: STATE.summary?.updatedAt || "--",
    };
    setLiveStatusUI(
      "fallback",
      willFastRetry ? "逾時重試中" : "快取備援",
      `即時端點暫時無法連線（${err.message}），已保留既有快取資料不中斷。`
    );
    renderProviderStatusUI();
  } finally {
    STATE.liveFetching = false;
    if (STATE.liveIntervalMs > 0) {
      const delayMs =
        STATE.liveRetryCount > 0 && STATE.liveRetryCount <= 2
          ? 4000
          : STATE.liveIntervalMs;
      STATE.liveNextAt = Date.now() + delayMs;
    }
    updateLiveControlsUI();
  }
}

function scheduleLiveRefresh() {
  if (STATE.liveTimer) {
    clearInterval(STATE.liveTimer);
    STATE.liveTimer = null;
  }
  if (STATE.liveCountdownTimer) {
    clearInterval(STATE.liveCountdownTimer);
    STATE.liveCountdownTimer = null;
  }
  const ms = Number(STATE.liveIntervalMs) || 0;
  if (ms <= 0) {
    STATE.liveNextAt = 0;
    setLiveStatusUI("paused", "已暫停", "背景自動刷新已暫停，可隨時切換頻率或點擊右側按鈕手動更新");
    updateLiveControlsUI();
    return;
  }
  STATE.liveLastActiveIntervalMs = ms;
  STATE.liveNextAt = Date.now() + ms;
  updateLiveControlsUI();

  // 1-second countdown heartbeat + 12s anti-freeze watchdog so polling can never stall
  STATE.liveCountdownTimer = setInterval(() => {
    if (STATE.liveIntervalMs <= 0) return;
    if (STATE.liveFetching && Date.now() - STATE.liveLastFetchTs > 12000) {
      console.warn("[LiveRefresh] watchdog unlocked stalled fetch flag");
      STATE.liveFetching = false;
    }
    if (!document.hidden && !STATE.liveFetching && Date.now() >= STATE.liveNextAt) {
      STATE.liveNextAt = Date.now() + STATE.liveIntervalMs;
      refreshLiveQuotes(false);
    }
    updateLiveControlsUI();
  }, 1000);
}

function initLiveRefreshEngine() {
  const saved = localStorage.getItem(STORAGE_LIVE_INTERVAL);
  if (saved != null && ["0", "10000", "15000", "30000"].includes(saved)) {
    STATE.liveIntervalMs = Number(saved);
    if (STATE.liveIntervalMs > 0) STATE.liveLastActiveIntervalMs = STATE.liveIntervalMs;
  } else {
    // Default 15 seconds auto-refresh out of the box
    STATE.liveIntervalMs = 15000;
    STATE.liveLastActiveIntervalMs = 15000;
  }

  const sel = document.getElementById("liveIntervalSelect");
  if (sel) {
    sel.value = String(STATE.liveIntervalMs);
    sel.addEventListener("change", (e) => {
      STATE.liveIntervalMs = Number(e.target.value) || 0;
      if (STATE.liveIntervalMs > 0) STATE.liveLastActiveIntervalMs = STATE.liveIntervalMs;
      localStorage.setItem(STORAGE_LIVE_INTERVAL, String(STATE.liveIntervalMs));
      scheduleLiveRefresh();
      if (STATE.liveIntervalMs > 0) refreshLiveQuotes(false);
    });
  }

  const toggleBtn = document.getElementById("liveToggleBtn");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      if (STATE.liveIntervalMs > 0) {
        STATE.liveLastActiveIntervalMs = STATE.liveIntervalMs;
        STATE.liveIntervalMs = 0;
      } else {
        STATE.liveIntervalMs = STATE.liveLastActiveIntervalMs || 15000;
      }
      localStorage.setItem(STORAGE_LIVE_INTERVAL, String(STATE.liveIntervalMs));
      scheduleLiveRefresh();
      if (STATE.liveIntervalMs > 0) refreshLiveQuotes(true);
    });
  }

  const btn = document.getElementById("liveRefreshNowBtn");
  if (btn) {
    btn.addEventListener("click", () => refreshLiveQuotes(true));
  }

  const handleReturnToPage = () => {
    if (!document.hidden && STATE.liveIntervalMs > 0) {
      if (Date.now() - STATE.liveLastFetchTs > 5000) {
        refreshLiveQuotes(false);
      }
    }
    updateLiveControlsUI();
  };
  document.addEventListener("visibilitychange", handleReturnToPage);
  window.addEventListener("focus", handleReturnToPage);

  // Immediately overlay live quotes once on boot, then start 1-second countdown loop
  scheduleLiveRefresh();
  refreshLiveQuotes(false);

  // Also refresh full-market static snapshots silently every 5 minutes
  if (STATE.snapshotTimer) clearInterval(STATE.snapshotTimer);
  STATE.snapshotTimer = setInterval(async () => {
    if (document.hidden) return;
    await refreshStaticSnapshotSilent();
    if (STATE.liveIntervalMs > 0) refreshLiveQuotes(false);
  }, 5 * 60 * 1000);

  pingIntradayOverlay();
  if (STATE.intradayTickTimer) clearInterval(STATE.intradayTickTimer);
  STATE.intradayTickTimer = setInterval(() => {
    if (document.hidden) {
      renderMarketDateBar();
      return;
    }
    const now = new Date();
    const local = new Date(now.getTime() + 8 * 3600 * 1000);
    const day = local.toISOString().slice(0, 10);
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
    const L = window.AlphaTWLamp;
    const trading = L && L.isTradingDay(day) && minute >= 540 && minute <= 860;
    const dh = STATE.summary?.dataHealth || {};
    const elapsed = Date.now() - (STATE.lastIntradayPingAt || 0);
    const unhealthy = dh.intradayStatus && !["fresh", "closed"].includes(dh.intradayStatus);
    const lag = L ? L.lagMinutes(dh.fullMarketUpdatedAt || "", now) : null;
    if (trading) {
      if (unhealthy || lag == null || lag >= 3 || dh.tradeDate !== day) pingIntradayOverlay();
      else renderMarketDateBar();
    } else if (elapsed >= 10 * 60 * 1000) {
      pingIntradayOverlay();
    }
  }, 30 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pingIntradayOverlay();
  });
}

let intradayPingInFlight = null;
function pingIntradayOverlay() {
  if (intradayPingInFlight) return intradayPingInFlight;
  STATE.lastIntradayPingAt = Date.now();
  intradayPingInFlight = (async () => {
    let failed = false;
    try {
      const response = await fetchWithAbort("/api/intraday-tick", {}, 35000);
      if (!response.ok) failed = true;
    } catch {
      failed = true;
    }
    try {
      await refreshStaticSnapshotSilent();
    } catch {
      failed = true;
    }
    try {
      if (failed && window.AlphaTWLamp?.inTradingHours(new Date())) {
        const dh = STATE.summary?.dataHealth;
        if (dh && !dh.intradayStatus) {
          STATE.summary.dataHealth = { ...dh, intradayStatus: "stale" };
        }
      }
      if (!failed && STATE.liveIntervalMs > 0) refreshLiveQuotes(false);
      renderDataHealth();
      renderMarketDateBar();
      if (STATE.allLoaded && typeof renderScreenerTable === "function") renderScreenerTable();
    } catch {}
    intradayPingInFlight = null;
  })();
  return intradayPingInFlight;
}

/* ---------- Independent Global & Foreign Indices Engine (/api/indices) ---------- */
function setGlobalIndicesStatusUI(mode, text, tooltip) {
  const dot = document.getElementById("idxStatusDot");
  const txt = document.getElementById("idxStatusText");
  const btn = document.getElementById("idxRefreshNowBtn");
  const bar = document.getElementById("globalIndicesBar");
  if (dot) {
    dot.classList.remove("syncing", "fallback", "paused");
    if (mode === "syncing") dot.classList.add("syncing");
    else if (mode === "fallback") dot.classList.add("fallback");
    else if (mode === "paused") dot.classList.add("paused");
  }
  if (txt) {
    txt.textContent = text;
    txt.style.color =
      mode === "live"
        ? "#34d399"
        : mode === "syncing"
        ? "#7dd3fc"
        : mode === "fallback"
        ? "#fbbf24"
        : "#94a3b8";
  }
  if (btn) btn.classList.toggle("spinning", mode === "syncing");
  if (bar && tooltip) bar.title = tooltip;
}

function updateGlobalIndicesControlsUI() {
  const isOn = Number(STATE.idxIntervalMs) > 0;
  const toggleBtn = document.getElementById("idxToggleBtn");
  const sel = document.getElementById("idxIntervalSelect");
  const cdEl = document.getElementById("idxCountdownBadge");
  if (toggleBtn) {
    toggleBtn.textContent = isOn ? "自動中" : "已暫停";
    toggleBtn.classList.toggle("off", !isOn);
  }
  if (sel && sel.value !== String(STATE.idxIntervalMs)) {
    sel.value = String(STATE.idxIntervalMs);
  }
  if (cdEl) {
    cdEl.classList.toggle("paused", !isOn);
    if (!isOn) cdEl.textContent = "手動";
    else if (STATE.idxFetching) cdEl.textContent = "同步";
    else if (document.hidden) cdEl.textContent = "待命";
    else cdEl.textContent = `${Math.max(1, Math.ceil((STATE.idxNextAt - Date.now()) / 1000))}s`;
  }
}

function renderGlobalMacroCards(markets, prevMap = new Map()) {
  const macroEl = document.getElementById("globalMacroGrid");
  if (!macroEl || !Array.isArray(markets) || !markets.length) return;
  macroEl.innerHTML = markets
    .map((g) => {
      const prevP = prevMap.get(g.symbol);
      const flashCls =
        prevP != null && prevP !== g.price ? (g.price > prevP ? "tick-flash-up" : "tick-flash-down") : "";
      const fbBadge = g.fromFallback
        ? `<span style="font-size:9.5px;color:#fbbf24;margin-left:4px;">備援</span>`
        : "";
      return `
      <div class="macro-card">
        <div class="macro-top">
          <span>${escapeHtml(g.name)}${fbBadge}</span>
          <span class="macro-group">${escapeHtml(g.group)}</span>
        </div>
        <div class="macro-price mono ${flashCls}">${fmtNum(g.price, 2)}</div>
        <div class="macro-chg mono ${chgClass(g.changePct)}">
          ${fmtSignedNum(g.change, 2)} (${fmtSignedPct(g.changePct)})
        </div>
        ${g.marketTime ? `<div class="mono text-muted" style="font-size:10px;margin-top:2px;">時間 ${escapeHtml(g.marketTime)}</div>` : ""}
      </div>`;
    })
    .join("");
}

function renderAsiaEuropeStrip(items, prevMap = new Map()) {
  const strip = document.getElementById("asiaEuropeStrip");
  if (!strip) return;
  if (!Array.isArray(items) || !items.length) {
    strip.innerHTML = "";
    return;
  }
  strip.innerHTML = items
    .map((it) => {
      const prevP = prevMap.get(it.symbol);
      const flashCls =
        prevP != null && prevP !== it.price ? (it.price > prevP ? "tick-flash-up" : "tick-flash-down") : "";
      return `
      <div class="asia-eu-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;font-size:11.5px;">
          <span style="font-weight:700;color:#cbd5e1;">${escapeHtml(it.name)}</span>
          <span class="badge badge-muted" style="font-size:9.5px;padding:1px 5px;">${escapeHtml(it.group)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:6px;" class="mono">
          <span class="${flashCls}" style="font-size:14px;font-weight:800;color:#f8fafc;">${fmtNum(it.price, 2)}</span>
          <span class="${chgClass(it.changePct)}" style="font-size:11.5px;font-weight:700;">${fmtSignedPct(it.changePct)}</span>
        </div>
        ${it.marketTime ? `<div class="mono text-muted" style="font-size:9.5px;">${escapeHtml(it.marketTime)}${it.fromFallback ? " · 備援" : ""}</div>` : ""}
      </div>`;
    })
    .join("");
}

function applyGlobalIndicesPayload(data) {
  const s = STATE.summary;
  if (!s || !data) return;

  const prevGlobal = new Map((s.globalMarkets || []).map((g) => [g.symbol, g.price]));
  const prevAe = new Map((STATE.asiaEuropeMarkets || []).map((g) => [g.symbol, g.price]));

  if (Array.isArray(data.globalMarkets) && data.globalMarkets.length) {
    s.globalMarkets = data.globalMarkets;
    renderGlobalMacroCards(s.globalMarkets, prevGlobal);
  }

  if (Array.isArray(data.asiaEuropeMarkets) && data.asiaEuropeMarkets.length) {
    const firstAeLoad = STATE.asiaEuropeMarkets.length === 0;
    STATE.asiaEuropeMarkets = data.asiaEuropeMarkets;
    renderAsiaEuropeStrip(STATE.asiaEuropeMarkets, prevAe);
    if (firstAeLoad) {
      // Rebuild ticker once to include newly loaded Asia/Europe indices, then patch in-place thereafter
      renderHeaderAndTicker();
    }
  }

  // Update VIX in Market Regime banner
  const vixObj = (s.globalMarkets || []).find((g) => g.symbol === "^VIX");
  if (vixObj && s.marketRegime) {
    s.marketRegime.vix = vixObj.price;
    renderMarketRegime();
  }

  // Update US Supply Chain & TSM ADR Premium independently
  if (s.usSupplyChain) {
    if (data.usdTwd && data.usdTwd > 20) s.usSupplyChain.usdTwd = data.usdTwd;
    if (Array.isArray(data.usLeaders) && data.usLeaders.length) {
      const uMap = new Map(data.usLeaders.map((u) => [u.symbol, u]));
      (s.usSupplyChain.usLeaders || []).forEach((u) => {
        const lu = uMap.get(u.symbol);
        if (lu && lu.price > 0) {
          u.price = lu.price;
          u.change = lu.change;
          u.changePct = lu.changePct;
        }
      });
      const liveTsm = uMap.get("TSM");
      if (liveTsm && s.usSupplyChain.tsmAdr) {
        s.usSupplyChain.tsmAdr.usdPrice = liveTsm.price;
        s.usSupplyChain.tsmAdr.changePct = liveTsm.changePct;
      }
    }
    const tsm2330 = STATE.stockMap.get("2330");
    if (tsm2330 && s.usSupplyChain.tsmAdr && s.usSupplyChain.tsmAdr.usdPrice > 0) {
      const fx = s.usSupplyChain.usdTwd || 32.5;
      const equiv = Math.round(((s.usSupplyChain.tsmAdr.usdPrice * fx) / 5) * 10) / 10;
      s.usSupplyChain.tsmAdr.twEquivPrice = equiv;
      s.usSupplyChain.tsmAdr.tw2330Price = tsm2330.price;
      s.usSupplyChain.tsmAdr.premiumPct =
        tsm2330.price > 0 ? Math.round(((equiv / tsm2330.price) - 1) * 10000) / 100 : 0;
    }
    renderUsSupplyChain();
  }

  patchLiveTickerDOM();
}

async function refreshGlobalIndices(manual = false) {
  if (STATE.idxFetching) return;
  if (!manual && document.hidden) return;
  STATE.idxFetching = true;
  STATE.idxLastFetchTs = Date.now();
  setGlobalIndicesStatusUI("syncing", "同步國外大盤指數中...", "獨立向 /api/indices 查詢全球與亞歐指數...");
  updateGlobalIndicesControlsUI();

  try {
    const data = await MarketDataClient.fetchGlobalIndices({ force: manual, includeLeaders: true });
    applyGlobalIndicesPayload(data);

    const shortClock = String(data.fetchedAt || "").slice(11, 19) || new Date().toTimeString().slice(0, 8);
    STATE.idxLastFetchedAt = data.fetchedAt || shortClock;
    STATE.idxDataStatus = data.dataStatus || "live";
    STATE.idxRetryCount = 0;

    const liveRatio = `${data.liveCount ?? 0}/${data.totalCount ?? 13}`;
    const mode = data.dataStatus === "live" ? "live" : "fallback";
    const statusLabel =
      data.dataStatus === "live"
        ? `最新快照 ${shortClock}（${liveRatio} 即時）`
        : data.dataStatus === "partial_fallback"
        ? `部分備援 ${shortClock}（${liveRatio} 即時）`
        : `前次備援 ${shortClock}（快取兜底）`;
    const tip = `最後更新：${data.fetchedAt}\n來源：${data.source}\n回應耗時：${data.latencyMs || 0}ms${data.fromCache ? "（6秒微快取）" : ""}`;
    setGlobalIndicesStatusUI(mode, statusLabel, tip);
    flashElement(document.getElementById("idxStatusText"), "pulse");
  } catch (err) {
    console.warn("[GlobalIndices] fallback to existing cache:", err.message);
    STATE.idxRetryCount = (STATE.idxRetryCount || 0) + 1;
    const willRetry = STATE.idxIntervalMs > 0 && STATE.idxRetryCount <= 2;
    setGlobalIndicesStatusUI(
      "fallback",
      willRetry ? "逾時・4秒後重試（保留前次數據）" : `前次備援（${STATE.idxLastFetchedAt.slice(11, 19) || "靜態快照"}）`,
      `國外指數端點暫時逾時（${err.message}），已保留既有數據不空白。`
    );
  } finally {
    STATE.idxFetching = false;
    if (STATE.idxIntervalMs > 0) {
      const delayMs = STATE.idxRetryCount > 0 && STATE.idxRetryCount <= 2 ? 4000 : STATE.idxIntervalMs;
      STATE.idxNextAt = Date.now() + delayMs;
    }
    updateGlobalIndicesControlsUI();
  }
}

function scheduleGlobalIndicesRefresh() {
  if (STATE.idxTimer) {
    clearInterval(STATE.idxTimer);
    STATE.idxTimer = null;
  }
  const ms = Number(STATE.idxIntervalMs) || 0;
  if (ms <= 0) {
    STATE.idxNextAt = 0;
    setGlobalIndicesStatusUI("paused", "已暫停自動更新", "國外大盤指數自動刷新已暫停，可隨時手動刷新");
    updateGlobalIndicesControlsUI();
    return;
  }
  STATE.idxLastActiveIntervalMs = ms;
  STATE.idxNextAt = Date.now() + ms;
  updateGlobalIndicesControlsUI();

  STATE.idxTimer = setInterval(() => {
    if (STATE.idxIntervalMs <= 0) return;
    if (STATE.idxFetching && Date.now() - STATE.idxLastFetchTs > 11000) {
      STATE.idxFetching = false;
    }
    if (!document.hidden && !STATE.idxFetching && Date.now() >= STATE.idxNextAt) {
      STATE.idxNextAt = Date.now() + STATE.idxIntervalMs;
      refreshGlobalIndices(false);
    }
    updateGlobalIndicesControlsUI();
  }, 1000);
}

function initGlobalIndicesEngine() {
  const saved = localStorage.getItem(STORAGE_IDX_INTERVAL);
  if (saved != null && ["0", "10000", "15000", "30000"].includes(saved)) {
    STATE.idxIntervalMs = Number(saved);
    if (STATE.idxIntervalMs > 0) STATE.idxLastActiveIntervalMs = STATE.idxIntervalMs;
  } else {
    STATE.idxIntervalMs = 15000;
    STATE.idxLastActiveIntervalMs = 15000;
  }

  const sel = document.getElementById("idxIntervalSelect");
  if (sel) {
    sel.value = String(STATE.idxIntervalMs);
    sel.addEventListener("change", (e) => {
      STATE.idxIntervalMs = Number(e.target.value) || 0;
      if (STATE.idxIntervalMs > 0) STATE.idxLastActiveIntervalMs = STATE.idxIntervalMs;
      localStorage.setItem(STORAGE_IDX_INTERVAL, String(STATE.idxIntervalMs));
      scheduleGlobalIndicesRefresh();
      if (STATE.idxIntervalMs > 0) refreshGlobalIndices(false);
    });
  }

  const toggleBtn = document.getElementById("idxToggleBtn");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      if (STATE.idxIntervalMs > 0) {
        STATE.idxLastActiveIntervalMs = STATE.idxIntervalMs;
        STATE.idxIntervalMs = 0;
      } else {
        STATE.idxIntervalMs = STATE.idxLastActiveIntervalMs || 15000;
      }
      localStorage.setItem(STORAGE_IDX_INTERVAL, String(STATE.idxIntervalMs));
      scheduleGlobalIndicesRefresh();
      if (STATE.idxIntervalMs > 0) refreshGlobalIndices(true);
    });
  }

  const btn = document.getElementById("idxRefreshNowBtn");
  if (btn) {
    btn.addEventListener("click", () => refreshGlobalIndices(true));
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && STATE.idxIntervalMs > 0 && Date.now() - STATE.idxLastFetchTs > 5000) {
      refreshGlobalIndices(false);
    }
    updateGlobalIndicesControlsUI();
  });

  scheduleGlobalIndicesRefresh();
  refreshGlobalIndices(false);
}

function renderDataHealth() {
  const dh = STATE.summary?.dataHealth;
  if (!dh) return;

  const marketLamp = window.AlphaTWLamp?.evaluateFreshness
    ? window.AlphaTWLamp.evaluateFreshness({
        now: new Date(), dataHealth: dh,
        fullMarketAt: dh.fullMarketUpdatedAt || dh.updatedAt || "",
        closeLamp: window.AlphaTWLamp.evaluate(dh, new Date()),
      })
    : null;
  const isHealthy = dh.status === "healthy" && (!marketLamp || marketLamp.ok);
  const dot = document.getElementById("dataHealthDot");
  const badge = document.getElementById("dhStatusBadge");
  if (dot) {
    dot.style.background = isHealthy ? "#10b981" : "#f59e0b";
    dot.style.boxShadow = isHealthy ? "0 0 8px #10b981" : "0 0 8px #f59e0b";
  }
  if (badge) {
    badge.textContent = isHealthy ? "全源正常 ✓" : `降級警示 (${(dh.warnings || []).length})`;
    badge.className = `badge mono ${isHealthy ? "badge-down" : "badge-gold"}`;
  }

  const sources = Object.values(dh.sources || {});
  const listEl = document.getElementById("dhSourcesList");
  if (listEl) {
    const warnBanner = (dh.warnings || []).length
      ? `<div style="padding:8px 10px;border-radius:8px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.4);color:#fde68a;margin-bottom:4px;">${dh.warnings.map((w) => `⚠ ${escapeHtml(w)}`).join("<br/>")}</div>`
      : "";
    const coverage = universeSnapshot ? scopeOrder.map(market => {
      const report = universeSnapshot.markets[market];
      if (!report || report.status === "unavailable") return `${market}：名冊未取得`;
      return `${market} ${fmtInt(report.count)}（${escapeHtml(report.asOf || "日期未知")}${report.status === "cache" ? "，快取" : ""}）`;
    }).join(" · ") : "官方公司名冊尚未載入";
    listEl.innerHTML =
      `<div class="research-search-empty">公司名冊：${coverage}<br>ETF 另計；有名冊不代表有行情、財務或法人資料。興櫃不混入上市櫃排名。<br>資料來源：<a href="https://data.gov.tw/dataset/18419" target="_blank" rel="noopener noreferrer">證交所</a>、<a href="https://data.gov.tw/dataset/11747" target="_blank" rel="noopener noreferrer">櫃買中心</a>（政府資料開放授權）</div>` +
      warnBanner +
      sources
        .map(
          (src) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 9px;border-radius:7px;background:rgba(15,23,42,0.72);border:1px solid rgba(30,41,59,0.8);gap:8px;">
            <div>
              ${src.ok ? '<span style="color:#34d399;">✓</span>' : '<span style="color:#f59e0b;">⚠</span>'} ${escapeHtml(src.label)}
              ${src.usedCache ? '<span class="badge badge-gold" style="font-size:9.5px;margin-left:4px;">快取備援</span>' : ""}
              ${src.dataDate || src.sourceTradeDate ? `<div class="mono text-muted" style="font-size:10px;">資料日 ${escapeHtml(src.dataDate || src.sourceTradeDate)}</div>` : ""}
              ${src.note ? `<div class="mono text-muted" style="font-size:10px;">${escapeHtml(src.note)}</div>` : ""}
              ${src.lastSuccessAt ? `<div class="mono text-muted" style="font-size:10px;">最後成功：${escapeHtml(String(src.lastSuccessAt).slice(5, 16))}</div>` : ""}
            </div>
            <span class="mono" style="font-weight:700;color:${src.ok ? "#e2e8f0" : "#fcd34d"};">${fmtInt(src.count)} 筆</span>
          </div>`
        )
        .join("");
  }

  const metaEl = document.getElementById("dhFooterMeta");
  if (metaEl) {
    metaEl.textContent = `NaN/Inf 淨化：${dh.nanSanitizedCount || 0} 筆 · TDCC ${dh.tdccDate || "--"}`;
  }
  const tdEl = document.getElementById("dhTradeDateBadge");
  if (tdEl) {
    tdEl.textContent = `交易日 ${dh.tradeDate || "--"}`;
  }
  renderMarketDateBar();
}

/* ---------- VIEW 1: DASHBOARD ---------- */
function renderDashboard() {
  const s = STATE.summary;
  if (!s) return;

  // 1. Global 8 Macro Cards
  const macroEl = document.getElementById("globalMacroGrid");
  macroEl.innerHTML = (s.globalMarkets || [])
    .map(
      (g) => `
      <div class="macro-card">
        <div class="macro-top">
          <span>${escapeHtml(g.name)}</span>
          <span class="macro-group">${escapeHtml(g.group)}</span>
        </div>
        <div class="macro-price mono">${fmtNum(g.price, 2)}</div>
        <div class="macro-chg mono ${chgClass(g.changePct)}">
          ${fmtSignedNum(g.change, 2)} (${fmtSignedPct(g.changePct)})
        </div>
      </div>`
    )
    .join("");

  // 1.5 Market Regime & Suggested Equity Exposure
  renderMarketRegime();

  // 2. TAIEX Header & Lightweight Chart
  const tx = s.taiex || {};
  const txPriceEl = document.getElementById("taiexPriceBadge");
  const txChgEl = document.getElementById("taiexChgBadge");
  txPriceEl.textContent = fmtNum(tx.price, 2);
  txPriceEl.className = `mono ${chgClass(tx.changePct)}`;
  txChgEl.textContent = `${fmtSignedNum(tx.change, 2)} (${fmtSignedPct(tx.changePct)})`;
  txChgEl.className = `badge mono ${tx.changePct >= 0 ? "badge-up" : "badge-down"}`;

  renderTaiexChart(tx.candles || []);

  // 3. Breadth Thermometer
  const b = s.breadth || {};
  const total = Math.max(b.total || 1, 1);
  const upPct = ((b.up || 0) / total) * 100;
  const flatPct = ((b.flat || 0) / total) * 100;
  const downPct = ((b.down || 0) / total) * 100;

  document.getElementById("breadthUpLabel").textContent = `上漲 ${fmtInt(b.up)} 家`;
  document.getElementById("breadthFlatLabel").textContent = `平盤 ${fmtInt(b.flat)} 家`;
  document.getElementById("breadthDownLabel").textContent = `下跌 ${fmtInt(b.down)} 家`;
  document.getElementById("breadthBarUp").style.width = `${upPct.toFixed(1)}%`;
  document.getElementById("breadthBarFlat").style.width = `${flatPct.toFixed(1)}%`;
  document.getElementById("breadthBarDown").style.width = `${downPct.toFixed(1)}%`;

  const sentEl = document.getElementById("sentimentBadge");
  const upRatio = Number(b.upRatio || 50);
  if (upRatio >= 60) {
    sentEl.textContent = `多方主導 (${upRatio}%)`;
    sentEl.className = "badge badge-up mono";
  } else if (upRatio <= 40) {
    sentEl.textContent = `空方壓抑 (${upRatio}%)`;
    sentEl.className = "badge badge-down mono";
  } else {
    sentEl.textContent = `多空震盪 (${upRatio}%)`;
    sentEl.className = "badge badge-accent mono";
  }

  document.getElementById("statLimitUp").textContent = fmtInt(b.limitUp);
  document.getElementById("statLimitDown").textContent = fmtInt(b.limitDown);
  document.getElementById("statTurnover").textContent = `${fmtNum(b.totalTradeValueBillion, 0)} 億`;
  document.getElementById("statListed").textContent = fmtInt(b.listedCount);
  document.getElementById("statOtc").textContent = fmtInt(b.otcCount);
  document.getElementById("statEtf").textContent = fmtInt(b.etfCount);

  // 4. Dash Top 5 Quick List
  const top5 = (s.picks?.alphaBuy || []).slice(0, 5);
  document.getElementById("dashTop5List").innerHTML = top5
    .map(
      (st) => `
      <div onclick="openStockDeepDive('${st.code}')" style="display:flex;align-items:center;justify-content:space-between;padding:7px 10px;border-radius:8px;background:rgba(10,16,30,0.75);border:1px solid rgba(30,41,59,0.75);cursor:pointer;transition:border-color 0.15s;" onmouseover="this.style.borderColor='rgba(56,189,248,0.45)'" onmouseout="this.style.borderColor='rgba(30,41,59,0.75)'">
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="mono" style="font-weight:700;color:#38bdf8;">${st.code}</span>
          <span style="font-weight:600;">${escapeHtml(st.name)}</span>
          <span class="badge badge-muted" style="font-size:10px;">${escapeHtml(st.sector)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="mono" style="font-weight:700;">${fmtPrice(st.price)}</span>
          <span class="mono ${chgClass(st.changePct)}" style="min-width:58px;text-align:right;font-weight:600;">${fmtSignedPct(st.changePct)}</span>
          <span class="badge badge-up mono">${st.totalScore}分</span>
        </div>
      </div>`
    )
    .join("");

  // 4.5 Four-Pillar Deep Research Hub (Mirrors 08:00 Daily Briefing)
  renderFourPillarsHub();

  // 5. US-TW Supply Chain & TSM ADR Leading Indicator
  renderUsSupplyChain();

  // 6. Sector Heatmap
  const hmEl = document.getElementById("sectorHeatmapGrid");
  hmEl.innerHTML = (s.sectorHeatmap || [])
    .map((sec) => {
      const pct = Number(sec.avgChangePct || 0);
      const intensity = Math.min(0.75, 0.16 + Math.abs(pct) * 0.16);
      const bg =
        pct > 0.05
          ? `rgba(225, 29, 72, ${intensity.toFixed(2)})`
          : pct < -0.05
          ? `rgba(5, 150, 105, ${intensity.toFixed(2)})`
          : `rgba(51, 65, 85, 0.45)`;
      const leaderText = sec.leader
        ? `領漲 ${sec.leader.name} ${fmtSignedPct(sec.leader.changePct)}`
        : "";
      return `
        <div class="heat-tile" style="background:${bg};" onclick="filterScreenerBySector('${escapeHtml(sec.sector)}')">
          <div>
            <div class="heat-name">${escapeHtml(sec.sector)}</div>
            <div class="heat-chg mono">${fmtSignedPct(pct)}</div>
          </div>
          <div class="heat-meta mono">
            <span>比重 ${sec.weightPct}%</span>
            <span>${sec.upCount}紅/${sec.downCount}綠</span>
          </div>
          <div style="font-size:10.5px;color:rgba(241,245,249,0.75);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
            ${escapeHtml(leaderText)}
          </div>
        </div>`;
    })
    .join("");
}

function renderFourPillarsHub() {
  const s = STATE.summary;
  const contentEl = document.getElementById("dashPillarContent");
  const noticeEl = document.getElementById("dashPillarNotice");
  const goBtn = document.getElementById("dashPillarGoFullBtn");
  if (!s || !contentEl) return;

  const rp = s.researchPillars || {};
  const picks = s.picks || {};
  const tab = STATE.dashPillar || "early";

  if (noticeEl) noticeEl.style.display = "none";

  if (tab === "early") {
    const items = (rp.earlyPositioning || picks.hiddenGems || picks.alphaBuy || []).slice(0, 6);
    if (goBtn) {
      goBtn.textContent = "查看完整提早布局與強勢選股 →";
      goBtn.onclick = () => switchView("alpha");
    }
    contentEl.innerHTML = `<div class="grid grid-3" style="gap:10px;">${items
      .map(
        (st) => `
      <div onclick="openStockDeepDive('${st.code}')" style="padding:11px 13px;border-radius:10px;background:rgba(10,16,30,0.82);border:1px solid rgba(51,65,85,0.8);cursor:pointer;display:flex;flex-direction:column;gap:6px;transition:border-color 0.15s;" onmouseover="this.style.borderColor='rgba(56,189,248,0.55)'" onmouseout="this.style.borderColor='rgba(51,65,85,0.8)'">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <div>
            <span class="mono" style="font-weight:800;color:#38bdf8;">${st.code}</span>
            <b style="margin-left:5px;">${escapeHtml(st.name)}</b>
            <span class="badge badge-muted" style="font-size:10px;margin-left:4px;">${escapeHtml(st.sector)}</span>
          </div>
          <span class="badge badge-accent mono">${st.totalScore}分</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;" class="mono">
          <span style="font-size:16px;font-weight:800;">${fmtPrice(st.price)}</span>
          <span class="${chgClass(st.changePct)}" style="font-weight:700;">${fmtSignedPct(st.changePct)}</span>
        </div>
        <div style="font-size:11.5px;color:#cbd5e1;">亮點：${escapeHtml(st.researchHighlight || `YoY ${fmtSignedPct(st.revYoY)} / PE ${fmtNum(st.pe, 1)}x`)}</div>
        ${(st.riskFlags?.length || st.nextExDiv) ? `<div style="display:flex;gap:4px;flex-wrap:wrap;">${renderRiskBadges(st.riskFlags, st.riskDetail, st.nextExDiv)}</div>` : ""}
        <div class="mono" style="font-size:11px;padding:6px 8px;border-radius:7px;background:rgba(15,23,42,0.85);color:#94a3b8;line-height:1.5;">
          分批進場：<b style="color:#7dd3fc;">${escapeHtml(st.defensiveZone || st.buyZone || "--")}</b><br/>
          目標 <b class="text-up">${fmtPrice(st.targetPrice)}</b> ｜ 停損 <b class="text-down">${fmtPrice(st.stopLoss)}</b>
        </div>
      </div>`
      )
      .join("")}</div>`;
    return;
  }

  if (tab === "dividend") {
    const items = (rp.steadyDividend || (picks.dividendVault || []).filter((x) => x.market !== "ETF")).slice(0, 6);
    if (goBtn) {
      goBtn.textContent = "前往穩健存股試算與除權息行事曆 →";
      goBtn.onclick = () => switchView("dividend");
    }
    contentEl.innerHTML = `<div class="grid grid-3" style="gap:10px;">${items
      .map(
        (st) => `
      <div onclick="openStockDeepDive('${st.code}')" style="padding:11px 13px;border-radius:10px;background:rgba(10,16,30,0.82);border:1px solid rgba(51,65,85,0.8);cursor:pointer;display:flex;flex-direction:column;gap:6px;transition:border-color 0.15s;" onmouseover="this.style.borderColor='rgba(245,158,11,0.55)'" onmouseout="this.style.borderColor='rgba(51,65,85,0.8)'">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <div>
            <span class="mono" style="font-weight:800;color:#fbbf24;">${st.code}</span>
            <b style="margin-left:5px;">${escapeHtml(st.name)}</b>
          </div>
          <span class="badge badge-gold mono">息 ${fmtNum(st.yield, 1)}%</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:baseline;" class="mono">
          <span style="font-size:16px;font-weight:800;">${fmtPrice(st.price)}</span>
          <span style="font-size:12px;color:#94a3b8;">PE <b style="color:#e2e8f0;">${fmtNum(st.pe, 1)}x</b> · 預估配息 <b class="text-gold">$${fmtNum(st.estDividend, 2)}</b></span>
        </div>
        <div style="font-size:11.5px;color:#cbd5e1;">防禦亮點：${escapeHtml(st.researchHighlight || `殖利率 ${fmtNum(st.yield, 1)}% / PE ${fmtNum(st.pe, 1)}x`)}</div>
        <div style="font-size:11px;padding:6px 8px;border-radius:7px;background:rgba(15,23,42,0.85);color:#fde68a;">
          🛡️ ${escapeHtml(st.accumulateTip || `建議於 ${st.defensiveZone || "--"} 分批逢回承接`)}
        </div>
      </div>`
      )
      .join("")}</div>`;
    return;
  }

  if (tab === "etf") {
    const mc = (rp.curatedEtfs?.marketCap || (picks.hotEtfs || []).filter((e) => e.etfCategory === "市值型")).slice(0, 4);
    const hd = (rp.curatedEtfs?.highDivStrategy || (picks.hotEtfs || []).filter((e) => e.etfCategory !== "市值型")).slice(0, 4);
    if (goBtn) {
      goBtn.textContent = "查看全部 30 檔熱門 ETF 與現金流試算 →";
      goBtn.onclick = () => {
        STATE.divList = "hotEtfs";
        switchView("dividend");
      };
    }
    const renderEtfRow = (e, badgeCls) => `
      <div onclick="openStockDeepDive('${e.code}')" style="padding:9px 11px;border-radius:9px;background:rgba(10,16,30,0.82);border:1px solid rgba(51,65,85,0.78);cursor:pointer;display:flex;flex-direction:column;gap:4px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <div>
            <span class="mono" style="font-weight:800;color:#38bdf8;">${e.code}</span>
            <b style="margin-left:5px;">${escapeHtml(e.name)}</b>
            <span class="badge ${badgeCls}" style="font-size:10px;margin-left:4px;">${escapeHtml(e.etfCategory || "ETF")}</span>
          </div>
          <div class="mono" style="font-size:12px;">
            <b>${fmtPrice(e.price)}</b>
            <span class="${chgClass(e.changePct)}" style="margin-left:4px;">${fmtSignedPct(e.changePct)}</span>
            <span class="text-gold" style="margin-left:6px;font-weight:700;">息 ${fmtNum(e.yield, 1)}%</span>
          </div>
        </div>
        <div style="font-size:11.5px;color:#cbd5e1;">定位特色：${escapeHtml(e.etfTrait || "多元分散一籃子標的")}</div>
        <div style="font-size:11px;color:#94a3b8;">適合族群：<span style="color:#7dd3fc;">${escapeHtml(e.etfAudience || "長期資產配置族")}</span></div>
      </div>`;

    contentEl.innerHTML = `
      <div class="grid grid-2" style="gap:12px;">
        <div>
          <div style="font-size:12.5px;font-weight:700;color:#7dd3fc;margin-bottom:8px;">📈 市值型 ETF（核心成長・貼近大盤）</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${mc.map((e) => renderEtfRow(e, "badge-accent")).join("")}</div>
        </div>
        <div>
          <div style="font-size:12.5px;font-weight:700;color:#fbbf24;margin-bottom:8px;">💰 高股息／策略型 ETF（領息現金流・主題配置）</div>
          <div style="display:flex;flex-direction:column;gap:8px;">${hd.map((e) => renderEtfRow(e, "badge-gold")).join("")}</div>
        </div>
      </div>`;
    return;
  }

  // tab === "smartmoney"
  const smObj = rp.smartMoneyRadar || {};
  const items = (smObj.items || s.smartMoneyPicks || []).slice(0, 6);
  const tdccDate = smObj.tdccDate || s.dataHealth?.tdccDate || "--";
  if (noticeEl) {
    noticeEl.style.display = "block";
    noticeEl.innerHTML = `ℹ️ <b>資料頻率說明（集保基準日 ${escapeHtml(tdccDate)}）：</b>${escapeHtml(
      smObj.updateNote || "集保股權分散表（TDCC 400張/1,000張大戶與股東人數）為每週定期更新，三大法人與融資融券為每日盤後結算，非盤中即時數據。"
    )}`;
  }
  if (goBtn) {
    goBtn.textContent = "開啟完整大戶提前佈局雷達（30 檔） →";
    goBtn.onclick = () => switchView("smartmoney");
  }
  contentEl.innerHTML = `<div class="grid grid-3" style="gap:10px;">${items
    .map((st) => {
      const m400d = Number(st.major400Delta || 0);
      const hd = Number(st.shareholdersDelta || 0);
      const deltaTag = m400d !== 0 ? ` (${m400d > 0 ? "+" : ""}${m400d.toFixed(2)}%)` : "";
      const holderDelta = hd !== 0 ? ` (${hd > 0 ? "+" : ""}${fmtInt(hd)})` : "";
      const sigBadges = (st.chipSignals || [])
        .slice(0, 2)
        .map((sg) => `<span class="badge badge-up" style="font-size:10px;">${escapeHtml(sg)}</span>`)
        .join(" ");
      return `
      <div onclick="openStockDeepDive('${st.code}')" style="padding:11px 13px;border-radius:10px;background:rgba(10,16,30,0.82);border:1px solid rgba(244,63,94,0.32);cursor:pointer;display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <div>
            <span class="mono" style="font-weight:800;color:#fda4af;">${st.code}</span>
            <b style="margin-left:5px;">${escapeHtml(st.name)}</b>
          </div>
          <span class="mono" style="font-weight:700;">${fmtPrice(st.price)} <span class="${chgClass(st.changePct)}" style="font-size:11.5px;">${fmtSignedPct(st.changePct)}</span></span>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">${sigBadges || '<span class="badge badge-muted" style="font-size:10px;">籌碼集中觀察</span>'}</div>
        <div class="mono" style="font-size:11px;color:#cbd5e1;line-height:1.55;background:rgba(15,23,42,0.85);padding:6px 8px;border-radius:7px;">
          400張大戶 <b class="text-gold">${fmtNum(st.major400Pct, 1)}%${deltaTag}</b> ｜ 千張 <b>${fmtNum(st.major1000Pct, 1)}%</b><br/>
          股東 <b>${fmtInt(st.shareholders)}人${holderDelta}</b> ｜ 法人 <b class="${chgClass(st.instNetLots)}">${st.instNetLots > 0 ? "+" : ""}${fmtInt(st.instNetLots)}張</b> ｜ 融資 <b class="${st.marginDiff < 0 ? "text-down" : "text-up"}">${st.marginDiff > 0 ? "+" : ""}${fmtInt(st.marginDiff)}張</b>
        </div>
      </div>`;
    })
    .join("")}</div>`;
}

function renderMarketRegime() {
  const reg = STATE.summary?.marketRegime;
  if (!reg) return;
  const lv = document.getElementById("dashRegimeLevel");
  const rg = document.getElementById("dashRegimeRange");
  const mt = document.getElementById("dashRegimeMetrics");
  const bar = document.getElementById("dashRegimeBar");
  const gd = document.getElementById("dashRegimeGuidance");

  if (lv) lv.textContent = `${reg.level}（${reg.stance}）`;
  if (rg) rg.textContent = `建議持股 ${reg.suggestedExposureRange}`;
  if (mt) mt.textContent = `MA20 ${fmtNum(reg.taiexMa20, 0)} (乖離 ${fmtSignedPct(reg.bias20Pct)}) · VIX ${fmtNum(reg.vix, 2)}`;
  if (bar) bar.style.width = `${Math.min(100, Math.max(15, reg.suggestedExposurePct || 60))}%`;
  if (gd) gd.textContent = reg.guidance || "";

  const pTxt = document.getElementById("portRegimeText");
  const pBdg = document.getElementById("portRegimeBadge");
  if (pTxt) {
    pTxt.innerHTML = `<b style="color:#7dd3fc;">🧭 目前大盤位階：${escapeHtml(reg.level)}</b>（${escapeHtml(reg.stance)}）— ${escapeHtml(reg.guidance || "")}`;
  }
  if (pBdg) {
    pBdg.textContent = `建議持股 ${reg.suggestedExposureRange}`;
  }

  const bTxt = document.getElementById("builderRegimeText");
  const bBdg = document.getElementById("builderRegimeBadge");
  if (bTxt) {
    bTxt.innerHTML = `<b style="color:#7dd3fc;">🧭 大盤位階參考：${escapeHtml(reg.level)}</b>（VIX ${fmtNum(reg.vix, 2)} · 乖離 ${fmtSignedPct(reg.bias20Pct)}）— ${escapeHtml(reg.guidance || "")}`;
  }
  if (bBdg) {
    bBdg.textContent = `建議持股 ${reg.suggestedExposureRange}`;
  }
}

const TF_LABEL_MAP = {
  "15m": "15分K",
  "60m": "60分K",
  "1d": "日K",
  "1w": "週K",
  "1m": "月K",
};

function setTimeframeButtonsState(containerId, activeTf, disabled = false) {
  document.querySelectorAll(`#${containerId} .tf-btn`).forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tf === activeTf);
    btn.disabled = disabled;
  });
}

async function switchTaiexTimeframe(tf) {
  const statusEl = document.getElementById("taiexTfStatus");
  const legendEl = document.getElementById("taiexLegend");
  const tfLabel = TF_LABEL_MAP[tf] || tf;

  STATE.taiexTf = tf;
  setTimeframeButtonsState("taiexTfTabs", tf, true);

  // Instant path for 1d using already-loaded summary candles
  if (tf === "1d" && Array.isArray(STATE.summary?.taiex?.candles) && STATE.summary.taiex.candles.length) {
    renderTaiexChart(STATE.summary.taiex.candles, { isIntraday: false, timeframeLabel: "日K" });
    setTimeframeButtonsState("taiexTfTabs", "1d", false);
    if (statusEl) {
      statusEl.className = "tf-status-pill mono";
      statusEl.textContent = `日K · 共 ${STATE.summary.taiex.candles.length} 根 · 均線依週期重算`;
    }
    return;
  }

  // 60s client-side cache for snappy timeframe switching
  const cached = STATE.taiexTfCache[tf];
  if (cached && Date.now() - cached.ts < 60000) {
    const eff = cached.effectiveTimeframe || tf;
    STATE.taiexTf = eff;
    renderTaiexChart(cached.candles, {
      isIntraday: cached.isIntraday,
      timeframeLabel: cached.timeframeLabel || tfLabel,
    });
    setTimeframeButtonsState("taiexTfTabs", eff, false);
    if (statusEl) {
      statusEl.className = `tf-status-pill mono${cached.fallbackNotice ? " warn" : ""}`;
      statusEl.textContent = cached.fallbackNotice
        ? `⚠ ${cached.fallbackNotice}`
        : `${cached.timeframeLabel} · 共 ${cached.candles.length} 根 · 均線依週期重算`;
    }
    return;
  }

  if (statusEl) {
    statusEl.className = "tf-status-pill mono";
    statusEl.textContent = `⏳ 載入大盤 ${tfLabel} 資料與均線中...`;
  }
  if (legendEl) {
    legendEl.innerHTML = `<span style="color:#7dd3fc;">正在載入台灣加權指數 ${escapeHtml(tfLabel)}...</span>`;
  }

  try {
    const data = await MarketDataClient.fetchSingleStock({
      code: "^TWII",
      timeframe: tf,
      chartOnly: "1",
    });
    const eff = data.effectiveTimeframe || tf;
    STATE.taiexTf = eff;
    STATE.taiexTfCache[tf] = {
      candles: data.candles || [],
      isIntraday: Boolean(data.isIntraday),
      effectiveTimeframe: eff,
      timeframeLabel: data.timeframeLabel || TF_LABEL_MAP[eff] || eff,
      fallbackNotice: data.fallbackNotice || null,
      ts: Date.now(),
    };
    renderTaiexChart(data.candles || [], {
      isIntraday: Boolean(data.isIntraday),
      timeframeLabel: data.timeframeLabel || TF_LABEL_MAP[eff] || eff,
    });
    setTimeframeButtonsState("taiexTfTabs", eff, false);
    if (statusEl) {
      statusEl.className = `tf-status-pill mono${data.fallbackNotice ? " warn" : ""}`;
      statusEl.textContent = data.fallbackNotice
        ? `⚠ ${data.fallbackNotice}`
        : `${data.timeframeLabel || tfLabel} · 共 ${(data.candles || []).length} 根 · 均線依週期重算`;
    }
  } catch (err) {
    console.warn("[TAIEX TF Switch] fallback to 1d:", err.message);
    STATE.taiexTf = "1d";
    setTimeframeButtonsState("taiexTfTabs", "1d", false);
    if (STATE.summary?.taiex?.candles?.length) {
      renderTaiexChart(STATE.summary.taiex.candles, { isIntraday: false, timeframeLabel: "日K" });
    }
    if (statusEl) {
      statusEl.className = "tf-status-pill mono warn";
      statusEl.textContent = `⚠ ${tfLabel} 暫時無法載入，已自動回退至日K`;
    }
  }
}

function renderTaiexChart(candles, opts = {}) {
  const box = document.getElementById("taiexChartBox");
  const legend = document.getElementById("taiexLegend");
  if (!box || !window.LightweightCharts || !candles.length) return;

  const isIntraday = Boolean(opts.isIntraday);
  const tfLabel = opts.timeframeLabel || TF_LABEL_MAP[STATE.taiexTf] || "日K";

  if (STATE.taiexChart) {
    STATE.taiexChart.remove();
    STATE.taiexChart = null;
  }
  // Keep legend, clear previous canvas
  Array.from(box.children).forEach((ch) => {
    if (ch.id !== "taiexLegend") ch.remove();
  });

  const chart = LightweightCharts.createChart(box, {
    width: box.clientWidth,
    height: box.clientHeight,
    layout: {
      background: { type: "solid", color: "transparent" },
      textColor: "#94a3b8",
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: 11,
    },
    grid: {
      vertLines: { color: "rgba(30, 41, 59, 0.55)" },
      horzLines: { color: "rgba(30, 41, 59, 0.55)" },
    },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    rightPriceScale: { borderColor: "rgba(30, 41, 59, 0.9)" },
    timeScale: {
      borderColor: "rgba(30, 41, 59, 0.9)",
      timeVisible: isIntraday,
      secondsVisible: false,
    },
  });

  const candleSeries = chart.addCandlestickSeries({
    upColor: "#f43f5e",
    downColor: "#10b981",
    borderUpColor: "#f43f5e",
    borderDownColor: "#10b981",
    wickUpColor: "#f43f5e",
    wickDownColor: "#10b981",
  });
  candleSeries.setData(
    candles.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    }))
  );

  const volSeries = chart.addHistogramSeries({
    priceFormat: { type: "volume" },
    priceScaleId: "",
  });
  volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
  volSeries.setData(
    candles.map((c) => ({
      time: c.time,
      value: c.volume || 0,
      color: c.close >= c.open ? "rgba(244,63,94,0.38)" : "rgba(16,185,129,0.38)",
    }))
  );

  const addMa = (key, color) => {
    const s = chart.addLineSeries({
      color,
      lineWidth: 1.5,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    s.setData(candles.filter((c) => c[key] != null).map((c) => ({ time: c.time, value: c[key] })));
    return s;
  };
  addMa("ma5", "#f59e0b");
  addMa("ma20", "#38bdf8");
  addMa("ma60", "#a855f7");

  const candleByTime = new Map(candles.map((c) => [c.time, c]));
  const showLegend = (c) => {
    if (!c) return;
    const tLabel = c.label || c.time;
    legend.innerHTML = `
      <span class="badge badge-accent" style="font-size:10px;padding:1px 5px;">${escapeHtml(tfLabel)}</span>
      <span style="color:#cbd5e1;">${escapeHtml(String(tLabel))}</span>
      <span>開 <b>${fmtNum(c.open, 1)}</b></span>
      <span>高 <b class="text-up">${fmtNum(c.high, 1)}</b></span>
      <span>低 <b class="text-down">${fmtNum(c.low, 1)}</b></span>
      <span>收 <b>${fmtNum(c.close, 1)}</b></span>
      <span style="color:#f59e0b;">MA5 ${c.ma5 ? fmtNum(c.ma5, 1) : "--"}</span>
      <span style="color:#38bdf8;">MA20 ${c.ma20 ? fmtNum(c.ma20, 1) : "--"}</span>
      <span style="color:#d8b4fe;">MA60 ${c.ma60 ? fmtNum(c.ma60, 1) : "--"}</span>
    `;
  };
  showLegend(candles[candles.length - 1]);

  chart.subscribeCrosshairMove((param) => {
    if (param && param.time != null && candleByTime.has(param.time)) {
      showLegend(candleByTime.get(param.time));
    } else {
      showLegend(candles[candles.length - 1]);
    }
  });

  chart.timeScale().fitContent();
  STATE.taiexChart = chart;
  STATE.taiexCandleSeries = candleSeries;
  STATE.taiexShowLegend = showLegend;
  new ResizeObserver(() => {
    if (STATE.taiexChart && box.clientWidth > 0) {
      STATE.taiexChart.applyOptions({ width: box.clientWidth, height: box.clientHeight });
    }
  }).observe(box);
}

function renderUsSupplyChain() {
  const sc = STATE.summary?.usSupplyChain;
  if (!sc) return;

  const adr = sc.tsmAdr || {};
  const prem = Number(adr.premiumPct || 0);
  const pill = document.getElementById("adrPremiumPill");
  pill.textContent = `TSM ADR ${prem >= 0 ? "溢價" : "折價"} ${fmtSignedPct(prem)}`;
  pill.className = `badge mono ${prem >= 0 ? "badge-up" : "badge-down"}`;

  const heroEl = document.getElementById("tsmAdrHero");
  heroEl.innerHTML = `
    <div>
      <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;">台積電 ADR 先行換算指標（1 ADR = 5 股台積電）</div>
      <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;">
        <span class="mono" style="font-size:24px;font-weight:800;color:#fff;">$${fmtNum(adr.usdPrice, 2)}</span>
        <span class="mono ${chgClass(adr.changePct)}" style="font-size:14px;font-weight:700;">${fmtSignedPct(adr.changePct)}</span>
        <span class="badge badge-muted mono">USD/TWD ${fmtNum(adr.usdTwd, 2)}</span>
      </div>
      <div style="font-size:12px;color:var(--text-secondary);margin-top:6px;">
        ${prem >= 3 ? "🔥 ADR 顯著正溢價，台積電與半導體權值股具強勁開盤支撐動能。" : prem >= 0 ? "📈 ADR 維持溫和正溢價，有利台股電子權值偏多表態。" : "🛡 ADR 呈現折價，短線須留意權值股獲利了結賣壓。"}
      </div>
    </div>
    <div class="grid grid-3" style="gap:10px;">
      <div class="stat-box">
        <div class="stat-label">ADR 折合台股價</div>
        <div class="stat-val mono text-accent">${fmtNum(adr.twEquivPrice, 1)} 元</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">台積電 (2330) 現貨</div>
        <div class="stat-val mono" style="cursor:pointer;" onclick="openStockDeepDive('2330')">${fmtNum(adr.tw2330Price, 1)} 元</div>
      </div>
      <div class="stat-box" style="border-color:${prem >= 0 ? "rgba(244,63,94,0.45)" : "rgba(16,185,129,0.45)"};">
        <div class="stat-label">台美折溢價率</div>
        <div class="stat-val mono ${chgClass(prem)}">${fmtSignedPct(prem)}</div>
      </div>
    </div>
  `;

  // 7 US Tech Leaders Strip
  document.getElementById("usChainStrip").innerHTML = (sc.usLeaders || [])
    .map(
      (u) => `
      <div class="macro-card" style="padding:9px 10px;">
        <div class="macro-top">
          <span class="mono" style="font-weight:700;color:#7dd3fc;">${escapeHtml(u.symbol)}</span>
          <span style="font-size:10px;color:var(--text-muted);">${escapeHtml(u.name.split(" ")[0])}</span>
        </div>
        <div class="macro-price mono" style="font-size:14px;">$${fmtNum(u.price, 2)}</div>
        <div class="macro-chg mono ${chgClass(u.changePct)}">${fmtSignedPct(u.changePct)}</div>
      </div>`
    )
    .join("");

  // 6 US-TW Supply Chain Themes
  document.getElementById("supplyThemesGrid").innerHTML = (sc.themes || [])
    .map((th) => {
      const dirClass =
        th.direction === "強勢順風"
          ? "badge-up"
          : th.direction === "溫和偏多"
          ? "badge-gold"
          : th.direction === "逆風承壓"
          ? "badge-down"
          : "badge-muted";
      const driversHtml = (th.drivers || [])
        .map((d) => `<span class="mono ${chgClass(d.changePct)}" style="font-size:11px;">${d.symbol} ${fmtSignedPct(d.changePct)}</span>`)
        .join(" · ");
      const stocksHtml = (th.stocks || [])
        .map(
          (st) => `
          <span class="theme-stock-pill" onclick="openStockDeepDive('${st.code}')">
            <span class="mono" style="color:#38bdf8;font-weight:700;">${st.code}</span>
            <span>${escapeHtml(st.name)}</span>
            <span class="mono ${chgClass(st.changePct)}" style="font-weight:600;">${fmtSignedPct(st.changePct)}</span>
          </span>`
        )
        .join("");
      return `
        <div class="theme-card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span style="font-size:14px;font-weight:700;">${escapeHtml(th.name)}</span>
            <span class="badge ${dirClass}">${escapeHtml(th.direction)} (${fmtSignedPct(th.usAvgPct)})</span>
          </div>
          <div style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(th.desc)}</div>
          <div>${driversHtml}</div>
          <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:2px;">${stocksHtml}</div>
        </div>`;
    })
    .join("");
}

function filterScreenerBySector(sector) {
  switchView("screener");
  loadAllStocks().then(() => {
  const sel = document.getElementById("scrSector");
  if (sel) {
    sel.value = sector;
    document.getElementById("scrMarket").value = "ALL";
    STATE.scrPage = 1;
    renderScreenerTable();
  }
  });
}

/* ---------- SMART MONEY RADAR & NOTIFICATION BELL ---------- */
function chipSignalClass(sig) {
  if (sig.includes("散戶退場")) return "signal-chip-sm signal-chip-clean";
  if (sig.includes("大戶") || sig.includes("鎖碼")) return "signal-chip-sm signal-chip-whale";
  return "signal-chip-sm";
}

function renderNotificationBell() {
  const picks = STATE.summary?.smartMoneyPicks || [];
  const stats = STATE.summary?.smartMoneyStats || {};
  const customTriggers = collectTriggeredAlerts();
  const totalBadge = picks.length + customTriggers.length;
  document.getElementById("notifBellCount").textContent = String(totalBadge);
  document.getElementById("navSmartCount").textContent = String(picks.length);
  document.getElementById("bellTdccBadge").textContent = stats.tdccDate ? `TDCC ${stats.tdccDate}` : "LIVE";

  const listEl = document.getElementById("bellAlertList");
  if (!picks.length && !customTriggers.length) {
    listEl.innerHTML = `<div class="text-muted" style="padding:18px;text-align:center;">今日暫無異動標的</div>`;
    return;
  }

  const triggerHtml = customTriggers
    .map(
      (t) => `
      <div class="bell-alert-item" style="border-color:rgba(245,158,11,0.55);background:rgba(245,158,11,0.09);" onclick="openStockDeepDive('${t.code}')">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span style="font-weight:800;color:#fde68a;font-size:12.5px;">${escapeHtml(t.title)}</span>
          <span class="mono" style="font-weight:700;">現價 ${fmtPrice(t.price)}</span>
        </div>
        <div style="font-size:11.5px;color:#e2e8f0;margin-top:3px;">${escapeHtml(t.detail)}</div>
      </div>`
    )
    .join("");

  const smartHtml = picks
    .slice(0, 6)
    .map((s) => {
      const instSign = s.instNetLots > 0 ? "+" : "";
      const mrgSign = s.marginDiff > 0 ? "+" : "";
      return `
        <div class="bell-alert-item" onclick="openStockDeepDive('${s.code}')">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div>
              <span class="mono" style="font-weight:800;color:#38bdf8;">${s.code}</span>
              <span style="font-weight:700;margin-left:5px;">${escapeHtml(s.name)}</span>
              <span class="badge badge-muted" style="font-size:10px;margin-left:4px;">${escapeHtml(s.stage || "低位階")}</span>
            </div>
            <div class="mono" style="text-align:right;">
              <span style="font-weight:700;">${fmtPrice(s.price)}</span>
              <span class="${chgClass(s.changePct)}" style="font-size:11.5px;margin-left:4px;">${fmtSignedPct(s.changePct)}</span>
            </div>
          </div>
          <div class="mono" style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-secondary);margin-top:5px;">
            <span>大戶 <b class="text-gold">${fmtNum(s.major400Pct, 1)}%</b></span>
            <span>法人 <b class="${chgClass(s.instNetLots)}">${instSign}${fmtInt(s.instNetLots)}張</b></span>
            <span>融資 <b class="${s.marginDiff < 0 ? "text-down" : "text-up"}">${mrgSign}${fmtInt(s.marginDiff)}張</b></span>
            <span>20日 <b class="${chgClass(s.ret20d)}">${fmtSignedPct(s.ret20d)}</b></span>
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px;">
            ${(s.chipSignals || []).slice(0, 3).map((sig) => `<span class="${chipSignalClass(sig)}">${escapeHtml(sig)}</span>`).join("")}
          </div>
        </div>`;
    })
    .join("");

  listEl.innerHTML = triggerHtml + smartHtml;
}

function renderChipRanks() {
  const streakEl = document.getElementById("instStreakList");
  const marginEl = document.getElementById("marginDropList");
  if (!streakEl || !marginEl || !window.RetailNotes) return;
  const stocks = STATE.allStocks.length ? STATE.allStocks : [...STATE.stockMap.values()];
  const history = STATE.screenHistory;
  const streaks = history ? RetailNotes.rankInstStreaks(history, stocks, 8) : [];
  const drops = RetailNotes.rankMarginDrops(stocks, 8);
  const row = (item, detail) => `<li><button type="button" onclick="openStockDeepDive('${item.code}')"><span class="mono">${item.code}</span><span class="name">${escapeHtml(item.name)}</span><span class="mono">${detail}</span></button></li>`;
  streakEl.innerHTML = streaks.length
    ? streaks.map((item) => row(item, `${item.side} ${item.days} 天`)).join("")
    : `<li class="text-muted">法人連續買超的歷史還沒載入。</li>`;
  marginEl.innerHTML = drops.length
    ? drops.map((item) => row(item, `${fmtInt(item.marginDiff)} 張`)).join("")
    : `<li class="text-muted">目前沒有成交夠多、融資又減少的股票。</li>`;
}

function ensureChipRanks() {
  if (!document.getElementById("instStreakList")) return;
  const ready = STATE.allLoaded ? Promise.resolve() : loadAllStocks();
  const history = STATE.screenHistory
    ? Promise.resolve(STATE.screenHistory)
    : fetch("/data/screen_history.json", { cache: "no-store" }).then((response) => response.json()).then((data) => {
      STATE.screenHistory = data;
      return data;
    }).catch(() => null);
  Promise.all([ready, history]).then(() => renderChipRanks()).catch(() => renderChipRanks());
}

function renderSmartMoneyView() {
  if (!STATE.summary) return;
  ensureChipRanks();
  const allPicks = STATE.summary.smartMoneyPicks || [];
  const stats = STATE.summary.smartMoneyStats || {};

  document.getElementById("smTdccDateBadge").textContent = `TDCC 集保基準日：${stats.tdccDate || "--"}`;
  document.getElementById("smKpiQualified").textContent = `${fmtInt(stats.qualifiedCount || allPicks.length)} 檔`;
  document.getElementById("smKpiScanned").textContent = `全市場掃描普通股 ${fmtInt(stats.scannedCount || 0)} 檔（近20日漲幅 ≤ 10%）`;
  document.getElementById("smKpiAvg400").textContent = `${fmtNum(stats.avgMajor400Pct || 0, 1)}%`;
  document.getElementById("smKpiInstAccum").textContent = `${fmtInt(stats.instAccumCount || 0)} 檔`;
  document.getElementById("smKpiRetailExit").textContent = `${fmtInt(stats.retailExitCount || 0)} 檔`;

  const list =
    STATE.smFilter === "ALL"
      ? allPicks
      : allPicks.filter((s) => (s.chipSignals || []).includes(STATE.smFilter));

  document.getElementById("smTableTitle").textContent =
    STATE.smFilter === "ALL"
      ? `大戶提前佈局雷達完整名單（共 ${list.length} 檔）`
      : `訊號篩選「${STATE.smFilter}」（共 ${list.length} 檔）`;

  // Top 6 Spotlight Radar Cards
  const cardsEl = document.getElementById("smCardsGrid");
  if (!list.length) {
    cardsEl.innerHTML = `<div class="card" style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:26px;">此訊號條件下目前無符合標的，請切換其他訊號頁籤。</div>`;
  } else {
    cardsEl.innerHTML = list
      .slice(0, 6)
      .map((s) => {
        const m400 = Math.min(100, Number(s.major400Pct) || 0);
        const m1000 = Math.min(100, Number(s.major1000Pct) || 0);
        const instSign = s.instNetLots > 0 ? "+" : "";
        const mrgSign = s.marginDiff > 0 ? "+" : "";
        return `
          <div class="pick-card" onclick="openStockDeepDive('${s.code}')">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
              <div>
                <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                  <span class="mono" style="font-size:14px;font-weight:800;color:#38bdf8;">${s.code}</span>
                  <span style="font-size:15.5px;font-weight:700;">${escapeHtml(s.name)}</span>
                  <span class="badge badge-muted" style="font-size:10px;">${escapeHtml(s.market)}</span>
                  <span class="badge badge-accent" style="font-size:10px;">${escapeHtml(s.stage || "低位階")}</span>
                </div>
                <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${escapeHtml(s.sector)} · 股東 ${fmtInt(s.shareholders)} 人</div>
                <div style="display:flex;align-items:baseline;gap:8px;margin-top:6px;">
                  <span class="mono" style="font-size:20px;font-weight:800;">${fmtPrice(s.price)}</span>
                  <span class="mono ${chgClass(s.changePct)}" style="font-size:12.5px;font-weight:700;">${fmtSignedPct(s.changePct)}</span>
                </div>
              </div>
              ${renderScoreRing(s.smartMoneyScore)}
            </div>

            <div style="display:flex;flex-wrap:wrap;gap:5px;">
              ${(s.chipSignals || []).map((sig) => `<span class="${chipSignalClass(sig)}">${escapeHtml(sig)}</span>`).join("")}
            </div>

            <!-- TDCC Whale Bar -->
            <div style="background:rgba(7,11,20,0.65);border:1px solid rgba(30,41,59,0.75);border-radius:8px;padding:8px 9px;">
              <div class="mono" style="display:flex;justify-content:space-between;font-size:11px;">
                <span>400張+大戶 <b class="text-accent">${fmtNum(m400, 1)}%</b></span>
                <span>千張大戶 <b class="text-gold">${fmtNum(m1000, 1)}%</b></span>
              </div>
              <div class="whale-bar-track">
                <div class="whale-bar-400" style="width:${m400.toFixed(1)}%;"></div>
                <div class="whale-bar-1000" style="width:${m1000.toFixed(1)}%;"></div>
              </div>
            </div>

            <details class="research-card" onclick="event.stopPropagation()"><summary>為何入選／反證</summary>${researchEvidence(s,STATE.alphaTab)}</details>
          <div class="pick-metrics mono">
              <div>
                <div class="pick-m-label">三大法人 (佔量)</div>
                <div class="pick-m-val ${chgClass(s.instNetLots)}">${instSign}${fmtInt(s.instNetLots)}張 <span style="font-size:10px;opacity:0.85;">(${fmtNum(s.instVolRatio, 0)}%)</span></div>
              </div>
              <div>
                <div class="pick-m-label">融資增減</div>
                <div class="pick-m-val ${s.marginDiff < 0 ? "text-down" : "text-up"}">${mrgSign}${fmtInt(s.marginDiff)} 張</div>
              </div>
              <div>
                <div class="pick-m-label">近20日漲幅</div>
                <div class="pick-m-val ${chgClass(s.ret20d)}">${fmtSignedPct(s.ret20d)}</div>
              </div>
            </div>

            <div class="pick-plan mono">
              <span>建議卡位區間 <b class="text-accent">${escapeHtml(s.entryZone || "--")}</b></span>
              <span class="text-muted">位階 <b>${fmtNum(s.pos20Pct, 0)}%</b></span>
            </div>
          </div>`;
      })
      .join("");
  }

  // Full Smart Money Table
  const tbody = document.getElementById("smTableBody");
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="11" class="center" style="padding:28px;color:var(--text-muted);">無符合條件標的</td></tr>`;
    return;
  }
  tbody.innerHTML = list
    .map((s) => {
      const instSign = s.instNetLots > 0 ? "+" : "";
      const mrgSign = s.marginDiff > 0 ? "+" : "";
      return `
        <tr onclick="openStockDeepDive('${s.code}')">
          <td class="center">
            <button class="star-btn ${isStarred(s.code) ? "starred" : ""}" onclick="toggleWatchlist('${s.code}', event)">★</button>
          </td>
          <td class="left">
            <span class="mono" style="font-weight:700;color:#38bdf8;">${s.code}</span>
            <span style="font-weight:600;margin-left:6px;">${escapeHtml(s.name)}</span>
            <div style="margin-top:3px;display:flex;gap:4px;flex-wrap:wrap;">
              ${(s.chipSignals || []).slice(0, 3).map((sig) => `<span class="${chipSignalClass(sig)}" style="font-size:9.5px;padding:1px 5px;">${escapeHtml(sig)}</span>`).join("")}
            </div>
          </td>
          <td class="left">
            <span class="badge badge-muted">${escapeHtml(s.market)}</span>
            <span style="font-size:12px;color:var(--text-secondary);margin-left:4px;">${escapeHtml(s.sector)}</span>
          </td>
          <td class="mono">
            <div style="font-weight:700;">${fmtPrice(s.price)}</div>
            <div class="${chgClass(s.changePct)}" style="font-size:11px;">${fmtSignedPct(s.changePct)}</div>
          </td>
          <td class="mono">
            <div class="${chgClass(s.ret20d)}" style="font-weight:700;">${fmtSignedPct(s.ret20d)}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(s.stage || "--")} (${fmtNum(s.pos20Pct, 0)}%)</div>
          </td>
          <td class="mono">
            <div class="text-gold" style="font-weight:700;">${fmtNum(s.major400Pct, 1)}%</div>
            <div style="font-size:11px;color:var(--text-muted);">千張 ${fmtNum(s.major1000Pct, 1)}%</div>
          </td>
          <td class="mono">${fmtInt(s.shareholders)}</td>
          <td class="mono">
            <div class="${chgClass(s.instNetLots)}" style="font-weight:700;">${instSign}${fmtInt(s.instNetLots)} 張</div>
            <div style="font-size:11px;color:var(--text-muted);">佔量 ${fmtNum(s.instVolRatio, 1)}%</div>
          </td>
          <td class="mono ${s.marginDiff < 0 ? "text-down" : "text-up"}" style="font-weight:700;">${mrgSign}${fmtInt(s.marginDiff)} 張</td>
          <td class="mono text-accent" style="font-weight:600;">${escapeHtml(s.entryZone || "--")}</td>
          <td class="mono"><span class="rating-pill rating-strong">${s.smartMoneyScore}</span></td>
        </tr>`;
    })
    .join("");
}

/* ---------- VIEW 2: ALPHA PICKS ---------- */
function renderScoreRing(score) {
  const r = 21;
  const circ = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, Number(score) || 0));
  const offset = circ * (1 - pct / 100);
  const col = scoreColor(pct);
  return `
    <div class="score-ring-wrap">
      <svg width="52" height="52" viewBox="0 0 52 52" style="transform:rotate(-90deg);">
        <circle cx="26" cy="26" r="${r}" fill="none" stroke="rgba(30,41,59,0.9)" stroke-width="4.5"></circle>
        <circle cx="26" cy="26" r="${r}" fill="none" stroke="${col}" stroke-width="4.5" stroke-linecap="round"
          stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"></circle>
      </svg>
      <div class="score-ring-val" style="color:${col};">${pct.toFixed(0)}</div>
    </div>`;
}

const SCREEN_PRESET_KEYS = {
  potential: ["excludeLandmines", "revenueGrowth", "trendUp", "noChase", "instStreak"],
  quality: ["excludeLandmines", "revenueGrowth", "trendUp", "noChase", "profitQuality"],
};
const FILTER_BADGE = {
  excludeLandmines: "排除地雷",
  revenueGrowth: "營收連增",
  trendUp: "趨勢向上",
  noChase: "不追高",
  instStreak: "法人連買",
  profitQuality: "獲利穩",
};

function passedBadges(stock) {
  if (!(STATE.screenFilters || []).length) return "";
  return (stock.screenPassed || [])
    .filter((key) => FILTER_BADGE[key])
    .map((key) => `<span class="badge badge-accent screen-pass">${FILTER_BADGE[key]}</span>`)
    .join("");
}

function taipeiParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", hourCycle: "h23", weekday: "short",
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return { year: get("year"), month: get("month"), day: get("day"), hour: Number(get("hour")), weekday: get("weekday") };
}

function expectedTradeDate(now = new Date()) {
  if (window.AlphaTWLamp) return window.AlphaTWLamp.expectedTradeDate(now);   // LAMP_1213：含休市日、18:00 前以前一營業日為準
  const parts = taipeiParts(now);
  const cursor = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  if (parts.hour < 15 || parts.weekday === "Sat" || parts.weekday === "Sun") cursor.setUTCDate(cursor.getUTCDate() - 1);
  while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6) cursor.setUTCDate(cursor.getUTCDate() - 1);
  return cursor.toISOString().slice(0, 10);
}

function renderMarketDateBar() {
  const dh = STATE.summary?.dataHealth;
  const tradeEl = document.getElementById("marketTradeDateText");
  const sourceEl = document.getElementById("sourceDateLine");
  const banner = document.getElementById("staleDataBanner");
  if (!dh || !tradeEl || !sourceEl || !banner) return;
  const sources = dh.sources || {};
  const dateOf = (key) => sources[key]?.dataDate || sources[key]?.sourceTradeDate || "";
  const lampEl = document.getElementById("dataLamp");   // LAMP_1213
  const closeLamp = window.AlphaTWLamp ? window.AlphaTWLamp.evaluate(dh, new Date()) : null;
  const live = STATE.liveSession;
  const fullMarketAt = dh.fullMarketUpdatedAt || STATE.allStocksUpdatedAt || dh.updatedAt || "";
  const liveAt = (live && live.time) ? `${live.date || ""} ${live.time}`.trim() : (STATE.liveLastQuoteAt || "");
  const lamp = window.AlphaTWLamp?.evaluateFreshness
    ? window.AlphaTWLamp.evaluateFreshness({
        now: new Date(),
        fullMarketAt,
        liveAt,
        closeLamp,
        dataHealth: dh,
      })
    : closeLamp;
  const allHealth = STATE.allLoaded ? STATE.allStocksHealth : null;
  const allLamp = allHealth && window.AlphaTWLamp?.evaluateFreshness
    ? window.AlphaTWLamp.evaluateFreshness({
        now: new Date(), dataHealth: allHealth,
        fullMarketAt: allHealth.fullMarketUpdatedAt || allHealth.updatedAt || "",
        liveAt, closeLamp: window.AlphaTWLamp.evaluate(allHealth, new Date()),
      })
    : null;
  const shownLamp = lamp && lamp.ok === false ? lamp : (allLamp && !allLamp.ok ? allLamp : lamp);
  if (lampEl && shownLamp) {
    lampEl.hidden = false;
    lampEl.className = "data-lamp " + (shownLamp.tone || (shownLamp.ok ? "ok" : "bad"));
    lampEl.textContent = shownLamp.label;
    lampEl.title = shownLamp.title;
    lampEl.setAttribute("aria-label", shownLamp.label + "：" + shownLamp.title);
  }
  const taipeiToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const tradeDay = (live && live.date === taipeiToday && live.date) || dh.tradeDate || "--";
  tradeEl.innerHTML = `交易日 <strong>${escapeHtml(tradeDay)}</strong>`;
  const expected = expectedTradeDate();
  // 2026-12-15：與資料燈號同一套判斷——盤後同步補滿全市場時，落後的來源日期視為已補到 tradeDate
  const lampSync = window.AlphaTWLamp && window.AlphaTWLamp.overlayCoversMarket
    && window.AlphaTWLamp.overlayCoversMarket(Number(dh.intradaySyncedCount || 0), Number(dh.totalSecurities || 0));
  const syncedDate = lampSync ? (dh.tradeDate || "") : "";
  const effDate = (key) => { const d = dateOf(key); return syncedDate && d && syncedDate > d ? syncedDate : d; };
  const bits = [
    ["上市", effDate("twseQuotes")],
    ["上櫃", effDate("tpexQuotes")],
    ["集保", dh.tdccDate || dateOf("tdccDispersion")],
    ["月營收", dateOf("twseRevenue")],
    ["季報", dateOf("fundamentals")],
    ["法人", dateOf("instFlow")],
  ].filter((item) => item[1]).map(([label, value]) => `${label} ${value}`);
  const compactDates = window.AlphaTWLamp?.compactSourceDates
    ? window.AlphaTWLamp.compactSourceDates([
        ["上市", effDate("twseQuotes")],
        ["上櫃", effDate("tpexQuotes")],
        ["集保", dh.tdccDate || dateOf("tdccDispersion")],
        ["月營收", dateOf("twseRevenue")],
        ["季報", dateOf("fundamentals")],
        ["法人", dateOf("instFlow")],
      ])
    : bits.join(" · ");
  sourceEl.textContent = compactDates || "各來源日期尚未標記";
  sourceEl.title = bits.join(" · ") || sourceEl.textContent;
  const official = ["twseQuotes", "tpexQuotes"].map(effDate).filter(Boolean).sort();
  const oldest = official[0] || dh.tradeDate;
  const stale = Boolean(oldest && expected && oldest < expected);
  const twseDate = effDate("twseQuotes");
  const tpexDate = effDate("tpexQuotes");
  const split = twseDate && tpexDate && twseDate !== tpexDate;
  const intradayStale = Boolean(shownLamp && shownLamp.ok === false);
  banner.hidden = !(stale || split || intradayStale);
  if (intradayStale && !stale && !split) banner.textContent = shownLamp.label + "：" + shownLamp.title;
  else if (split && stale) banner.textContent = `上市收盤還是 ${twseDate}，上櫃已是 ${tpexDate}，還沒齊到 ${expected}。`;
  else if (split) banner.textContent = `上市收盤是 ${twseDate}，上櫃是 ${tpexDate}，兩邊日期不一樣。`;
  else banner.textContent = stale ? `收盤資料還停在 ${oldest}，尚未更新到 ${expected}。` : "";
}

setInterval(() => { try { renderMarketDateBar(); renderDataHealth(); } catch (e) {} }, 60 * 1000);   // LAMP_1213：不重新整理頁面，過了 18:00 也會自己變燈

function screenRowsFor(keys) {
  if (!keys.length) return null;
  const pool = STATE.allLoaded ? STATE.allStocks : null;
  if (pool) {
    return pool.filter((stock) => stock.market !== "ETF" && keys.every((key) => (stock.screenPassed || []).includes(key)))
      .sort((a, b) => (b.totalScore || 0) - (a.totalScore || 0));
  }
  const screen = STATE.summary?.screen || {};
  const preset = Object.entries(SCREEN_PRESET_KEYS).find(([, presetKeys]) => presetKeys.length === keys.length && presetKeys.every((key) => keys.includes(key)));
  if (preset) return screen[preset[0]] || [];
  return null;
}

function renderScreenDiffBox(activePreset, activeDiff) {
  const box = document.getElementById("screenDiffBox");
  const insights = window.AlphaTWStudyInsights;
  if (!box || !insights?.computeScreenDiff) return;
  if (!STATE.pickJournal) {
    renderPresetTrack();
    box.hidden = true;
    return;
  }
  const shortDay = (d) => (d ? String(d).slice(5).replace("-", "/") : "");
  if (!activePreset) {
    const pot = insights.computeScreenDiff("potential", STATE.summary, STATE.pickJournal, STATE.allStocks);
    const qual = insights.computeScreenDiff("quality", STATE.summary, STATE.pickJournal, STATE.allStocks);
    if (!pot && !qual) { box.hidden = true; return; }
    const bits = [];
    if (pot) bits.push(`潛力股新進 ${pot.added.length} 檔、掉出 ${pot.removed.length} 檔`);
    if (qual) bits.push(`優質好股新進 ${qual.added.length} 檔、掉出 ${qual.removed.length} 檔`);
    box.hidden = false;
    box.innerHTML = `
      <div class="screen-diff-head" style="margin-bottom:0;">
        <span class="screen-diff-title">今日名單變動摘要</span>
        <span class="screen-diff-meta">${bits.join("　｜　")}（點上方「潛力股」或「優質好股」看逐檔白話原因）</span>
      </div>`;
    return;
  }
  if (!activeDiff) { box.hidden = true; return; }
  if ((!STATE.allStocks || !STATE.allStocks.length) && activeDiff.removed.length && !STATE._loadingAllForDiff) {
    STATE._loadingAllForDiff = true;
    loadAllStocks().then(() => { STATE._loadingAllForDiff = false; if (STATE.currentView === "alpha") renderAlphaView(); }).catch(() => { STATE._loadingAllForDiff = false; });
  }
  const renderList = (items, emptyText) => items.length
    ? `<ul>${items.map((item) => `<li><button type="button" class="screen-diff-stock" onclick="openStockDeepDive('${escapeHtml(item.code)}')">${escapeHtml(item.code)} ${escapeHtml(item.name)}</button>${escapeHtml(item.reason)}</li>`).join("")}</ul>`
    : `<p class="screen-diff-empty">${escapeHtml(emptyText)}</p>`;
  box.hidden = false;
  box.innerHTML = `
    <div class="screen-diff-head">
      <span class="screen-diff-title">${escapeHtml(activeDiff.label)}・今日新進榜與近期掉出榜</span>
      <span class="screen-diff-meta">對照 ${shortDay(activeDiff.prevDate)} 收盤 → ${shortDay(activeDiff.currentDate)}</span>
    </div>
    <div class="screen-diff-cols">
      <div class="screen-diff-col">
        <h3>今日新進榜（${activeDiff.added.length} 檔）</h3>
        ${renderList(activeDiff.added, "今天沒有新進榜的股票。")}
      </div>
      <div class="screen-diff-col">
        <h3>近期掉出榜（${activeDiff.removed.length} 檔）</h3>
        ${renderList(activeDiff.removed, "前一日名單今天全部留榜。")}
      </div>
    </div>`;
}

function bindScreenFilters() {
  const row = document.getElementById("screenFilterRow");
  if (!row || row.dataset.bound) return;
  row.dataset.bound = "1";
  STATE.screenFilters = STATE.screenFilters || [];
  row.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.screenPreset === "clear") STATE.screenFilters = [];
    else if (button.dataset.screenPreset) STATE.screenFilters = [...SCREEN_PRESET_KEYS[button.dataset.screenPreset]];
    else if (button.dataset.screenToggle) {
      const key = button.dataset.screenToggle;
      STATE.screenFilters = STATE.screenFilters.includes(key)
        ? STATE.screenFilters.filter((item) => item !== key)
        : STATE.screenFilters.concat(key);
    }
    if (STATE.screenFilters.length) loadAllStocks().then(() => renderAlphaView());
    renderAlphaView();
  });
}

function renderAlphaView() {
  if (!STATE.summary) return;
  bindScreenFilters();
  const screen = STATE.summary.screen || {};
  document.querySelectorAll("#screenFilterRow button").forEach((button) => {
    const preset = button.dataset.screenPreset;
    const toggle = button.dataset.screenToggle;
    const keys = STATE.screenFilters || [];
    const presetOn = preset && preset !== "clear" && SCREEN_PRESET_KEYS[preset].every((key) => keys.includes(key)) && keys.length === SCREEN_PRESET_KEYS[preset].length;
    button.classList.toggle("active", Boolean(presetOn || (toggle && keys.includes(toggle))));
  });
  const countEl = document.getElementById("screenFilterCount");
  const infoEl = document.getElementById("screenFilterInfoText");
  if (countEl) countEl.textContent = `潛力股 ${screen.potentialCount ?? "--"} 檔・優質好股 ${screen.qualityCount ?? "--"} 檔`;
  if (infoEl) infoEl.textContent = (screen.notes || []).join(" ") || "數字來自每日更新的公開資料。";
  const picks = STATE.summary.picks || {};
  const screened = screenRowsFor(STATE.screenFilters || []);
  const list = screened || picks[STATE.alphaTab] || [];

  const descMap = {
    alphaBuy: "【規則選股研究清單】嚴選全台流動性充足、營收成長且價量動能與估值綜合評分最高的前 30 檔核心領漲股。",
    hiddenGems: "【潛在資優股（價值黑馬）】鎖定月營收 YoY > 15%、本益比 8~22 倍低估合理區、基本面爆發力最強的上市櫃隱形冠軍。",
    hotEtfs: "【熱門台股 ETF 專區】涵蓋市值型、高股息、科技半導體與債券型四大領域成交最熱絡之 30 檔核心 ETF。",
  };
  document.getElementById("alphaDescText").textContent = descMap[STATE.alphaTab] || "";
  document.getElementById("alphaTableTitle").textContent = screened
    ? `符合條件 ${list.length} 檔`
    : `完整排行清單（共 ${list.length} 檔）`;

  const activePreset = ["potential", "quality"].find((p) => {
    const keys = STATE.screenFilters || [];
    const req = SCREEN_PRESET_KEYS[p];
    return req && keys.length === req.length && req.every((k) => keys.includes(k));
  }) || null;
  const activeDiff = activePreset
    ? window.AlphaTWStudyInsights?.computeScreenDiff?.(activePreset, STATE.summary, STATE.pickJournal, STATE.allStocks)
    : null;
  renderScreenDiffBox(activePreset, activeDiff);

  // Top 6 Spotlight Cards
  document.getElementById("alphaCardsGrid").innerHTML = list
    .slice(0, 6)
    .map((s) => {
      const tagsHtml = (STATE.screenFilters || []).length
        ? `${passedBadges(s)}${(s.screenTags || []).map((t) => `<span class="badge badge-gold screen-pass">${escapeHtml(t)}</span>`).join("")}`
        : (s.tags || []).slice(0, 3).map((t) => `<span class="badge badge-accent" style="font-size:10.5px;">${escapeHtml(t)}</span>`).join("");
      return `
        <div class="pick-card" onclick="openStockDeepDive('${s.code}')">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
            <div>
              <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                <span class="mono" style="font-size:14px;font-weight:800;color:#38bdf8;">${s.code}</span>
                <span style="font-size:15.5px;font-weight:700;">${escapeHtml(s.name)}</span>
                <span class="badge badge-muted" style="font-size:10px;">${escapeHtml(s.market)}</span>
                ${activeDiff?.addedCodes?.has(String(s.code)) ? `<span class="badge-new-in">今日新進榜</span>` : ""}
              </div>
              <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${escapeHtml(s.etfCategory || s.sector)}</div>
              <div style="display:flex;align-items:baseline;gap:8px;margin-top:6px;">
                <span class="mono" style="font-size:20px;font-weight:800;">${fmtPrice(s.price)}</span>
                <span class="mono ${chgClass(s.changePct)}" style="font-size:12.5px;font-weight:700;">${fmtSignedPct(s.changePct)}</span>
              </div>
            </div>
            ${renderScoreRing(s.totalScore)}
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:5px;">${tagsHtml}</div>

          <div class="pick-metrics mono">
            <div>
              <div class="pick-m-label">營收 YoY</div>
              <div class="pick-m-val ${chgClass(s.revYoY)}">${s.market === "ETF" ? "--" : fmtSignedPct(s.revYoY)}</div>
            </div>
            <div>
              <div class="pick-m-label">本益比 PE</div>
              <div class="pick-m-val">${s.pe > 0 ? fmtNum(s.pe, 1) + "x" : "--"}</div>
            </div>
            <div>
              <div class="pick-m-label">現金殖利率</div>
              <div class="pick-m-val text-gold">${s.yield > 0 ? fmtNum(s.yield, 2) + "%" : "--"}</div>
            </div>
          </div>

          <div class="pick-plan mono" style="flex-direction:column;align-items:stretch;gap:4px;">
            <div style="display:flex;justify-content:space-between;">
              <span>合理估值 <b class="text-gold">${fmtPrice(s.fairValue || s.price)}</b> <span style="font-size:10.5px;color:var(--text-muted);">(${escapeHtml(s.valStatus || "合理")})</span></span>
              <span>避險區間 <b class="text-accent">${escapeHtml(s.defensiveZone || s.buyZone || "--")}</b></span>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-muted);">
              <span>三批 30/40/30：${Array.isArray(s.tranches) && s.tranches.length === 3 ? s.tranches.map((p) => fmtPrice(p)).join(" / ") : escapeHtml(s.buyZone || "--")}</span>
              <span>停損 <b class="text-down">${fmtPrice(s.stopLoss)}</b></span>
            </div>
          </div>
        </div>`;
    })
    .join("");

  // Full 30-row Table
  document.getElementById("alphaTableBody").innerHTML = list
    .map(
      (s) => `
      <tr onclick="openStockDeepDive('${s.code}')">
        <td class="center">
          <button class="star-btn ${isStarred(s.code) ? "starred" : ""}" onclick="toggleWatchlist('${s.code}', event)" title="自選股">★</button>
        </td>
        <td class="left">
          <span class="mono" style="font-weight:700;color:#38bdf8;">${s.code}</span>
          <span style="font-weight:600;margin-left:6px;">${escapeHtml(s.name)}</span>${activeDiff?.addedCodes?.has(String(s.code)) ? `<span class="badge-new-in">今日新進榜</span>` : ""}
          <div style="margin-top:3px;display:flex;gap:4px;flex-wrap:wrap;">
            ${(STATE.screenFilters || []).length ? passedBadges(s) : ""}
            ${((STATE.screenFilters || []).length ? (s.screenTags || []) : (s.tags || []).slice(0, 2)).map((t) => `<span class="badge badge-muted" style="font-size:10px;padding:1px 5px;">${escapeHtml(t)}</span>`).join("")}
            ${renderRiskBadges(s.riskFlags)}
          </div>
        </td>
        <td class="left">
          <span class="badge badge-muted">${escapeHtml(s.market)}</span>
          <span style="font-size:12px;color:var(--text-secondary);margin-left:4px;">${escapeHtml(s.etfCategory || s.sector)}</span>
        </td>
        <td class="mono" style="font-weight:700;">${fmtPrice(s.price)}</td>
        <td class="mono ${chgClass(s.changePct)}" style="font-weight:700;">${fmtSignedPct(s.changePct)}</td>
        <td class="mono">${fmtInt(s.volLots)}</td>
        <td class="mono">${s.pe > 0 ? fmtNum(s.pe, 1) : "--"}</td>
        <td class="mono text-gold">${s.yield > 0 ? fmtNum(s.yield, 2) + "%" : "--"}</td>
        <td class="mono ${chgClass(s.revYoY)}">${s.market === "ETF" ? "--" : fmtSignedPct(s.revYoY)}</td>
        <td class="mono"><span class="rating-pill ${ratingClass(s.rating)}">${s.totalScore}</span></td>
        <td class="mono">
          <div class="text-accent" style="font-weight:700;">${escapeHtml(s.defensiveZone || s.buyZone || "--")}</div>
          <div style="font-size:11px;color:var(--gold);">合理 ${fmtPrice(s.fairValue || s.price)} · ${escapeHtml(s.valStatus || "")}</div>
        </td>
        <td class="mono">
          <div style="font-size:11.5px;color:#e2e8f0;">${Array.isArray(s.tranches) && s.tranches.length === 3 ? s.tranches.map((p) => fmtPrice(p)).join(" / ") : "--"}</div>
          <div style="font-size:11px;"><span class="text-down">停損 ${fmtPrice(s.stopLoss)}</span> · <span class="text-up">目標 ${fmtPrice(s.targetPrice)}</span></div>
        </td>
      </tr>`
    )
    .join("");
}

/* ---------- VIEW 3: DIVIDEND VAULT & CASHFLOW SIMULATOR ---------- */
function setSimMonthly(val) {
  document.getElementById("simTargetMonthly").value = val;
  updateDividendSimulator();
}

function toggleSimStock(code, ev) {
  if (ev) ev.stopPropagation();
  if (STATE.simSelected.has(code)) {
    STATE.simSelected.delete(code);
  } else {
    STATE.simSelected.add(code);
  }
  updateDividendSimulator();
}

function renderDividendView() {
  if (!STATE.summary) return;
  renderDividendTable();
  updateDividendSimulator();
}

function renderDividendTable() {
  const picks = STATE.summary?.picks || {};
  const cal = STATE.summary?.exDividendCalendar || [];
  document.getElementById("exCalCount").textContent = `(${cal.length})`;

  const mainWrap = document.getElementById("dividendMainTableWrap");
  const calWrap = document.getElementById("exCalendarTableWrap");
  const etfChips = document.getElementById("etfCatChips");

  if (STATE.divList === "exCalendar") {
    mainWrap.style.display = "none";
    calWrap.style.display = "block";
    etfChips.style.display = "none";
    renderExDividendCalendar(cal);
    return;
  }

  mainWrap.style.display = "block";
  calWrap.style.display = "none";
  etfChips.style.display = STATE.divList === "hotEtfs" ? "flex" : "none";

  let list = picks[STATE.divList] || [];
  if (STATE.divList === "hotEtfs" && STATE.etfCat !== "ALL") {
    list = list.filter((x) => x.etfCategory === STATE.etfCat);
  }

  document.getElementById("dividendTableBody").innerHTML = list
    .map((s) => {
      const checked = STATE.simSelected.has(s.code) ? "checked" : "";
      return `
        <tr onclick="openStockDeepDive('${s.code}')">
          <td class="center" onclick="event.stopPropagation()">
            <input type="checkbox" ${checked} onchange="toggleSimStock('${s.code}', event)" style="width:16px;height:16px;accent-color:#f59e0b;cursor:pointer;" />
          </td>
          <td class="center">
            <button class="star-btn ${isStarred(s.code) ? "starred" : ""}" onclick="toggleWatchlist('${s.code}', event)">★</button>
          </td>
          <td class="left">
            <span class="mono" style="font-weight:700;color:#38bdf8;">${s.code}</span>
            <span style="font-weight:600;margin-left:6px;">${escapeHtml(s.name)}</span>
          </td>
          <td class="left">
            <span class="badge ${s.market === "ETF" ? (s.etfCategory === "市值型" ? "badge-accent" : "badge-gold") : "badge-muted"}">${escapeHtml(s.etfCategory || s.market)}</span>
            <span style="font-size:11.5px;color:var(--text-secondary);margin-left:4px;">${escapeHtml(s.market === "ETF" ? (s.etfGroup || "ETF") : s.sector)}</span>
            ${
              s.market === "ETF" && s.etfTrait
                ? `<div style="font-size:10.5px;color:#94a3b8;margin-top:3px;max-width:260px;white-space:normal;line-height:1.4;">${escapeHtml(s.etfTrait)}${s.etfAudience ? ` · <span style="color:#7dd3fc;">適合：${escapeHtml(s.etfAudience)}</span>` : ""}</div>`
                : s.defensiveZone
                ? `<div class="mono" style="font-size:10.5px;color:#fde68a;margin-top:2px;">分批承接：${escapeHtml(s.defensiveZone)}</div>`
                : ""
            }
          </td>
          <td class="mono" style="font-weight:700;">${fmtPrice(s.price)}</td>
          <td class="mono ${chgClass(s.changePct)}">${fmtSignedPct(s.changePct)}</td>
          <td class="mono text-gold" style="font-weight:800;">${s.yield > 0 ? fmtNum(s.yield, 2) + "%" : "--"}</td>
          <td class="mono">${s.estDividend > 0 ? "$" + fmtNum(s.estDividend, 2) : "--"}</td>
          <td class="mono">${s.pe > 0 ? fmtNum(s.pe, 1) : "--"}</td>
          <td class="mono ${chgClass(s.revYoY)}">${s.market === "ETF" ? "--" : fmtSignedPct(s.revYoY)}</td>
          <td class="mono"><span class="badge badge-accent">${s.dividendScore} 分</span></td>
        </tr>`;
    })
    .join("");
}

function renderExDividendCalendar(cal) {
  const tbody = document.getElementById("exCalendarTableBody");
  if (!cal.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="center" style="padding:30px;color:var(--text-muted);">目前證交所近期尚無除權息預告資料</td></tr>`;
    return;
  }
  const todayMs = new Date().setHours(0, 0, 0, 0);
  tbody.innerHTML = cal
    .map((item) => {
      const dMs = new Date(item.exDate + "T00:00:00").getTime();
      const diffDays = Number.isNaN(dMs) ? null : Math.round((dMs - todayMs) / 86400000);
      const dayBadge =
        diffDays == null
          ? ""
          : diffDays === 0
          ? `<span class="badge badge-up" style="margin-left:5px;">今日除息</span>`
          : diffDays > 0
          ? `<span class="badge badge-accent mono" style="margin-left:5px;">倒數 ${diffDays} 天</span>`
          : `<span class="badge badge-muted" style="margin-left:5px;">已除息</span>`;
      return `
        <tr onclick="openStockDeepDive('${item.code}')">
          <td class="center">
            <button class="star-btn ${isStarred(item.code) ? "starred" : ""}" onclick="toggleWatchlist('${item.code}', event)">★</button>
          </td>
          <td class="left mono" style="font-weight:700;">${escapeHtml(item.exDate)}${dayBadge}</td>
          <td class="left">
            <span class="mono" style="font-weight:700;color:#38bdf8;">${item.code}</span>
            <span style="font-weight:600;margin-left:6px;">${escapeHtml(item.name)}</span>
          </td>
          <td class="left">
            <span class="badge ${item.market === "ETF" ? "badge-gold" : "badge-muted"}">${escapeHtml(item.market)}</span>
            <span style="font-size:12px;color:var(--text-secondary);margin-left:4px;">${escapeHtml(item.sector)}</span>
          </td>
          <td class="center"><span class="badge badge-gold">除${escapeHtml(item.exType)}</span></td>
          <td class="mono" style="font-weight:700;">${item.price > 0 ? fmtPrice(item.price) : "--"}</td>
          <td class="mono text-gold" style="font-weight:700;">${item.cashDividend > 0 ? "$" + fmtNum(item.cashDividend, 3) : "待公告"}</td>
          <td class="mono text-up">${item.singleYieldPct > 0 ? fmtNum(item.singleYieldPct, 2) + "%" : "--"}</td>
          <td class="mono">${item.annualYieldPct > 0 ? fmtNum(item.annualYieldPct, 2) + "%" : "--"}</td>
        </tr>`;
    })
    .join("");
}

function updateDividendSimulator() {
  const selectedItems = Array.from(STATE.simSelected)
    .map((c) => STATE.stockMap.get(c))
    .filter((s) => s && s.price > 0);

  document.getElementById("simSelectedCount").textContent = `已勾選 ${selectedItems.length} 檔`;

  if (!selectedItems.length) {
    document.getElementById("simKpi1Val").textContent = "--";
    document.getElementById("simAvgYield").textContent = "--";
    document.getElementById("simAnnualDiv").textContent = "--";
    document.getElementById("simMonthlyDiv").textContent = "--";
    document.getElementById("simBasketList").innerHTML = `<div class="text-muted" style="padding:14px;text-align:center;">請於下方表格勾選至少 1 檔存股標的</div>`;
    return;
  }

  const avgYield =
    selectedItems.reduce((acc, s) => acc + Math.max(Number(s.yield) || 0, 0), 0) /
    selectedItems.length;
  const effectiveYield = Math.max(avgYield, 0.5) / 100;

  let totalCapital = 0;
  let annualDiv = 0;
  let monthlyDiv = 0;

  if (STATE.divMode === "target") {
    const targetMonthly = Math.max(0, Number(document.getElementById("simTargetMonthly").value) || 0);
    annualDiv = targetMonthly * 12;
    monthlyDiv = targetMonthly;
    totalCapital = annualDiv / effectiveYield;
    document.getElementById("simKpi1Label").textContent = "預估所需總投入本金";
    document.getElementById("simKpi1Val").textContent = `NT$ ${fmtInt(totalCapital)}`;
  } else {
    const lump = Math.max(0, Number(document.getElementById("simLumpSum").value) || 0);
    const dca = Math.max(0, Number(document.getElementById("simMonthlyDca").value) || 0);
    const years = Math.max(1, Number(document.getElementById("simYears").value) || 1);
    // Compound annual dividend reinvestment + monthly DCA
    let balance = lump;
    for (let y = 0; y < years; y++) {
      balance = (balance + dca * 12) * (1 + effectiveYield);
    }
    totalCapital = years === 1 && dca === 0 ? lump : balance;
    annualDiv = totalCapital * effectiveYield;
    monthlyDiv = annualDiv / 12;
    document.getElementById("simKpi1Label").textContent = years === 1 ? "總投入資產市值" : `${years} 年股息再投入預估市值`;
    document.getElementById("simKpi1Val").textContent = `NT$ ${fmtInt(totalCapital)}`;
  }

  document.getElementById("simAvgYield").textContent = `${avgYield.toFixed(2)}%`;
  document.getElementById("simAnnualDiv").textContent = `NT$ ${fmtInt(annualDiv)}`;
  document.getElementById("simMonthlyDiv").textContent = `NT$ ${fmtInt(monthlyDiv)} / 月`;

  const perStockCap = totalCapital / selectedItems.length;
  document.getElementById("simBasketList").innerHTML = selectedItems
    .map((s) => {
      const shares = Math.floor(perStockCap / s.price);
      const lots = (shares / 1000).toFixed(2);
      const estDiv = perStockCap * ((Number(s.yield) || 0) / 100);
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 9px;border-radius:7px;background:rgba(15,23,42,0.8);border:1px solid rgba(30,41,59,0.75);font-size:12px;">
          <div>
            <span class="mono" style="color:#38bdf8;font-weight:700;">${s.code}</span>
            <span style="font-weight:600;margin-left:5px;">${escapeHtml(s.name)}</span>
            <span class="mono text-gold" style="margin-left:6px;">${fmtNum(s.yield, 2)}%</span>
          </div>
          <div class="mono" style="text-align:right;">
            <span>約 <b>${lots}</b> 張</span>
            <span class="text-up" style="margin-left:8px;">+$${fmtInt(estDiv)}/年</span>
          </div>
        </div>`;
    })
    .join("");
}

/* ---------- VIEW 4: FULL MARKET SCREENER (2,300+ STOCKS) ---------- */
function populateScreenerSectors() {
  const sel = document.getElementById("scrSector");
  const current = sel.value;
  const sectors = STATE.summary?.sectors || Array.from(new Set(STATE.allStocks.map((s) => s.sector))).sort();
  sel.innerHTML =
    `<option value="ALL">全部產業 (${sectors.length})</option>` +
    sectors.map((sec) => `<option value="${escapeHtml(sec)}">${escapeHtml(sec)}</option>`).join("");
  if (current) sel.value = current;
}

function applyScreenerPreset(preset) {
  document.getElementById("scrQuery").value = "";
  document.getElementById("scrMarket").value = "ALL";
  document.getElementById("scrSector").value = "ALL";
  document.getElementById("scrMaxPrice").value = "0";
  document.getElementById("scrMinYield").value = "0";
  document.getElementById("scrMaxPe").value = "0";
  document.getElementById("scrMinRev").value = "-9999";
  document.getElementById("scrMinScore").value = "0";
  document.getElementById("scrMinScoreVal").textContent = "0";

  if (preset === "smallcap") {
    document.getElementById("scrMaxPrice").value = "50";
    document.getElementById("scrMinRev").value = "0";
    document.getElementById("scrMinScore").value = "65";
    document.getElementById("scrMinScoreVal").textContent = "65";
  } else if (preset === "highyield") {
    document.getElementById("scrMinYield").value = "5";
    document.getElementById("scrMaxPe").value = "22";
    STATE.scrSortKey = "yield";
    STATE.scrSortDir = "desc";
  } else if (preset === "growth") {
    document.getElementById("scrMinRev").value = "30";
    STATE.scrSortKey = "revYoY";
    STATE.scrSortDir = "desc";
  } else if (preset === "value") {
    document.getElementById("scrMaxPe").value = "15";
    document.getElementById("scrMinScore").value = "60";
    document.getElementById("scrMinScoreVal").textContent = "60";
  } else if (preset === "etf") {
    document.getElementById("scrMarket").value = "ETF";
    STATE.scrSortKey = "volLots";
    STATE.scrSortDir = "desc";
  } else {
    STATE.scrSortKey = "totalScore";
    STATE.scrSortDir = "desc";
  }
  STATE.scrPage = 1;
  renderScreenerTable();
}

function renderScreenerTable() {
  const tbody = document.getElementById("screenerTableBody");
  if (!STATE.allLoaded) {
    tbody.innerHTML = `<tr><td colspan="12" class="center" style="padding:30px;color:var(--text-secondary);">正在載入全台 2,300+ 檔上市櫃與 ETF 完整資料...</td></tr>`;
    return;
  }

  const q = document.getElementById("scrQuery").value.trim().toLowerCase();
  const market = document.getElementById("scrMarket").value;
  const sector = document.getElementById("scrSector").value;
  const maxPrice = Number(document.getElementById("scrMaxPrice").value) || 0;
  const minYield = Number(document.getElementById("scrMinYield").value) || 0;
  const maxPe = Number(document.getElementById("scrMaxPe").value) || 0;
  const minRev = Number(document.getElementById("scrMinRev").value);
  const minScore = Number(document.getElementById("scrMinScore").value) || 0;

  const filtered = STATE.allStocks.filter((s) => {
    if (q && !(s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || s.sector.toLowerCase().includes(q))) {
      return false;
    }
    if (market !== "ALL" && s.market !== market) return false;
    if (sector !== "ALL" && s.sector !== sector) return false;
    if (maxPrice > 0 && s.price > maxPrice) return false;
    if (minYield > 0 && s.yield < minYield) return false;
    if (maxPe > 0 && (s.pe <= 0 || s.pe > maxPe)) return false;
    if (minRev > -9000 && (s.market === "ETF" || s.revYoY < minRev)) return false;
    if (minScore > 0 && s.totalScore < minScore) return false;
    return true;
  });

  const key = STATE.scrSortKey;
  const dir = STATE.scrSortDir === "asc" ? 1 : -1;
  filtered.sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    if (typeof va === "string") return va.localeCompare(vb) * dir;
    return ((Number(va) || 0) - (Number(vb) || 0)) * dir;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / STATE.scrPageSize));
  if (STATE.scrPage > totalPages) STATE.scrPage = totalPages;
  const start = (STATE.scrPage - 1) * STATE.scrPageSize;
  const pageItems = filtered.slice(start, start + STATE.scrPageSize);
  STATE.liveVisibleScreenerCodes = pageItems.map((x) => x.code);

  document.getElementById("screenerResultCount").textContent = `符合條件：${fmtInt(total)} 檔`;
  document.getElementById("scrPageInfo").textContent =
    total > 0 ? `顯示第 ${fmtInt(start + 1)} - ${fmtInt(Math.min(start + STATE.scrPageSize, total))} 筆，共 ${fmtInt(total)} 筆` : "無符合條件標的";
  document.getElementById("scrPageNum").textContent = `${STATE.scrPage} / ${totalPages}`;
  document.getElementById("scrPrevBtn").disabled = STATE.scrPage <= 1;
  document.getElementById("scrNextBtn").disabled = STATE.scrPage >= totalPages;

  // Update sort header indicators
  document.querySelectorAll("#view-screener th.sortable").forEach((th) => {
    const k = th.dataset.sort;
    const baseText = th.textContent.replace(/[ ▲▼]+$/, "");
    if (k === key) {
      th.classList.add("sort-active");
      th.textContent = `${baseText} ${STATE.scrSortDir === "asc" ? "▲" : "▼"}`;
    } else {
      th.classList.remove("sort-active");
      th.textContent = baseText;
    }
  });

  if (!pageItems.length) {
    tbody.innerHTML = `<tr><td colspan="12" class="center" style="padding:36px;color:var(--text-muted);">找不到符合條件的個股，請放寬篩選條件或點選「重設全部條件」</td></tr>`;
    return;
  }

  tbody.innerHTML = pageItems
    .map(
      (s) => `
      <tr onclick="openStockDeepDive('${s.code}')">
        <td class="center">
          <button class="star-btn ${isStarred(s.code) ? "starred" : ""}" onclick="toggleWatchlist('${s.code}', event)">★</button>
        </td>
        <td class="left">
          <span class="mono" style="font-weight:700;color:#38bdf8;">${s.code}</span>
          <span style="font-weight:600;margin-left:6px;">${escapeHtml(s.name)}</span>
        </td>
        <td class="left">
          <span class="badge ${s.market === "ETF" ? "badge-gold" : "badge-muted"}">${escapeHtml(s.market)}</span>
          <span style="font-size:12px;color:var(--text-secondary);margin-left:4px;">${escapeHtml(s.etfCategory || s.sector)}</span>
        </td>
        <td class="mono" style="font-weight:700;">${fmtPrice(s.price)}</td>
        <td class="mono ${chgClass(s.changePct)}" style="font-weight:700;">${fmtSignedPct(s.changePct)}</td>
        <td class="mono">${fmtInt(s.volLots)}</td>
        <td class="mono">${s.pe > 0 ? fmtNum(s.pe, 1) : "--"}</td>
        <td class="mono">${s.pb > 0 ? fmtNum(s.pb, 2) : "--"}</td>
        <td class="mono text-gold">${s.yield > 0 ? fmtNum(s.yield, 2) + "%" : "--"}</td>
        <td class="mono ${chgClass(s.revYoY)}">${s.market === "ETF" ? "--" : fmtSignedPct(s.revYoY)}</td>
        <td class="mono"><span class="rating-pill ${ratingClass(s.rating)}">${s.totalScore}</span></td>
        <td class="left">
          ${(s.tags || []).slice(0, 2).map((t) => `<span class="badge badge-accent" style="font-size:10px;margin-right:3px;">${escapeHtml(t)}</span>`).join("")}
          ${renderRiskBadges(s.riskFlags)}
        </td>
      </tr>`
    )
    .join("");
}

/* ---------- VIEW 5: STOCK 360 DEEP DIVE ---------- */
function updateDdStarButton() {
  const starred = isStarred(STATE.ddCode);
  const btn = document.getElementById("ddStarBtn");
  const txt = document.getElementById("ddStarText");
  if (starred) {
    btn.style.borderColor = "rgba(245,158,11,0.5)";
    btn.style.color = "#fbbf24";
    txt.textContent = "已在自選";
  } else {
    btn.style.borderColor = "";
    btn.style.color = "";
    txt.textContent = "加入自選";
  }
}

let deepDiveRequest = 0;
async function openStockDeepDive(code) {
  const clean = String(code || "2330").trim().toUpperCase();
  if (!/^[0-9A-Z]{4,6}$/.test(clean)) return;
  const request = ++deepDiveRequest;
  const complete = loadAllStocks();
  document.getElementById("ddBtAssumptions").textContent = "正在載入回測…";
  document.getElementById("ddBtRecentList").textContent = "";
  ["ddBtTotalRetBadge","ddBtWinRate","ddBtAvgRet","ddBtTrades","ddBtMdd"].forEach(id => {
    document.getElementById(id).textContent = "—";
  });
  setJournalRoute("deepdive");
  STATE.ddCode = clean;
  const pop = document.getElementById("notifPopover");
  const bell = document.getElementById("notifBellBtn");
  const dhPop = document.getElementById("dataHealthPopover");
  if (pop) pop.classList.remove("open");
  if (bell) bell.classList.remove("active");
  if (dhPop) dhPop.classList.remove("open");

  if (STATE.currentView !== "deepdive") {
    STATE.currentView = "deepdive";
    document.querySelectorAll(".view-panel").forEach((p) => p.classList.remove("active"));
    document.getElementById("view-deepdive").classList.add("active");
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === "deepdive");
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  updateMobileNav("deepdive");
  renderResearchQuoteStatus();
  const cached = STATE.stockMap.get(clean);
  document.getElementById("ddTitle").textContent = clean + (cached?.name ? " " + cached.name : "");
  for (const id of ["ddPrice","ddChange"]) document.getElementById(id).textContent = "—";
  updateDdStarButton();
  if (!cached || !Object.hasOwn(cached,"pe")) await complete;
  if (request !== deepDiveRequest) return;
  const base = STATE.stockMap.get(clean) || {
    code: clean,
    name: clean,
    market: clean.startsWith("00") ? "ETF" : "上市",
    exchange: "上市",
    sector: "--",
    pe: 0,
    pb: 0,
    yield: 0,
    revYoY: 0,
    tags: [],
  };

  updateDdStarButton();
  document.getElementById("ddTitle").textContent = `${base.code} ${base.name}`;
  const plain = document.getElementById("ddPlainLine");
  if (plain) plain.textContent = window.RetailNotes?.plainStockLine(base) || "";
  document.getElementById("ddMarketBadge").textContent = base.market || "上市";
  document.getElementById("ddSectorBadge").textContent = base.etfCategory || base.sector || "--";
  document.getElementById("ddTagsWrap").innerHTML =
    (base.tags || []).map((t) => `<span class="badge badge-accent">${escapeHtml(t)}</span>`).join("") +
    " " +
    renderRiskBadges(base.riskFlags);
  document.getElementById("ddPe").textContent = base.pe > 0 ? `${fmtNum(base.pe, 2)}x` : "--";
  document.getElementById("ddPb").textContent = base.pb > 0 ? `${fmtNum(base.pb, 2)}x` : "--";
  document.getElementById("ddYield").textContent =
    base.yield > 0 ? `${fmtNum(base.yield, 2)}% ${base.estDividend ? `($${fmtNum(base.estDividend, 2)})` : ""}` : "--";
  const revEl = document.getElementById("ddRevYoy");
  revEl.textContent = base.market === "ETF" ? "ETF 不適用" : fmtSignedPct(base.revYoY);
  revEl.className = `stat-val mono ${base.market === "ETF" ? "text-muted" : chgClass(base.revYoY)}`;

  const whaleEl = document.getElementById("ddWhalePct");
  if (whaleEl) {
    whaleEl.textContent =
      base.major400Pct > 0
        ? `${fmtNum(base.major400Pct, 1)}% / ${fmtNum(base.major1000Pct || 0, 1)}%`
        : "--";
  }
  const chipEl = document.getElementById("ddChipFlow");
  if (chipEl) {
    const instN = Number(base.instNetLots || 0);
    const mrgN = Number(base.marginDiff || 0);
    const iSign = instN > 0 ? "+" : "";
    const mSign = mrgN > 0 ? "+" : "";
    chipEl.innerHTML = `<span class="${chgClass(instN)}">${iSign}${fmtInt(instN)}</span> / <span class="${mrgN < 0 ? "text-down" : "text-up"}">${mSign}${fmtInt(mrgN)}張</span>`;
  }

  document.getElementById("ddAiOutput").textContent =
    `點擊上方「立即產生 AI 診斷」，Gemini 將結合 ${base.code} ${base.name} 的即時 6 個月 K 線均線、RSI/MACD、估值與營收 YoY 撰寫機構級多空分析報告。`;

  renderDeepDiveRiskAndExDiv(base, null);
  const banner = document.getElementById("ddStatusBanner");
  banner.style.display = "block";
  banner.innerHTML = `<div class="mono text-accent">正在即時向雲端 API 抓取 ${escapeHtml(base.code)} ${escapeHtml(base.name)} 近 6 個月日 K 線與量化技術指標...</div>`;

  try {
    const data = await MarketDataClient.fetchSingleStock({
      code: base.code,
      market: base.market || "上市",
      exchange: base.exchange || base.market || "上市",
      pe: String(base.pe || 0),
      pb: String(base.pb || 0),
      yield: String(base.yield || 0),
      revYoY: String(base.revYoY || 0),
    });

    if (request !== deepDiveRequest) return;
    // Historical API may return a delayed close. Do not overwrite a timestamped quote with it.
    const current = STATE.stockMap.get(base.code);
    if (STATE.quoteMeta.get(base.code) && Number(current?.price) > 0) {
      data.price = current.price;
      data.change = current.change;
      data.changePct = current.changePct;
    } else {
      STATE.quoteMeta.set(base.code, {label:"個股 API 參考價 · 成交時間未驗證",fresh:false});
      renderResearchQuoteStatus();
    }

    STATE.ddData = { ...data, base };
    STATE.ddTf = data.effectiveTimeframe || "1d";
    setTimeframeButtonsState("ddTfTabs", STATE.ddTf, false);
    const ddTfSt = document.getElementById("ddTfStatus");
    if (ddTfSt) {
      ddTfSt.className = "tf-status-pill mono";
      ddTfSt.textContent = `日K · 共 ${(data.candles || []).length} 根 · 均線依週期重算`;
    }
    banner.style.display = "none";
    renderDeepDiveData(data, base);
  } catch (err) {
    if (request !== deepDiveRequest) return;
    document.getElementById("ddBtAssumptions").textContent = "回測資料暫時無法載入";
    banner.style.display = "block";
    banner.innerHTML = `<div class="text-up">無法載入 ${escapeHtml(clean)} 即時 K 線：${escapeHtml(err.message)}</div>`;
  }
  refreshIcons();
}

function renderDeepDiveRiskAndExDiv(base, data = null) {
  const riskBox = document.getElementById("ddRiskAlertBox");
  const exBar = document.getElementById("ddExDivValuationBar");
  if (!base) return;

  // 1. Disposition / Attention / High Volatility Trading Restriction Alert Banner
  if (riskBox) {
    const flags = Array.isArray(base.riskFlags) ? base.riskFlags : [];
    const alerts = [];
    if (flags.includes("🚨 處置股")) {
      alerts.push(
        base.riskDetail ||
          "🚨 <b>官方處置股交易限制：</b>採人工管制分盤撮合（每 5 或 20 分鐘撮合一次），多數須預收全部款券且<b>暫停當沖交易</b>，流動性受限請嚴控部位。"
      );
    }
    if (flags.includes("⚠️ 注意股")) {
      alerts.push("⚠️ <b>官方注意股警示：</b>短線漲跌幅、週轉率或券資比異常，須留意劇烈洗盤與後續列入處置股風險。");
    }
    const chgAbs = Math.abs(Number(data?.changePct ?? base.changePct ?? 0));
    const dailyVol = Number(data?.indicators?.dailyVolPct || 0);
    const rsi = Number(data?.indicators?.rsi14 || 0);
    if (chgAbs >= 7.0 || dailyVol >= 4.2) {
      alerts.push(
        `⚡ <b>短期高波動提醒：</b>單日漲跌幅 ${fmtSignedPct(data?.changePct ?? base.changePct)}${dailyVol > 0 ? `、近 20 日日波動度 ${dailyVol.toFixed(1)}%` : ""}，建議改採分批小額布局，切勿追高重壓。`
      );
    }
    if (rsi >= 78) {
      alerts.push(`🔥 <b>技術面過熱：</b>RSI(14) 達 ${rsi.toFixed(1)} 進入超買區，短線回檔風險升高。`);
    }
    if (flags.includes("🚨 營收衰退警示")) {
      alerts.push(`📉 <b>基本面警訊：</b>最新月營收 YoY ${fmtSignedPct(base.revYoY)}，留意獲利下修風險。`);
    }

    if (alerts.length) {
      riskBox.style.display = "block";
      riskBox.innerHTML = `
        <div style="font-size:13px;font-weight:800;color:#fda4af;margin-bottom:5px;">🚨 交易限制與短線風險警示（僅供研究參考）</div>
        <div style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:#fecdd3;line-height:1.55;">
          ${alerts.map((a) => `<div>• ${a}</div>`).join("")}
        </div>`;
    } else {
      riskBox.style.display = "none";
    }
  }

  // 2. Ex-Dividend Schedule + Yield & Valuation Quick Bar
  if (exBar) {
    const calHit =
      base.nextExDiv ||
      (STATE.summary?.exDividendCalendar || []).find((ev) => ev.code === base.code) ||
      null;
    const exHtml = calHit && calHit.exDate
      ? `<span class="badge badge-gold mono" style="font-size:11.5px;padding:3px 8px;">📅 除${escapeHtml(calHit.exType || "息")}日 ${escapeHtml(calHit.exDate)}</span>
         <span class="mono" style="color:#fde68a;font-weight:700;">配息 $${fmtNum(calHit.cashDividend, 2)}${calHit.singleYieldPct > 0 ? `（單次 ${fmtNum(calHit.singleYieldPct, 2)}%）` : ""}</span>`
      : `<span class="badge badge-muted" style="font-size:11px;">近期尚無公告除權息日</span>`;

    const fv = data?.strategy?.fairValue || base.fairValue || 0;
    const valSt = data?.strategy?.valStatus || base.valStatus || "合理估值參考";
    const yldTxt = base.yield > 0 ? `${fmtNum(base.yield, 2)}%` : "--";
    const peTxt = base.pe > 0 ? `${fmtNum(base.pe, 1)}x` : "--";
    const pbTxt = base.pb > 0 ? `${fmtNum(base.pb, 2)}x` : "--";
    exBar.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <b style="color:#fbbf24;">💰 除權息與估值快覽</b>
        ${exHtml}
      </div>
      <div class="mono" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;color:#cbd5e1;">
        <span>年殖利率 <b class="text-gold">${yldTxt}</b>${base.estDividend > 0 ? ` (約$${fmtNum(base.estDividend, 2)})` : ""}</span>
        <span>PE <b>${peTxt}</b></span>
        <span>PB <b>${pbTxt}</b></span>
        ${fv > 0 ? `<span>合理估值 <b style="color:#7dd3fc;">${fmtPrice(fv)}</b> (${escapeHtml(valSt)})</span>` : ""}
      </div>`;
  }
}

function renderDeepDiveData(data, base) {
  renderDeepDiveRiskAndExDiv(base, data);
  // Header price
  const priceEl = document.getElementById("ddPrice");
  const chgEl = document.getElementById("ddChange");
  priceEl.textContent = fmtPrice(data.price);
  priceEl.className = `mono ${chgClass(data.changePct)}`;
  chgEl.textContent = `${fmtSignedNum(data.change, 2)} (${fmtSignedPct(data.changePct)})`;
  chgEl.className = `mono ${chgClass(data.changePct)}`;

  const ratingEl = document.getElementById("ddRatingBadge");
  ratingEl.textContent = `${data.scores.rating} · ${data.scores.total}分`;
  ratingEl.className = `rating-pill ${ratingClass(data.scores.rating)}`;

  document.getElementById("ddSymbolMeta").textContent = `即時資料來源：Yahoo Finance (${data.symbol}) · 共 ${data.candles.length} 個交易日`;

  // Indicators
  const ind = data.indicators;
  if (ind.rsi14 >= 80) {
    const tw = document.getElementById("ddTagsWrap");
    if (tw && !tw.textContent.includes("RSI>80")) {
      tw.innerHTML += ` <span class="risk-badge">⚠️ 追高注意 (RSI>80)</span>`;
    }
  }
  document.getElementById("ddRsi").textContent = fmtNum(ind.rsi14, 1);
  const rsiBar = document.getElementById("ddRsiBar");
  rsiBar.style.width = `${Math.min(100, Math.max(0, ind.rsi14))}%`;
  rsiBar.style.background = ind.rsi14 >= 70 ? "#f43f5e" : ind.rsi14 <= 30 ? "#10b981" : "#38bdf8";

  const macdEl = document.getElementById("ddMacdHist");
  macdEl.textContent = `DIF ${ind.macd.dif} / HIST ${fmtSignedNum(ind.macd.hist, 2)}`;
  macdEl.className = `stat-val mono ${chgClass(ind.macd.hist)}`;
  document.getElementById("ddMacdSignal").textContent = ind.macd.signal;

  document.getElementById("ddPos20").textContent = `${fmtNum(ind.pos20Pct, 1)}% (${fmtPrice(ind.low20)}~${fmtPrice(ind.high20)})`;
  document.getElementById("ddPos20Bar").style.width = `${Math.min(100, Math.max(0, ind.pos20Pct))}%`;

  document.getElementById("ddVolRatio").textContent = `${fmtNum(ind.volRatio, 2)}x 量比`;
  const ret20El = document.getElementById("ddRet20");
  ret20El.textContent = `5日 ${fmtSignedPct(ind.ret5d)} · 20日 ${fmtSignedPct(ind.ret20d)}`;
  ret20El.className = `mono ${chgClass(ind.ret20d)}`;

  // Strategy Card
  const st = data.strategy;
  document.getElementById("ddFairValue").textContent = fmtPrice(st.fairValue || data.price);
  document.getElementById("ddValStatusBadge").textContent = st.valStatus || "合理估值區間";
  document.getElementById("ddBuyZone").textContent = st.defensiveZone || st.buyZone;
  document.getElementById("ddMosNote").textContent = `安全邊際折價 ${fmtNum(st.mosPct || 6, 1)}%`;
  document.getElementById("ddTargetPrice").textContent = `${fmtPrice(st.targetPrice)} (${fmtSignedPct(st.upsidePct)})`;
  document.getElementById("ddStopLoss").textContent = `${fmtPrice(st.stopLoss)} (${fmtSignedPct(st.downsidePct)})`;
  document.getElementById("ddRrBadge").textContent = `風報比 ${st.rrRatio} : 1`;

  const diag = data.diagnosis || {};
  document.getElementById("ddDiagnosisList").innerHTML = [
    { label: "均線趨勢", text: diag.maTrend },
    { label: "動能指標", text: diag.rsiNote },
    { label: "量價位階", text: diag.volNote },
    { label: "操作建議", text: diag.actionNote },
  ]
    .map(
      (d) => `
      <div style="padding:8px 10px;border-radius:8px;background:rgba(10,16,30,0.72);border-left:3px solid #38bdf8;">
        <b style="color:#7dd3fc;">${d.label}：</b>${escapeHtml(d.text)}
      </div>`
    )
    .join("");

  // Render Candlestick Chart + 5-D Radar + 3-Tranche Scaling Ladder + 1-Year Strategy Backtest
  renderDeepDiveChart(data.candles);
  renderDeepDiveRadar(data.scores);
  renderDeepDiveScalingLadder(data);
  renderDeepDiveBacktest(data.backtest);
}

function renderDeepDiveScalingLadder(data) {
  const ladderEl = document.getElementById("ddScalingLadder");
  const riskEl = document.getElementById("ddRiskReminder");
  if (!ladderEl || !riskEl || !data) return;

  const st = data.strategy || {};
  const ind = data.indicators || {};
  const p = Number(data.price) || 0;
  const tranches =
    Array.isArray(st.tranches) && st.tranches.length === 3
      ? st.tranches
      : [
          { step: 1, ratio: "30%", label: "第 1 批試單", price: st.buyHigh || p, note: "靠近避險進場上緣建立試單底倉" },
          { step: 2, ratio: "40%", label: "第 2 批支撐加碼", price: (Number(st.buyHigh || p) + Number(st.buyLow || p)) / 2, note: `拉回測試均線支撐（MA20 ${fmtPrice(ind.ma20)}）承接` },
          { step: 3, ratio: "30%", label: "第 3 批深回檔低接", price: st.buyLow || p * 0.95, note: "安全邊際下緣縮量止穩低接補齊" },
        ];

  const boxColors = [
    { border: "rgba(56,189,248,0.38)", cls: "text-accent" },
    { border: "rgba(245,158,11,0.40)", cls: "text-gold" },
    { border: "rgba(16,185,129,0.38)", cls: "text-down" },
  ];

  ladderEl.innerHTML = tranches
    .map(
      (tr, idx) => `
      <div class="stat-box" style="border-color:${boxColors[idx].border};">
        <div class="stat-label">${escapeHtml(tr.label)}（${escapeHtml(tr.ratio)}）</div>
        <div class="stat-val mono ${boxColors[idx].cls}" style="font-size:15px;">≈ ${fmtPrice(tr.price)}</div>
        <div class="text-muted" style="font-size:11px;margin-top:2px;">${escapeHtml(tr.note)}</div>
      </div>`
    )
    .join("");

  const ddPct = Math.abs(Number(st.downsidePct || -7));
  riskEl.innerHTML = `⚠️ <b>回檔與停損風控提醒：</b>此股合理估值 <b>${fmtPrice(st.fairValue || p)}</b>（${escapeHtml(st.valStatus || "合理")}，安全邊際折價 ${fmtNum(st.mosPct || 6, 1)}%），近 20 日波動率 <b>${fmtNum(ind.dailyVolPct, 2)}%</b>，距參考停損價 <b>${fmtPrice(st.stopLoss)}</b> 約 <b>-${ddPct.toFixed(1)}%</b>。切忌單筆重壓，單一標的建議不超過總資金 20%~30%，跌破停損價務必嚴守紀律。<div style="font-size:11px;color:#94a3b8;margin-top:4px;">※ 以上估值區間、分批階梯與停損價位僅供研究參考，不構成投資建議。</div>`;
}

function renderDeepDiveBacktest(bt) {
  const meta = document.getElementById("ddBtAssumptions");
  if (!bt) {
    meta.textContent = "沒有足夠的已完成日 K 可回測。";
    return;
  }
  const c = bt.costs;
  const rows = [];
  if (bt.grossReturnPct != null) rows.push(`毛報酬 ${fmtSignedPct(bt.grossReturnPct)} ｜ 買進持有淨報酬 ${bt.benchmarkNetReturnPct == null ? "—" : fmtSignedPct(bt.benchmarkNetReturnPct)}`);
  if (c) rows.push(`示例成本：買／賣費 ${c.buyFeePct}%／${c.sellFeePct}% · 賣出稅 ${c.sellTaxPct}% · 每邊滑價 ${c.slippagePerSidePct}%`);
  if (bt.period?.start) rows.push(`${bt.period.start} 至 ${bt.period.end} · ${bt.period.bars} 根已完成日 K`);
  if (bt.executionNote) rows.push(bt.executionNote);
  if (bt.sampleWarning) rows.push(bt.sampleWarning);
  if (bt.openPosition) rows.push("期末仍有持倉：按最後收盤估值，不計入勝率。");
  meta.replaceChildren(...rows.map(t => { const div=document.createElement("div"); div.textContent=t; return div; }));
  const totalEl = document.getElementById("ddBtTotalRetBadge");
  totalEl.textContent = `累計淨報酬 ${fmtSignedPct(bt.totalReturnPct)}`;
  totalEl.className = `badge mono ${bt.totalReturnPct >= 0 ? "badge-up" : "badge-down"}`;

  document.getElementById("ddBtWinRate").textContent = `${fmtNum(bt.winRate, 1)}%`;
  const avgEl = document.getElementById("ddBtAvgRet");
  avgEl.textContent = fmtSignedPct(bt.avgReturnPct);
  avgEl.className = `stat-val mono ${chgClass(bt.avgReturnPct)}`;
  document.getElementById("ddBtTrades").textContent = `${bt.winCount} 勝 / ${bt.trades} 筆`;
  document.getElementById("ddBtMdd").textContent = `${fmtNum(bt.maxDrawdownPct, 2)}%`;

  const listEl = document.getElementById("ddBtRecentList");
  const recent = bt.tradeLog || bt.recentTrades || [];
  if (!recent.length) {
    listEl.innerHTML = `<div class="text-muted">近 1 年內無符合進場條件的回測交易紀錄</div>`;
    return;
  }
  listEl.innerHTML = recent
    .map(
      (t) => `
      <div class="mono research-bt-trade">
        <span style="color:var(--text-secondary);">${t.entryDate} → ${t.exitDate} (${t.holdDays}日)</span>
        <span>開盤 ${fmtPrice(t.entryPrice)} → ${fmtPrice(t.exitPrice)}</span>
        ${t.entryFillPrice == null ? "" : `<span>含滑價成交 ${fmtNum(t.entryFillPrice,3)} → ${fmtNum(t.exitFillPrice,3)}</span>`}
        ${t.grossReturnPct == null ? "" : `<span>毛 ${fmtSignedPct(t.grossReturnPct)} · 成本 ${fmtNum(t.costPct,3)} 個百分點</span>`}
        <span class="${chgClass(t.returnPct)}" style="font-weight:700;">淨 ${fmtSignedPct(t.returnPct)}</span>
        <span class="badge badge-muted" style="font-size:10px;">${escapeHtml(t.exitReason)}</span>
      </div>`
    )
    .join("");
}

async function switchDeepDiveTimeframe(tf) {
  if (!STATE.ddCode) return;
  const code = STATE.ddCode;
  const base = STATE.ddData?.base || STATE.stockMap.get(code) || { code, market: "上市", exchange: "上市" };
  const statusEl = document.getElementById("ddTfStatus");
  const legendEl = document.getElementById("ddLegend");
  const tfLabel = TF_LABEL_MAP[tf] || tf;

  STATE.ddTf = tf;
  setTimeframeButtonsState("ddTfTabs", tf, true);

  // Instant path for 1d using already-loaded Deep Dive daily candles
  if (tf === "1d" && Array.isArray(STATE.ddData?.candles) && STATE.ddData.candles.length) {
    renderDeepDiveChart(STATE.ddData.candles, { isIntraday: false, timeframeLabel: "日K" });
    setTimeframeButtonsState("ddTfTabs", "1d", false);
    if (statusEl) {
      statusEl.className = "tf-status-pill mono";
      statusEl.textContent = `日K · 共 ${STATE.ddData.candles.length} 根 · 均線依週期重算`;
    }
    return;
  }

  const cacheKey = `${code}_${tf}`;
  const cached = STATE.ddTfCache[cacheKey];
  if (cached && Date.now() - cached.ts < 60000) {
    const eff = cached.effectiveTimeframe || tf;
    STATE.ddTf = eff;
    renderDeepDiveChart(cached.candles, {
      isIntraday: cached.isIntraday,
      timeframeLabel: cached.timeframeLabel || tfLabel,
    });
    setTimeframeButtonsState("ddTfTabs", eff, false);
    if (statusEl) {
      statusEl.className = `tf-status-pill mono${cached.fallbackNotice ? " warn" : ""}`;
      statusEl.textContent = cached.fallbackNotice
        ? `⚠ ${cached.fallbackNotice}`
        : `${cached.timeframeLabel} · 共 ${cached.candles.length} 根 · 均線依週期重算`;
    }
    return;
  }

  if (statusEl) {
    statusEl.className = "tf-status-pill mono";
    statusEl.textContent = `⏳ 載入 ${code} ${tfLabel} 資料與均線中...`;
  }
  if (legendEl) {
    legendEl.innerHTML = `<span style="color:#7dd3fc;">正在載入 ${escapeHtml(code)} ${escapeHtml(tfLabel)}...</span>`;
  }

  try {
    const data = await MarketDataClient.fetchSingleStock({
      code,
      market: base.market || "上市",
      exchange: base.exchange || base.market || "上市",
      timeframe: tf,
      chartOnly: "1",
    });
    // Guard against user switching to another stock mid-request
    if (STATE.ddCode !== code) return;

    const eff = data.effectiveTimeframe || tf;
    STATE.ddTf = eff;
    STATE.ddTfCache[cacheKey] = {
      candles: data.candles || [],
      isIntraday: Boolean(data.isIntraday),
      effectiveTimeframe: eff,
      timeframeLabel: data.timeframeLabel || TF_LABEL_MAP[eff] || eff,
      fallbackNotice: data.fallbackNotice || null,
      ts: Date.now(),
    };
    renderDeepDiveChart(data.candles || [], {
      isIntraday: Boolean(data.isIntraday),
      timeframeLabel: data.timeframeLabel || TF_LABEL_MAP[eff] || eff,
    });
    setTimeframeButtonsState("ddTfTabs", eff, false);
    if (statusEl) {
      statusEl.className = `tf-status-pill mono${data.fallbackNotice ? " warn" : ""}`;
      statusEl.textContent = data.fallbackNotice
        ? `⚠ ${data.fallbackNotice}`
        : `${data.timeframeLabel || tfLabel} · 共 ${(data.candles || []).length} 根 · 均線依週期重算`;
    }
  } catch (err) {
    console.warn("[DeepDive TF Switch] fallback to 1d:", err.message);
    STATE.ddTf = "1d";
    setTimeframeButtonsState("ddTfTabs", "1d", false);
    if (STATE.ddData?.candles?.length) {
      renderDeepDiveChart(STATE.ddData.candles, { isIntraday: false, timeframeLabel: "日K" });
    }
    if (statusEl) {
      statusEl.className = "tf-status-pill mono warn";
      statusEl.textContent = `⚠ ${tfLabel} 暫時無法載入，已自動回退至日K`;
    }
  }
}

function renderDeepDiveChart(candles, opts = {}) {
  const box = document.getElementById("ddChartBox");
  const legend = document.getElementById("ddLegend");
  if (!box || !window.LightweightCharts || !candles.length) return;

  const isIntraday = Boolean(opts.isIntraday);
  const tfLabel = opts.timeframeLabel || TF_LABEL_MAP[STATE.ddTf] || "日K";

  if (STATE.ddChart) {
    STATE.ddChart.remove();
    STATE.ddChart = null;
  }
  Array.from(box.children).forEach((ch) => {
    if (ch.id !== "ddLegend") ch.remove();
  });

  const chart = LightweightCharts.createChart(box, {
    width: box.clientWidth,
    height: box.clientHeight,
    layout: {
      background: { type: "solid", color: "transparent" },
      textColor: "#94a3b8",
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: 11,
    },
    grid: {
      vertLines: { color: "rgba(30, 41, 59, 0.55)" },
      horzLines: { color: "rgba(30, 41, 59, 0.55)" },
    },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    rightPriceScale: { borderColor: "rgba(30, 41, 59, 0.9)" },
    timeScale: {
      borderColor: "rgba(30, 41, 59, 0.9)",
      timeVisible: isIntraday,
      secondsVisible: false,
    },
  });

  const candleSeries = chart.addCandlestickSeries({
    upColor: "#f43f5e",
    downColor: "#10b981",
    borderUpColor: "#f43f5e",
    borderDownColor: "#10b981",
    wickUpColor: "#f43f5e",
    wickDownColor: "#10b981",
  });
  candleSeries.setData(
    candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }))
  );

  const volSeries = chart.addHistogramSeries({
    priceFormat: { type: "volume" },
    priceScaleId: "",
  });
  volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
  volSeries.setData(
    candles.map((c) => ({
      time: c.time,
      value: Math.round((c.volume || 0) / 1000),
      color: c.close >= c.open ? "rgba(244,63,94,0.42)" : "rgba(16,185,129,0.42)",
    }))
  );

  const makeMa = (key, color, visible) => {
    const s = chart.addLineSeries({
      color,
      lineWidth: 1.6,
      priceLineVisible: false,
      lastValueVisible: false,
      visible,
    });
    s.setData(candles.filter((c) => c[key] != null).map((c) => ({ time: c.time, value: c[key] })));
    return s;
  };

  STATE.ddSeries = {
    ma5: makeMa("ma5", "#f59e0b", document.getElementById("toggleMa5").checked),
    ma20: makeMa("ma20", "#38bdf8", document.getElementById("toggleMa20").checked),
    ma60: makeMa("ma60", "#a855f7", document.getElementById("toggleMa60").checked),
  };

  const byTime = new Map(candles.map((c) => [c.time, c]));
  const showLegend = (c) => {
    if (!c) return;
    const tLabel = c.label || c.time;
    legend.innerHTML = `
      <span class="badge badge-accent" style="font-size:10px;padding:1px 5px;">${escapeHtml(tfLabel)}</span>
      <span style="color:#cbd5e1;">${escapeHtml(String(tLabel))}</span>
      <span>開 <b>${fmtPrice(c.open)}</b></span>
      <span>高 <b class="text-up">${fmtPrice(c.high)}</b></span>
      <span>低 <b class="text-down">${fmtPrice(c.low)}</b></span>
      <span>收 <b>${fmtPrice(c.close)}</b></span>
      <span>量 <b>${fmtInt(Math.round((c.volume || 0) / 1000))}張</b></span>
      <span style="color:#f59e0b;">MA5 ${c.ma5 ? fmtPrice(c.ma5) : "--"}</span>
      <span style="color:#38bdf8;">MA20 ${c.ma20 ? fmtPrice(c.ma20) : "--"}</span>
      <span style="color:#d8b4fe;">MA60 ${c.ma60 ? fmtPrice(c.ma60) : "--"}</span>
    `;
  };
  showLegend(candles[candles.length - 1]);

  chart.subscribeCrosshairMove((param) => {
    if (param && param.time != null && byTime.has(param.time)) {
      showLegend(byTime.get(param.time));
    } else {
      showLegend(candles[candles.length - 1]);
    }
  });

  chart.timeScale().fitContent();
  STATE.ddChart = chart;
  STATE.ddCandleSeries = candleSeries;
  STATE.ddShowLegend = showLegend;

  new ResizeObserver(() => {
    if (STATE.ddChart && box.clientWidth > 0) {
      STATE.ddChart.applyOptions({ width: box.clientWidth, height: box.clientHeight });
    }
  }).observe(box);
}

function renderDeepDiveRadar(scores) {
  document.getElementById("ddTotalScoreBadge").textContent = `${scores.total} / 100`;
  const bd = document.getElementById("ddScoreBreakdown");
  if (bd) {
    const dims = [
      { name: "基本估值", w: "22%", v: scores.valuation, desc: "PE/PB/殖利率" },
      { name: "營收成長", w: "22%", v: scores.growth, desc: "月營收YoY動能" },
      { name: "技術趨勢", w: "24%", v: scores.technical, desc: "MA5/20/60・RSI・MACD" },
      { name: "量價動能", w: "17%", v: scores.momentum, desc: "5/20日報酬・量比" },
      { name: "防禦穩定", w: "15%", v: scores.defense, desc: "20日波動・殖利率緩衝" },
    ];
    bd.innerHTML =
      `<div style="font-weight:700;color:#cbd5e1;margin-bottom:6px;">評分依據與權重拆解（滿分 100）：</div>` +
      `<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;">` +
      dims
        .map(
          (d) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 7px;border-radius:6px;background:rgba(10,16,30,0.7);border:1px solid rgba(30,41,59,0.75);">
            <span><b>${d.name}</b> <span class="text-muted">(${d.w})</span></span>
            <span class="mono" style="font-weight:700;color:${scoreColor(d.v)};">${d.v}</span>
          </div>`
        )
        .join("") +
      `</div>`;
  }
  const ctx = document.getElementById("ddRadarCanvas").getContext("2d");
  if (STATE.ddRadarChart) STATE.ddRadarChart.destroy();
  STATE.ddRadarChart = new Chart(ctx, {
    type: "radar",
    data: {
      labels: ["基本估值", "營收成長", "技術趨勢", "量價動能", "防禦穩定"],
      datasets: [
        {
          label: "五維評分",
          data: [scores.valuation, scores.growth, scores.technical, scores.momentum, scores.defense],
          backgroundColor: "rgba(56, 189, 248, 0.22)",
          borderColor: "#38bdf8",
          borderWidth: 2,
          pointBackgroundColor: "#f43f5e",
          pointRadius: 3.5,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        r: {
          min: 0,
          max: 100,
          ticks: { display: false, stepSize: 25 },
          pointLabels: { color: "#cbd5e1", font: { size: 12, family: "'Noto Sans TC', sans-serif" } },
          grid: { color: "rgba(51, 65, 85, 0.65)" },
          angleLines: { color: "rgba(51, 65, 85, 0.65)" },
        },
      },
      plugins: { legend: { display: false } },
    },
  });
}

function explainAiError(message, status) {
  const text = String(message || "");
  if (text.includes("GEMINI_API_KEY") || text.includes("API key") || status === 500 && text.includes("環境變數")) {
    return "AI 診斷目前無法使用。請在 Vercel 這個專案的環境變數加上 GEMINI_API_KEY，然後重新部署。金鑰可在 Google AI Studio 申請。";
  }
  if (status === 429) return "AI 診斷現在太忙，請稍後再按一次。";
  if (status >= 500) return "AI 診斷暫時沒有回應，請稍後再試。";
  return text || "診斷沒有完成。";
}

async function askStockAi() {
  const button = document.getElementById("ddAskAiBtn");
  const label = button?.querySelector("span");
  const top = document.getElementById("ddAiTopStatus");
  const out = document.getElementById("ddAiOutput");
  const snapshot = STATE.stockMap.get(STATE.ddCode) || {};
  const data = STATE.ddData;
  const base = data?.base || snapshot;
  const code = base.code || STATE.ddCode;
  const name = base.name || "";
  const show = (text) => {
    if (top) {
      top.hidden = false;
      top.textContent = text;
    }
    if (out) out.textContent = text;
  };
  if (!code) {
    show("請先選擇一檔股票。");
    return;
  }
  if (button) button.disabled = true;
  if (label) label.textContent = "診斷中…";
  show(data
    ? `正在為 ${code} ${name} 寫診斷，完成後會出現在這頁下方。`
    : `K 線還在載入。先用每日公開資料為 ${code} ${name} 寫診斷，完成後出現在這頁下方。`);
  out?.scrollIntoView({ behavior: "smooth", block: "center" });
  const customPrompt = document.getElementById("ddAiPromptInput")?.value.trim() || "";
  const prompt = customPrompt || `請用繁體中文、白話，針對 ${code} ${name} 說明風險、營收、估價，以及要留意的價位。`;
  try {
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        stockContext: {
          code,
          name,
          market: base.market,
          sector: base.sector,
          price: data?.price || base.price,
          changePct: data?.changePct || base.changePct,
          pe: base.pe,
          pb: base.pb,
          yield: base.yield,
          revYoY: base.revYoY,
          major400Pct: base.major400Pct || 0,
          major1000Pct: base.major1000Pct || 0,
          shareholders: base.shareholders || 0,
          instNetLots: base.instNetLots || 0,
          marginDiff: base.marginDiff || 0,
          chipSignals: base.chipSignals || [],
          indicators: data?.indicators || null,
          scores: data?.scores || null,
          strategy: data?.strategy || null,
        },
      }),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || json.error || !json.reply) {
      show(explainAiError(json.error, resp.status));
      return;
    }
    if (out) out.textContent = json.reply;
    if (top) top.textContent = "診斷寫好了，請看這頁下方的報告。";
  } catch {
    show("連不上診斷服務，請稍後再試。");
  } finally {
    if (button) button.disabled = false;
    if (label) label.textContent = "一鍵 Gemini AI 深度診斷";
  }
}

/* ---------- VIEW 5.2: STOCK PK ARENA ---------- */
function runPkPreset(c1, c2, c3) {
  document.getElementById("pkCode1").value = c1 || "";
  document.getElementById("pkCode2").value = c2 || "";
  document.getElementById("pkCode3").value = c3 || "";
  runStockPk();
}

async function runStockPk() {
  const codes = [
    document.getElementById("pkCode1").value.trim().toUpperCase(),
    document.getElementById("pkCode2").value.trim().toUpperCase(),
    document.getElementById("pkCode3").value.trim().toUpperCase(),
  ].filter((c, i, arr) => c && arr.indexOf(c) === i);

  const banner = document.getElementById("pkStatusBanner");
  if (codes.length < 2) {
    banner.style.display = "block";
    banner.innerHTML = `<div class="text-up">請至少輸入 2 檔不同的台股或 ETF 代號進行 PK 對決！</div>`;
    return;
  }

  banner.style.display = "block";
  banner.innerHTML = `<div class="mono text-accent">正在同步向雲端抓取 ${codes.join(" vs ")} 近 1 年歷史 K 線、技術指標與回測績效...</div>`;
  document.getElementById("pkVerdictCard").style.display = "none";
  document.getElementById("pkChartsRow").style.display = "none";
  document.getElementById("pkTableCard").style.display = "none";

  try {
    const results = await Promise.all(
      codes.map(async (code) => {
        const base = STATE.stockMap.get(code) || {
          code,
          name: code,
          market: code.startsWith("00") ? "ETF" : "上市",
          exchange: "上市",
          sector: "--",
          pe: 0,
          pb: 0,
          yield: 0,
          revYoY: 0,
          major400Pct: 0,
          instNetLots: 0,
          riskFlags: [],
        };
        const qs = new URLSearchParams({
          code: base.code,
          market: base.market || "上市",
          exchange: base.exchange || base.market || "上市",
          pe: String(base.pe || 0),
          pb: String(base.pb || 0),
          yield: String(base.yield || 0),
          revYoY: String(base.revYoY || 0),
        });
        const r = await fetch(`/api/stock?${qs.toString()}`);
        const data = await r.json();
        if (!r.ok) throw new Error(`${code}: ${data.error || "查詢失敗"}`);
        return { base, api: data };
      })
    );

    banner.style.display = "none";
    renderPkResults(results);
  } catch (err) {
    banner.style.display = "block";
    banner.innerHTML = `<div class="text-up">PK 對決載入失敗：${escapeHtml(err.message)}</div>`;
  }
}

function classifyInvestorFit(item) {
  const b = item.base;
  const s = item.api.scores;
  if ((b.yield || 0) >= 5.0 || s.defense >= 80) return "適合穩健領息／防禦存股型";
  if ((b.revYoY || 0) >= 20 || s.growth >= 80) return "適合積極波段／成長進攻型";
  if ((b.major400Pct || 0) >= 70 && (b.instNetLots || 0) > 0) return "適合跟隨法人籌碼波段型";
  return "適合核心均衡配置型";
}

function renderPkResults(items) {
  document.getElementById("pkVerdictCard").style.display = "block";
  document.getElementById("pkChartsRow").style.display = "grid";
  document.getElementById("pkTableCard").style.display = "block";

  const sorted = [...items].sort((a, b) => b.api.scores.total - a.api.scores.total);
  const champ = sorted[0];

  document.getElementById("pkVerdictContent").innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
      <div>
        <div style="font-size:12px;color:#fcd34d;font-weight:700;letter-spacing:0.05em;">🏆 綜合量化對決勝出</div>
        <div style="font-size:21px;font-weight:800;margin-top:2px;">
          ${champ.base.code} ${escapeHtml(champ.base.name)}
          <span class="badge badge-gold mono" style="font-size:13px;margin-left:8px;">綜合評分 ${champ.api.scores.total} 分 (${champ.api.scores.rating})</span>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${items
          .map(
            (it) => `
          <div style="padding:8px 11px;border-radius:9px;background:rgba(10,16,30,0.78);border:1px solid var(--border-subtle);font-size:12px;">
            <b class="mono" style="color:#38bdf8;">${it.base.code}</b> <b>${escapeHtml(it.base.name)}</b>：
            <span style="color:#e2e8f0;">${classifyInvestorFit(it)}</span>
          </div>`
          )
          .join("")}
      </div>
    </div>
  `;

  // 1. Overlapping 5-D Radar Chart
  const colors = [
    { stroke: "#38bdf8", fill: "rgba(56,189,248,0.22)" },
    { stroke: "#f43f5e", fill: "rgba(244,63,94,0.20)" },
    { stroke: "#f59e0b", fill: "rgba(245,158,11,0.20)" },
  ];
  const rCtx = document.getElementById("pkRadarCanvas").getContext("2d");
  if (STATE.pkRadarChart) STATE.pkRadarChart.destroy();
  STATE.pkRadarChart = new Chart(rCtx, {
    type: "radar",
    data: {
      labels: ["基本估值", "營收成長", "技術趨勢", "量價動能", "防禦穩定"],
      datasets: items.map((it, idx) => ({
        label: `${it.base.code} ${it.base.name}`,
        data: [
          it.api.scores.valuation,
          it.api.scores.growth,
          it.api.scores.technical,
          it.api.scores.momentum,
          it.api.scores.defense,
        ],
        borderColor: colors[idx % 3].stroke,
        backgroundColor: colors[idx % 3].fill,
        borderWidth: 2.2,
        pointRadius: 3,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        r: {
          min: 0,
          max: 100,
          ticks: { display: false, stepSize: 25 },
          pointLabels: { color: "#cbd5e1", font: { size: 12 } },
          grid: { color: "rgba(51,65,85,0.65)" },
          angleLines: { color: "rgba(51,65,85,0.65)" },
        },
      },
      plugins: { legend: { labels: { color: "#e2e8f0", font: { size: 12 } } } },
    },
  });

  // 2. Normalized 6-Month Cumulative Return Comparison Line Chart
  const recentMaps = items.map((it) => {
    const slice = (it.api.candles || []).slice(-125);
    const m = new Map(slice.map((c) => [c.time, c.close]));
    return { slice, m };
  });
  const commonDates = recentMaps[0].slice
    .map((c) => c.time)
    .filter((d) => recentMaps.every((rm) => rm.m.has(d)));

  const lCtx = document.getElementById("pkReturnLineCanvas").getContext("2d");
  if (STATE.pkReturnChart) STATE.pkReturnChart.destroy();
  STATE.pkReturnChart = new Chart(lCtx, {
    type: "line",
    data: {
      labels: commonDates.map((d) => d.slice(5)),
      datasets: items.map((it, idx) => {
        const baseClose = recentMaps[idx].m.get(commonDates[0]) || 1;
        return {
          label: `${it.base.code} ${it.base.name}`,
          data: commonDates.map((d) => Number((((recentMaps[idx].m.get(d) - baseClose) / baseClose) * 100).toFixed(2))),
          borderColor: colors[idx % 3].stroke,
          borderWidth: 2.2,
          pointRadius: 0,
          tension: 0.15,
        };
      }),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { ticks: { color: "#94a3b8", maxTicksLimit: 8 }, grid: { color: "rgba(30,41,59,0.4)" } },
        y: { ticks: { color: "#94a3b8", callback: (v) => `${v > 0 ? "+" : ""}${v}%` }, grid: { color: "rgba(30,41,59,0.55)" } },
      },
      plugins: { legend: { labels: { color: "#e2e8f0", font: { size: 12 } } } },
    },
  });

  // 3. Side-by-Side Comparison Table
  document.getElementById("pkTableHead").innerHTML = `
    <tr>
      <th class="left" style="width:190px;">對決維度指標</th>
      ${items
        .map(
          (it, idx) => `
        <th class="center" style="cursor:pointer;" onclick="openStockDeepDive('${it.base.code}')">
          <span style="color:${colors[idx % 3].stroke};font-weight:800;">${it.base.code} ${escapeHtml(it.base.name)}</span>
          <div style="font-size:10.5px;color:var(--text-muted);font-weight:500;">${escapeHtml(it.base.market)} · ${escapeHtml(it.base.etfCategory || it.base.sector)}</div>
        </th>`
        )
        .join("")}
    </tr>`;

  const rows = [
    { label: "最新收盤價 / 漲跌幅", vals: items.map((i) => `${fmtPrice(i.api.price)} (${fmtSignedPct(i.api.changePct)})`), raw: items.map((i) => i.api.changePct), higherBetter: true },
    { label: "綜合量化總分", vals: items.map((i) => `${i.api.scores.total} 分 (${i.api.scores.rating})`), raw: items.map((i) => i.api.scores.total), higherBetter: true },
    { label: "本益比 (PE)", vals: items.map((i) => (i.base.pe > 0 ? `${fmtNum(i.base.pe, 2)}x` : "--")), raw: items.map((i) => (i.base.pe > 0 ? i.base.pe : 9999)), higherBetter: false },
    { label: "股價淨值比 (PB)", vals: items.map((i) => (i.base.pb > 0 ? `${fmtNum(i.base.pb, 2)}x` : "--")), raw: items.map((i) => (i.base.pb > 0 ? i.base.pb : 9999)), higherBetter: false },
    { label: "現金殖利率", vals: items.map((i) => (i.base.yield > 0 ? `${fmtNum(i.base.yield, 2)}%` : "--")), raw: items.map((i) => i.base.yield || 0), higherBetter: true },
    { label: "最新月營收 YoY", vals: items.map((i) => (i.base.market === "ETF" ? "ETF" : fmtSignedPct(i.base.revYoY))), raw: items.map((i) => (i.base.market === "ETF" ? -9999 : i.base.revYoY || 0)), higherBetter: true },
    { label: "400張以上大戶持股", vals: items.map((i) => (i.base.major400Pct > 0 ? `${fmtNum(i.base.major400Pct, 1)}%` : "--")), raw: items.map((i) => i.base.major400Pct || 0), higherBetter: true },
    { label: "三大法人買賣超", vals: items.map((i) => `${i.base.instNetLots > 0 ? "+" : ""}${fmtInt(i.base.instNetLots || 0)} 張`), raw: items.map((i) => i.base.instNetLots || 0), higherBetter: true },
    { label: "近 20 日報酬率", vals: items.map((i) => fmtSignedPct(i.api.indicators.ret20d)), raw: items.map((i) => i.api.indicators.ret20d), higherBetter: true },
    { label: "RSI(14) / MACD 訊號", vals: items.map((i) => `${i.api.indicators.rsi14} · ${i.api.indicators.macd.signal}`), raw: null },
    { label: "1年策略回測勝率 / 累計報酬", vals: items.map((i) => `${i.api.backtest?.winRate ?? "--"}% / ${fmtSignedPct(i.api.backtest?.totalReturnPct ?? 0)}`), raw: items.map((i) => i.api.backtest?.totalReturnPct ?? -999), higherBetter: true },
    { label: "策略風險報酬比 (R/R)", vals: items.map((i) => `${i.api.strategy.rrRatio} : 1 (目標 ${fmtPrice(i.api.strategy.targetPrice)})`), raw: items.map((i) => i.api.strategy.rrRatio), higherBetter: true },
    {
      label: "風險避雷警示",
      vals: items.map((i) => {
        const fl = [...(i.base.riskFlags || [])];
        if (i.api.indicators.rsi14 >= 80) fl.push("⚠️ 追高注意");
        return fl.length ? renderRiskBadges(fl) : `<span style="color:#34d399;">✓ 無異常警示</span>`;
      }),
      raw: null,
      isHtml: true,
    },
  ];

  document.getElementById("pkTableBody").innerHTML = rows
    .map((r) => {
      let winIdx = -1;
      if (r.raw) {
        const best = r.higherBetter ? Math.max(...r.raw) : Math.min(...r.raw);
        if (best !== 9999 && best !== -9999) {
          winIdx = r.raw.indexOf(best);
        }
      }
      return `
        <tr>
          <td class="left" style="font-weight:700;color:var(--text-secondary);">${r.label}</td>
          ${r.vals
            .map(
              (v, idx) =>
                `<td class="center mono ${idx === winIdx ? "pk-winner-cell" : ""}">${r.isHtml ? v : escapeHtml(v)}</td>`
            )
            .join("")}
        </tr>`;
    })
    .join("");
}

/* ---------- VIEW 5.5: AI PORTFOLIO BUILDER ---------- */
const BUILDER_STRATEGIES = {
  dividend: {
    name: "🛡️ 穩健領息存股組",
    roles: [
      { key: "core", label: "存股核心", badgeClass: "role-core", weight: 70 },
      { key: "defense", label: "防禦權值", badgeClass: "role-defense", weight: 30 },
    ],
  },
  balanced: {
    name: "⚖️ 核心衛星・攻守兼備組",
    roles: [
      { key: "core", label: "核心存股", badgeClass: "role-core", weight: 40 },
      { key: "growth", label: "資優成長", badgeClass: "role-growth", weight: 35 },
      { key: "smart", label: "大戶吃貨", badgeClass: "role-smart", weight: 25 },
    ],
  },
  growth: {
    name: "🚀 潛在資優成長組",
    roles: [
      { key: "growth", label: "資優黑馬", badgeClass: "role-growth", weight: 60 },
      { key: "alpha", label: "AI強勢龍頭", badgeClass: "role-alpha", weight: 40 },
    ],
  },
  smartmoney: {
    name: "🐋 主力大戶順風車組",
    roles: [
      { key: "smart", label: "大戶佈局", badgeClass: "role-smart", weight: 75 },
      { key: "etf", label: "動能ETF", badgeClass: "role-etf", weight: 25 },
    ],
  },
};

function setBuilderCapital(val) {
  document.getElementById("bldCapitalInput").value = val;
  document.querySelectorAll("#view-builder .chip-row .chip").forEach((c) => {
    const m = c.getAttribute("onclick") || "";
    c.classList.toggle("active", m.includes(`(${val})`));
  });
  renderBuilderView();
}

function getBuilderRolePool(roleKey, minYield) {
  const picks = STATE.summary?.picks || {};
  const smartPicks = STATE.summary?.smartMoneyPicks || [];
  const fullPool = STATE.allLoaded ? STATE.allStocks : Array.from(STATE.stockMap.values());

  const merged = [];
  const seen = new Set();
  const pushList = (arr) => {
    (arr || []).forEach((s) => {
      if (!s || !s.code || s.price <= 0 || seen.has(s.code)) return;
      seen.add(s.code);
      merged.push(s);
    });
  };

  if (roleKey === "core") {
    // Interleave top High-Dividend / Market-Cap ETFs with top Dividend Vault stocks for true core stability
    const coreEtfs = (picks.hotEtfs || []).filter(
      (e) => (e.etfCategory === "高股息" || e.etfCategory === "市值型") && (e.yield || 0) <= 15
    );
    const coreStocks = (picks.dividendVault || []).filter(
      (s) => s.market !== "ETF" && (s.yield || 0) <= 14.5 && !s.name.includes("*")
    );
    const maxLen = Math.max(coreEtfs.length, coreStocks.length);
    for (let i = 0; i < maxLen; i++) {
      if (coreEtfs[i]) pushList([coreEtfs[i]]);
      if (coreStocks[i]) pushList([coreStocks[i]]);
    }
    pushList(
      fullPool
        .filter((s) => ((s.yield >= 4.2 && s.yield <= 14.5) || s.market === "ETF") && s.volLots >= 150 && s.etfCategory !== "槓桿反向" && !s.name.includes("*"))
        .sort((a, b) => (b.dividendScore || 0) + Math.min(12, b.yield || 0) * 2.5 - ((a.dividendScore || 0) + Math.min(12, a.yield || 0) * 2.5))
    );
  } else if (roleKey === "defense") {
    pushList(
      (picks.dividendVault || []).filter(
        (s) => (s.market !== "ETF" || s.etfCategory === "市值型" || s.etfCategory === "債券型") && (s.yield || 0) <= 14.5 && !s.name.includes("*")
      )
    );
    pushList(
      fullPool
        .filter((s) => s.volLots >= 250 && s.yield >= 3.2 && s.yield <= 14.5 && (s.market === "ETF" || (s.pe >= 5 && s.pe <= 22)) && !s.name.includes("*"))
        .sort((a, b) => (b.dividendScore || 0) * 0.6 + (b.totalScore || 0) * 0.4 - ((a.dividendScore || 0) * 0.6 + (a.totalScore || 0) * 0.4))
    );
  } else if (roleKey === "growth") {
    pushList((picks.hiddenGems || []).filter((s) => !s.name.includes("*")));
    pushList(
      fullPool
        .filter((s) => s.market !== "ETF" && s.volLots >= 100 && s.revYoY >= 10 && s.pe >= 5 && s.pe <= 26 && (s.yield || 0) <= 15 && !s.name.includes("*"))
        .sort((a, b) => (b.valueGrowthScore || 0) * 0.65 + (b.totalScore || 0) * 0.35 - ((a.valueGrowthScore || 0) * 0.65 + (a.totalScore || 0) * 0.35))
    );
  } else if (roleKey === "alpha") {
    pushList((picks.alphaBuy || []).filter((s) => !s.name.includes("*")));
    pushList(
      fullPool
        .filter((s) => s.market !== "ETF" && s.volLots >= 300 && (s.yield || 0) <= 15 && !s.name.includes("*"))
        .sort((a, b) => (b.totalScore || 0) * 0.7 + (b.momentumScore || 0) * 0.3 - ((a.totalScore || 0) * 0.7 + (a.momentumScore || 0) * 0.3))
    );
  } else if (roleKey === "smart") {
    pushList(smartPicks.filter((s) => !s.name.includes("*")));
    pushList(
      fullPool
        .filter((s) => s.market !== "ETF" && s.volLots >= 150 && ((s.instNetLots || 0) > 0 || (s.major400Pct || 0) >= 55) && !s.name.includes("*"))
        .sort((a, b) => ((b.major400Pct || 0) * 0.5 + (b.instVolRatio || 0) * 1.2 + (b.totalScore || 0) * 0.4) - ((a.major400Pct || 0) * 0.5 + (a.instVolRatio || 0) * 1.2 + (a.totalScore || 0) * 0.4))
    );
  } else if (roleKey === "etf") {
    pushList((picks.hotEtfs || []).filter((e) => e.etfCategory !== "槓桿反向"));
    pushList(
      fullPool
        .filter((s) => s.market === "ETF" && s.volLots >= 200 && s.etfCategory !== "槓桿反向")
        .sort((a, b) => (b.totalScore || 0) * 0.6 + Math.min(30, (b.tradeValue || 0)) - ((a.totalScore || 0) * 0.6 + Math.min(30, (a.tradeValue || 0))))
    );
  }

  pushList(fullPool.filter((s) => s.volLots >= 100 && s.etfCategory !== "槓桿反向" && (s.yield || 0) <= 15 && !s.name.includes("*")));

  if (minYield > 0) {
    merged.sort((a, b) => {
      const aY = Math.min(14, a.yield || 0);
      const bY = Math.min(14, b.yield || 0);
      const aHit = aY >= minYield ? 1 : 0;
      const bHit = bY >= minYield ? 1 : 0;
      if (aHit !== bHit) return bHit - aHit;
      return (b.totalScore || 50) + bY * 2.2 - ((a.totalScore || 50) + aY * 2.2);
    });
  }
  return merged;
}

function allocateBuilderSlots(roles, totalCount) {
  const counts = roles.map(() => 1);
  let rem = Math.max(0, totalCount - roles.length);
  const rawExtras = roles.map((r) => (r.weight / 100) * rem);
  const floors = rawExtras.map((x) => Math.floor(x));
  floors.forEach((f, i) => (counts[i] += f));
  let left = rem - floors.reduce((a, b) => a + b, 0);
  const fracs = rawExtras.map((x, i) => ({ i, frac: x - floors[i] })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < left; k++) {
    counts[fracs[k % fracs.length].i]++;
  }

  const slots = [];
  roles.forEach((r, idx) => {
    const n = counts[idx];
    const perW = r.weight / n;
    for (let j = 0; j < n; j++) {
      slots.push({
        roleKey: r.key,
        roleLabel: r.label,
        badgeClass: r.badgeClass,
        targetWeight: perW,
      });
    }
  });
  return slots;
}

function buildOneLineReason(s, roleKey) {
  if (roleKey === "smart") {
    const m400 = s.major400Pct ? `400張大戶 ${fmtNum(s.major400Pct, 1)}%` : "籌碼集中";
    const inst = s.instNetLots > 0 ? `・法人買超 +${fmtInt(s.instNetLots)}張` : "";
    const mrg = s.marginDiff < 0 ? `・融資減 ${fmtInt(Math.abs(s.marginDiff))}張` : "";
    return `${m400}${inst}${mrg}`;
  }
  if (roleKey === "core" || roleKey === "defense") {
    const yld = s.yield > 0 ? `殖利率 ${fmtNum(s.yield, 2)}%` : "穩健核心";
    const pe = s.pe > 0 ? `・PE ${fmtNum(s.pe, 1)}x` : s.etfCategory ? `・${s.etfCategory}ETF` : "";
    return `${yld}${pe}・存股防禦 ${s.dividendScore || s.totalScore} 分`;
  }
  if (roleKey === "growth") {
    const yoy = s.revYoY ? `月營收 YoY ${fmtSignedPct(s.revYoY)}` : "基本面成長";
    const pe = s.pe > 0 ? `・本益比 ${fmtNum(s.pe, 1)}x` : "";
    return `${yoy}${pe}，價值成長黑馬`;
  }
  if (roleKey === "etf") {
    const cat = s.etfCategory ? `${s.etfCategory}ETF` : "熱門ETF";
    const yld = s.yield > 0 ? `・殖利率 ${fmtNum(s.yield, 2)}%` : "";
    return `${cat}${yld}・日均量 ${fmtInt(s.volLots)} 張`;
  }
  return `量化總分 ${s.totalScore}・營收 YoY ${fmtSignedPct(s.revYoY)}・強勢核心龍頭`;
}

function formatQtyLabel(shares) {
  const lots = Math.floor(shares / 1000);
  const odd = shares % 1000;
  if (lots > 0 && odd > 0) return `${lots} 張 + ${fmtInt(odd)} 股`;
  if (lots > 0) return `${fmtInt(shares)} 股 (${lots} 張)`;
  return `${fmtInt(odd)} 股 (零股)`;
}

function getDividendFrequency(code) {
  const monthly = new Set(["00929", "00940", "00939", "00934", "00936", "00946", "00944", "00933B", "00937B", "00948B", "00953B", "00772B"]);
  const quarterly = new Set(["00878", "0056", "00919", "00713", "00915", "00918", "00891", "00927", "00712", "00900", "00679B", "00687B", "00720B", "00751B", "2330"]);
  const semi = new Set(["0050", "006208", "00881", "00922", "00923", "00692", "00850"]);
  if (monthly.has(code)) return { freq: 12, label: "月配" };
  if (quarterly.has(code)) return { freq: 4, label: "季配" };
  if (semi.has(code)) return { freq: 2, label: "半年配" };
  return { freq: 1, label: "年配" };
}

function fillBuilderWish(text, capitalVal) {
  document.getElementById("bldWishInput").value = text;
  if (capitalVal) setBuilderCapital(capitalVal);
}

async function runAiWishlistBuilder() {
  const wish = document.getElementById("bldWishInput").value.trim();
  if (!wish) {
    alert("請先輸入您的投資許願需求！");
    return;
  }
  const capital = Math.max(10000, Number(document.getElementById("bldCapitalInput").value) || 300000);
  const count = Math.max(3, Math.min(8, Number(document.getElementById("bldCountSlider").value) || 5));
  const unitMode = STATE.bldUnit;

  const statusEl = document.getElementById("bldWishStatus");
  statusEl.style.display = "block";
  statusEl.textContent = "✨ Gemini AI 投組經理正在根據您的願望從全市場高分池挑股配重...";

  // Build diverse candidate pool (respecting lot affordability if in lot mode)
  const picks = STATE.summary?.picks || {};
  const rawPool = [
    ...(picks.dividendVault || []).slice(0, 15),
    ...(picks.hotEtfs || []).slice(0, 15),
    ...(picks.hiddenGems || []).slice(0, 15),
    ...(STATE.summary?.smartMoneyPicks || []).slice(0, 15),
    ...(picks.alphaBuy || []).slice(0, 15),
  ];
  const seen = new Set();
  const candidates = [];
  const maxLotPrice = (capital / Math.max(count - 1, 2)) / 1000;
  for (const s of rawPool) {
    if (!s || seen.has(s.code) || (s.name || "").includes("*")) continue;
    if (unitMode === "lot" && s.price > maxLotPrice * 1.4) continue;
    seen.add(s.code);
    candidates.push({
      code: s.code,
      name: s.name,
      market: s.market,
      sector: s.etfCategory || s.sector,
      price: s.price,
      pe: s.pe,
      yield: s.yield,
      revYoY: s.revYoY,
      major400Pct: s.major400Pct || 0,
      instNetLots: s.instNetLots || 0,
      score: s.totalScore,
      riskFlags: s.riskFlags || [],
    });
  }

  try {
    const r = await fetch("/api/portfolio-ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wish, capital, unitMode, count, candidates }),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error || "AI 配股失敗");

    STATE.bldWishOverride = json;
    document.getElementById("bldWishExitBtn").style.display = "inline-flex";
    statusEl.innerHTML = `<b style="color:#fcd34d;">✨ AI 客製化投組【${escapeHtml(json.strategyTitle || "專屬配置")}】：</b>${escapeHtml(json.summary || "")} <span class="badge badge-muted mono" style="margin-left:6px;">${escapeHtml(json.model || "gemini")}</span>`;
    renderBuilderView();
  } catch (err) {
    statusEl.innerHTML = `<span class="text-up">AI 許願池呼叫失敗：${escapeHtml(err.message)}</span>`;
  }
}

function computeSmartPortfolio() {
  const capital = Math.max(10000, Number(document.getElementById("bldCapitalInput").value) || 300000);
  const unitMode = STATE.bldUnit; // 'odd' | 'lot'
  const feeDiscount = Number(document.getElementById("bldFeeDiscount").value) || 0.6;
  const feeRate = 0.001425 * feeDiscount;
  const targetCount = Math.max(3, Math.min(10, Number(document.getElementById("bldCountSlider").value) || 5));
  const minYield = Number(document.getElementById("bldMinYieldSlider").value) || 0;
  const strat = BUILDER_STRATEGIES[STATE.bldStrategy] || BUILDER_STRATEGIES.balanced;

  const chosenCodes = new Set();
  const sectorCount = {};
  const sectorWeight = {};
  const items = [];
  let remainingCash = capital;
  const calcFee = (amt) => (amt > 0 ? Math.max(1, Math.floor(amt * feeRate)) : 0);

  // If AI Wishlist override is active, build directly from Gemini's picks!
  if (STATE.bldWishOverride && Array.isArray(STATE.bldWishOverride.picks) && STATE.bldWishOverride.picks.length) {
    const rawPicks = STATE.bldWishOverride.picks.filter((p) => !STATE.bldExcluded.has(p.code) && STATE.stockMap.has(p.code));
    const sumW = rawPicks.reduce((a, p) => a + (Number(p.weight) || 20), 0) || 100;
    for (const wp of rawPicks) {
      const picked = STATE.stockMap.get(wp.code);
      if (!picked || chosenCodes.has(picked.code)) continue;
      const targetWeight = ((Number(wp.weight) || 20) / sumW) * 100;
      const idealBudget = capital * (targetWeight / 100);
      let shares =
        unitMode === "lot"
          ? Math.floor(Math.min(remainingCash, idealBudget * 1.25) / (picked.price * 1000 * (1 + feeRate))) * 1000
          : Math.floor(Math.min(remainingCash, idealBudget) / (picked.price * (1 + feeRate)));
      while (shares > 0 && shares * picked.price + calcFee(shares * picked.price) > remainingCash) {
        shares -= unitMode === "lot" ? 1000 : 1;
      }
      if (shares <= 0) continue;
      const stockCost = shares * picked.price;
      const fee = calcFee(stockCost);
      const totalCost = stockCost + fee;
      remainingCash -= totalCost;
      chosenCodes.add(picked.code);
      items.push({
        stock: picked,
        roleKey: "ai",
        roleLabel: wp.role || "AI嚴選",
        badgeClass: "role-alpha",
        targetWeight,
        shares,
        stockCost,
        fee,
        totalCost,
        buyZone: picked.entryZone || picked.buyZone || `${fmtPrice(picked.price * 0.97)}~${fmtPrice(picked.price * 1.01)}`,
        stopLoss: picked.stopLoss || Number((picked.price * 0.92).toFixed(2)),
        targetPrice: picked.targetPrice || Number((picked.price * 1.15).toFixed(2)),
        reason: wp.reason || buildOneLineReason(picked, "alpha"),
      });
    }
  } else {
    const slots = allocateBuilderSlots(strat.roles, targetCount);
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const pool = getBuilderRolePool(slot.roleKey, minYield);
      const idealBudget = capital * (slot.targetWeight / 100);
      const remSlots = slots.length - i;
      const maxSlotBudget =
        unitMode === "lot"
          ? Math.min(remainingCash, Math.max(idealBudget * 1.45, (remainingCash / remSlots) * 1.35))
          : Math.min(remainingCash, idealBudget);

      let picked = null;
      for (const s of pool) {
        if (chosenCodes.has(s.code) || STATE.bldExcluded.has(s.code)) continue;
        const isEtf = s.market === "ETF";
        const sec = s.sector || "其他";
        if (!isEtf) {
          if ((sectorCount[sec] || 0) >= 2) continue;
          if ((sectorWeight[sec] || 0) + slot.targetWeight > 40.5) continue;
        }
        if (unitMode === "lot") {
          const oneLotCost = s.price * 1000 + calcFee(s.price * 1000);
          if (oneLotCost > maxSlotBudget || oneLotCost > remainingCash) continue;
        } else {
          const oneShareCost = s.price + calcFee(s.price);
          if (oneShareCost > remainingCash) continue;
        }
        picked = s;
        break;
      }
      if (!picked) continue;

      let shares = 0;
      if (unitMode === "lot") {
        const budgetForLots = Math.min(remainingCash, Math.max(idealBudget, picked.price * 1000 + calcFee(picked.price * 1000)));
        const lots = Math.floor(budgetForLots / (picked.price * 1000 * (1 + feeRate)));
        shares = Math.max(1, lots) * 1000;
        while (shares > 0 && shares * picked.price + calcFee(shares * picked.price) > remainingCash) {
          shares -= 1000;
        }
      } else {
        shares = Math.floor(idealBudget / (picked.price * (1 + feeRate)));
        while (shares > 0 && shares * picked.price + calcFee(shares * picked.price) > remainingCash) {
          shares -= 1;
        }
      }
      if (shares <= 0) continue;

      const stockCost = shares * picked.price;
      const fee = calcFee(stockCost);
      const totalCost = stockCost + fee;
      remainingCash -= totalCost;

      chosenCodes.add(picked.code);
      if (picked.market !== "ETF") {
        const sec = picked.sector || "其他";
        sectorCount[sec] = (sectorCount[sec] || 0) + 1;
        sectorWeight[sec] = (sectorWeight[sec] || 0) + slot.targetWeight;
      }

      items.push({
        stock: picked,
        roleKey: slot.roleKey,
        roleLabel: slot.roleLabel,
        badgeClass: slot.badgeClass,
        targetWeight: slot.targetWeight,
        shares,
        stockCost,
        fee,
        totalCost,
        buyZone: picked.entryZone || picked.buyZone || `${fmtPrice(picked.price * 0.97)}~${fmtPrice(picked.price * 1.01)}`,
        stopLoss: picked.stopLoss || Number((picked.price * 0.92).toFixed(2)),
        targetPrice: picked.targetPrice || Number((picked.price * 1.15).toFixed(2)),
        reason: buildOneLineReason(picked, slot.roleKey),
      });
    }
  }

  // Cash-sweep pass: deploy leftover cash smoothly without exceeding 40% non-ETF industry cap
  if (items.length > 0 && remainingCash > 0) {
    const stepUnit = unitMode === "lot" ? 1000 : 1;
    let improved = true;
    let guard = 0;
    while (improved && guard < 25) {
      improved = false;
      guard++;
      const curTotal = items.reduce((a, it) => a + it.totalCost, 0) || 1;
      // Pick item most under its target weight that we can still afford
      const ordered = [...items].sort((a, b) => {
        const diffA = a.targetWeight - (a.totalCost / capital) * 100;
        const diffB = b.targetWeight - (b.totalCost / capital) * 100;
        return diffB - diffA;
      });
      for (const it of ordered) {
        const addShares =
          unitMode === "lot"
            ? Math.floor(remainingCash / (it.stock.price * 1000 * (1 + feeRate))) * 1000
            : Math.floor(Math.min(remainingCash, capital * 0.08) / (it.stock.price * (1 + feeRate)));
        const actualAdd = unitMode === "lot" ? Math.min(addShares, 1000) : Math.max(stepUnit, addShares);
        if (actualAdd < stepUnit) continue;

        const newShares = it.shares + actualAdd;
        const newStockCost = newShares * it.stock.price;
        const newFee = calcFee(newStockCost);
        const deltaCost = newStockCost + newFee - it.totalCost;
        if (deltaCost <= 0 || deltaCost > remainingCash) continue;

        // Check 40% non-ETF sector weight cap
        if (it.stock.market !== "ETF") {
          const sec = it.stock.sector || "其他";
          const secCost =
            items
              .filter((x) => x.stock.market !== "ETF" && x.stock.sector === sec)
              .reduce((a, x) => a + x.totalCost, 0) + deltaCost;
          if ((secCost / (curTotal + deltaCost)) * 100 > 40.5) continue;
        }

        it.shares = newShares;
        it.stockCost = newStockCost;
        it.fee = newFee;
        it.totalCost = newStockCost + newFee;
        remainingCash -= deltaCost;
        improved = true;
        break;
      }
    }
  }

  // Final metrics
  const investedTotal = items.reduce((a, it) => a + it.totalCost, 0);
  const totalFees = items.reduce((a, it) => a + it.fee, 0);
  const totalStockVal = items.reduce((a, it) => a + it.stockCost, 0) || 1;
  const cashLeft = Math.max(0, capital - investedTotal);
  const utilizationPct = (investedTotal / capital) * 100;

  let weightedScore = 0;
  let weightedYield = 0;
  let totalAnnualDiv = 0;
  let peWeightedSum = 0;
  let peWeightBase = 0;
  const finalSectorWeights = {};
  const finalRoleWeights = {};

  const totalSellTax = items.reduce((a, it) => {
    const rate = it.stock.market === "ETF" ? 0.001 : 0.003;
    return a + Math.floor(it.stockCost * rate);
  }, 0);

  const nhiWarnings = [];
  items.forEach((it) => {
    it.actualWeight = (it.totalCost / Math.max(investedTotal, 1)) * 100;
    it.annualDiv = it.stockCost * ((Number(it.stock.yield) || 0) / 100);
    const { freq, label: freqLabel } = getDividendFrequency(it.stock.code);
    it.singlePayout = it.annualDiv / freq;
    it.freqLabel = freqLabel;
    if (it.singlePayout >= 20000) {
      nhiWarnings.push({
        code: it.stock.code,
        name: it.stock.name,
        freqLabel,
        singlePayout: Math.round(it.singlePayout),
        nhiFee: Math.round(it.singlePayout * 0.0211),
      });
    }
    const ratio = it.stockCost / totalStockVal;
    weightedScore += (Number(it.stock.totalScore) || 60) * ratio;
    weightedYield += (Number(it.stock.yield) || 0) * ratio;
    totalAnnualDiv += it.annualDiv;
    if (it.stock.pe > 0 && it.stock.market !== "ETF") {
      peWeightedSum += it.stock.pe * ratio;
      peWeightBase += ratio;
    }
    const secKey = it.stock.market === "ETF" ? `ETF (${it.stock.etfCategory || "綜合"})` : it.stock.sector || "其他";
    finalSectorWeights[secKey] = (finalSectorWeights[secKey] || 0) + it.actualWeight;
    finalRoleWeights[it.roleLabel] = (finalRoleWeights[it.roleLabel] || 0) + it.actualWeight;
  });

  const avgPe = peWeightBase > 0 ? peWeightedSum / peWeightBase : 0;
  const uniqueSectors = Object.keys(finalSectorWeights).length;
  const maxNonEtfSec = Math.max(
    0,
    ...Object.entries(finalSectorWeights)
      .filter(([k]) => !k.startsWith("ETF"))
      .map(([, v]) => v)
  );
  let riskGrade = "S 級 · 極佳分散";
  let riskGradeClass = "text-down";
  if (items.length < 3 || maxNonEtfSec > 45) {
    riskGrade = "B 級 · 適度集中";
    riskGradeClass = "text-gold";
  } else if (uniqueSectors >= 4 && maxNonEtfSec <= 38) {
    riskGrade = "S 級 · 極佳分散";
    riskGradeClass = "text-down";
  } else {
    riskGrade = "A 級 · 良好分散";
    riskGradeClass = "text-accent";
  }

  return {
    capital,
    unitMode,
    feeDiscount,
    strategyKey: STATE.bldStrategy,
    strategyName: STATE.bldWishOverride ? `✨ ${STATE.bldWishOverride.strategyTitle || "AI 許願客製化"}` : strat.name,
    items,
    investedTotal,
    totalFees,
    totalSellTax,
    nhiWarnings,
    cashLeft,
    utilizationPct,
    weightedScore,
    weightedYield,
    totalAnnualDiv,
    monthlyDiv: totalAnnualDiv / 12,
    avgPe,
    riskGrade,
    riskGradeClass,
    sectorWeights: finalSectorWeights,
    roleWeights: finalRoleWeights,
  };
}

function swapBuilderStock(code, ev) {
  if (ev) ev.stopPropagation();
  STATE.bldExcluded.add(code);
  renderBuilderView();
}

function renderBuilderView() {
  if (!STATE.summary) return;
  const res = computeSmartPortfolio();
  STATE.bldResult = res;

  // Excluded badge toggle
  const exclBtn = document.getElementById("bldResetExclBtn");
  document.getElementById("bldExclCount").textContent = String(STATE.bldExcluded.size);
  exclBtn.style.display = STATE.bldExcluded.size > 0 ? "inline-flex" : "none";

  // 4 Top KPIs
  document.getElementById("bldKpiTotalCost").textContent = `NT$ ${fmtInt(res.investedTotal)}`;
  document.getElementById("bldKpiCashLeft").textContent = `剩餘找零 NT$ ${fmtInt(res.cashLeft)} · 資金使用率 ${res.utilizationPct.toFixed(1)}%`;

  document.getElementById("bldKpiScore").textContent = `${res.weightedScore.toFixed(1)} 分`;
  const gradeEl = document.getElementById("bldKpiRiskGrade");
  gradeEl.textContent = `${res.riskGrade}（涵蓋 ${Object.keys(res.sectorWeights).length} 大產業/類型）`;
  gradeEl.className = res.riskGradeClass;

  document.getElementById("bldKpiAnnualDiv").textContent = `NT$ ${fmtInt(res.totalAnnualDiv)}`;
  document.getElementById("bldKpiMonthlyDiv").textContent = `平均每月加菜金 NT$ ${fmtInt(res.monthlyDiv)} / 月`;

  document.getElementById("bldKpiYield").textContent = `${res.weightedYield.toFixed(2)}%`;
  document.getElementById("bldKpiPe").textContent = res.avgPe > 0 ? `加權平均本益比 ${res.avgPe.toFixed(1)}x` : "以 ETF 為主（無個股 PE）";

  document.getElementById("bldFeeSummaryBadge").textContent = `買進手續費 NT$${fmtInt(res.totalFees)}（${(res.feeDiscount * 10).toFixed(1).replace(".0", "")}折）· 預估賣出證交稅 NT$${fmtInt(res.totalSellTax || 0)}`;

  // 2nd-Gen NHI Supplementary Premium Alert Banner
  const nhiBox = document.getElementById("bldNhiAlertBox");
  if (res.nhiWarnings && res.nhiWarnings.length > 0) {
    nhiBox.style.display = "block";
    const itemsTxt = res.nhiWarnings
      .map((w) => `<b>${w.code} ${escapeHtml(w.name)}</b>（${w.freqLabel}，單筆約 NT$${fmtInt(w.singlePayout)} → 預扣 NT$${fmtInt(w.nhiFee)}）`)
      .join("、");
    nhiBox.innerHTML = `⚠️ <b>台灣二代健保補充保費提示：</b>偵測到 ${itemsTxt} 預估單筆股息逾 NT$20,000 門檻，將扣繳 2.11% 補充保費。建議調高檔數適度分散，或改搭配季配／月配息 ETF 合法節省保費！`;
  } else {
    nhiBox.style.display = "none";
  }

  const roleSummaryText = Object.entries(res.roleWeights)
    .map(([k, v]) => `${k} ${v.toFixed(1)}%`)
    .join("  ·  ");
  document.getElementById("bldRoleSummaryBar").textContent = roleSummaryText || "尚未配置";

  // Order hint if lot mode couldn't fill all requested slots due to budget
  const requestedN = Number(document.getElementById("bldCountSlider").value) || 5;
  const hintEl = document.getElementById("bldOrderHint");
  if (res.unitMode === "lot" && res.items.length < requestedN) {
    hintEl.innerHTML = `<span class="text-gold">💡 目前本金 NT$${fmtInt(res.capital)} 在「僅買整張」模式下成功配置 ${res.items.length} 檔平價績優股；若欲配置滿 ${requestedN} 檔或納入高價龍頭股，建議切換「整張 + 零股精準配置」。</span>`;
  } else {
    hintEl.textContent = "點擊任一股票列可查看 360° K 線與 1 年回測；點擊右側「🔄 換一檔」可即時遞補同策略池下一順位高分股";
  }

  // Order Cart Table
  const tbody = document.getElementById("bldOrderTableBody");
  if (!res.items.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="center" style="padding:32px;color:var(--text-muted);">預算不足以買進整張標的，請提高本金或切換為「整張 + 零股精準配置」模式。</td></tr>`;
  } else {
    tbody.innerHTML = res.items
      .map(
        (it) => `
        <tr onclick="openStockDeepDive('${it.stock.code}')">
          <td class="left"><span class="role-badge ${it.badgeClass}">${escapeHtml(it.roleLabel)}</span></td>
          <td class="left">
            <span class="mono" style="font-weight:800;color:#38bdf8;">${it.stock.code}</span>
            <span style="font-weight:700;margin-left:5px;">${escapeHtml(it.stock.name)}</span>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(it.stock.market)} · ${escapeHtml(it.stock.etfCategory || it.stock.sector)}</div>
          </td>
          <td class="mono" style="font-weight:700;">${fmtPrice(it.stock.price)}</td>
          <td class="mono text-accent" style="font-weight:700;">${it.actualWeight.toFixed(1)}%</td>
          <td class="mono" style="font-weight:800;color:#f8fafc;">${formatQtyLabel(it.shares)}</td>
          <td class="mono">$${fmtInt(it.totalCost)}<div style="font-size:10.5px;color:var(--text-muted);">費 $${fmtInt(it.fee)}</div></td>
          <td class="mono text-up" style="font-weight:700;">+$${fmtInt(it.annualDiv)}<div style="font-size:10.5px;color:var(--gold);">${it.stock.yield > 0 ? fmtNum(it.stock.yield, 2) + "%" : "--"}</div></td>
          <td class="mono" style="font-size:11.5px;">
            <div class="text-accent">${escapeHtml(it.buyZone)}</div>
            <div class="text-down">停損 ${fmtPrice(it.stopLoss)}</div>
          </td>
          <td class="left" style="white-space:normal;min-width:170px;max-width:240px;font-size:11.5px;color:#cbd5e1;line-height:1.4;">${escapeHtml(it.reason)}</td>
          <td class="center" onclick="event.stopPropagation()">
            <button class="btn btn-ghost btn-sm" type="button" onclick="swapBuilderStock('${it.stock.code}', event)" title="排除此股並遞補同策略池下一順位高分股">🔄 換一檔</button>
          </td>
        </tr>`
      )
      .join("");
  }

  // Dual Charts + Staged Scaling Plan
  renderBuilderCharts(res);
  renderBuilderScalingPlan(res);
  refreshIcons();
}

function renderBuilderScalingPlan(res) {
  const stepsEl = document.getElementById("bldScalingSteps");
  const noteEl = document.getElementById("bldRiskControlNote");
  if (!stepsEl || !noteEl || !res) return;

  const total = res.investedTotal || 0;
  const p1 = Math.round(total * 0.4);
  const p2 = Math.round(total * 0.35);
  const p3 = Math.max(0, Math.round(total - p1 - p2));

  stepsEl.innerHTML = `
    <div class="stat-box" style="border-color:rgba(56,189,248,0.35);">
      <div class="stat-label">第 1 批（40% 首建底倉）</div>
      <div class="stat-val mono text-accent" style="font-size:15px;">NT$ ${fmtInt(p1)}</div>
      <div class="text-muted" style="font-size:11px;margin-top:2px;">於各檔買進區間內先建立基本配置</div>
    </div>
    <div class="stat-box" style="border-color:rgba(245,158,11,0.38);">
      <div class="stat-label">第 2 批（35% 回檔支撐加碼）</div>
      <div class="stat-val mono text-gold" style="font-size:15px;">NT$ ${fmtInt(p2)}</div>
      <div class="text-muted" style="font-size:11px;margin-top:2px;">大盤震盪或回測月線 MA20 逢低布局</div>
    </div>
    <div class="stat-box" style="border-color:rgba(16,185,129,0.35);">
      <div class="stat-label">第 3 批（25% 趨勢確認預留）</div>
      <div class="stat-val mono text-down" style="font-size:15px;">NT$ ${fmtInt(p3)}</div>
      <div class="text-muted" style="font-size:11px;margin-top:2px;">保留彈性銀彈，確認轉強或急跌超賣補齊</div>
    </div>
  `;

  const flagged = (res.items || []).filter((it) => (it.stock.riskFlags || []).length > 0);
  const flagTxt = flagged.length
    ? `<span class="text-up"><b>🚨 注意：</b>組合中 ${flagged.map((f) => `${f.stock.code}${f.stock.name}(${f.stock.riskFlags[0]})`).join("、")} 具短線風險標記，建議改按「🔄 換一檔」或降低第 1 批比例。</span>`
    : `<span style="color:#34d399;"><b>✓ 風險避雷檢查通過：</b></span>目前組合中所有標的均無處置／注意股警示。`;

  noteEl.innerHTML = `${flagTxt} 建議同步匯入「實戰模擬交易帳本」追蹤停損價位，若單一持股跌破停損參考線（約 -7%~-8%）請嚴格執行部位控管。`;
}

function renderBuilderCharts(res) {
  const palette = ["#38bdf8", "#f43f5e", "#f59e0b", "#10b981", "#818cf8", "#ec4899", "#14b8a6", "#a855f7", "#fb923c", "#64748b"];

  // 1. Role & Stock Pie Chart
  const pieCtx = document.getElementById("bldRolePieCanvas").getContext("2d");
  if (STATE.bldRolePieChart) STATE.bldRolePieChart.destroy();
  STATE.bldRolePieChart = new Chart(pieCtx, {
    type: "doughnut",
    data: {
      labels: res.items.map((it) => `[${it.roleLabel}] ${it.stock.code} ${it.stock.name}`),
      datasets: [
        {
          data: res.items.map((it) => Number(it.actualWeight.toFixed(1))),
          backgroundColor: res.items.map((_, i) => palette[i % palette.length]),
          borderColor: "#0c1322",
          borderWidth: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "58%",
      plugins: {
        legend: {
          position: "right",
          labels: { color: "#cbd5e1", font: { size: 11.5 }, boxWidth: 11, padding: 8 },
        },
      },
    },
  });

  // 2. Sector Dispersion Horizontal Bar Chart
  const secEntries = Object.entries(res.sectorWeights).sort((a, b) => b[1] - a[1]);
  const barCtx = document.getElementById("bldSectorBarCanvas").getContext("2d");
  if (STATE.bldSectorBarChart) STATE.bldSectorBarChart.destroy();
  STATE.bldSectorBarChart = new Chart(barCtx, {
    type: "bar",
    data: {
      labels: secEntries.map(([k]) => k),
      datasets: [
        {
          label: "產業佔比 %",
          data: secEntries.map(([, v]) => Number(v.toFixed(1))),
          backgroundColor: secEntries.map(([k, v]) =>
            k.startsWith("ETF") ? "rgba(245, 158, 11, 0.78)" : v > 38 ? "rgba(244, 63, 94, 0.78)" : "rgba(56, 189, 248, 0.78)"
          ),
          borderRadius: 6,
          barThickness: 20,
        },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: {
          min: 0,
          max: Math.max(45, Math.ceil(Math.max(...secEntries.map(([, v]) => v), 40) / 10) * 10),
          ticks: { color: "#94a3b8", callback: (v) => v + "%" },
          grid: { color: "rgba(30, 41, 59, 0.55)" },
        },
        y: {
          ticks: { color: "#e2e8f0", font: { size: 11.5 } },
          grid: { display: false },
        },
      },
      plugins: { legend: { display: false } },
    },
  });
}

function importBuilderToPaperTrading() {
  const res = STATE.bldResult;
  if (!res || !res.items.length) return;
  const today = new Date().toISOString().slice(0, 10);
  res.items.forEach((it, idx) => {
    STATE.paperTrades.unshift({
      id: `${it.stock.code}_${Date.now()}_${idx}`,
      code: it.stock.code,
      name: it.stock.name,
      buyPrice: it.stock.price,
      shares: it.shares,
      tp: it.targetPrice,
      sl: it.stopLoss,
      createdAt: today,
    });
  });
  savePaperTrades();
  renderPortfolioView();
  renderNotificationBell();
  if (confirm(`已成功將這組 ${res.items.length} 檔 AI 投組（共 NT$${fmtInt(res.investedTotal)}）匯入「實戰模擬交易帳本」並啟用停利停損監控！\n\n要立即前往帳本檢視嗎？`)) {
    switchView("portfolio");
  }
}

function syncBuilderToWatchlist() {
  const res = STATE.bldResult;
  if (!res || !res.items.length) return;
  STATE.watchlist = res.items.map((it) => it.stock.code);
  STATE.weights = {};
  res.items.forEach((it) => {
    STATE.weights[it.stock.code] = Number(it.actualWeight.toFixed(1));
  });
  saveLocalWatchlist();
  document.getElementById("portCapitalInput").value = res.capital;
  renderPortfolioView();
  if (confirm(`已將 ${res.items.length} 檔標的與精算權重同步覆寫至「自選權重配置表」！\n\n要立即前往檢視嗎？`)) {
    switchView("portfolio");
  }
}

async function copyBuilderCartText() {
  const res = STATE.bldResult;
  if (!res || !res.items.length) return;
  const lines = [
    `【AlphaTW 智慧投組下單購物車】${res.strategyName}`,
    `投入預算：NT$${fmtInt(res.capital)}｜實際投入：NT$${fmtInt(res.investedTotal)}（含費 NT$${fmtInt(res.totalFees)}）｜剩餘：NT$${fmtInt(res.cashLeft)}`,
    `預估殖利率：${res.weightedYield.toFixed(2)}%｜年領股息：NT$${fmtInt(res.totalAnnualDiv)}（約 NT$${fmtInt(res.monthlyDiv)}/月）`,
    `━━━━━━━━━━━━━━━━━━━━`,
  ];
  res.items.forEach((it, i) => {
    lines.push(
      `${i + 1}. [${it.roleLabel}] ${it.stock.code} ${it.stock.name}｜現價 ${fmtPrice(it.stock.price)}｜權重 ${it.actualWeight.toFixed(1)}%\n` +
        `   ▶ 買進數量：${formatQtyLabel(it.shares)}｜預估花費 NT$${fmtInt(it.totalCost)}\n` +
        `   ▶ 買進區間：${it.buyZone}｜停損參考：${fmtPrice(it.stopLoss)}`
    );
  });
  lines.push(`━━━━━━━━━━━━━━━━━━━━`);
  lines.push(`AlphaTW Pro Max：https://alphatw-terminal.vercel.app/`);

  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    const txtEl = document.getElementById("bldCopyCartText");
    txtEl.textContent = "已複製到剪貼簿 ✓";
    setTimeout(() => (txtEl.textContent = "複製下單購物車清單"), 2200);
  } catch {
    alert(lines.join("\n"));
  }
}

async function askAiReviewBuilderPortfolio() {
  const res = STATE.bldResult;
  if (!res || !res.items.length) return;
  const box = document.getElementById("bldAiReviewBox");
  box.style.display = "block";
  box.textContent = "Gemini AI 投組顧問正在深度審核這組配置的殖利率、產業分散度、大戶籌碼與下檔風險...";

  try {
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: `請以機構投資委員會（IC）視角，嚴格點評以下剛生成的台股投資組合優缺點，包含：1. 整體攻守平衡與資金效率評估 2. 各檔角色互補性與亮點 3. 潛在產業或景氣循環風險 4. 實際分批建倉與停損再平衡建議。`,
        marketContext: {
          portfolioBuilder: {
            strategy: res.strategyName,
            capital: res.capital,
            unitMode: res.unitMode === "lot" ? "僅買整張" : "整張+零股",
            investedTotal: res.investedTotal,
            utilizationPct: Number(res.utilizationPct.toFixed(1)),
            weightedScore: Number(res.weightedScore.toFixed(1)),
            weightedYieldPct: Number(res.weightedYield.toFixed(2)),
            avgPe: Number(res.avgPe.toFixed(1)),
            annualDividend: Math.round(res.totalAnnualDiv),
            sectorWeights: res.sectorWeights,
            holdings: res.items.map((it) => ({
              role: it.roleLabel,
              code: it.stock.code,
              name: it.stock.name,
              sector: it.stock.etfCategory || it.stock.sector,
              price: it.stock.price,
              shares: it.shares,
              weightPct: Number(it.actualWeight.toFixed(1)),
              pe: it.stock.pe,
              yieldPct: it.stock.yield,
              revYoY: it.stock.revYoY,
              major400Pct: it.stock.major400Pct || 0,
              instNetLots: it.stock.instNetLots || 0,
              score: it.stock.totalScore,
            })),
          },
        },
      }),
    });
    const json = await resp.json();
    box.textContent = json.reply || json.error || "點評失敗";
  } catch (err) {
    box.textContent = `連線錯誤：${err.message}`;
  }
}

/* ---------- VIEW 6: PORTFOLIO & WATCHLIST ---------- */
function ensurePortfolioWeights() {
  const list = STATE.watchlist;
  if (!list.length) return;
  const missing = list.filter((c) => STATE.weights[c] == null);
  if (missing.length === list.length) {
    const eq = Math.round((100 / list.length) * 10) / 10;
    list.forEach((c) => (STATE.weights[c] = eq));
  } else {
    missing.forEach((c) => (STATE.weights[c] = 10));
  }
}

function buildWatchlistSignalBadges(h) {
  const badges = [];
  const price = Number(h.price) || 0;
  const chg = Number(h.changePct) || 0;
  const yld = Number(h.yield) || 0;

  // Custom Watchlist Price Guardrails (Target Buy & Stop-Loss)
  const guard = STATE.watchGuards[h.code] || {};
  const gBuy = Number(guard.targetBuy) || 0;
  const gStop = Number(guard.stopLoss) || 0;
  if (gBuy > 0 && price > 0) {
    if (price <= gBuy) {
      badges.push(`<span class="badge badge-accent" style="font-size:10px;border-color:#38bdf8;font-weight:800;">🎯 觸及目標買價 ${fmtPrice(gBuy)}</span>`);
    } else if (price <= gBuy * 1.03) {
      badges.push(`<span class="badge badge-accent" style="font-size:10px;">👀 接近目標買價 ${fmtPrice(gBuy)}</span>`);
    }
  }
  if (gStop > 0 && price > 0) {
    if (price <= gStop) {
      badges.push(`<span class="risk-badge">🚨 觸及自設停損 ${fmtPrice(gStop)}</span>`);
    } else if (price <= gStop * 1.03) {
      badges.push(`<span class="badge badge-gold" style="font-size:10px;">⚠️ 逼近自設停損 ${fmtPrice(gStop)}</span>`);
    }
  }

  // Check active Paper Trade stop-loss / take-profit first
  const activePt = (STATE.paperTrades || []).find((t) => t.code === h.code);
  if (activePt && price > 0) {
    if (activePt.sl > 0 && price <= activePt.sl) {
      badges.push(`<span class="risk-badge">🚨 跌破停損 ${fmtPrice(activePt.sl)}</span>`);
    } else if (activePt.sl > 0 && price <= activePt.sl * 1.03) {
      badges.push(`<span class="badge badge-gold" style="font-size:10px;">⚠️ 逼近停損 ${fmtPrice(activePt.sl)}</span>`);
    }
    if (activePt.tp > 0 && price >= activePt.tp) {
      badges.push(`<span class="badge badge-up" style="font-size:10px;">🎯 觸及停利</span>`);
    }
  } else if (h.stopLoss > 0 && price > 0 && price <= h.stopLoss * 1.02) {
    badges.push(`<span class="badge badge-gold" style="font-size:10px;">⚠️ 逼近停損參考</span>`);
  }

  if (chg >= 5.0) {
    badges.push(`<span class="badge badge-up" style="font-size:10px;">🔥 強勢急漲</span>`);
  } else if (chg <= -4.0) {
    badges.push(`<span class="badge badge-down" style="font-size:10px;">📉 顯著回檔</span>`);
  }

  if (yld >= 5.0) {
    badges.push(`<span class="badge badge-gold" style="font-size:10px;">💰 高息 ${fmtNum(yld, 1)}%</span>`);
  }

  if ((h.chipSignals || []).includes("法人偷偷吃貨")) {
    badges.push(`<span class="signal-chip-sm" style="font-size:10px;padding:1px 5px;">🐋 法人吃貨</span>`);
  }

  if (Array.isArray(h.riskFlags) && h.riskFlags.length) {
    badges.push(renderRiskBadges(h.riskFlags.slice(0, 1)));
  }

  return badges.length
    ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;">${badges.slice(0, 3).join("")}</div>`
    : "";
}

function updateWatchGuard(code, field, val) {
  const cur = STATE.watchGuards[code] || {};
  if (field === "note") {
    cur.note = String(val || "").trim().slice(0, 60);
  } else {
    const num = Number(val);
    cur[field] = num > 0 ? num : 0;
  }
  if (!cur.targetBuy && !cur.stopLoss && !cur.note) {
    delete STATE.watchGuards[code];
  } else {
    STATE.watchGuards[code] = cur;
  }
  saveLocalWatchlist();
  renderPortfolioView();
  renderNotificationBell();
}

function watchPriceHits() {
  const hits = [];
  for (const code of STATE.watchlist) {
    const stock = STATE.stockMap.get(code);
    const guard = STATE.watchGuards[code] || {};
    const price = Number(stock?.price);
    const buy = Number(guard.targetBuy);
    const stop = Number(guard.stopLoss);
    if (!stock || !(price > 0)) continue;
    if (buy > 0 && price <= buy) hits.push(`${stock.name || code} 到了你設的買進價 ${fmtPrice(buy)}，現在 ${fmtPrice(price)}`);
    if (stop > 0 && price <= stop) hits.push(`${stock.name || code} 跌到你設的停損價 ${fmtPrice(stop)}，現在 ${fmtPrice(price)}`);
  }
  return hits;
}

function renderPortfolioView() {
  renderMarketRegime();
  renderPaperTrades();
  const hitLine = document.getElementById("portHitLine");
  if (hitLine) {
    const hits = watchPriceHits();
    hitLine.hidden = hits.length === 0;
    hitLine.textContent = hits.length ? `到價提醒：${hits.join("；")}` : "";
  }
  const tbody = document.getElementById("portfolioTableBody");
  if (STATE.currentView === "portfolio") window.AlphaTWEventRadar?.render(document.getElementById("eventRadar"), {
    watchlist: STATE.watchlist, stocks: STATE.stockMap, summary: STATE.summary,
  });
  if (!STATE.watchlist.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="center" style="padding:36px;color:var(--text-muted);">尚未加入任何自選股，請按右上角「搜尋加入自選股」或在任意表格點擊 ★</td></tr>`;
    document.getElementById("portAvgScore").textContent = "--";
    document.getElementById("portAvgYield").textContent = "--";
    document.getElementById("portAnnualDiv").textContent = "--";
    document.getElementById("portWeightSum").textContent = "0%";
    document.getElementById("portRiskAlert").textContent = "加入 3~8 檔不同產業標的，可立即獲得資產分散與殖利率體檢。";
    if (STATE.portPieChart) STATE.portPieChart.destroy();
    return;
  }

  ensurePortfolioWeights();
  const capital = Math.max(0, Number(document.getElementById("portCapitalInput").value) || 0);
  const holdings = STATE.watchlist.map((code) => {
    const s = STATE.stockMap.get(code) || {
      code,
      name: code,
      market: "--",
      sector: "其他",
      price: 0,
      changePct: 0,
      yield: 0,
      totalScore: 50,
    };
    const weight = Math.max(0, Number(STATE.weights[code]) || 0);
    return { ...s, weight };
  });

  const sumW = holdings.reduce((a, h) => a + h.weight, 0) || 1;

  tbody.innerHTML = holdings
    .map((h) => {
      const effW = h.weight / sumW;
      const allocMoney = capital * effW;
      const shares = h.price > 0 ? Math.floor(allocMoney / h.price) : 0;
      const annualDiv = allocMoney * ((Number(h.yield) || 0) / 100);
      return `
        <tr onclick="openStockDeepDive('${h.code}')">
          <td class="left">
            <span class="mono" style="font-weight:700;color:#38bdf8;">${h.code}</span>
            <span style="font-weight:600;margin-left:6px;">${escapeHtml(h.name)}</span>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(h.etfCategory || h.sector)}</div>
            ${buildWatchlistSignalBadges(h)}
          </td>
          <td class="mono" style="font-weight:700;">${fmtPrice(h.price)}</td>
          <td class="mono ${chgClass(h.changePct)}">${fmtSignedPct(h.changePct)}</td>
          <td class="mono text-gold">${h.yield > 0 ? fmtNum(h.yield, 2) + "%" : "--"}</td>
          <td class="mono"><span class="badge badge-accent">${h.totalScore}</span></td>
          <td class="mono" style="font-size:11px;" onclick="event.stopPropagation()">
            <div class="text-accent" style="font-weight:700;margin-bottom:3px;">${escapeHtml(h.defensiveZone || "--")}</div>
            <div style="display:flex;gap:4px;justify-content:flex-end;align-items:center;">
              <input type="number" step="0.1" class="input mono" placeholder="買價" title="自設目標買進警戒價"
                value="${(STATE.watchGuards[h.code]?.targetBuy || "")}"
                onchange="updateWatchGuard('${h.code}','targetBuy',this.value)"
                style="width:66px;height:24px;padding:0 5px;font-size:11px;text-align:right;" />
              <input type="number" step="0.1" class="input mono" placeholder="停損" title="自設停損警戒價"
                value="${(STATE.watchGuards[h.code]?.stopLoss || "")}"
                onchange="updateWatchGuard('${h.code}','stopLoss',this.value)"
                style="width:66px;height:24px;padding:0 5px;font-size:11px;text-align:right;border-color:rgba(244,63,94,0.35);" />
            </div>
            <div style="margin-top:4px;">
              <input type="text" class="input" placeholder="進場／觀察理由備註..." title="自訂進場理由或觀察筆記（隨 JSON 備份同步保存）"
                value="${escapeHtml(STATE.watchGuards[h.code]?.note || "")}"
                onchange="updateWatchGuard('${h.code}','note',this.value)"
                style="width:136px;height:23px;padding:0 6px;font-size:10.5px;border-color:rgba(56,189,248,0.28);" />
            </div>
          </td>
          <td onclick="event.stopPropagation()">
            <input type="number" class="input mono" value="${h.weight}" min="0" max="100" step="1" style="width:74px;height:30px;text-align:right;"
              onchange="updateHoldingWeight('${h.code}', this.value)" />
          </td>
          <td class="mono">$${fmtInt(allocMoney)}</td>
          <td class="mono">${fmtInt(shares)}股 <span class="text-up">(+$${fmtInt(annualDiv)})</span></td>
          <td class="center" onclick="event.stopPropagation()">
            <button class="btn btn-ghost btn-sm" style="color:#fda4af;" onclick="toggleWatchlist('${h.code}', event)">✕</button>
          </td>
        </tr>`;
    })
    .join("");

  // Portfolio KPIs
  let weightedScore = 0;
  let weightedYield = 0;
  let totalAnnualDiv = 0;
  const sectorWeights = {};
  let maxSingle = { name: "", pct: 0 };

  holdings.forEach((h) => {
    const ratio = h.weight / sumW;
    weightedScore += (Number(h.totalScore) || 0) * ratio;
    weightedYield += (Number(h.yield) || 0) * ratio;
    totalAnnualDiv += capital * ratio * ((Number(h.yield) || 0) / 100);
    const secKey = h.etfCategory || h.sector || "其他";
    sectorWeights[secKey] = (sectorWeights[secKey] || 0) + ratio * 100;
    if (ratio * 100 > maxSingle.pct) {
      maxSingle = { name: `${h.code} ${h.name}`, pct: ratio * 100 };
    }
  });

  document.getElementById("portAvgScore").textContent = `${weightedScore.toFixed(1)} 分`;
  document.getElementById("portAvgYield").textContent = `${weightedYield.toFixed(2)}%`;
  document.getElementById("portAnnualDiv").textContent = `NT$ ${fmtInt(totalAnnualDiv)}`;
  const sumEl = document.getElementById("portWeightSum");
  sumEl.textContent = `${Math.round(sumW)}%`;
  sumEl.className = `stat-val mono ${Math.abs(sumW - 100) <= 1 ? "text-down" : "text-gold"}`;

  // Concentration Risk Check
  const topSector = Object.entries(sectorWeights).sort((a, b) => b[1] - a[1])[0];
  const alertEl = document.getElementById("portRiskAlert");
  if (maxSingle.pct > 40) {
    alertEl.innerHTML = `<b class="text-up">⚠ 單一持股過度集中：</b>${escapeHtml(maxSingle.name)} 佔比達 ${maxSingle.pct.toFixed(1)}%，建議單一標的不超過 30%~35% 以降低個股黑天鵝風險。`;
  } else if (topSector && topSector[1] > 55) {
    alertEl.innerHTML = `<b class="text-gold">⚠ 產業集中提醒：</b>「${escapeHtml(topSector[0])}」佔比達 ${topSector[1].toFixed(1)}%，可適度搭配高股息或債券 ETF 平衡波動。`;
  } else {
    alertEl.innerHTML = `<b style="color:#34d399;">✓ 風險分散良好：</b>最大單一持股 ${escapeHtml(maxSingle.name)} (${maxSingle.pct.toFixed(1)}%)，投組平均月領股息約 NT$ ${fmtInt(totalAnnualDiv / 12)}。`;
  }

  // Render Doughnut Chart
  const labels =
    STATE.portChartMode === "stock"
      ? holdings.map((h) => `${h.code} ${h.name}`)
      : Object.keys(sectorWeights);
  const values =
    STATE.portChartMode === "stock"
      ? holdings.map((h) => Number(((h.weight / sumW) * 100).toFixed(1)))
      : Object.values(sectorWeights).map((v) => Number(v.toFixed(1)));

  const palette = ["#38bdf8", "#f43f5e", "#f59e0b", "#10b981", "#818cf8", "#ec4899", "#14b8a6", "#a855f7", "#fb923c", "#64748b"];
  const ctx = document.getElementById("portPieCanvas").getContext("2d");
  if (STATE.portPieChart) STATE.portPieChart.destroy();
  STATE.portPieChart = new Chart(ctx, {
    type: "doughnut",
    data: {
      labels,
      datasets: [
        {
          data: values,
          backgroundColor: labels.map((_, i) => palette[i % palette.length]),
          borderColor: "#0c1322",
          borderWidth: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "62%",
      plugins: {
        legend: {
          position: "right",
          labels: { color: "#cbd5e1", font: { size: 11.5 }, boxWidth: 11, padding: 10 },
        },
      },
    },
  });
}

function updateHoldingWeight(code, val) {
  STATE.weights[code] = Math.max(0, Number(val) || 0);
  saveLocalWatchlist();
  renderPortfolioView();
}

/* ---------- PAPER TRADING LEDGER & BACKUP ---------- */
function renderPaperTrades() {
  const tbody = document.getElementById("paperTradesTableBody");
  if (!tbody) return;
  const trades = STATE.paperTrades || [];
  const demoBtn = document.getElementById("ptLoadDemoBtn");
  const clearBtn = document.getElementById("ptClearAllBtn");
  if (demoBtn) demoBtn.style.display = trades.length === 0 ? "inline-flex" : "none";
  if (clearBtn) clearBtn.style.display = trades.length > 0 ? "inline-flex" : "none";

  if (!trades.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="center" style="padding:28px;color:var(--text-muted);">尚未記錄任何模擬部位，可點擊右上角「✨ 載入百萬示範投組預覽」立即體驗即時損益與停利停損警示，或由「智慧投組大師」一鍵匯入。</td></tr>`;
    document.getElementById("ptTotalCost").textContent = "NT$ 0";
    document.getElementById("ptTotalValue").textContent = "NT$ 0";
    document.getElementById("ptTotalPnl").textContent = "NT$ 0";
    document.getElementById("ptTotalRet").textContent = "0.00%";
    document.getElementById("ptAlertCountBadge").textContent = "尚無模擬部位";
    document.getElementById("ptAlertCountBadge").className = "badge badge-muted mono";
    return;
  }

  let sumCost = 0;
  let sumVal = 0;
  let alertHits = 0;

  tbody.innerHTML = trades
    .map((tr) => {
      const live = STATE.stockMap.get(tr.code);
      const curPrice = live && live.price > 0 ? live.price : tr.buyPrice;
      const name = live ? live.name : tr.name || tr.code;
      const cost = tr.buyPrice * tr.shares;
      const val = curPrice * tr.shares;
      const pnl = val - cost;
      const retPct = cost > 0 ? (pnl / cost) * 100 : 0;
      sumCost += cost;
      sumVal += val;

      let statusHtml = `<span class="badge badge-muted">監控持有中</span>`;
      if (tr.tp > 0 && curPrice >= tr.tp) {
        alertHits++;
        statusHtml = `<span class="alert-tp-hit">🎯 觸及停利！</span>`;
      } else if (tr.sl > 0 && curPrice <= tr.sl) {
        alertHits++;
        statusHtml = `<span class="alert-sl-hit">🚨 觸及停損！</span>`;
      } else if (tr.tp > 0 && tr.sl > 0) {
        const toTp = ((tr.tp - curPrice) / curPrice) * 100;
        const toSl = ((tr.sl - curPrice) / curPrice) * 100;
        statusHtml = `<span class="mono text-muted" style="font-size:11px;">距停利 +${toTp.toFixed(1)}% / 停損 ${toSl.toFixed(1)}%</span>`;
      }

      return `
        <tr onclick="openStockDeepDive('${tr.code}')">
          <td class="left" style="white-space:normal;min-width:155px;">
            <div>
              <span class="mono" style="font-weight:700;color:#38bdf8;">${tr.code}</span>
              <span style="font-weight:600;margin-left:5px;">${escapeHtml(name)}</span>
              <button class="btn btn-ghost" type="button" onclick="editPaperTradeNote('${tr.id}', event)" title="編輯進場理由備註" style="padding:1px 5px;font-size:10px;margin-left:4px;">✏️</button>
            </div>
            ${tr.note ? `<div style="font-size:11px;color:#94a3b8;margin-top:2px;">📝 ${escapeHtml(tr.note)}</div>` : ""}
          </td>
          <td class="mono">${fmtPrice(tr.buyPrice)}</td>
          <td class="mono">${fmtInt(tr.shares)}</td>
          <td class="mono" style="font-weight:700;">${fmtPrice(curPrice)}</td>
          <td class="mono">$${fmtInt(val)}</td>
          <td class="mono ${chgClass(pnl)}" style="font-weight:700;">
            ${pnl >= 0 ? "+" : ""}$${fmtInt(pnl)} (${fmtSignedPct(retPct)})
          </td>
          <td class="mono" style="font-size:11.5px;">
            <span class="text-up">利 ${tr.tp > 0 ? fmtPrice(tr.tp) : "--"}</span> /
            <span class="text-down">損 ${tr.sl > 0 ? fmtPrice(tr.sl) : "--"}</span>
          </td>
          <td class="center">${statusHtml}</td>
          <td class="center" onclick="event.stopPropagation()">
            <button class="btn btn-ghost btn-sm" style="color:#fda4af;" onclick="removePaperTrade('${tr.id}')">平倉</button>
          </td>
        </tr>`;
    })
    .join("");

  const totalPnl = sumVal - sumCost;
  const totalRet = sumCost > 0 ? (totalPnl / sumCost) * 100 : 0;
  document.getElementById("ptTotalCost").textContent = `NT$ ${fmtInt(sumCost)}`;
  document.getElementById("ptTotalValue").textContent = `NT$ ${fmtInt(sumVal)}`;
  const pnlEl = document.getElementById("ptTotalPnl");
  pnlEl.textContent = `${totalPnl >= 0 ? "+" : ""}NT$ ${fmtInt(totalPnl)}`;
  pnlEl.className = `stat-val mono ${chgClass(totalPnl)}`;
  const retEl = document.getElementById("ptTotalRet");
  retEl.textContent = fmtSignedPct(totalRet);
  retEl.className = `stat-val mono ${chgClass(totalRet)}`;

  const badge = document.getElementById("ptAlertCountBadge");
  if (alertHits > 0) {
    badge.textContent = `⚠ ${alertHits} 筆部位觸及停利/停損警示`;
    badge.className = "badge badge-up mono";
  } else {
    badge.textContent = `監控 ${trades.length} 筆部位 · 均在安全區間`;
    badge.className = "badge badge-accent mono";
  }
}

function addPaperTradeFromForm() {
  const code = document.getElementById("ptCodeInput").value.trim().toUpperCase();
  if (!code) return;
  const live = STATE.stockMap.get(code);
  const buyPrice = Number(document.getElementById("ptBuyPriceInput").value) || (live ? live.price : 0);
  const shares = Math.max(1, Number(document.getElementById("ptSharesInput").value) || 1000);
  if (buyPrice <= 0) {
    alert("請輸入有效的買進價格或有效的台股代號");
    return;
  }
  const tp = Number(document.getElementById("ptTpInput").value) || Number((buyPrice * 1.15).toFixed(2));
  const sl = Number(document.getElementById("ptSlInput").value) || Number((buyPrice * 0.93).toFixed(2));
  const note = (document.getElementById("ptNoteInput")?.value || "").trim();

  STATE.paperTrades.unshift({
    id: `${code}_${Date.now()}`,
    code,
    name: live ? live.name : code,
    buyPrice,
    shares,
    tp,
    sl,
    note,
    createdAt: new Date().toISOString().slice(0, 10),
  });
  savePaperTrades();
  document.getElementById("ptCodeInput").value = "";
  document.getElementById("ptBuyPriceInput").value = "";
  document.getElementById("ptTpInput").value = "";
  document.getElementById("ptSlInput").value = "";
  if (document.getElementById("ptNoteInput")) document.getElementById("ptNoteInput").value = "";
  renderPaperTrades();
  renderNotificationBell();
}

function editPaperTradeNote(id, ev) {
  if (ev) ev.stopPropagation();
  const tr = STATE.paperTrades.find((t) => t.id === id);
  if (!tr) return;
  const next = prompt(`編輯 ${tr.code} ${tr.name} 的交易進場理由備註：`, tr.note || "");
  if (next === null) return;
  tr.note = next.trim();
  savePaperTrades();
  renderPaperTrades();
}

function removePaperTrade(id) {
  STATE.paperTrades = STATE.paperTrades.filter((t) => t.id !== id);
  savePaperTrades();
  renderPaperTrades();
  renderNotificationBell();
}

function loadDemoPaperPortfolio() {
  const demoConfigs = [
    { code: "2330", fallback: 2180, budget: 350000, buyMult: 0.86, tpMult: 0.99, slMult: 0.80 }, // Triggers Take-Profit alert!
    { code: "00878", fallback: 29.26, budget: 250000, buyMult: 0.96, tpMult: 1.12, slMult: 0.90 }, // Healthy profit
    { code: "2317", fallback: 219, budget: 220000, buyMult: 1.09, tpMult: 1.22, slMult: 1.02 },   // Triggers Stop-Loss alert!
    { code: "0050", fallback: 92.4, budget: 180000, buyMult: 0.98, tpMult: 1.15, slMult: 0.92 },   // Healthy holding
  ];
  const today = new Date().toISOString().slice(0, 10);
  STATE.paperTrades = demoConfigs.map((cfg, idx) => {
    const live = STATE.stockMap.get(cfg.code);
    const cur = live && live.price > 0 ? live.price : cfg.fallback;
    const buyPrice = Number((cur * cfg.buyMult).toFixed(2));
    const shares = Math.max(100, Math.round(cfg.budget / buyPrice / 100) * 100);
    return {
      id: `demo_${cfg.code}_${Date.now()}_${idx}`,
      code: cfg.code,
      name: live ? live.name : cfg.code,
      buyPrice,
      shares,
      tp: Number((cur * cfg.tpMult).toFixed(2)),
      sl: Number((cur * cfg.slMult).toFixed(2)),
      createdAt: today,
    };
  });
  savePaperTrades();
  renderPaperTrades();
  renderNotificationBell();
}

function clearAllPaperTrades() {
  if (!confirm("確定要清空所有模擬交易部位嗎？")) return;
  STATE.paperTrades = [];
  savePaperTrades();
  renderPaperTrades();
  renderNotificationBell();
}

function getLocalBackupPayload() {
  return {
    version: "alphatw-promax-v3",
    exportedAt: new Date().toISOString(),
    watchlist: STATE.watchlist,
    weights: STATE.weights,
    watchGuards: STATE.watchGuards,
    paperTrades: STATE.paperTrades,
    priceAlerts: STATE.priceAlerts,
  };
}

function exportLocalBackup() {
  const payload = getLocalBackupPayload();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `alphatw-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function copyLocalBackupCode() {
  const jsonStr = JSON.stringify(getLocalBackupPayload());
  const code = "ALPHATW:" + btoa(unescape(encodeURIComponent(jsonStr)));
  try {
    await navigator.clipboard.writeText(code);
    const txt = document.getElementById("copyBackupCodeText");
    if (txt) {
      txt.textContent = "已複製設定碼 ✓";
      setTimeout(() => (txt.textContent = "複製設定碼"), 2200);
    }
  } catch {
    prompt("請手動複製下方跨裝置設定碼：", code);
  }
}

function restoreFromBackupText(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) throw new Error("內容不可為空");
  let jsonStr = trimmed;
  if (trimmed.startsWith("ALPHATW:")) {
    jsonStr = decodeURIComponent(escape(atob(trimmed.slice(8).trim())));
  }
  const data = JSON.parse(jsonStr);
  if (Array.isArray(data.watchlist)) STATE.watchlist = data.watchlist;
  if (data.weights && typeof data.weights === "object") STATE.weights = data.weights;
  if (data.watchGuards && typeof data.watchGuards === "object") STATE.watchGuards = data.watchGuards;
  if (Array.isArray(data.paperTrades)) STATE.paperTrades = data.paperTrades;
  if (Array.isArray(data.priceAlerts)) STATE.priceAlerts = data.priceAlerts;
  saveLocalWatchlist();
  savePaperTrades();
  savePriceAlerts();
  renderPortfolioView();
  renderPriceAlertsList();
  renderNotificationBell();
}

function importLocalBackup(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      restoreFromBackupText(String(reader.result || ""));
      alert("✅ JSON 備份還原成功！您的自選股、權重與模擬部位已同步更新。");
    } catch (e) {
      alert("❌ 備份檔案格式不正確：" + e.message);
    }
  };
  reader.readAsText(file);
}

/* ---------- SMART NOTIFICATION CENTER, WEB NOTIFICATION & PWA ---------- */
function registerPwa() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    STATE.deferredPwaPrompt = e;
    const btn = document.getElementById("pwaInstallBtn");
    if (btn) btn.style.display = "inline-flex";
  });
}

function playAlertBeep() {
  if (!STATE.notifSound) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
  } catch (_) {}
}

function updateWebNotifStatusUI() {
  const el = document.getElementById("webNotifPermStatus");
  const btn = document.getElementById("enableWebNotifBtn");
  const snd = document.getElementById("notifSoundToggle");
  if (snd) snd.checked = STATE.notifSound;
  if (!el || !btn) return;
  if (!("Notification" in window)) {
    el.textContent = "目前瀏覽器不支援原生桌面通知（仍可使用站內鈴鐺與 Telegram/Discord 推播）";
    btn.disabled = true;
    return;
  }
  const perm = Notification.permission;
  if (perm === "granted") {
    el.innerHTML = `目前權限狀態：<b style="color:#34d399;">已授權開啟 ✓</b>（大戶異動與停損停利將即時彈出桌面提醒）`;
    btn.textContent = "已開啟桌面通知";
  } else if (perm === "denied") {
    el.innerHTML = `目前權限狀態：<b class="text-up">已被瀏覽器封鎖</b>（請於網址列左側權限設定重新允許）`;
  } else {
    el.textContent = "目前權限狀態：尚未授權（點擊右側按鈕一鍵啟用）";
  }
}

function collectTriggeredAlerts() {
  const triggered = [];
  const fresh = code => {
    const meta = STATE.quoteMeta.get(code);
    return meta?.fresh && Date.now()-meta.stamp <= 240000;
  };
  (STATE.paperTrades || []).forEach((tr) => {
    const live = STATE.stockMap.get(tr.code);
    if (!live || live.price <= 0 || !fresh(live.code)) return;
    if (tr.tp > 0 && live.price >= tr.tp) {
      triggered.push({
        code: tr.code,
        price: live.price,
        title: `🎯 模擬部位觸及停利：${tr.code} ${live.name}`,
        detail: `最新現價 ${fmtPrice(live.price)} 已達設定停利價 ${fmtPrice(tr.tp)}（成本 ${fmtPrice(tr.buyPrice)}）`,
      });
    } else if (tr.sl > 0 && live.price <= tr.sl) {
      triggered.push({
        code: tr.code,
        price: live.price,
        title: `🚨 模擬部位觸及停損：${tr.code} ${live.name}`,
        detail: `最新現價 ${fmtPrice(live.price)} 已跌破停損價 ${fmtPrice(tr.sl)}，請留意風控紀律！`,
      });
    }
  });

  // Custom Watchlist Price Guardrails
  Object.entries(STATE.watchGuards || {}).forEach(([code, g]) => {
    const live = STATE.stockMap.get(code);
    if (!live || live.price <= 0 || !fresh(live.code)) return;
    if (g.targetBuy > 0 && live.price <= g.targetBuy) {
      triggered.push({
        code,
        price: live.price,
        title: `🎯 自選觸及目標買價：${code} ${live.name}`,
        detail: `最新現價 ${fmtPrice(live.price)} 已落入您設定的目標買進價 ${fmtPrice(g.targetBuy)} 以下`,
      });
    }
    if (g.stopLoss > 0 && live.price <= g.stopLoss) {
      triggered.push({
        code,
        price: live.price,
        title: `🚨 自選觸及停損警戒：${code} ${live.name}`,
        detail: `最新現價 ${fmtPrice(live.price)} 已跌破自設停損警戒價 ${fmtPrice(g.stopLoss)}`,
      });
    }
  });

  (STATE.priceAlerts || []).forEach((al) => {
    const live = STATE.stockMap.get(al.code);
    if (!live || live.price <= 0 || !fresh(live.code)) return;
    const hit =
      (al.cond === "above" && live.price >= al.targetPrice) ||
      (al.cond === "below" && live.price <= al.targetPrice);
    if (hit) {
      triggered.push({
        code: al.code,
        price: live.price,
        title: `🔔 自選到價提醒：${al.code} ${live.name}`,
        detail: `現價 ${fmtPrice(live.price)} 已${al.cond === "above" ? "突破以上" : "跌破以下"}目標價 ${fmtPrice(al.targetPrice)}`,
      });
    }
  });
  return triggered;
}

function evaluateBrowserNotifications() {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const triggered = collectTriggeredAlerts();
  const topSmart = (STATE.summary?.smartMoneyPicks || [])[0];
  const sig = `${STATE.summary?.updatedAt || ""}_${triggered.length}_${topSmart?.code || ""}`;
  if (localStorage.getItem(STORAGE_LAST_NOTIF) === sig) return;
  localStorage.setItem(STORAGE_LAST_NOTIF, sig);

  if (triggered.length > 0) {
    const first = triggered[0];
    new Notification(first.title, { body: first.detail, icon: "/assets/icon.svg" });
    playAlertBeep();
  } else if (topSmart) {
    new Notification(`🎯 AlphaTW 持股分布更新：${topSmart.code} ${topSmart.name}`, {
      body: `400張大戶 ${topSmart.major400Pct}%｜三大法人 +${fmtInt(topSmart.instNetLots)}張｜建議卡位 ${topSmart.entryZone}`,
      icon: "/assets/icon.svg",
    });
    playAlertBeep();
  }
}

function renderPriceAlertsList() {
  const el = document.getElementById("priceAlertsList");
  if (!el) return;
  if (!STATE.priceAlerts.length) {
    el.innerHTML = `<div class="text-muted" style="padding:12px;text-align:center;font-size:12px;">尚未設定自選股到價提醒</div>`;
    return;
  }
  el.innerHTML = STATE.priceAlerts
    .map((al) => {
      const live = STATE.stockMap.get(al.code);
      const cur = live ? live.price : 0;
      const hit =
        cur > 0 &&
        ((al.cond === "above" && cur >= al.targetPrice) ||
          (al.cond === "below" && cur <= al.targetPrice));
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-radius:8px;background:rgba(15,23,42,0.8);border:1px solid ${hit ? "rgba(245,158,11,0.55)" : "var(--border-subtle)"};font-size:12.5px;">
          <div>
            <span class="mono" style="color:#38bdf8;font-weight:700;">${al.code}</span>
            <span style="font-weight:600;margin-left:5px;">${escapeHtml(live ? live.name : al.code)}</span>
            <span class="badge ${al.cond === "above" ? "badge-up" : "badge-down"}" style="margin-left:6px;">
              ${al.cond === "above" ? "突破 ≥" : "跌破 ≤"} ${fmtPrice(al.targetPrice)}
            </span>
            ${hit ? `<span class="badge badge-gold" style="margin-left:5px;">已觸價！</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <span class="mono text-secondary">現價 ${cur > 0 ? fmtPrice(cur) : "--"}</span>
            <button class="btn btn-ghost btn-sm" style="color:#fda4af;" onclick="removePriceAlert('${al.id}')">刪除</button>
          </div>
        </div>`;
    })
    .join("");
}

function removePriceAlert(id) {
  STATE.priceAlerts = STATE.priceAlerts.filter((a) => a.id !== id);
  savePriceAlerts();
  renderPriceAlertsList();
  renderNotificationBell();
}

/* ---------- OMNI SEARCH MODAL (Ctrl+K) ---------- */
function openSearchModal() {
  const modal = document.getElementById("searchModal");
  modal.classList.add("open");
  const input = document.getElementById("omniSearchInput");
  input.value = "";
  input.focus();
  renderOmniResults("");
  loadSearchIndex();
  loadCompanyCoverage();
}

function closeSearchModal(restoreFocus = true) {
  document.getElementById("searchModal").classList.remove("open");
  if (restoreFocus) document.getElementById("openSearchBtn").focus();
}

function renderOmniResults(rawQuery) {
  const q = rawQuery.trim().toLowerCase();
  const ranked = STATE.allLoaded ? STATE.allStocks : Array.from(STATE.stockMap.values());
  const quotedCodes = new Set(ranked.map(s=>s.code));
  const pool = [...ranked, ...Array.from(directoryRows.values()).filter(s=>!quotedCodes.has(s.code))];
  let matches;
  if (!q) {
    matches = (STATE.summary?.picks?.alphaBuy || pool).slice(0, 10);
  } else {
    matches = pool
      .filter(
        (s) =>
          s.code.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          s.exchange?.toLowerCase().includes(q) ||
          (s.sector && s.sector.toLowerCase().includes(q)) ||
          (s.etfCategory && s.etfCategory.toLowerCase().includes(q))
      )
      .sort((a, b) => {
        const aExact = a.code.toLowerCase() === q ? 2 : a.code.toLowerCase().startsWith(q) ? 1 : 0;
        const bExact = b.code.toLowerCase() === q ? 2 : b.code.toLowerCase().startsWith(q) ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
        return (b.tradeValue || 0) - (a.tradeValue || 0);
      })
      .slice(0, 15);
  }

  STATE.searchResults = matches;
  STATE.searchIndex = 0;

  const el = document.getElementById("omniSearchResults");
  if (!matches.length) {
    const ready = STATE.allLoaded || STATE.indexState === "ready";
    const unavailable = STATE.indexState === "failed";
    const label = ready ? `找不到符合「${escapeHtml(rawQuery)}」的台股或 ETF`
      : unavailable ? "搜尋索引暫時無法連線，還不能確認是否有此標的。"
      : "搜尋索引載入中，稍後會自動顯示符合的標的。";
    el.innerHTML = `<div class="research-search-empty" role="status">${label}${!ready && unavailable ? ' <button id="searchIndexRetry" class="btn btn-ghost btn-sm" type="button">重試</button>' : ""}</div>`;
    el.querySelector("#searchIndexRetry")?.addEventListener("click", () => {
      loadSearchIndex();
      renderOmniResults(rawQuery);
      document.getElementById("omniSearchInput").focus();
    });
    return;
  }

  el.innerHTML = matches
    .map(
      (s, idx) => `
      <div class="search-row ${idx === 0 ? "selected" : ""}" data-idx="${idx}" onclick="selectOmniStock('${s.code}')">
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="mono" style="font-weight:800;color:#38bdf8;min-width:54px;">${s.code}</span>
          <div>
            <div style="font-weight:600;">${escapeHtml(s.name)}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(s.market)} · ${escapeHtml(s.directoryOnly ? (s.market === "興櫃" ? "櫃買中心快照／查看官方資料" : "無可用行情／查看官方名冊") : s.etfCategory || s.sector || "")}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:12px;">
          <div style="text-align:right;" class="mono">
            <div style="font-weight:700;">${s.price == null ? "—" : fmtPrice(s.price)}</div>
            <div class="${chgClass(s.changePct)}" style="font-size:11.5px;">${s.directoryOnly ? escapeHtml(s.quoteAsOf ? `${s.quoteAsOf}${s.quoteCached ? " 快取" : ""}${s.quoteStatus === "suspension_reported" ? " 暫停資訊" : ""}` : "未提供行情") : fmtSignedPct(s.changePct)}</div>
          </div>
          <span class="badge badge-accent mono">${s.totalScore == null ? "—" : s.totalScore+"分"}</span>
        </div>
      </div>`
    )
    .join("");
}

function selectOmniStock(code) {
  const entry = STATE.searchResults.find(row => row.code === code);
  if (entry?.directoryOnly) {
    const links = {上市:"https://data.gov.tw/dataset/18419",
      上櫃:"https://www.tpex.org.tw/zh-tw/mainboard/trading/info/mi-pricing.html",
      興櫃:"https://www.tpex.org.tw/zh-tw/esb/trading/info/stock-pricing.html"};
    const link = links[entry.market];
    if (link) window.open(link, "_blank", "noopener,noreferrer");
    return;
  }
  closeSearchModal(false);
  openStockDeepDive(code);
}

/* ---------- GLOBAL AI STRATEGIST MODAL ---------- */
async function askGlobalAi(presetPrompt) {
  const input = document.getElementById("globalAiInput");
  const prompt = (presetPrompt || input.value).trim();
  if (!prompt) return;
  input.value = prompt;
  const out = document.getElementById("globalAiOutput");
  out.textContent = "Gemini AI 策略師正在綜合全球指數、台股騰落與產業資金熱力圖撰寫報告...";
  try {
    const s = STATE.summary || {};
    const resp = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        marketContext: {
          updatedAt: s.updatedAt,
          taiex: s.taiex ? { price: s.taiex.price, changePct: s.taiex.changePct } : {},
          globalMarkets: s.globalMarkets,
          breadth: s.breadth,
          topSectors: (s.sectorHeatmap || []).slice(0, 8),
          topAlpha: (s.picks?.alphaBuy || []).slice(0, 8).map((x) => ({
            code: x.code, name: x.name, price: x.price, changePct: x.changePct, pe: x.pe, revYoY: x.revYoY, score: x.totalScore
          })),
          topHiddenGems: (s.picks?.hiddenGems || []).slice(0, 6).map((x) => ({
            code: x.code, name: x.name, price: x.price, pe: x.pe, revYoY: x.revYoY, yield: x.yield
          })),
        },
      }),
    });
    const json = await resp.json();
    out.textContent = json.reply || json.error || "分析失敗";
  } catch (err) {
    out.textContent = `連線錯誤：${err.message}`;
  }
}

/* ---------- AI team simulated book ---------- */
function bookChart(history) {
  const rows = history || [];
  if (!rows.length) return "";
  const box = document.getElementById("aiTeamBody");   // CHART_1213：依畫面寬度畫，手機上字不會縮到看不清
  const width = Math.max(300, Math.min(860, Math.round((box && box.clientWidth) || 640) - 24)), height = width < 480 ? 170 : 200, padL = 38, padR = 14, padT = 16, padB = 30;
  const nums = rows.flatMap((row) => [row.index, row.taiexIndex].filter((value) => value != null));
  let min = Math.min(100, ...nums);
  let max = Math.max(100, ...nums);
  if (max - min < 1) { min -= 1; max += 1; }
  const x = (index) => padL + (rows.length === 1 ? (width - padL - padR) / 2 : index * (width - padL - padR) / (rows.length - 1));
  const y = (value) => padT + (max - value) * (height - padT - padB) / (max - min);
  const line = (key) => rows
    .map((row, index) => row[key] == null ? null : `${index ? "L" : "M"}${x(index).toFixed(1)} ${y(row[key]).toFixed(1)}`)
    .filter(Boolean)
    .join(" ");
  const dots = (key) => rows.map((row, index) => row[key] == null ? "" :
    `<circle cx="${x(index).toFixed(1)}" cy="${y(row[key]).toFixed(1)}" r="3.5"></circle>`).join("");
  const yTicks = [max, 100, min].filter((value, index, all) => all.indexOf(value) === index);
  const dec = max - min < 6 ? 1 : 0;
  const md = (s) => String(s || "").slice(5).replace("-", "/");
  const xDates = rows.length === 1
    ? `<text x="${x(0).toFixed(1)}" y="${height - 8}" text-anchor="middle" class="book-axis">${md(rows[0].date)}</text>`
    : `<text x="${padL}" y="${height - 8}" class="book-axis">${md(rows[0].date)}</text><text x="${width - padR}" y="${height - 8}" text-anchor="end" class="book-axis">${md(rows[rows.length - 1].date)}</text>`;
  return `<svg class="book-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="組合和加權指數走勢，都從 100 起算">
    <line x1="${padL}" y1="${y(100).toFixed(1)}" x2="${width - padR}" y2="${y(100).toFixed(1)}" class="book-base"></line>
    ${yTicks.map((value) => `<text x="4" y="${(y(value) + 4).toFixed(1)}" class="book-axis">${value.toFixed(dec)}</text>`).join("")}
    ${xDates}
    <path d="${line("taiexIndex")}" class="book-line-index"></path>
    <path d="${line("index")}" class="book-line-port"></path>
    <g class="book-dots-index">${dots("taiexIndex")}</g>
    <g class="book-dots-port">${dots("index")}</g>
  </svg>`;
}

function shareText(shares) {
  const lots = (Number(shares) / 1000).toLocaleString("zh-TW", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return `${fmtInt(shares)} 股（${lots} 張）`;
}

function signedMoney(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "--";
  const sign = number > 0 ? "+" : "";
  return `${sign}${fmtInt(number)}`;
}

/* RISK_1213：持股離停損、離目標還有多少；團隊整體離最高值回落多少。數字全由 ai_team_book.json 現算，缺資料就不顯示。 */
function bookRiskLine(item) {
  const price = Number(item.price), stop = Number(item.stopPrice), target = Number(item.targetPrice);
  if (!(price > 0)) return "";
  const parts = [];
  let warn = false;
  if (stop > 0) {
    const gap = (price - stop) / price * 100;
    if (gap <= 0) { parts.push(`已低於停損價 ${fmtPrice(stop)}`); warn = true; }
    else { parts.push(`離停損價還有 ${gap.toFixed(1)}%（${fmtPrice(stop)}）`); warn = gap < 3; }
  }
  if (target > 0) {
    const gap = (target - price) / price * 100;
    parts.push(gap <= 0 ? `已到目標價 ${fmtPrice(target)}` : `離目標價還差 ${gap.toFixed(1)}%（${fmtPrice(target)}）`);
  }
  if (!parts.length) return "";
  return `<p class="book-risk${warn ? " book-risk-warn" : ""}"><strong>現價位置</strong>　${parts.join("　｜　")}</p>`;
}

function bookBenchmarkCardHtml(book) {
  const card = window.AlphaTWStudyInsights?.computeAiTeamBenchmarkCard?.(book);
  if (!card) return "";
  let vsText = "尚無同期加權指數比較";
  if (card.vsTaiexPct != null) {
    if (Math.abs(card.vsTaiexPct) < 0.005) vsText = "與加權指數幾乎持平";
    else vsText = (card.vsTaiexPct > 0 ? "跑贏大盤 " : "落後大盤 ") + Math.abs(card.vsTaiexPct).toFixed(2) + " 個百分點";
  }
  const stockLine = (item) =>
    `<button type="button" class="screen-diff-stock" onclick="openStockDeepDive('${escapeHtml(item.code)}')">${escapeHtml(item.code)} ${escapeHtml(item.name)}</button><span class="${chgClass(item.pnl)}">${signedMoney(item.pnl)} 元</span>`;
  const dragText = card.drags.length
    ? card.drags.map(stockLine).join("、")
    : "目前持股沒有虧損，沒有拖累淨值的個股。";
  const helpText = card.helps.length
    ? card.helps.map(stockLine).join("、")
    : "目前持股還沒有賺錢的個股。";
  const when = card.pricedAt ? `估價 ${card.pricedAt}` : (card.asOf ? `資料日 ${card.asOf}` : "");
  return `
    <section class="card book-benchmark-card" aria-label="與加權指數對照">
      <div class="book-weekly-head">
        <h2>與加權指數對照</h2>
        <span class="book-weekly-period">${escapeHtml(when)}</span>
      </div>
      <div class="book-benchmark-grid">
        <div class="book-weekly-item"><span>目前淨值</span><strong>${fmtInt(card.equity)} 元</strong></div>
        <div class="book-weekly-item"><span>累計報酬</span><strong class="${chgClass(card.returnPct)}">${fmtSignedPct(card.returnPct)}</strong></div>
        <div class="book-weekly-item"><span>同期加權指數</span><strong class="${chgClass(card.taiexReturnPct)}">${card.taiexReturnPct == null ? "—" : fmtSignedPct(card.taiexReturnPct)}</strong></div>
        <div class="book-weekly-item"><span>超額表現</span><strong class="${chgClass(card.vsTaiexPct)}">${escapeHtml(vsText)}</strong></div>
      </div>
      <p class="book-benchmark-line"><strong>目前最拖累淨值</strong>　${dragText}</p>
      <p class="book-benchmark-line"><strong>目前貢獻最多</strong>　${helpText}</p>
    </section>`;
}

function bookWeeklySummaryHtml(book) {
  const w = window.AlphaTWStudyInsights?.computeAiTeamWeeklySummary?.(book);
  if (!w) return "";
  const shortDay = (d) => (d ? String(d).slice(5).replace("-", "/") : "");
  const period = w.weekStart && w.asOf ? `${shortDay(w.weekStart)} ～ ${shortDay(w.asOf)}` : (w.asOf || "統計中");
  const tradeText = w.tradeCount
    ? `買進 ${w.buyCount} 筆、賣出 ${w.sellCount} 筆（共 ${w.tradeCount} 筆）`
    : "本週沒有進出，維持現有持股觀察";
  const pnlText = w.totalPnl != null && w.returnPct != null
    ? `累計 ${signedMoney(w.totalPnl)} 元（${fmtSignedPct(w.returnPct)}）` + (w.weekPnl != null ? `｜本週 ${signedMoney(w.weekPnl)} 元` : "")
    : "帳本剛起步，尚無損益變化";
  let vsText = "尚無同期加權指數比較";
  if (w.vsTaiexPct != null) {
    if (Math.abs(w.vsTaiexPct) < 0.005) vsText = "與加權指數幾乎持平";
    else vsText = (w.vsTaiexPct > 0 ? "領先加權指數 " : "落後加權指數 ") + Math.abs(w.vsTaiexPct).toFixed(2) + " 個百分點";
  }
  const alerts = [];
  if (!w.holdingCount) {
    alerts.push(`<p>目前空手，尚無持股需留意停損價或目標價。</p>`);
  } else {
    if (w.closestStop) {
      const s = w.closestStop;
      const cls = s.breached || s.near ? " class=\"book-weekly-warn\"" : "";
      const pos = s.breached
        ? `已跌破停損價 ${fmtPrice(s.stopPrice)}`
        : `離停損價 ${fmtPrice(s.stopPrice)} 還有 ${s.gapPct.toFixed(1)}%`;
      alerts.push(`<p${cls}><strong>最接近停損價</strong>：<button type="button" class="screen-diff-stock" onclick="openStockDeepDive('${escapeHtml(s.code)}')">${escapeHtml(s.code)} ${escapeHtml(s.name)}</button>現價 ${fmtPrice(s.price)}，${pos}。</p>`);
    }
    if (w.closestTarget) {
      const t = w.closestTarget;
      const pos = t.reached
        ? `已達目標價 ${fmtPrice(t.targetPrice)}`
        : `離目標價 ${fmtPrice(t.targetPrice)} 還差 ${t.gapPct.toFixed(1)}%`;
      alerts.push(`<p><strong>最接近目標價</strong>：<button type="button" class="screen-diff-stock" onclick="openStockDeepDive('${escapeHtml(t.code)}')">${escapeHtml(t.code)} ${escapeHtml(t.name)}</button>現價 ${fmtPrice(t.price)}，${pos}。</p>`);
    }
  }
  return `
    <section class="card book-weekly-card" aria-label="本週實戰摘要">
      <div class="book-weekly-head">
        <h2>本週實戰摘要</h2>
        <span class="book-weekly-period">統計區間：${escapeHtml(period)}</span>
      </div>
      <div class="book-weekly-grid">
        <div class="book-weekly-item"><span>本週進出</span><strong>${escapeHtml(tradeText)}</strong></div>
        <div class="book-weekly-item"><span>總損益與報酬率</span><strong class="${chgClass(w.totalPnl)}">${escapeHtml(pnlText)}</strong></div>
        <div class="book-weekly-item"><span>對比加權指數</span><strong class="${chgClass(w.vsTaiexPct)}">${escapeHtml(vsText)}</strong></div>
      </div>
      <div class="book-weekly-alerts">${alerts.join("")}</div>
    </section>`;
}

function bookPeakText(book) {
  const rows = (book.navHistory || []).filter((r) => Number(r.equity) > 0);
  const equity = Number(book.equity);
  if (rows.length < 2 || !(equity > 0)) return "離最高值回落：累積中（要有 2 個收盤日以上才算）";
  const peak = Math.max(...rows.map((r) => Number(r.equity)), equity);
  const drop = (peak - equity) / peak * 100;
  return drop < 0.005 ? "目前就是最高值" : `離最高值（${fmtInt(peak)}）回落 ${drop.toFixed(1)}%`;
}

function bookPointIndex(point, book) {
  if (!point) return { index: null, taiexIndex: null };
  const index = point.index != null ? Number(point.index) : (book.startCash ? Number(point.equity) / book.startCash * 100 : null);
  const taiexIndex = point.taiexIndex != null ? Number(point.taiexIndex) : (book.taiexBase && point.taiex ? Number(point.taiex) / book.taiexBase * 100 : null);
  return { index, taiexIndex };
}
function bookLegendText(book) {
  const daily = (book.navHistory || []).filter((row) => row && row.date).at(-1);
  const hourly = (book.hourlyNav || []).filter((row) => row && row.time && Number(row.equity) > 0).at(-1);
  const parts = ["加權指數　都從 100 起算"];
  if ((book.navHistory || []).length < 2) parts.push("目前只有第 1 個收盤日，第 2 個收盤日起才連得成線");
  if (daily) {
    const shown = bookPointIndex(daily, book);
    const day = String(daily.date).slice(5).replace("-", "/");
    if (shown.index != null && shown.taiexIndex != null) {
      parts.push(`收盤 ${day}：組合 ${fmtNum(shown.index, 2)}、指數 ${fmtNum(shown.taiexIndex, 2)}`);
    }
  }
  if (hourly) {
    const shown = bookPointIndex(hourly, book);
    const when = String(hourly.time).slice(5).replace("-", "/");
    if (shown.index != null && shown.taiexIndex != null) {
      const lead = shown.index >= shown.taiexIndex ? "領先" : "落後";
      parts.push(`最近一小時 ${when}：組合 ${fmtNum(shown.index, 2)}、指數 ${fmtNum(shown.taiexIndex, 2)}，組合${lead}指數 ${fmtNum(Math.abs(shown.index - shown.taiexIndex), 2)} 點`);
    }
  }
  if (book.pricedAt) parts.push(`上方總值的時間是 ${book.pricedAt}`);
  return parts.join("。");
}
function bookHourRows(book) {
  const rows = (book.hourlyNav || []).filter((row) => row && row.time && Number(row.equity) > 0);
  if (!rows.length) return "";
  const body = rows.map((row, index) => {
    const diff = index ? Number(row.equity) - Number(rows[index - 1].equity) : null;
    return `<tr><td class="left">${escapeHtml(row.time)}</td><td class="mono">${fmtInt(row.equity)}</td><td class="${diff == null ? "" : chgClass(diff)}">${diff == null ? "—" : signedMoney(diff)}</td></tr>`;
  }).join("");
  return `<table class="data-table book-hourly"><thead><tr><th class="left">時間</th><th>總值</th><th>和前一小時</th></tr></thead><tbody>${body}</tbody></table>`;
}

function aiTeamHtml(book) {
  const up = (value) => chgClass(value);
  const holdings = book.holdings || [];
  const cards = holdings.map((item) => `
    <article class="book-card card">
      <div class="book-card-top">
        <button type="button" class="book-open" onclick="openStockDeepDive('${item.code}')"><span class="mono">${item.code}</span> ${escapeHtml(item.name)}</button>
        <span>${escapeHtml(item.sector || "")}</span>
        <span class="mono">${item.score ?? "--"} 分</span>
        ${(item.presets || []).map((name) => `<span class="badge badge-accent">${escapeHtml(name)}</span>`).join("")}
      </div>
      <dl class="book-facts">
        <div><dt>買進日期</dt><dd>${escapeHtml(item.buyDate)}</dd></div>
        <div><dt>買進價</dt><dd class="mono">${fmtPrice(item.buyPrice)}</dd></div>
        <div><dt>股數</dt><dd>${shareText(item.shares)}</dd></div>
        <div><dt>成本</dt><dd class="mono">${fmtInt(item.cost)}</dd></div>
        <div><dt>現價</dt><dd class="mono">${fmtPrice(item.price)}</dd></div>
        <div><dt>損益</dt><dd class="${up(item.pnl)}">${signedMoney(item.pnl)}（${fmtSignedPct(item.pnlPct)}）</dd></div>
        <div><dt>目標價</dt><dd class="mono">${fmtPrice(item.targetPrice)}</dd></div>
        <div><dt>停損價</dt><dd class="mono">${fmtPrice(item.stopPrice)}</dd></div>
      </dl>
      ${bookRiskLine(item)}
      <p class="book-dates" data-book-dates="${escapeHtml(item.code)}" hidden></p>
      <details class="book-more">
        <summary>買賣說明</summary>
        <p><strong>買進原因</strong>　${escapeHtml(item.reason || "")}</p>
        <p><strong>目標價怎麼算</strong>　${escapeHtml(item.targetNote || "")}</p>
        <p><strong>停損價怎麼算</strong>　${escapeHtml(item.stopNote || "")}</p>
        <p><strong>預計持有</strong>　${escapeHtml(item.holdPlan || "")}</p>
      </details>
    </article>`).join("") || `<p class="text-muted">目前沒有持股。</p>`;
  const trades = (book.trades || []).map((item) => {
    const sold = item.side === "賣出";
    const pnl = sold && item.realizedPnl != null ? `<td class="mono ${up(item.realizedPnl)}">${signedMoney(item.realizedPnl)}</td>` : `<td class="mono">—</td>`;
    const target = sold && item.targetPrice != null ? fmtPrice(item.targetPrice) : "—";
    const stop = sold && item.stopPrice != null ? fmtPrice(item.stopPrice) : "—";
    return `
    <tr>
      <td class="left">${escapeHtml(item.date)}</td>
      <td>${escapeHtml(item.side)}</td>
      <td class="left"><button type="button" class="book-open" onclick="openStockDeepDive('${item.code}')"><span class="mono">${item.code}</span> ${escapeHtml(item.name)}</button></td>
      <td class="mono">${fmtPrice(item.price)}</td>
      <td class="mono">${fmtInt(item.shares)}</td>
      <td class="mono">${fmtInt(item.fee)}</td>
      <td class="mono">${fmtInt(item.tax)}</td>
      ${pnl}
      <td class="mono">${target}</td>
      <td class="mono">${stop}</td>
      <td class="left book-trade-reason">${escapeHtml(item.reason || "")}</td>
    </tr>`;
  }).join("");
  const skips = (book.skipSummary || []).slice(0, 8).map((item) => `<li>${escapeHtml(item.reason)}　${fmtInt(item.count)} 檔</li>`).join("");
  const examples = (book.skipExamples || []).map((item) => `<li><span class="mono">${item.code}</span> ${escapeHtml(item.name)}：${escapeHtml(item.reason)}</li>`).join("");
  return `
    <p class="book-disclaimer">${escapeHtml(book.disclaimer || "這是模擬。沒有連接任何券商，也不會真的下單。")}</p>
    <div class="book-kpis">
      <div class="book-kpi"><span>起始資金</span><strong>${fmtInt(book.startCash)}</strong></div>
      <div class="book-kpi"><span>目前總值</span><strong>${fmtInt(book.equity)}</strong></div>
      <div class="book-kpi"><span>累計報酬率</span><strong class="${up(book.returnPct)}">${fmtSignedPct(book.returnPct)}</strong></div>
      <div class="book-kpi"><span>同期加權指數</span><strong class="${up(book.taiexReturnPct)}">${fmtSignedPct(book.taiexReturnPct)}</strong></div>
      <div class="book-kpi"><span>現金</span><strong>${fmtInt(book.cash)}</strong></div>
      <div class="book-kpi"><span>實驗進度</span><strong class="book-day">${escapeHtml(book.dayLabel || "")}</strong></div>
    </div>
    ${bookBenchmarkCardHtml(book)}
    ${bookWeeklySummaryHtml(book)}
    ${shadowCompareLine(book)}
    <p class="book-priced">${escapeHtml(book.pricedAt ? `最後估價 ${book.pricedAt}` : "估價時間還沒有")}${book.priceNote ? `。${escapeHtml(String(book.priceNote).replace(/^[。．\s]+/, ""))}` : ""}</p>
    ${bookHourRows(book)}
    <section class="card book-chart-card" aria-label="淨值走勢">
      ${bookChart(book.navHistory)}
      <p class="book-legend"><i class="book-swatch book-swatch-port"></i>組合　<i class="book-swatch book-swatch-index"></i>${escapeHtml(bookLegendText(book))}</p>
    </section>
    <p class="book-peak">${escapeHtml(bookPeakText(book))}</p>
    ${(book.notes || []).map((note) => `<p class="book-note-line">${escapeHtml(note)}</p>`).join("")}
    <section id="bookUpcoming48h" class="card upcoming-48h-box" aria-label="持股未來 48 小時重點事件" hidden></section>
    <h2 class="book-heading">持股</h2>
    ${cards}
    <h2 class="book-heading">交易紀錄</h2>
    <div class="table-wrap book-trades">
      <table class="data-table">
        <thead><tr>
          <th class="left">日期</th><th>買賣</th><th class="left">股票</th><th>價格</th><th>股數</th><th>手續費</th><th>證交稅</th><th>已實現損益</th><th>原目標價</th><th>原停損價</th><th class="left">原因</th>
        </tr></thead>
        <tbody>${trades || `<tr><td class="left" colspan="11">還沒有成交</td></tr>`}</tbody>
      </table>
    </div>
    <details class="home-fold book-rules">
      <summary>團隊操作規則</summary>
      ${(book.rules || []).map((line) => `<p>${escapeHtml(line)}</p>`).join("")}
      ${skips ? `<h3>這次沒買的主要原因</h3><ul>${skips}</ul>` : ""}
      ${examples ? `<h3>資料不足的例子</h3><ul>${examples}</ul>` : ""}
    </details>`;
}

/* DATES_1213：持股重要日期。只用證交所、櫃買中心公開資料（api/event-radar）：
 * 法說會＝重大訊息裡明寫的「法人說明會日期」，只列今天以後的；月營收＝最近已公布的月份，下一期標「法定最晚日」（每月 10 日前）。
 * 查不到就不顯示，不推算、不編日期。 */
async function fillBookDates(book) {
  const codes = (book.holdings || []).map((h) => h.code).filter(Boolean);
  if (!codes.length || codes.length > 40) return;
  const upcomingEl = document.getElementById("bookUpcoming48h");
  const localDivs = localDivEventsForCodes(codes);
  if (upcomingEl && window.AlphaTWStudyInsights?.collectUpcoming48hEvents) {
    renderUpcoming48hInto(upcomingEl, window.AlphaTWStudyInsights.collectUpcoming48hEvents(localDivs), "持股未來 48 小時重點事件");
  }
  let data;
  try {
    const resp = await fetch("/api/event-radar?codes=" + encodeURIComponent(codes.join(",")), { signal: AbortSignal.timeout(20000) });
    if (!resp.ok) return;
    data = await resp.json();
  } catch (err) { return; }
  if (upcomingEl && window.AlphaTWStudyInsights?.collectUpcoming48hEvents) {
    renderUpcoming48hInto(upcomingEl, window.AlphaTWStudyInsights.collectUpcoming48hEvents([...localDivs, ...(data.events || [])]), "持股未來 48 小時重點事件");
  }
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" }).format(new Date());
  for (const code of codes) {
    const el = document.querySelector(`[data-book-dates="${code}"]`);
    if (!el) continue;
    const events = (data.events || []).filter((e) => e.code === code);
    const parts = [];
    const meeting = events.filter((e) => e.type === "法說公告" && e.scheduled && e.scheduled >= today).sort((a, b) => a.scheduled.localeCompare(b.scheduled))[0];
    if (meeting) parts.push(`法說會 ${meeting.scheduled}（${escapeHtml(String(meeting.source || "").replace(" OpenAPI", "") || "交易所")}公告）`);
    const rev = events.filter((e) => e.type === "月營收" && /^\d{4}-\d{2}$/.test(e.period || "")).sort((a, b) => b.period.localeCompare(a.period))[0];
    if (rev) {
      const [y, m] = rev.period.split("-").map(Number);
      const yoy = Number.isFinite(rev.yoy) ? `（年增 ${rev.yoy >= 0 ? "+" : ""}${rev.yoy.toFixed(1)}%）` : "";
      parts.push(`${m} 月營收已公布${yoy}`);
      const nextMonth = m === 12 ? 1 : m + 1;                       // 下一期營收的月份
      const dlYear = m === 12 ? y + 1 : y, dlMonth = m === 12 ? 2 : (m === 11 ? 1 : m + 2);   // 法定期限＝再下個月 10 日
      const dlY = m === 11 || m === 12 ? y + 1 : y;
      const dl = dlY + "-" + String(dlMonth).padStart(2, "0") + "-10";
      if (dl >= today) parts.push(`${nextMonth} 月營收最晚 ${dlMonth}/10 前公布（法定期限）`);
    }
    if (parts.length) { el.innerHTML = "<strong>重要日期</strong>　" + parts.join("　｜　"); el.hidden = false; }
  }
}

function shadowCompareLine(book) {
  const shadow = book.shadow;
  if (!shadow || !shadow.asOf) {
    return `<p class="book-shadow">影子帳本從 2026-12-17 以 30 萬元起算，今天收盤後才開始記。正式帳本的買賣規則沒有改。</p>`;
  }
  const day = (value) => String(value || "").slice(5).replace("-", "/");
  const line = `影子 ${fmtSignedPct(shadow.returnPct)}（${day(shadow.startDate)} 起）　正式 ${fmtSignedPct(book.returnPct)}（${day(book.startDate)} 起）　加權 ${fmtSignedPct(shadow.taiexReturnPct)}（與影子同一天起算）`;
  const holdings = shadow.holdings || [];
  const body = holdings.length
    ? holdings.map((item) => `<tr><td class="left"><span class="mono">${item.code}</span> ${escapeHtml(item.name)}</td><td class="${chgClass(item.pnl)}">${signedMoney(item.pnl)}</td><td class="mono">${fmtPrice(item.targetPrice)}</td><td class="mono">${fmtPrice(item.stopPrice)}</td></tr>`).join("")
    : `<tr><td class="left" colspan="4">${shadow.sidelined ? "已全部出場，等加權指數站回月線再買。" : "目前沒有持股。"}</td></tr>`;
  return `<details class="book-shadow">
    <summary>${escapeHtml(line)}</summary>
    <p class="book-shadow-note">${escapeHtml(shadow.rulesNote || "影子帳本用另一套選股，不影響正式帳本。")}</p>
    <table class="data-table book-hourly"><thead><tr><th class="left">影子持股</th><th>損益</th><th>目標</th><th>停損</th></tr></thead><tbody>${body}</tbody></table>
  </details>`;
}
function taipeiClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type).value;
  return { weekday: get("weekday"), hour: Number(get("hour")), minute: Number(get("minute")) };
}
function aiTeamSessionOpen(now = new Date()) {
  const clock = taipeiClock(now);
  if (clock.weekday === "Sat" || clock.weekday === "Sun") return false;
  const minute = clock.hour * 60 + clock.minute;
  return minute >= 9 * 60 && minute <= 13 * 60 + 30;
}
function armAiTeamRefresh() {
  if (STATE.aiTeamTimer) clearInterval(STATE.aiTeamTimer);
  STATE.aiTeamTimer = setInterval(() => {
    if (STATE.currentView !== "aiteam") {
      clearInterval(STATE.aiTeamTimer);
      STATE.aiTeamTimer = null;
      return;
    }
    if (!aiTeamSessionOpen()) return;
    renderAiTeam();
  }, 60000);
}
function paintAiTeam(root, book) {
  const top = window.scrollY;
  const opened = Boolean(root.querySelector(".book-shadow[open], .book-shadow") && root.querySelector(".book-shadow")?.open);
  root.innerHTML = aiTeamHtml(book);
  const again = root.querySelector(".book-shadow");
  if (opened && again) again.open = true;
  if (top) window.scrollTo({ top, behavior: "instant" });
  fillBookDates(book);
}
function bookRoundMoney(shares, price) {
  return Math.round(Number(shares) * Number(price));
}
function taipeiStamp(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}
async function refreshBookPrices(book) {
  const holdings = book.holdings || [];
  if (!holdings.length) return book;
  const tse = [];
  const otc = [];
  holdings.forEach((item) => {
    const known = STATE.stockMap?.get(item.code);
    const market = item.exchange || item.market || known?.exchange || known?.market || "";
    (market === "上櫃" ? otc : tse).push(item.code);
  });
  let data;
  try {
    data = await MarketDataClient.fetchFocusedQuotes({ tse, otc, scope: "focus", includeGlobal: false, force: true });
  } catch (err) {
    return book;
  }
  if (!data || data.dataStatus === "cache_fallback") return book;
  const quotes = data.quotes || {};
  const floorDay = book.lastTradeDate || book.asOf || "";
  let touched = false;
  holdings.forEach((item) => {
    const quote = quotes[item.code];
    if (!quote || !(Number(quote.price) > 0)) return;
    const raw = String(quote.date || "");
    const iso = raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : "";
    if (iso && floorDay && iso < floorDay && !data.isMarketOpen) return;
    if (data.isMarketOpen) {
      const liveTime = quoteStampMs(quote);
      const storedTime = window.AlphaTWLamp?.parseStampMs(item.intradayQuoteAt || "");
      if (!Number.isFinite(liveTime) || iso !== taipeiStamp().slice(0, 10)) return;
      if (Number.isFinite(storedTime) && liveTime < storedTime) return;
    }
    if (isOlderQuoteStamp(quote, item._quoteStamp)) return;
    const stamp = quoteStampMs(quote);
    if (Number.isFinite(stamp)) item._quoteStamp = stamp;
    item.price = Number(quote.price);
    item.marketValue = bookRoundMoney(item.shares, item.price);
    item.pnl = item.marketValue - Number(item.cost || 0);
    item.pnlPct = item.cost ? Math.round(item.pnl / item.cost * 10000) / 100 : null;
    touched = true;
  });
  if (!touched) return book;
  book.marketValue = holdings.reduce((sum, item) => sum + item.marketValue, 0);
  book.equity = Number(book.cash || 0) + book.marketValue;
  book.returnPct = Math.round((book.equity / book.startCash - 1) * 10000) / 100;
  const storedIndexTime = window.AlphaTWLamp?.parseStampMs(book.intradayIndexAt || "");
  if (data.taiex && Number(data.taiex.price) > 0 && book.taiexBase && !isOlderQuoteStamp(data.taiex, book._taiexStamp)
      && (!Number.isFinite(storedIndexTime) || quoteStampMs(data.taiex) >= storedIndexTime)) {
    const stamp = quoteStampMs(data.taiex);
    if (Number.isFinite(stamp)) book._taiexStamp = stamp;
    book.taiex = Number(data.taiex.price);
    book.taiexReturnPct = Math.round((book.taiex / book.taiexBase - 1) * 10000) / 100;
    if (book.shadow && Number(book.shadow.taiexBase) > 0) {
      book.shadow.taiex = book.taiex;
      book.shadow.taiexReturnPct = Math.round((book.shadow.taiex / book.shadow.taiexBase - 1) * 10000) / 100;
    }
  }
  const stamp = taipeiStamp();
  const quoteClock = String(data.taiex?.time || data.quoteTime || "").trim();
  const quoteDay = String(data.taiex?.date || "").replace(/-/g, "");
  const pricedDay = quoteDay.length === 8 ? `${quoteDay.slice(0, 4)}-${quoteDay.slice(4, 6)}-${quoteDay.slice(6, 8)}` : stamp.slice(0, 10);
  const pricedTime = /^\d{2}:\d{2}/.test(quoteClock) ? quoteClock.slice(0, 5) : stamp.slice(11, 16);
  book.pricedAt = `${pricedDay} ${pricedTime} (台灣時間)`;
  book.priceNote = data.isMarketOpen ? "盤中估價，買賣仍等收盤才記。" : "收盤後沿用最後報價，正式收盤檔更新後以檔案為準。";
  if (data.isMarketOpen && ["delayed_fallback", "cache_fallback"].includes(data.dataStatus)) {
    book.priceNote = "估價資料延遲，正在等待重新取得行情；買賣仍等收盤才記。";
  }
  if (data.isMarketOpen) {
    const hour = `${stamp.slice(0, 13)}:00`;
    const rows = (book.hourlyNav || []).slice();
    const found = rows.find((row) => row.time === hour);
    if (found) found.equity = book.equity;
    else rows.push({ time: hour, equity: book.equity, cash: book.cash, marketValue: book.marketValue });
    book.hourlyNav = rows.filter((row) => String(row.time || "").startsWith(stamp.slice(0, 10)));
  }
  return book;
}
async function renderAiTeam() {
  const root = document.getElementById("aiTeamBody");
  if (!root) return;
  const token = (STATE.bookRefresh = (STATE.bookRefresh || 0) + 1);
  try {
    const response = await fetch(`/data/ai_team_book.json?t=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) throw new Error("讀不到模擬組合");
    const book = await response.json();
    const prev = STATE.aiBook;
    if (prev && String(prev.pricedAt || "") > String(book.pricedAt || "") && String(prev.asOf || prev.lastTradeDate || "") === String(book.asOf || book.lastTradeDate || "")) {
      book.holdings = prev.holdings;
      book.equity = prev.equity;
      book.marketValue = prev.marketValue;
      book.returnPct = prev.returnPct;
      book.taiex = prev.taiex;
      book.taiexReturnPct = prev.taiexReturnPct;
      if (book.shadow && prev.shadow) {
        book.shadow.taiex = prev.shadow.taiex;
        book.shadow.taiexReturnPct = prev.shadow.taiexReturnPct;
      }
      book.pricedAt = prev.pricedAt;
      book.priceNote = prev.priceNote;
      book.hourlyNav = prev.hourlyNav || book.hourlyNav;
    }
    STATE.aiBook = book;
    paintAiTeam(root, book);
    const live = await refreshBookPrices(book);
    if (token !== STATE.bookRefresh) return;
    STATE.aiBook = live;
    paintAiTeam(root, live);
    if (STATE.currentView === "aiteam") armAiTeamRefresh();
  } catch (err) {
    root.innerHTML = `<p class="text-muted">模擬組合還沒有資料。</p>`;
  }
}

/* ---------- Event Listeners ---------- */
function bindGlobalEvents() {
  // Sidebar navigation
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // A+ Large Font Toggle
  document.getElementById("fontSizeToggleBtn").addEventListener("click", () => {
    const next = !document.documentElement.classList.contains("font-large");
    localStorage.setItem(STORAGE_LARGE_FONT, String(next));
    initFontSizeToggle();
  });

  // Stock PK Arena Controls
  document.getElementById("pkRunBtn").addEventListener("click", runStockPk);
  ["pkCode1", "pkCode2", "pkCode3"].forEach((id) => {
    document.getElementById(id).addEventListener("keydown", (e) => {
      if (e.key === "Enter") runStockPk();
    });
  });
  document.getElementById("ddQuickPkBtn").addEventListener("click", () => {
    const cur = STATE.ddCode || "2330";
    const rival = cur === "2330" ? "2317" : cur === "0050" ? "00878" : "2330";
    switchView("pk");
    STATE.pkLoadedOnce = true;
    runPkPreset(cur, rival, "");
  });

  // AI Wishlist Controls
  document.getElementById("bldWishSubmitBtn").addEventListener("click", runAiWishlistBuilder);
  document.getElementById("bldWishInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") runAiWishlistBuilder();
  });
  document.getElementById("bldWishExitBtn").addEventListener("click", () => {
    STATE.bldWishOverride = null;
    document.getElementById("bldWishExitBtn").style.display = "none";
    document.getElementById("bldWishStatus").style.display = "none";
    renderBuilderView();
  });

  // Paper Trading Demo & Clear Buttons
  document.getElementById("ptLoadDemoBtn").addEventListener("click", loadDemoPaperPortfolio);
  document.getElementById("ptClearAllBtn").addEventListener("click", clearAllPaperTrades);

  // AI Portfolio Builder Controls
  document.getElementById("bldCapitalInput").addEventListener("input", renderBuilderView);
  document.getElementById("bldFeeDiscount").addEventListener("change", renderBuilderView);
  document.getElementById("bldRecalcBtn").addEventListener("click", renderBuilderView);
  document.getElementById("bldResetExclBtn").addEventListener("click", () => {
    STATE.bldExcluded.clear();
    renderBuilderView();
  });
  document.querySelectorAll("#bldUnitTabs .seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#bldUnitTabs .seg-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.bldUnit = btn.dataset.unit;
      renderBuilderView();
    });
  });
  document.querySelectorAll("#bldStrategyGrid .strategy-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#bldStrategyGrid .strategy-card").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.bldStrategy = btn.dataset.strategy;
      STATE.bldExcluded.clear();
      STATE.bldWishOverride = null;
      document.getElementById("bldWishExitBtn").style.display = "none";
      document.getElementById("bldWishStatus").style.display = "none";
      renderBuilderView();
    });
  });
  document.getElementById("bldCountSlider").addEventListener("input", (e) => {
    document.getElementById("bldCountLabel").textContent = `${e.target.value} 檔`;
    renderBuilderView();
  });
  document.getElementById("bldMinYieldSlider").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    document.getElementById("bldMinYieldLabel").textContent = v > 0 ? `≥ ${v.toFixed(1)}%` : "不限 (0.0%)";
    renderBuilderView();
  });
  document.getElementById("bldImportPaperBtn").addEventListener("click", importBuilderToPaperTrading);
  document.getElementById("bldSyncWatchBtn").addEventListener("click", syncBuilderToWatchlist);
  document.getElementById("bldCopyCartBtn").addEventListener("click", copyBuilderCartText);
  document.getElementById("bldAskAiReviewBtn").addEventListener("click", askAiReviewBuilderPortfolio);

  // PWA Install Button
  const pwaBtn = document.getElementById("pwaInstallBtn");
  pwaBtn.addEventListener("click", async () => {
    if (!STATE.deferredPwaPrompt) return;
    STATE.deferredPwaPrompt.prompt();
    await STATE.deferredPwaPrompt.userChoice;
    STATE.deferredPwaPrompt = null;
    pwaBtn.style.display = "none";
  });

  // Notification & Market Data Source Settings Modal
  const nsModal = document.getElementById("notifSettingsModal");
  document.getElementById("openNotifSettingsBtn").addEventListener("click", () => {
    renderProviderStatusUI();
    updateLiveControlsUI();
    updateWebNotifStatusUI();
    renderPriceAlertsList();
    nsModal.classList.add("open");
  });
  try { localStorage.removeItem(STORAGE_TG_TEST); } catch {}
  document.querySelectorAll("[data-mobile-view]").forEach(btn => {
    btn.addEventListener("click", () => switchView(btn.dataset.mobileView));
  });
  const mobileMore = document.getElementById("mobileMoreMenu");
  const mobileMoreBtn = document.getElementById("mobileMoreBtn");
  mobileMoreBtn.addEventListener("click", () => {
    mobileMore.hidden = !mobileMore.hidden;
    mobileMoreBtn.setAttribute("aria-expanded", String(!mobileMore.hidden));
  });
  document.getElementById("mobileNotifBtn").addEventListener("click", () => {
    updateMobileNav(STATE.currentView);
    document.getElementById("openNotifSettingsBtn").click();
  });
  document.getElementById("mobileAiBtn").addEventListener("click", () => {
    updateMobileNav(STATE.currentView);
    document.getElementById("openGlobalAiBtn").click();
  });
  document.getElementById("mobileFontBtn").addEventListener("click", () => {
    updateMobileNav(STATE.currentView);
    document.getElementById("fontSizeToggleBtn").click();
  });
  document.getElementById("closeNotifSettingsBtn").addEventListener("click", () => nsModal.classList.remove("open"));
  nsModal.addEventListener("click", (e) => {
    if (e.target.id === "notifSettingsModal") nsModal.classList.remove("open");
  });
  document.querySelectorAll("#notifSettingsTabs .seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#notifSettingsTabs .seg-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const tab = btn.dataset.nstab;
      const dsTab = document.getElementById("nsTabDatasource");
      if (dsTab) dsTab.style.display = tab === "datasource" ? "block" : "none";
      document.getElementById("nsTabBrowser").style.display = tab === "browser" ? "block" : "none";
      document.getElementById("nsTabMobile").style.display = tab === "mobile" ? "block" : "none";
      if (tab === "datasource") {
        renderProviderStatusUI();
        updateLiveControlsUI();
      }
    });
  });
  const dsToggleBtn = document.getElementById("dsAutoToggleBtn");
  if (dsToggleBtn) {
    dsToggleBtn.addEventListener("click", () => {
      if (STATE.liveIntervalMs > 0) {
        STATE.liveLastActiveIntervalMs = STATE.liveIntervalMs;
        STATE.liveIntervalMs = 0;
      } else {
        STATE.liveIntervalMs = STATE.liveLastActiveIntervalMs || 15000;
      }
      localStorage.setItem(STORAGE_LIVE_INTERVAL, String(STATE.liveIntervalMs));
      scheduleLiveRefresh();
      if (STATE.liveIntervalMs > 0) refreshLiveQuotes(true);
    });
  }
  const dsSel = document.getElementById("dsIntervalSelect");
  if (dsSel) {
    dsSel.addEventListener("change", (e) => {
      STATE.liveIntervalMs = Number(e.target.value) || 0;
      if (STATE.liveIntervalMs > 0) STATE.liveLastActiveIntervalMs = STATE.liveIntervalMs;
      localStorage.setItem(STORAGE_LIVE_INTERVAL, String(STATE.liveIntervalMs));
      scheduleLiveRefresh();
      if (STATE.liveIntervalMs > 0) refreshLiveQuotes(false);
    });
  }
  const dsFocusBtn = document.getElementById("dsRefreshFocusBtn");
  if (dsFocusBtn) {
    dsFocusBtn.addEventListener("click", refreshFocusedWatchlistOnly);
  }
  const dsSnapBtn = document.getElementById("dsRefreshSnapshotBtn");
  if (dsSnapBtn) {
    dsSnapBtn.addEventListener("click", async () => {
      const stEl = document.getElementById("dsManualStatus");
      if (stEl) stEl.textContent = "正在重載全市場靜態快照...";
      await refreshStaticSnapshotSilent();
      await refreshLiveQuotes(true);
      if (stEl) stEl.textContent = `✓ 全市場快照與即時報價已同步（${STATE.summary?.updatedAt || ""}）`;
    });
  }
  document.getElementById("notifSoundToggle").addEventListener("change", (e) => {
    STATE.notifSound = e.target.checked;
    localStorage.setItem(STORAGE_SOUND, String(STATE.notifSound));
  });
  document.getElementById("enableWebNotifBtn").addEventListener("click", async () => {
    if (!("Notification" in window)) return;
    const perm = await Notification.requestPermission();
    updateWebNotifStatusUI();
    if (perm === "granted") {
      new Notification("AlphaTW Pro Max 桌面通知已啟用！", {
        body: "當大戶主力雷達更新、模擬部位觸及停利停損或自選股到價時，將主動提醒您。",
        icon: "/assets/icon.svg",
      });
      playAlertBeep();
    }
  });
  document.getElementById("testWebNotifBtn").addEventListener("click", () => {
    playAlertBeep();
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification("🔔 AlphaTW 測試通知成功", {
        body: "您的桌面通知與提示音運作正常！",
        icon: "/assets/icon.svg",
      });
    } else {
      alert("請先點擊「開啟桌面通知授權」以啟用瀏覽器原生通知（提示音已測試播放）。");
    }
  });
  document.getElementById("paAddBtn").addEventListener("click", () => {
    const code = document.getElementById("paCodeInput").value.trim().toUpperCase();
    const cond = document.getElementById("paCondSelect").value;
    const targetPrice = Number(document.getElementById("paPriceInput").value);
    if (!code || targetPrice <= 0) return;
    STATE.priceAlerts.unshift({ id: `${code}_${Date.now()}`, code, cond, targetPrice });
    savePriceAlerts();
    document.getElementById("paCodeInput").value = "";
    document.getElementById("paPriceInput").value = "";
    renderPriceAlertsList();
    renderNotificationBell();
  });

  // Deep Dive Quick Paper Buy Button
  document.getElementById("ddQuickPaperBuyBtn").addEventListener("click", () => {
    const code = STATE.ddCode;
    const live = STATE.stockMap.get(code);
    const price = STATE.ddData?.price || live?.price || 0;
    const tp = STATE.ddData?.strategy?.targetPrice || (price ? Number((price * 1.15).toFixed(2)) : "");
    const sl = STATE.ddData?.strategy?.stopLoss || (price ? Number((price * 0.93).toFixed(2)) : "");
    switchView("portfolio");
    document.getElementById("ptCodeInput").value = code;
    document.getElementById("ptBuyPriceInput").value = price || "";
    document.getElementById("ptTpInput").value = tp || "";
    document.getElementById("ptSlInput").value = sl || "";
    document.getElementById("ptSharesInput").focus();
  });

  // Paper Trading Form & Backup Export/Import
  document.getElementById("ptCodeInput").addEventListener("change", (e) => {
    const c = e.target.value.trim().toUpperCase();
    const st = STATE.stockMap.get(c);
    if (st && st.price > 0) {
      document.getElementById("ptBuyPriceInput").value = st.price;
      document.getElementById("ptTpInput").value = (st.price * 1.15).toFixed(2);
      document.getElementById("ptSlInput").value = (st.price * 0.93).toFixed(2);
    }
  });
  document.getElementById("ptAddBtn").addEventListener("click", addPaperTradeFromForm);
  document.getElementById("exportBackupBtn").addEventListener("click", exportLocalBackup);
  document.getElementById("copyBackupCodeBtn").addEventListener("click", copyLocalBackupCode);
  document.getElementById("importBackupBtn").addEventListener("click", () => {
    document.getElementById("importBackupFile").click();
  });
  document.getElementById("importBackupFile").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) importLocalBackup(file);
    e.target.value = "";
  });

  // Paste Backup Code Modal
  const pasteModal = document.getElementById("pasteBackupModal");
  const closePasteModal = () => pasteModal.classList.remove("open");
  document.getElementById("openPasteBackupBtn").addEventListener("click", () => {
    document.getElementById("pasteBackupTextarea").value = "";
    pasteModal.classList.add("open");
    document.getElementById("pasteBackupTextarea").focus();
  });
  document.getElementById("closePasteBackupBtn").addEventListener("click", closePasteModal);
  document.getElementById("cancelPasteBackupBtn").addEventListener("click", closePasteModal);
  pasteModal.addEventListener("click", (e) => {
    if (e.target.id === "pasteBackupModal") closePasteModal();
  });
  document.getElementById("confirmPasteBackupBtn").addEventListener("click", () => {
    try {
      restoreFromBackupText(document.getElementById("pasteBackupTextarea").value);
      closePasteModal();
      alert("✅ 設定碼／JSON 還原成功！");
    } catch (e) {
      alert("❌ 設定碼解析失敗：" + e.message);
    }
  });

  // Data Health Popover
  const dhPill = document.getElementById("dataHealthPill");
  const dhPop = document.getElementById("dataHealthPopover");
  dhPill.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = !dhPop.classList.contains("open");
    dhPop.classList.toggle("open", opening);
    document.getElementById("notifPopover").classList.remove("open");
  });
  dhPop.addEventListener("click", (e) => e.stopPropagation());

  // Notification Bell Popover
  const bellBtn = document.getElementById("notifBellBtn");
  const bellPop = document.getElementById("notifPopover");
  bellBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = !bellPop.classList.contains("open");
    bellPop.classList.toggle("open", opening);
    bellBtn.classList.toggle("active", opening);
    dhPop.classList.remove("open");
  });
  bellPop.addEventListener("click", (e) => e.stopPropagation());
  document.getElementById("bellGoRadarBtn").addEventListener("click", () => switchView("smartmoney"));
  document.addEventListener("click", () => {
    bellPop.classList.remove("open");
    bellBtn.classList.remove("active");
    dhPop.classList.remove("open");
  });

  // Smart Money signal filter chips
  document.querySelectorAll("#smFilterChips .chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#smFilterChips .chip").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.smFilter = btn.dataset.smFilter;
      renderSmartMoneyView();
    });
  });

  // TAIEX fit button
  document.getElementById("taiexFitBtn").addEventListener("click", () => {
    if (STATE.taiexChart) STATE.taiexChart.timeScale().fitContent();
  });

  // Alpha tabs
  document.querySelectorAll("#alphaTabs .seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#alphaTabs .seg-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.alphaTab = btn.dataset.alphaTab;
      renderAlphaView();
    });
  });

  // Dividend mode tabs
  document.querySelectorAll("#divModeTabs .seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#divModeTabs .seg-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.divMode = btn.dataset.divMode;
      document.getElementById("simTargetInputs").style.display = STATE.divMode === "target" ? "flex" : "none";
      document.getElementById("simCapitalInputs").style.display = STATE.divMode === "capital" ? "flex" : "none";
      updateDividendSimulator();
    });
  });

  // Dividend list tabs
  document.querySelectorAll("#divListTabs .seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#divListTabs .seg-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.divList = btn.dataset.divList;
      renderDividendTable();
    });
  });

  // ETF category chips
  document.querySelectorAll("#etfCatChips .chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#etfCatChips .chip").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.etfCat = btn.dataset.etfCat;
      renderDividendTable();
    });
  });

  // Dividend simulator inputs
  ["simTargetMonthly", "simLumpSum", "simMonthlyDca", "simYears"].forEach((id) => {
    document.getElementById(id).addEventListener("input", updateDividendSimulator);
  });
  document.getElementById("simResetBtn").addEventListener("click", () => {
    STATE.simSelected.clear();
    (STATE.summary?.picks?.dividendVault || []).slice(0, 3).forEach((s) => STATE.simSelected.add(s.code));
    renderDividendView();
  });

  // Screener filters
  ["scrQuery", "scrMarket", "scrSector", "scrMaxPrice", "scrMinYield", "scrMaxPe", "scrMinRev"].forEach((id) => {
    document.getElementById(id).addEventListener("input", () => {
      STATE.scrPage = 1;
      renderScreenerTable();
    });
  });
  document.getElementById("scrMinScore").addEventListener("input", (e) => {
    document.getElementById("scrMinScoreVal").textContent = e.target.value;
    STATE.scrPage = 1;
    renderScreenerTable();
  });

  document.querySelectorAll("#view-screener th.sortable").forEach((th) => {
    th.addEventListener("click", () => {
      const k = th.dataset.sort;
      if (STATE.scrSortKey === k) {
        STATE.scrSortDir = STATE.scrSortDir === "desc" ? "asc" : "desc";
      } else {
        STATE.scrSortKey = k;
        STATE.scrSortDir = k === "code" ? "asc" : "desc";
      }
      renderScreenerTable();
    });
  });

  document.getElementById("scrPrevBtn").addEventListener("click", () => {
    if (STATE.scrPage > 1) { STATE.scrPage--; renderScreenerTable(); triggerViewLiveSync(); }
  });
  document.getElementById("scrNextBtn").addEventListener("click", () => {
    STATE.scrPage++; renderScreenerTable(); triggerViewLiveSync();
  });

  // Dashboard 4-Pillar Deep Research Hub Tabs
  document.querySelectorAll("#dashPillarTabs .seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#dashPillarTabs .seg-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.dashPillar = btn.dataset.pillar;
      renderFourPillarsHub();
    });
  });

  // Multi-Timeframe K-Line Switchers (TAIEX & Individual Stock Deep Dive)
  document.querySelectorAll("#taiexTfTabs .tf-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTaiexTimeframe(btn.dataset.tf));
  });
  document.querySelectorAll("#ddTfTabs .tf-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchDeepDiveTimeframe(btn.dataset.tf));
  });

  // Deep Dive controls
  document.getElementById("ddStarBtn").addEventListener("click", () => toggleWatchlist(STATE.ddCode));
  document.getElementById("ddFitBtn").addEventListener("click", () => {
    if (STATE.ddChart) STATE.ddChart.timeScale().fitContent();
  });
  ["Ma5", "Ma20", "Ma60"].forEach((m) => {
    const key = m.toLowerCase();
    document.getElementById(`toggle${m}`).addEventListener("change", (e) => {
      if (STATE.ddSeries[key]) STATE.ddSeries[key].applyOptions({ visible: e.target.checked });
    });
  });
  const quickSwitch = () => {
    const v = document.getElementById("ddQuickInput").value.trim().toUpperCase();
    if (v) openStockDeepDive(v);
  };
  document.getElementById("ddQuickGoBtn").addEventListener("click", quickSwitch);
  document.getElementById("ddQuickInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") quickSwitch();
  });
  document.getElementById("ddAskAiBtn").addEventListener("click", askStockAi);
  document.getElementById("ddAskAiBtn2").addEventListener("click", askStockAi);

  // Portfolio controls
  document.getElementById("portCapitalInput").addEventListener("input", renderPortfolioView);
  document.getElementById("portEqualBtn").addEventListener("click", () => {
    if (!STATE.watchlist.length) return;
    const eq = Math.round((100 / STATE.watchlist.length) * 10) / 10;
    STATE.watchlist.forEach((c) => (STATE.weights[c] = eq));
    saveLocalWatchlist();
    renderPortfolioView();
  });
  document.getElementById("portScoreWeightBtn").addEventListener("click", () => {
    if (!STATE.watchlist.length) return;
    const scores = STATE.watchlist.map((c) => Number(STATE.stockMap.get(c)?.totalScore || 50));
    const sum = scores.reduce((a, b) => a + b, 0) || 1;
    STATE.watchlist.forEach((c, idx) => {
      STATE.weights[c] = Math.round((scores[idx] / sum) * 1000) / 10;
    });
    saveLocalWatchlist();
    renderPortfolioView();
  });
  document.querySelectorAll("#portChartTabs .seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#portChartTabs .seg-tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      STATE.portChartMode = btn.dataset.pchart;
      renderPortfolioView();
    });
  });

  // Omni Search modal & Ctrl+K shortcut
  document.getElementById("openSearchBtn").addEventListener("click", openSearchModal);
  document.getElementById("searchModal").addEventListener("click", (e) => {
    if (e.target.id === "searchModal") closeSearchModal();
  });
  document.getElementById("closeSearchPopup").addEventListener("click", () => closeSearchModal());
  document.getElementById("searchModal").addEventListener("keydown", e => {
    if (e.key !== "Tab") return;
    const targets = [...e.currentTarget.querySelectorAll("button:not(:disabled), input")];
    const first = targets[0], last = targets.at(-1);
    if (e.shiftKey && document.activeElement===first) {e.preventDefault();last?.focus();}
    if (!e.shiftKey && document.activeElement===last) {e.preventDefault();first?.focus();}
  });
  document.getElementById("omniSearchInput").addEventListener("input", (e) => renderOmniResults(e.target.value));
  document.getElementById("omniSearchInput").addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeSearchModal();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (STATE.searchResults.length) {
        STATE.searchIndex = (STATE.searchIndex + 1) % STATE.searchResults.length;
        highlightOmniRow();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (STATE.searchResults.length) {
        STATE.searchIndex = (STATE.searchIndex - 1 + STATE.searchResults.length) % STATE.searchResults.length;
        highlightOmniRow();
      }
    } else if (e.key === "Enter") {
      const target = STATE.searchResults[STATE.searchIndex];
      if (target) selectOmniStock(target.code);
    }
  });

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openSearchModal();
    } else if (e.key === "Escape") {
      closeSearchModal();
      document.getElementById("globalAiModal").classList.remove("open");
      document.getElementById("notifSettingsModal").classList.remove("open");
      document.getElementById("pasteBackupModal").classList.remove("open");
      document.getElementById("notifPopover").classList.remove("open");
      document.getElementById("notifBellBtn").classList.remove("active");
      document.getElementById("dataHealthPopover").classList.remove("open");
    }
  });

  // Global AI Modal
  document.getElementById("openGlobalAiBtn").addEventListener("click", () => {
    document.getElementById("globalAiModal").classList.add("open");
    document.getElementById("globalAiInput").focus();
  });
  document.getElementById("closeGlobalAiBtn").addEventListener("click", () => {
    document.getElementById("globalAiModal").classList.remove("open");
  });
  document.getElementById("globalAiModal").addEventListener("click", (e) => {
    if (e.target.id === "globalAiModal") document.getElementById("globalAiModal").classList.remove("open");
  });
  document.getElementById("globalAiSendBtn").addEventListener("click", () => askGlobalAi());
  document.getElementById("globalAiInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") askGlobalAi();
  });
}

function highlightOmniRow() {
  document.querySelectorAll("#omniSearchResults .search-row").forEach((row, i) => {
    row.classList.toggle("selected", i === STATE.searchIndex);
    if (i === STATE.searchIndex) row.scrollIntoView({ block: "nearest" });
  });
}

/* ---------- Boot ---------- */
document.addEventListener("DOMContentLoaded", bootstrap);

// 後續請求失敗或瀏覽器暫停輪詢時，也不繼續把舊報價標成即時。
setInterval(() => {
  const data = STATE.lastLiveStatusPayload;
  if (!data || !window.AlphaTWLamp || data.dataStatus !== "realtime") return;
  const quality = window.AlphaTWLamp.liveQuoteStatus(data.taiex, new Date());
  if (quality.trading && quality.fresh) return;
  enforceLiveQuoteFreshness(data);
  const time = displayedQuoteClock(data);
  const label = liveStatusLabel(data.dataStatus, time, data);
  const el = document.getElementById("updatedAtText");
  if (el) el.textContent = label;
  setLiveStatusUI("fallback", label, "行情時間：" + time + "（台灣時間）");
  if (quality.trading && !document.hidden && STATE.liveIntervalMs > 0) refreshLiveQuotes(false);
}, 10000);
