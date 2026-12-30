/**
 * AlphaTW Pro Max — Unified Live Quotes API (/api/quotes & /api/live-quotes)
 * Each instrument uses the newest valid timestamp across TWSE MIS, Yahoo Taiwan,
 * CNYES and saved intraday quotes. Freshness is based on execution time.
 */

const fs = require("fs");
const path = require("path");
const { getProviderConfig, fetchCommercialQuotes } = require("./_lib/quote-providers");
const {
  taipeiYmd,
  snapshotPrevClose,
  resolveYahooPrevClose,
  applyChange,
    restrictQuotesToCodes,
} = require("./_lib/quote-session");
const Lamp = require("../assets/data-lamp.js");
const FullMarket = require("./_lib/full-market-overlay");
const IntradayStore = require("./_lib/intraday-store");
const { fetchCnyes } = require("./_lib/cnyes-quotes");
const { quoteStampMs, misQuoteTime, normalizeTime: normalizeQuoteTime } = require("./_lib/quote-session");

const HTTP_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  Referer: "https://mis.twse.com.tw/stock/fibest.jsp",
};

const GLOBAL_DEFS = [
  { symbol: "^GSPC", name: "S&P 500", group: "美股" },
  { symbol: "^IXIC", name: "那斯達克", group: "美股" },
  { symbol: "^SOX", name: "費城半導體", group: "美股" },
  { symbol: "^DJI", name: "道瓊工業", group: "美股" },
  { symbol: "^VIX", name: "VIX 恐慌指數", group: "風險" },
  { symbol: "DX-Y.NYB", name: "美元指數", group: "匯率" },
  { symbol: "GC=F", name: "黃金期貨", group: "商品" },
  { symbol: "CL=F", name: "WTI 原油", group: "商品" },
];

const US_LEADER_DEFS = [
  { symbol: "TSM", name: "台積電 ADR", role: "晶圓代工風向球" },
  { symbol: "NVDA", name: "輝達 NVIDIA", role: "AI GPU 算力龍頭" },
  { symbol: "AVGO", name: "博通 Broadcom", role: "ASIC 與光通訊晶片" },
  { symbol: "AMD", name: "超微 AMD", role: "AI 加速器與伺服器 CPU" },
  { symbol: "AAPL", name: "蘋果 Apple", role: "消費電子與蘋概鏈" },
  { symbol: "MSFT", name: "微軟 Microsoft", role: "雲端資本支出指標" },
  { symbol: "SMCI", name: "美超微 SMCI", role: "AI 機櫃與液冷指標" },
];

// Warm-instance micro-caches: 4s for Taiwan live quotes (safe for 10s polling), 20s for global indices
const twQuoteCache = new Map(); // key -> { ts, data }
let lastGoodTw = { ts: 0, data: null };
let lastGoodGlobal = { ts: 0, data: null };
let staticLookupCache = null;

const TW_CACHE_TTL_MS = 4000;
const GLOBAL_CACHE_TTL_MS = 20000;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parseNum(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(/,/g, "");
  if (!s || s === "-" || s === "--" || s === "N/A") return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function firstBookPrice(bookStr) {
  if (!bookStr) return null;
  for (const p of String(bookStr).split("_")) {
    const n = parseNum(p);
    if (n != null) return n;
  }
  return null;
}

function getTaiwanNowString() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mi = String(now.getUTCMinutes()).padStart(2, "0");
  const ss = String(now.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss} (台灣時間)`;
}

function isTaiwanMarketOpenNow(now = new Date()) {
  // 一般交易日仍看到 13:35；週末與證交所休市日（含資料燈同一份清單）一律休市。
  return Lamp.isMarketOpen(now, 13 * 60 + 35);
}

function loadStaticLookup() {
  if (staticLookupCache) return staticLookupCache;
  const byCode = new Map();
  let summary = null;
  try {
    const sumPath = path.join(process.cwd(), "data", "market_summary.json");
    if (fs.existsSync(sumPath)) {
      summary = JSON.parse(fs.readFileSync(sumPath, "utf8"));
    }
  } catch {}
  try {
    const allPath = path.join(process.cwd(), "data", "all_stocks.json");
    if (fs.existsSync(allPath)) {
      const allJson = JSON.parse(fs.readFileSync(allPath, "utf8"));
      for (const s of allJson.stocks || []) {
        if (s.code) byCode.set(s.code, s);
      }
    }
  } catch {}
  staticLookupCache = { byCode, summary };
  return staticLookupCache;
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 4500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...opts, signal: ctrl.signal });
    const body = await resp.text();
    return new Response(body, { status: resp.status });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTwseMisBatch(exChannels, timeoutMs = 2800) {
  if (!exChannels.length) return [];
  const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(
    exChannels.join("|")
  )}&json=1&delay=0&_=${Date.now()}`;
  const resp = await fetchWithTimeout(url, { headers: HTTP_HEADERS }, timeoutMs);
  if (!resp.ok) throw new Error(`TWSE MIS HTTP ${resp.status}`);
  const text = await resp.text();
  if (!text.trim()) throw new Error("TWSE MIS 回應空白");
  let json;
  try { json = JSON.parse(text); }
  catch { throw new Error("TWSE MIS 回應不是有效行情資料"); }
  if (!Array.isArray(json?.msgArray)) throw new Error("TWSE MIS 回應格式不正確");
  return json.msgArray;
}

async function fetchTwseMisBatchWithRetry(exChannels, timeoutMs, retryTimeoutMs) {
  try {
    return await fetchTwseMisBatch(exChannels, timeoutMs);
  } catch (err) {
    console.warn(`[/api/quotes] TWSE MIS retry after ${err.message}`);
    return fetchTwseMisBatch(exChannels, retryTimeoutMs);
  }
}

function parseMisRow(row, fetchedAt) {
  const code = String(row.c || "").trim();
  if (!code) return null;
  const prevClose = parseNum(row.y);
  const detail = row.trade && typeof row.trade === "object" ? row.trade : {};
  const tradePrice = parseNum(row.z) || parseNum(detail.z);
  const bestBid = firstBookPrice(row.b);
  const bestAsk = firstBookPrice(row.a);
  const openPrice = parseNum(row.o);
  const highPrice = parseNum(row.h);
  const lowPrice = parseNum(row.l);

  let price = tradePrice;
  let quoteType = "trade";
  if (price == null) {
    if (bestBid != null && bestAsk != null) {
      price = bestBid;
      quoteType = "bidask";
    } else if (bestBid != null || bestAsk != null) {
      price = bestBid ?? bestAsk;
      quoteType = "bidask";
    } else if (openPrice != null) {
      price = openPrice;
      quoteType = "open";
    } else if (prevClose != null) {
      price = prevClose;
      quoteType = "prev";
    }
  }
  if (price == null) return null;

  const basePrev = prevClose || price;
  const change = round2(price - basePrev);
  const changePct = basePrev > 0 ? round2((change / basePrev) * 100) : 0;
  const volLots = Number(String(row.v || "0").replace(/,/g, "")) || 0;

  return {
    code,
    name: String(row.n || "").trim(),
    price: round2(price),
    prevClose: round2(basePrev),
    change,
    changePct,
    open: openPrice != null ? round2(openPrice) : round2(price),
    high: highPrice != null ? round2(highPrice) : round2(price),
    low: lowPrice != null ? round2(lowPrice) : round2(price),
    volLots: Math.round(volLots),
    time: misQuoteTime(row),
    date: String(row.d || "").trim(),
    updatedAt: fetchedAt,
    quoteType,
    quoteSource: "TWSE MIS",
  };
}

function snapshotPrevForSymbol(symbol) {
  const { byCode, summary } = loadStaticLookup();
  const today = taipeiYmd();
  if (symbol === "^TWII" || symbol === "t00") {
    return snapshotPrevClose({ summary, todayIso: today });
  }
  const code = String(symbol || "").replace(/\.(TW|TWO)$/i, "");
  return snapshotPrevClose({ summary, stock: byCode.get(code), todayIso: today });
}

async function fetchYahooQuote(symbol) {
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  let result = null;
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`;
      const resp = await fetchWithTimeout(url, { headers: HTTP_HEADERS }, 2800);
      if (!resp.ok) continue;
      const data = await resp.json();
      result = data?.chart?.result?.[0] || null;
      if (result) break;
    } catch {
      // Try the backup Yahoo host.
    }
  }
  if (!result) return null;
  const meta = result.meta || {};
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const rawCloses = result.indicators?.quote?.[0]?.close || [];
  const closes = rawCloses.filter((v) => v != null && Number.isFinite(v) && v > 0);
  const price = parseNum(meta.regularMarketPrice) ?? (closes.length ? closes[closes.length - 1] : null);
  if (price == null) return null;
  // previousClose / 當日漲跌點數才是前一交易日收盤。chartPreviousClose 是這段圖的起點；
  // 日K若把某一天留成空白，直接拿倒數第二根會把漲跌方向算反。
  const prevClose = resolveYahooPrevClose({
    meta,
    timestamps,
    rawCloses,
    price,
    snapshotPrevClose: snapshotPrevForSymbol(symbol),
  });
  const moved = applyChange(price, prevClose);
  const ts = meta.regularMarketTime || 0;
  let twTime = "";
  let twDate = "";
  if (ts > 0) {
    const d = new Date((ts + 8 * 3600) * 1000);
    twDate = d.toISOString().slice(0, 10).replace(/-/g, "");
    twTime = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(
      d.getUTCSeconds()
    ).padStart(2, "0")}`;
  }
  return {
    symbol,
    price: moved.price,
    prevClose: moved.prevClose,
    change: moved.change,
    changePct: moved.changePct,
    high: parseNum(meta.regularMarketDayHigh) ?? round2(price),
    low: parseNum(meta.regularMarketDayLow) ?? round2(price),
    open: parseNum(meta.regularMarketOpen) ?? round2(price),
    volLots: Math.round((Number(meta.regularMarketVolume) || 0) / 1000),
    time: twTime,
    date: twDate,
    marketState: meta.marketState || "",
  };
}

const INDICATIVE_TYPES = new Set(["bidask", "open", "prev"]);
const LIVE_TYPES = new Set(["trade", "taiwan-yahoo", "cnyes", "commercial_api", "commercial"]);

function quoteDay(q) {
  return String((q && q.date) || "").replace(/-/g, "");
}

function latestQuote(current, incoming, now = new Date()) {
  const valid = (q) => {
    if (!q || !(Number(q.price) > 0)) return false;
    const t = quoteStampMs(q);
    return !Number.isFinite(t) || t <= now.getTime() + 30000;
  };
  if (!valid(incoming)) return valid(current) ? current : null;
  if (!valid(current)) return incoming;
  const a = quoteStampMs(current), b = quoteStampMs(incoming);
  if (!Number.isFinite(b) || !Number.isFinite(a)) {
    // 已知較新交易日的不完整報價，不可被前一交易日資料倒退。
    const currentDay = quoteDay(current), incomingDay = quoteDay(incoming);
    if (currentDay && incomingDay && currentDay !== incomingDay) {
      return incomingDay > currentDay ? incoming : current;
    }
    if (!Number.isFinite(b)) return current;
    return incoming;
  }
  if (quoteDay(current) === quoteDay(incoming)) {
    const ai = INDICATIVE_TYPES.has(current.quoteType);
    const bi = INDICATIVE_TYPES.has(incoming.quoteType);
    if (ai !== bi) return ai ? incoming : current;
  }
  if (b > a) return incoming;
  if (b < a) return current;
  let chosen = current;
  if (["cache", "yahoo"].includes(current.quoteType) && !["cache", "yahoo"].includes(incoming.quoteType)) {
    chosen = incoming;
  } else if (LIVE_TYPES.has(incoming.quoteType) && incoming.quoteType === "trade" && current.quoteType !== "trade"
      && incoming.price === current.price) {
    chosen = incoming;
  }
  const other = chosen === current ? incoming : current;
  if (other.lastTradeConfirmedAt && Number(other.lastTradeConfirmedAt) > Number(chosen.lastTradeConfirmedAt || 0)
      && other.price === chosen.price) {
    chosen = { ...chosen, lastTradeConfirmedAt: other.lastTradeConfirmedAt };
  }
  return chosen;
}

function isConfirmedLastTrade(q, now = new Date()) {
  return Boolean(q && q.code !== "t00" && q.code !== "o00" && q.lastTradeConfirmedAt
    && now.getTime() - Number(q.lastTradeConfirmedAt) <= 60000
    && now.getTime() - Number(q.lastTradeConfirmedAt) >= -30000
    && quoteDay(q) === taipeiYmd(now).replace(/-/g, ""));
}

function quoteUsableNow(q, now = new Date()) {
  if (!q) return false;
  if (!Number.isFinite(quoteStampMs(q))) return false;
  if (INDICATIVE_TYPES.has(q.quoteType)) return false;
  if (isTaiwanMarketOpenNow(now)) {
    return Lamp.liveQuoteStatus(q, now).fresh || isConfirmedLastTrade(q, now);
  }
  return quoteDay(q) === FullMarket.latestSession(now).replace(/-/g, "");
}

function rememberLastGood(twResult) {
  if (!twResult) return;
  const previous = lastGoodTw.data || {};
  const quotes = { ...(previous.quotes || {}) };
  for (const [code, q] of Object.entries(twResult.quotes || {})) {
    const chosen = latestQuote(quotes[code], q);
    if (chosen) quotes[code] = chosen;
  }
  lastGoodTw = {
    ts: Date.now(),
    data: {
      ...twResult,
      taiex: latestQuote(previous.taiex, twResult.taiex),
      otcIndex: latestQuote(previous.otcIndex, twResult.otcIndex),
      quotes,
    },
  };
}

function fillFromLastGood(twResult, codes) {
  if (!lastGoodTw.data) {
    if (!twResult) return twResult;
    return { ...twResult, quotes: restrictQuotesToCodes(twResult.quotes, codes) };
  }
  const current = twResult || lastGoodTw.data;
  const previous = lastGoodTw.data;
  const quotes = {};
  for (const code of codes) {
    const q = latestQuote(previous.quotes && previous.quotes[code], current.quotes && current.quotes[code]);
    if (q) quotes[code] = q;
  }
  // 同時刻且來源相同時保留這次回應的物件，內容已由 latestQuote 決定。
  return {
    ...current,
    taiex: latestQuote(previous.taiex, current.taiex),
    otcIndex: latestQuote(previous.otcIndex, current.otcIndex),
    quotes,
  };
}

let storedQuotesCache = { ts: 0, promise: null };
let lastStoredQuotes = null;
function loadStoredQuotes() {
  const now = Date.now();
  if (!storedQuotesCache.promise || now - storedQuotesCache.ts >= 30000) {
    const source = Promise.resolve().then(() => IntradayStore.readOverlay()).catch(() => null);
    const remembered = source.then((v) => {
      if (v) {
        const previous = lastStoredQuotes;
        const prevStamp = previous ? Lamp.parseStampMs(previous.fullMarketUpdatedAt || previous.savedAt) : NaN;
        const nextStamp = Lamp.parseStampMs(v.fullMarketUpdatedAt || v.savedAt);
        if (!previous || !Number.isFinite(prevStamp) || !Number.isFinite(nextStamp) || nextStamp >= prevStamp) {
          lastStoredQuotes = v;
        } else {
          // 保留每檔較新的完整報價，即使另一次讀取拿到較舊的整份快照。
          const quotes = { ...(v.quotes || {}) };
          for (const [code, old] of Object.entries(previous.quotes || {})) {
            quotes[code] = quotes[code]
              ? (quoteStampMs(old) > quoteStampMs(quotes[code]) ? old : quotes[code])
              : old;
          }
          const liveIndex = previous.liveIndex && (!v.liveIndex
            || quoteStampMs(previous.liveIndex) > quoteStampMs(v.liveIndex)) ? previous.liveIndex : v.liveIndex;
          lastStoredQuotes = { ...v, quotes, liveIndex };
        }
        return lastStoredQuotes;
      }
      return null;
    });
    const entry = { ts: now, promise: null };
    entry.promise = within(remembered, 1500).then((v) => {
      if (!v && storedQuotesCache === entry) {
        // 暫時讀取失敗不快取 30 秒；稍後的請求可重新讀取。
        entry.ts = Date.now() - 28000;
      }
      return v || lastStoredQuotes || null;
    });
    storedQuotesCache = entry;
  }
  return storedQuotesCache.promise.then((v) => v || lastStoredQuotes || null);
}

async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, ms)); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function cacheQuote(code, name, q, stamp, prevClose) {
  const value = parseNum(q && q.price);
  if (!value) return null;
  const ms = typeof stamp === "number" ? stamp : NaN;
  const c = Number.isFinite(ms) ? FullMarket.clock(new Date(ms)) : null;
  const prev = parseNum(prevClose) || value;
  return {
    code,
    name: name || code,
    ...applyChange(value, prev),
    open: parseNum(q.open) || value,
    high: parseNum(q.high) || value,
    low: parseNum(q.low) || value,
    volLots: q.volLots || 0,
    date: c ? c.compact : "",
    time: c ? c.time : "",
    updatedAt: c ? c.stamp : "",
    quoteType: "cache",
    quoteSource: "雲端／已儲存盤中資料",
  };
}

function storedQuoteBundle(overlay) {
  const { byCode, summary } = loadStaticLookup();
  const result = { taiex: null, otcIndex: null, quotes: {} };
  const put = (code, q) => {
    if (!q) return;
    if (code === "t00") result.taiex = latestQuote(result.taiex, q);
    else if (code === "o00") result.otcIndex = latestQuote(result.otcIndex, q);
    else result.quotes[code] = latestQuote(result.quotes[code], q);
  };
  for (const [code, s] of byCode) {
    if (!s || s.quoteStatus === "no-trade" || !s.quoteDate || !s.quoteTime) continue;
    put(String(code), cacheQuote(String(code), s.name, s,
      quoteStampMs({ date: s.quoteDate, time: s.quoteTime }), Number(s.price) - Number(s.change || 0)));
  }
  if (overlay) {
    for (const [code, q] of Object.entries(overlay.quotes || {})) {
      if (!q || q.noTrade) continue;
      put(String(code), cacheQuote(String(code), byCode.get(String(code))?.name,
        q, quoteStampMs(q), q.prevClose));
    }
    if (overlay.liveIndex) {
      const q = overlay.liveIndex;
      put("t00", cacheQuote("t00", "發行量加權股價指數", q, quoteStampMs(q), q.prevClose));
    }
    const savedSummaryIndex = overlay.summary && overlay.summary.taiex;
    if (savedSummaryIndex && savedSummaryIndex.quoteDate && savedSummaryIndex.quoteTime) {
      put("t00", cacheQuote("t00", "發行量加權股價指數", savedSummaryIndex,
        quoteStampMs({ date: savedSummaryIndex.quoteDate, time: savedSummaryIndex.quoteTime }),
        Number(savedSummaryIndex.price) - Number(savedSummaryIndex.change || 0)));
    }
    const book = overlay.book;
    const savedIndex = overlay.summary && overlay.summary.taiex;
    if (book && book.intradayIndexAt && savedIndex && Number(book.taiex) > 0
        && Number(book.taiex) === Number(savedIndex.price)) {
      put("t00", cacheQuote("t00", "發行量加權股價指數", savedIndex,
        Lamp.parseStampMs(book.intradayIndexAt), Number(savedIndex.price) - Number(savedIndex.change || 0)));
    }
  }
  if (!result.taiex && summary?.taiex) {
    const t = summary.taiex;
    if (t.quoteDate && t.quoteTime) {
      result.taiex = cacheQuote("t00", "發行量加權股價指數", t,
        quoteStampMs({ date: t.quoteDate, time: t.quoteTime }), Number(t.price) - Number(t.change || 0));
    }
  }
  return result;
}

async function fetchGlobalBundle(fetchedAt) {
  const now = Date.now();
  if (lastGoodGlobal.data && now - lastGoodGlobal.ts < GLOBAL_CACHE_TTL_MS) {
    return lastGoodGlobal.data;
  }
  const allSyms = [
    ...GLOBAL_DEFS.map((g) => g.symbol),
    ...US_LEADER_DEFS.map((u) => u.symbol),
    "TWD=X",
  ];
  const settled = await Promise.allSettled(allSyms.map((s) => fetchYahooQuote(s)));
  const bySym = {};
  settled.forEach((res, idx) => {
    if (res.status === "fulfilled" && res.value) {
      bySym[allSyms[idx]] = res.value;
    }
  });

  const globalMarkets = GLOBAL_DEFS.map((g) => {
    const q = bySym[g.symbol];
    if (!q) return null;
    return {
      symbol: g.symbol,
      name: g.name,
      group: g.group,
      price: q.price,
      change: q.change,
      changePct: q.changePct,
      time: q.time,
      updatedAt: fetchedAt,
    };
  }).filter(Boolean);

  const usLeaders = US_LEADER_DEFS.map((u) => {
    const q = bySym[u.symbol];
    if (!q) return null;
    return {
      symbol: u.symbol,
      name: u.name,
      role: u.role,
      price: q.price,
      change: q.change,
      changePct: q.changePct,
      time: q.time,
      updatedAt: fetchedAt,
    };
  }).filter(Boolean);

  const usdTwd = bySym["TWD=X"]?.price || null;
  if (globalMarkets.length >= 4) {
    const bundle = { globalMarkets, usLeaders, usdTwd };
    lastGoodGlobal = { ts: now, data: bundle };
    return bundle;
  }
  // Fallback to previous warm cache or static summary
  if (lastGoodGlobal.data) return lastGoodGlobal.data;
  const { summary } = loadStaticLookup();
  return {
    globalMarkets: summary?.globalMarkets || [],
    usLeaders: summary?.usSupplyChain?.usLeaders || [],
    usdTwd: summary?.usSupplyChain?.usdTwd || null,
  };
}

function parseRequestedCodes(req) {
  const { byCode } = loadStaticLookup();
  const tseSet = new Set();
  const otcSet = new Set();

  const body = req.method === "POST" && req.body && typeof req.body === "object" ? req.body : {};
  const addRaw = (raw, forcedExchange = null) => {
    if (!raw) return;
    const arr = Array.isArray(raw) ? raw : String(raw).split(",");
    for (const item of arr) {
      const token = String(item || "").trim().toUpperCase();
      if (!token || token.startsWith("^")) continue;
      let ex = forcedExchange;
      let clean = token;
      if (clean.endsWith(".TWO")) {
        ex = "otc";
        clean = clean.slice(0, -4);
      } else if (clean.endsWith(".TW")) {
        ex = "tse";
        clean = clean.slice(0, -3);
      }
      clean = clean.replace(/[^0-9A-Z]/g, "");
      if (!clean || clean.length < 4 || clean.length > 6) continue;
      if (!ex) {
        const meta = byCode.get(clean);
        ex = meta && (meta.exchange === "上櫃" || meta.market === "上櫃") ? "otc" : "tse";
      }
      if (tseSet.size + otcSet.size >= 60) break;
      if (ex === "otc") otcSet.add(clean);
      else tseSet.add(clean);
    }
  };

  addRaw(req.query.tse || body.tse, "tse");
  addRaw(req.query.otc || body.otc, "otc");
  addRaw(req.query.symbols || req.query.codes || body.symbols || body.codes, null);

  const scope = String(req.query.scope || body.scope || "screen").trim().toLowerCase();
  return {
    tseCodes: Array.from(tseSet),
    otcCodes: Array.from(otcSet),
    scope,
    includeGlobal: req.query.includeGlobal !== "0" && body.includeGlobal !== false,
    force: req.query.force === "1" || body.force === true,
  };
}

async function fetchTaiwanLive(tseCodes, otcCodes, fetchedAt, attempts = 2) {
  const symbols = ["^TWII", "^TWOII", ...tseCodes.map((c) => c + ".TW"), ...otcCodes.map((c) => c + ".TWO")];
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const url = "https://tw.stock.yahoo.com/_td-stock/api/resource/StockListService;isDataFormatted=true;tickerStr="
        + encodeURIComponent(symbols.join(",")) + "&lang=zh-Hant-TW&region=TW";
      const resp = await fetchWithTimeout(url, {
        headers: { "User-Agent": HTTP_HEADERS["User-Agent"], Accept: "application/json", Referer: "https://tw.stock.yahoo.com/" },
      }, 2200);
      if (!resp.ok) throw new Error("Yahoo Taiwan HTTP " + resp.status);
      const rows = await resp.json();
      if (!Array.isArray(rows)) throw new Error("Yahoo Taiwan invalid response");
      const now = new Date();
      const result = { taiex: null, otcIndex: null, quotes: {} };
      for (const row of rows) {
        if (!row || !symbols.includes(row.symbol)) continue;
        const isIndex = row.symbol === "^TWII" || row.symbol === "^TWOII";
        let q;
        if (isIndex) {
          const price = parseNum(row.price);
          const prevClose = parseNum(row.previousClose);
          let ts = Number(row.regularMarketTime);
          if (ts > 1e12) ts /= 1000;
          if (!price || !prevClose || !ts) continue;
          const c = FullMarket.clock(new Date(ts * 1000));
          q = {
            code: row.symbol === "^TWII" ? "t00" : "o00",
            ...applyChange(price, prevClose),
            date: c.compact, time: c.time,
          };
        } else {
          const parsed = FullMarket.parseTaiwanQuote(row, now);
          if (!parsed || parsed.noTrade) continue;
          q = { ...parsed };
          delete q.source;
          delete q.tradeValue;
        }
        const stamp = quoteStampMs(q);
        if (!Number.isFinite(stamp) || stamp > now.getTime() + 30000) continue;
        if (isTaiwanMarketOpenNow(now) && q.date !== taipeiYmd(now).replace(/-/g, "")) continue;
        const code = row.symbol.replace(/\.(TW|TWO)$/, "");
        const known = loadStaticLookup().byCode.get(code);
        q = {
          ...q,
          name: row.symbol === "^TWII" ? "發行量加權股價指數"
            : row.symbol === "^TWOII" ? "櫃買指數" : (known?.name || row.symbolName || code),
          open: parseNum(row.openPrice) ?? q.price,
          high: parseNum(row.dayHigh) ?? q.price,
          low: parseNum(row.dayLow) ?? q.price,
          volLots: q.volLots || 0,
          updatedAt: fetchedAt,
          quoteType: "taiwan-yahoo",
          quoteSource: "Yahoo 台灣股市",
        };
        if (row.symbol === "^TWII") result.taiex = q;
        else if (row.symbol === "^TWOII") result.otcIndex = q;
        else result.quotes[code] = q;
      }
      if (result.taiex || result.otcIndex || Object.keys(result.quotes).length) return result;
    } catch (err) {
      console.warn("[/api/quotes] Yahoo Taiwan backup failed:", err.message);
    }
  }
  return null;
}

async function collectTaiwanQuotes(tseCodes, otcCodes, fetchedAt, commercial) {
  const open = isTaiwanMarketOpenNow();
  const allCodes = [...tseCodes, ...otcCodes];
  const keys = ["t00", "o00", ...allCodes];
  const best = new Map();
  const observations = new Map();
  const sourceChecks = {};
  const started = Date.now();
  let finished = false;

  function add(code, q, source) {
    if (finished || !q || !keys.includes(code)) return;
    const t = quoteStampMs(q);
    if (!Number.isFinite(t)) {
      console.warn("[/api/quotes] incomplete quote timestamp:", code, source, String(q.date || ""));
    }
    const now = new Date();
    if (Number.isFinite(t) && t > now.getTime() + 30000) return;
    // 盤中不接收前一交易日的即時來源資料；較舊資料只由明確的快取路徑提供。
    if (open && source !== "stored" && (!Number.isFinite(t) || quoteDay(q) !== taipeiYmd(now).replace(/-/g, ""))) return;
    const chosen = latestQuote(best.get(code), q, now);
    if (chosen) best.set(code, chosen);
    if (["official", "commercial", "taiwan", "cnyes"].includes(source)) {
      if (!observations.has(code)) observations.set(code, []);
      observations.get(code).push({ q, source });
    }
  }

  function confirmIlliquid() {
    const now = new Date();
    for (const code of allCodes) {
      const q = best.get(code);
      if (!q || Lamp.liveQuoteStatus(q, now).fresh || INDICATIVE_TYPES.has(q.quoteType)) continue;
      const agreeing = new Set();
      for (const o of observations.get(code) || []) {
        if (quoteStampMs(o.q) === quoteStampMs(q) && Number(o.q.price) === Number(q.price)
            && LIVE_TYPES.has(o.q.quoteType)) agreeing.add(o.source);
      }
      const healthy = [...agreeing].filter((source) =>
        (observations.get("t00") || []).some((o) => o.source === source && Lamp.liveQuoteStatus(o.q, now).fresh));
      if (healthy.length >= 2 && quoteDay(q) === taipeiYmd(now).replace(/-/g, "")) {
        best.set(code, { ...q, lastTradeConfirmedAt: now.getTime() });
      }
    }
  }

  function addBundle(b, source) {
    if (!b) return;
    add("t00", b.taiex, source);
    add("o00", b.otcIndex, source);
    for (const [c, q] of Object.entries(b.quotes || {})) add(c, q, source);
  }

  function missing() {
    confirmIlliquid();
    const now = new Date();
    return keys.filter((c) => {
      const q = best.get(c);
      if (open && c === "t00" && q && Lamp.liveQuoteStatus(q, now).fresh
          && (Lamp.liveQuoteStatus(q, now).ageSeconds || 0) > 30) return true;
      return !quoteUsableNow(q, now);
    });
  }

  if (commercial) addBundle(commercial, "commercial");

  const tasks = new Map();
  const active = new Set();
  function launch(name, loader, transform = (x) => x) {
    if (tasks.has(name)) return tasks.get(name);
    sourceChecks[name] = { status: "pending" };
    const begin = Date.now();
    const p = Promise.resolve().then(loader).then((value) => {
      const bundle = transform(value);
      let count = 0;
      if (bundle) {
        count = Number(Boolean(bundle.taiex)) + Number(Boolean(bundle.otcIndex)) + Object.keys(bundle.quotes || {}).length;
        addBundle(bundle, name);
      }
      if (!finished) sourceChecks[name] = {
        status: count ? "ok" : "unavailable", count, latencyMs: Date.now() - begin,
        ...(name === "official" && officialError ? { error: officialError } : {}),
      };
      return bundle || null;
    }).catch((err) => {
      if (!finished) {
        sourceChecks[name] = { status: "unavailable", error: String(err.message || err).slice(0, 120), latencyMs: Date.now() - begin };
        console.warn("[/api/quotes] " + name + " failed:", err.message);
      }
      return null;
    }).finally(() => active.delete(p));
    tasks.set(name, p);
    active.add(p);
    return p;
  }

  let officialError = null;
  const channels = ["tse_t00.tw", "otc_o00.tw",
    ...tseCodes.map((c) => "tse_" + c + ".tw"),
    ...otcCodes.map((c) => "otc_" + c + ".tw")].slice(0, 60);
  const chunks = [];
  for (let i = 0; i < channels.length; i += 30) chunks.push(channels.slice(i, i + 30));

  const commercialComplete = Boolean(commercial && missing().length === 0);
  if (!commercialComplete) {
    // 每次更新都重新詢問證交所；上游恢復後會自動切回，不保留停用狀態。
    launch("official", async () => {
      const groups = await Promise.all(chunks.map(async (chunk, idx) => {
        try {
          return open || idx > 0
            ? await fetchTwseMisBatch(chunk, open ? 3500 : 2400)
            : await fetchTwseMisBatchWithRetry(chunk, 1800, 1500);
        } catch (err) {
          officialError = String(err.message || err);
          console.warn("[/api/quotes] TWSE MIS batch " + (idx + 1) + " failed (" + officialError + ")");
          return [];
        }
      }));
      return groups.flat();
    }, (rows) => {
      const b = { taiex: null, otcIndex: null, quotes: {} };
      for (const raw of rows || []) {
        const q = parseMisRow(raw, fetchedAt);
        if (!q) continue;
        if (q.code === "t00") b.taiex = q;
        else if (q.code === "o00") b.otcIndex = q;
        else b.quotes[q.code] = q;
      }
      return b;
    });
  }

  const running = (name) => tasks.has(name) && active.has(tasks.get(name));
  const startTaiwan = () => launch("taiwan", () => fetchTaiwanLive(tseCodes, otcCodes, fetchedAt, open ? 1 : 2));
  const startCnyes = () => launch("cnyes", async () => {
    const items = [{ code: "t00" }, { code: "o00" },
      ...tseCodes.map((code) => ({ code, otc: false })),
      ...otcCodes.map((code) => ({ code, otc: true }))];
    const data = await fetchCnyes(items, 2200);
    const b = { taiex: null, otcIndex: null, quotes: {} };
    const known = loadStaticLookup().byCode;
    for (const [code, value] of Object.entries(data)) {
      const { tradeValue, ...q } = value;
      q.updatedAt = fetchedAt;
      if (code === "t00") b.taiex = { ...q, name: "發行量加權股價指數" };
      else if (code === "o00") b.otcIndex = { ...q, name: "櫃買指數" };
      else b.quotes[code] = { ...q, name: known.get(code)?.name || q.name };
    }
    return b;
  });

  if (open) {
    let taiwanStarted = 0;
    while (!commercialComplete) {
      const need = missing();
      if (!need.length) break;
      const elapsed = Date.now() - started;
      if (elapsed >= 6500) break;
      if (!tasks.has("taiwan") && (!running("official") || elapsed >= 700)) {
        startTaiwan();
        taiwanStarted = Date.now();
      }
      if (tasks.has("taiwan") && !tasks.has("cnyes")
          && (!running("taiwan") || Date.now() - taiwanStarted >= 1200)) {
        startCnyes();
      }
      if (tasks.has("cnyes") && !running("cnyes") && !running("taiwan")) {
        // 備援都完成後，只短暫等待官方，避免拖慢整個畫面。
        if (running("official")) {
          await within(tasks.get("official"), Math.min(700, 6500 - elapsed));
        }
        break;
      }
      const waits = [...active];
      const next = !tasks.has("taiwan") ? 700 - elapsed
        : !tasks.has("cnyes") ? 1200 - (Date.now() - taiwanStarted) : 6500 - elapsed;
      await within(Promise.race(waits.length ? waits : [new Promise(() => {})]), Math.max(1, Math.min(next, 6500 - elapsed)));
    }
  } else {
    if (tasks.has("official")) await tasks.get("official");
    if (missing().length && !commercialComplete) {
      await startTaiwan();
      if (missing().length) await startCnyes();
    }
  }

  let need = missing();
  const externalMissing = () => keys.some((c) => !best.has(c));
  if (need.length) {
    // 冷門股若已由即時來源回傳，且所有即時來源都成功，不必每次輪詢讀取雲端儲存。
    const liveSourcesHealthy = ["taiwan", "cnyes"].every((n) => sourceChecks[n]?.status === "ok");
    const incomplete = keys.some((c) => {
      const q = best.get(c);
      return !q || !Number.isFinite(quoteStampMs(q));
    });
    if (open ? (!liveSourcesHealthy || externalMissing() || !quoteUsableNow(best.get("t00"))) : incomplete) {
      const overlay = await loadStoredQuotes();
      if (overlay) {
        addBundle(storedQuoteBundle(overlay), "stored");
        sourceChecks.stored = { status: "ok" };
      } else {
        sourceChecks.stored = { status: "unavailable" };
      }
    }
  }

  if (lastGoodTw.data) addBundle(lastGoodTw.data, "memory");
  need = missing();
  const delayedNeeded = need.filter((c) => {
    const q = best.get(c);
    if (!q) return true;
    if (INDICATIVE_TYPES.has(q.quoteType)) return true;
    // 已經從獨立即時來源取得今日成交，就不需要再用延遲 20 分鐘的資料補一次。
    const direct = (observations.get(c) || []).some((o) => LIVE_TYPES.has(o.q.quoteType));
    return !direct || !quoteUsableNow(best.get("t00"));
  });

  if (delayedNeeded.length && (open || !best.get("t00"))) {
    const requested = [];
    if (delayedNeeded.includes("t00")) requested.push({ code: "t00", sym: "^TWII" });
    if (delayedNeeded.includes("o00")) requested.push({ code: "o00", sym: "^TWOII" });
    requested.push(...tseCodes.filter((c) => delayedNeeded.includes(c)).slice(0, 12).map((c) => ({ code: c, sym: c + ".TW" })));
    requested.push(...otcCodes.filter((c) => delayedNeeded.includes(c)).slice(0, 6).map((c) => ({ code: c, sym: c + ".TWO" })));
    const remaining = Math.max(500, 8500 - (Date.now() - started));
    const delayed = Promise.allSettled(requested.map(async ({ code, sym }) => {
      const q = await fetchYahooQuote(sym);
      if (q) add(code, {
        code,
        name: code === "t00" ? "發行量加權股價指數" : code === "o00" ? "櫃買指數"
          : (loadStaticLookup().byCode.get(code)?.name || code),
        ...q, updatedAt: fetchedAt, quoteType: "yahoo", quoteSource: "Yahoo Finance 延遲行情",
      }, "delayed");
    }));
    await within(delayed, remaining);
  }

  if (open && externalMissing()) addBundle(storedQuoteBundle(null), "stored");
  // 延遲來源仍未給出時間時，再以同日已保存的完整報價補回；價格與時間使用同一筆資料。
  if (open && keys.some((c) => best.has(c) && !Number.isFinite(quoteStampMs(best.get(c))))) {
    addBundle(storedQuoteBundle(null), "stored");
  }
  // 無法取得任何完整同日報價時，不把缺少時間的資料當成完整報價回傳。
  for (const code of keys) {
    const q = best.get(code);
    if (q && !Number.isFinite(quoteStampMs(q))) {
      best.delete(code);
    }
  }
  confirmIlliquid();

  // 非交易時段若完全沒有外部資料，仍提供標明為快取的最後資料。
  if (!best.get("t00") && !allCodes.some((c) => best.get(c))) {
    addBundle(storedQuoteBundle(null), "stored");
  }

  const quotes = {};
  for (const c of allCodes) if (best.get(c)) quotes[c] = best.get(c);
  const taiex = best.get("t00") || null;
  const otcIndex = best.get("o00") || null;
  const selected = [taiex, otcIndex, ...Object.values(quotes)].filter(Boolean);
  const types = new Set(selected.map((q) => q.quoteType));
  const labels = {
    trade: "TWSE MIS 官方即時", bidask: "TWSE MIS 官方即時", open: "TWSE MIS 官方即時",
    prev: "TWSE MIS 官方即時", commercial: "商業即時行情", commercial_api: "商業即時行情",
    "taiwan-yahoo": "Yahoo 台灣股市備援", cnyes: "鉅亨網即時備援",
    yahoo: "Yahoo Finance 延遲備援（非即時）", cache: "已儲存盤中資料備援",
  };
  const names = [...new Set(selected.map((q) =>
    (q.quoteType === "commercial_api" || q.quoteType === "commercial")
      ? (commercial?.source || "商業即時行情")
      : (labels[q.quoteType] || q.quoteSource || "已儲存盤中資料備援")))];
  const official = (q) => q && ["trade", "bidask", "open", "prev"].includes(q.quoteType);
  const commercialType = (q) => q && ["commercial", "commercial_api"].includes(q.quoteType);
  const misOk = Boolean(taiex && official(taiex)) || (!taiex && selected.some(official));
  const onlyCache = selected.length > 0 && selected.every((q) => q.quoteType === "cache");
  const fallback = !selected.length || selected.some((q) => !official(q) && !commercialType(q));

  let reason = null;
  if (fallback) {
    const reasons = [];
    if (sourceChecks.official?.error) reasons.push("證交所：" + sourceChecks.official.error);
    else if (sourceChecks.official?.status === "pending") reasons.push("證交所回應較慢");
    else if (sourceChecks.official?.status !== "ok") reasons.push("證交所未提供可用報價");
    else reasons.push("部分資料改採成交時間較新的來源");
    if (sourceChecks.taiwan && sourceChecks.taiwan.status !== "ok") reasons.push("Yahoo 台灣股市暫時未提供報價");
    if (sourceChecks.cnyes && sourceChecks.cnyes.status !== "ok") reasons.push("鉅亨網暫時未提供報價");
    reason = reasons.join("；");
  }

  const diagnostic = {};
  for (const [name, value] of Object.entries(sourceChecks)) {
    const observed = name === "official" || name === "taiwan" || name === "cnyes" || name === "commercial"
      ? [...observations.entries()].flatMap(([code, rows]) => rows.filter((o) => o.source === name).map((o) => ({ code, q: o.q })))
      : [];
    diagnostic[name] = { ...value };
    if (observed.length) {
      const now = new Date();
      diagnostic[name].delayedCount = observed.filter((o) => {
        const s = Lamp.liveQuoteStatus(o.q, now);
        return s.trading && !s.fresh;
      }).length;
    }
  }
  finished = true;
  return {
    taiex, otcIndex, quotes,
    source: names.join(" + ") || "尚無可用報價",
    misOk,
    commercialOk: Boolean(commercial && selected.some(commercialType)),
    commercialError: commercial?.commercialError || null,
    fallback,
    fallbackReason: reason,
    sourceChecks: diagnostic,
    fromStored: onlyCache,
    dataStatus: !selected.length || onlyCache ? "cache_fallback"
      : !open ? "closed" : "realtime",
    mixed: types.size > 1,
  };
}

function normalizeLiveFreshness(result, now = new Date()) {
  const next = { ...result, quotes: { ...((result && result.quotes) || {}) } };
  const delayedCodes = [];
  const annotate = (q, code) => {
    if (!q) return q;
    const status = Lamp.liveQuoteStatus(q, now);
    const confirmed = status.trading && !status.fresh && isConfirmedLastTrade(q, now);
    const indicative = INDICATIVE_TYPES.has(q.quoteType);
    const delayed = Boolean(status.trading && ((!status.fresh && !confirmed) || indicative));
    if (delayed) delayedCodes.push(code);
    return { ...q, quoteAgeSeconds: status.ageSeconds, isDelayed: delayed, lastTradeConfirmed: Boolean(confirmed) };
  };
  next.taiex = annotate(next.taiex, "t00");
  next.otcIndex = annotate(next.otcIndex, "o00");
  for (const [code, q] of Object.entries(next.quotes)) next.quotes[code] = annotate(q, code);
  next.delayedCodes = delayedCodes;
  if (isTaiwanMarketOpenNow(now)) {
    if (!next.taiex || delayedCodes.length || (next.missingCodes || []).length) {
      next.dataStatus = next.dataStatus === "cache_fallback" ? "cache_fallback" : "delayed_fallback";
    } else {
      next.dataStatus = "realtime";
    }
  } else {
    next.dataStatus = next.dataStatus === "cache_fallback" ? "cache_fallback" : "closed";
  }
  const selected = [next.taiex, next.otcIndex, ...Object.values(next.quotes)].filter(Boolean);
  if (selected.length) {
    const official = (q) => ["trade", "bidask", "open", "prev"].includes(q.quoteType);
    next.misOk = Boolean(next.taiex ? official(next.taiex) : selected.some(official));
  }
  return next;
}

function buildProviderStatus(providerCfg, twResult, scope, fetchedAt) {
  let mode = "snapshot_fallback";
  let label = "既有定時資料／快照";
  if (twResult.commercialOk) {
    mode = "commercial_api";
    label = "已連線即時行情 API（" + twResult.source + "）";
  } else if (twResult.misOk) {
    mode = "public_live";
    label = providerCfg.apiKeyConfigured
      ? "既有公開即時行情（商業 API 異常回退）"
      : "既有公開即時行情／定時快照（未設定付費 API Key）";
  } else if (twResult.dataStatus === "realtime") {
    mode = "public_live_backup";
    label = "免費公開即時備援（" + twResult.source + "）";
  } else if (!twResult.fallback) {
    mode = "public_live";
    label = "既有公開行情／定時快照";
  }

  return {
    mode,
    label,
    configuredProvider: providerCfg.configuredProvider,
    activeProvider: twResult.source,
    apiKeyConfigured: providerCfg.apiKeyConfigured,
    apiUrlConfigured: providerCfg.apiUrlConfigured,
    commercialConnected: Boolean(twResult.commercialOk),
    fallbackReason: twResult.commercialError || twResult.fallbackReason
      || (twResult.fallback ? "證交所暫時未提供較新報價，已改用可用備援" : null),
    scope,
    envHints: providerCfg.envHints,
    lastCheckedAt: fetchedAt,
  };
}

// 同一個交易日內取實際成交時間最新者；不同交易日只取最新的一天。
// 加權有完整時間時沿用加權，否則從個股與櫃買中選出最新的完整時間。
function responseQuoteTime(result) {
  if (!result) return "--";
  const valid = (q) => q && Number(q.price) > 0 && Number.isFinite(quoteStampMs(q));
  const stocks = Object.values(result.quotes || {}).filter(valid);
  if (valid(result.taiex)) {
    const indexDay = quoteDay(result.taiex);
    if (!stocks.some((q) => quoteDay(q) > indexDay)) return normalizeQuoteTime(result.taiex.time);
  }
  let best = null;
  const candidates = stocks.length ? stocks : [result.otcIndex].filter(valid);
  for (const q of candidates) {
    if (!best || quoteStampMs(q) > quoteStampMs(best)) best = q;
  }
  return best ? normalizeQuoteTime(best.time) : "--";
}

function buildStaticFallbackTw(tseCodes, otcCodes) {
  const b = storedQuoteBundle(null);
  return {
    taiex: b.taiex,
    otcIndex: b.otcIndex,
    quotes: restrictQuotesToCodes(b.quotes, [...tseCodes, ...otcCodes]),
    source: "靜態快照快取備援",
    misOk: false,
    commercialOk: false,
    commercialError: null,
    fallback: true,
    dataStatus: "cache_fallback",
  };
}

async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");

  if (req.method === "OPTIONS") return res.status(200).end();

  const startMs = Date.now();
  const fetchedAt = getTaiwanNowString();
  const providerCfg = getProviderConfig();
  const { tseCodes, otcCodes, scope, includeGlobal, force } = parseRequestedCodes(req);
  const allCodes = [...tseCodes, ...otcCodes];
  const cacheKey = (providerCfg.resolvedCommercial || "pub") + "|" + tseCodes.join(",") + "|" + otcCodes.join(",");
  const now = Date.now();

  try {
    let twResult = null;
    let fromCache = false;
    const prevHit = twQuoteCache.get(cacheKey);
    if (!force && prevHit && now - prevHit.ts < TW_CACHE_TTL_MS) {
      twResult = fillFromLastGood(prevHit.data, allCodes);
      fromCache = true;
    }
    const globalPromise = includeGlobal ? fetchGlobalBundle(fetchedAt) : Promise.resolve(null);

    if (!twResult) {
      let commercial = null;
      let commercialError = null;
      if (providerCfg.hasCommercialProvider && allCodes.length > 0) {
        const comm = await fetchCommercialQuotes(allCodes, fetchedAt);
        if (comm.ok) commercial = { taiex: comm.taiex, otcIndex: null, quotes: comm.quotes, source: comm.providerName };
        else if (comm.attempted && comm.error) {
          commercialError = comm.error;
          console.warn("[/api/quotes] Commercial provider fell back to public feeds:", comm.error);
        }
      }
      twResult = await collectTaiwanQuotes(tseCodes, otcCodes, fetchedAt, commercial);
      twResult.commercialError = commercialError;
      if (twResult.fromStored) fromCache = true;
      twResult = fillFromLastGood(twResult, allCodes);
      rememberLastGood(twResult);
      if (twQuoteCache.size > 40) twQuoteCache.clear();
      // 延遲或缺漏的回應不保留四秒，下一次請求可以立即重試。
      const checked = normalizeLiveFreshness(twResult, new Date());
      if (checked.dataStatus !== "delayed_fallback" && checked.dataStatus !== "cache_fallback"
          && allCodes.every((c) => twResult.quotes[c])) {
        twQuoteCache.set(cacheKey, { ts: Date.now(), data: twResult });
      } else {
        twQuoteCache.delete(cacheKey);
      }
    }

    const globalData = await globalPromise;
    twResult = fillFromLastGood(twResult, allCodes);
    twResult = { ...twResult, missingCodes: allCodes.filter((c) => !twResult.quotes[c]) };
    twResult = normalizeLiveFreshness(twResult, new Date());
    // 最後合併快取後，來源名稱也必須對應實際回傳的每一檔。
    const finalQuotes = [twResult.taiex, twResult.otcIndex, ...Object.values(twResult.quotes)].filter(Boolean);
    const labels = {
      trade: "TWSE MIS 官方即時", bidask: "TWSE MIS 官方即時", open: "TWSE MIS 官方即時",
      prev: "TWSE MIS 官方即時", "taiwan-yahoo": "Yahoo 台灣股市備援",
      cnyes: "鉅亨網即時備援", yahoo: "Yahoo Finance 延遲備援（非即時）",
      cache: "已儲存盤中資料備援",
    };
    if (finalQuotes.length) {
      const names = [...new Set(finalQuotes.map((q) => labels[q.quoteType]
        || (q.quoteType === "commercial_api" ? "商業即時行情" : q.quoteSource || "已儲存盤中資料備援")))];
      if (!finalQuotes.some((q) => q.quoteType === "commercial_api")) {
        twResult.source = names.join(" + ");
      }
      twResult.fallback = finalQuotes.some((q) => !["trade", "bidask", "open", "prev", "commercial_api"].includes(q.quoteType));
    }
    const providerStatus = buildProviderStatus(providerCfg, twResult, scope, fetchedAt);
    if (["delayed_fallback", "cache_fallback"].includes(twResult.dataStatus)) {
      providerStatus.mode = "snapshot_fallback";
      providerStatus.label = "部分或全部報價延遲，正在重新取得行情";
      const items = twResult.delayedCodes.map((c) => c === "t00" ? "加權" : c === "o00" ? "櫃買" : c);
      const detail = items.length ? "報價延遲：" + items.join("、") : "部分報價尚未取得";
      providerStatus.fallbackReason = [detail, providerStatus.fallbackReason].filter(Boolean).join("；");
    }
    const quoteTime = responseQuoteTime(twResult);
    return res.status(200).json({
      ok: true,
      fetchedAt,
      quoteTime,
      timestamp: Date.now(),
      latencyMs: Date.now() - startMs,
      scope,
      dataStatus: twResult.dataStatus,
      isMarketOpen: isTaiwanMarketOpenNow(),
      fromCache,
      fallback: Boolean(twResult.fallback),
      source: includeGlobal ? twResult.source + " + Yahoo 全球" : twResult.source,
      misLive: Boolean((twResult.misOk || twResult.commercialOk) && twResult.dataStatus === "realtime"),
      providerStatus,
      sourceChecks: twResult.sourceChecks || {},
      delayedCodes: twResult.delayedCodes,
      missingCodes: twResult.missingCodes,
      taiex: twResult.taiex,
      otcIndex: twResult.otcIndex,
      quotes: twResult.quotes,
      quoteCount: Object.keys(twResult.quotes || {}).length,
      globalMarkets: globalData?.globalMarkets || [],
      usLeaders: globalData?.usLeaders || [],
      usdTwd: globalData?.usdTwd || null,
    });
  } catch (err) {
    console.error("[/api/quotes] unexpected error, serving static fallback:", err);
    let fallbackData = buildStaticFallbackTw(tseCodes, otcCodes);
    try {
      // 例外備援也要保留記憶體與雲端中同日較新的完整報價。
      const stored = storedQuoteBundle(lastStoredQuotes);
      const all = [tseCodes, otcCodes].flat();
      const merge = (code, a, b) => {
        let chosen = a || null;
        for (const q of b) chosen = latestQuote(chosen, q);
        return chosen;
      };
      const memory = lastGoodTw.data || {};
      const combinedQuotes = {};
      for (const code of all) {
        const q = merge(code, fallbackData.quotes[code], [stored.quotes[code], memory.quotes && memory.quotes[code]]);
        if (q) combinedQuotes[code] = q;
      }
      fallbackData = {
        ...fallbackData,
        taiex: merge("t00", fallbackData.taiex, [stored.taiex, memory.taiex]),
        otcIndex: merge("o00", fallbackData.otcIndex, [stored.otcIndex, memory.otcIndex]),
        quotes: combinedQuotes,
      };
    } catch (fallbackError) {
      console.warn("[/api/quotes] saved fallback unavailable:", fallbackError.message);
    }
    const fb = normalizeLiveFreshness({
      ...fallbackData,
      dataStatus: "cache_fallback",
    }, new Date());
    fb.dataStatus = "cache_fallback";
    const { summary } = loadStaticLookup();
    const providerStatus = buildProviderStatus(providerCfg, fb, scope, fetchedAt);
    providerStatus.mode = "snapshot_fallback";
    providerStatus.label = "報價延遲，正在重新取得行情";
    return res.status(200).json({
      ok: true,
      fetchedAt,
      quoteTime: responseQuoteTime(fb),
      timestamp: Date.now(),
      latencyMs: Date.now() - startMs,
      scope,
      dataStatus: "cache_fallback",
      isMarketOpen: isTaiwanMarketOpenNow(),
      fromCache: true,
      fallback: true,
      source: "快取備援（外部暫時逾時）",
      misLive: false,
      providerStatus,
      delayedCodes: fb.delayedCodes,
      missingCodes: allCodes.filter((c) => !fb.quotes[c]),
      taiex: fb.taiex,
      otcIndex: null,
      quotes: fb.quotes,
      quoteCount: Object.keys(fb.quotes).length,
      globalMarkets: summary?.globalMarkets || [],
      usLeaders: summary?.usSupplyChain?.usLeaders || [],
      usdTwd: summary?.usSupplyChain?.usdTwd || null,
    });
  }
}

handler.isTaiwanMarketOpenNow = isTaiwanMarketOpenNow;
module.exports = handler;
