/**
 * AlphaTW Pro Max — Unified Live Quotes API (/api/quotes & /api/live-quotes)
 *
 * Accepts:
 *   GET  /api/quotes?symbols=2330,2454,6488,0050&includeGlobal=1
 *   GET  /api/quotes?tse=2330,2454&otc=6488,8069&includeGlobal=1
 *   POST /api/quotes  { "symbols": ["2330", "6488", "^TWII"], "includeGlobal": true }
 *
 * Multi-tier resilience (NEVER crashes frontend on upstream timeout):
 *   Tier 1: TWSE MIS Official Real-Time API (sequential batches of 31) + Yahoo Global
 *   Tier 2: Yahoo Finance v8/finance/chart fallback for Taiwan stocks / TAIEX
 *   Tier 3: Last warm in-memory cache OR static data/market_summary.json + data/all_stocks.json
 */

const fs = require("fs");
const path = require("path");
const { getProviderConfig, fetchCommercialQuotes } = require("./_lib/quote-providers");
const {
  taipeiYmd,
  snapshotPrevClose,
  resolveYahooPrevClose,
  applyChange,
  mergeTwResult,
  restrictQuotesToCodes,
} = require("./_lib/quote-session");
const Lamp = require("../assets/data-lamp.js");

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
const TW_LAST_GOOD_MS = 90000;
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
    return await fetch(url, { ...opts, signal: ctrl.signal });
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
  const json = await resp.json();
  return Array.isArray(json?.msgArray) ? json.msgArray : [];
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
  const tradePrice = parseNum(row.z);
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
    time: String(row.t || "").trim(),
    date: String(row.d || "").trim(),
    updatedAt: fetchedAt,
    quoteType,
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

function rememberLastGood(twResult) {
  if (!twResult) return;
  lastGoodTw = {
    ts: Date.now(),
    data: mergeTwResult(lastGoodTw.data, twResult),
  };
}

function fillFromLastGood(twResult, codes) {
  if (!lastGoodTw.data) {
    if (!twResult) return twResult;
    return { ...twResult, quotes: restrictQuotesToCodes(twResult.quotes, codes) };
  }
  const merged = mergeTwResult(lastGoodTw.data, twResult || {});
  return {
    ...(twResult || lastGoodTw.data),
    taiex: merged.taiex,
    otcIndex: merged.otcIndex,
    quotes: restrictQuotesToCodes(merged.quotes, codes),
  };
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

function buildProviderStatus(providerCfg, twResult, scope, fetchedAt) {
  let mode = "snapshot_fallback";
  let label = "既有定時資料／快照";
  if (twResult.commercialOk) {
    mode = "commercial_api";
    label = `已連線即時行情 API（${twResult.source}）`;
  } else if (twResult.misOk) {
    mode = "public_live";
    label = providerCfg.apiKeyConfigured
      ? "既有公開即時行情（商業 API 異常回退）"
      : "既有公開即時行情／定時快照（未設定付費 API Key）";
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
    fallbackReason: twResult.commercialError || (twResult.fallback ? "外部即時端點暫時無法連線，已自動回退快取" : null),
    scope,
    envHints: providerCfg.envHints,
    lastCheckedAt: fetchedAt,
  };
}

function buildStaticFallbackTw(tseCodes, otcCodes) {
  const { byCode, summary } = loadStaticLookup();
  const quotes = {};
  const fallbackAt = summary?.updatedAt || getTaiwanNowString();
  for (const c of [...tseCodes, ...otcCodes]) {
    const st = byCode.get(c);
    if (st && st.price > 0) {
      quotes[c] = {
        code: c,
        name: st.name || c,
        price: round2(st.price),
        prevClose: round2(st.price - (st.change || 0)),
        change: round2(st.change || 0),
        changePct: round2(st.changePct || 0),
        volLots: st.volLots || 0,
        time: fallbackAt.slice(11, 19),
        updatedAt: fallbackAt,
        quoteType: "cache",
      };
    }
  }
  const taiex = summary?.taiex
    ? {
        code: "t00",
        name: "發行量加權股價指數",
        price: round2(summary.taiex.price),
        change: round2(summary.taiex.change || 0),
        changePct: round2(summary.taiex.changePct || 0),
        time: fallbackAt.slice(11, 19),
        updatedAt: fallbackAt,
        quoteType: "cache",
      }
    : null;
  return {
    taiex,
    otcIndex: null,
    quotes,
    source: "靜態快照快取備援",
    misOk: false,
    commercialOk: false,
    commercialError: null,
    fallback: true,
  };
}

async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const startMs = Date.now();
  const fetchedAt = getTaiwanNowString();
  const providerCfg = getProviderConfig();
  const { tseCodes, otcCodes, scope, includeGlobal, force } = parseRequestedCodes(req);
  const allCodes = [...tseCodes, ...otcCodes];
  const cacheKey = `${providerCfg.resolvedCommercial || "pub"}|${tseCodes.join(",")}|${otcCodes.join(",")}`;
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
      let taiex = null;
      let otcIndex = null;
      const quotes = {};
      let source = "TWSE MIS 官方即時";
      let misOk = false;
      let commercialOk = false;
      let commercialError = null;
      let fallback = false;
      let dataStatus = "realtime";

      // Tier 0: Configured Commercial Real-Time API Provider (Fugle / Custom REST) when env API key is present
      if (providerCfg.hasCommercialProvider && allCodes.length > 0) {
        const comm = await fetchCommercialQuotes(allCodes, fetchedAt);
        if (comm.ok) {
          commercialOk = true;
          source = comm.providerName;
          dataStatus = "realtime";
          if (comm.taiex) taiex = comm.taiex;
          Object.assign(quotes, comm.quotes);
        } else if (comm.attempted && comm.error) {
          commercialError = comm.error;
          console.warn("[/api/quotes] Commercial provider fell back to public feeds:", comm.error);
        }
      }

      // Tier 1: Free Official TWSE MIS Real-Time API (per-batch isolated try/catch + 6.5s total budget)
      // Preserves Batch 1 (TAIEX + priority stocks) even if Batch 2 times out, preventing Vercel 10s 504 errors!
      const missingTse = tseCodes.filter((c) => !quotes[c]);
      const missingOtc = otcCodes.filter((c) => !quotes[c]);
      if (!commercialOk || !taiex || missingTse.length > 0 || missingOtc.length > 0) {
        const channels = [];
        if (!taiex) channels.push("tse_t00.tw");
        channels.push("otc_o00.tw");
        missingTse.forEach((c) => channels.push(`tse_${c}.tw`));
        missingOtc.forEach((c) => channels.push(`otc_${c}.tw`));

        const capped = channels.slice(0, 60);
        const chunks = [];
        for (let i = 0; i < capped.length; i += 30) {
          chunks.push(capped.slice(i, i + 30));
        }

        const allRows = [];
        for (let idx = 0; idx < chunks.length; idx++) {
          // Respect hard serverless budget so we never risk a 10s Vercel timeout
          if (idx > 0 && Date.now() - startMs > 4200) {
            console.warn("[/api/quotes] Skipping MIS batch 2 to stay well under serverless timeout budget");
            break;
          }
          try {
            const batchTimeout = idx === 0 ? 3200 : 2400;
            const rows =
              idx === 0
                ? await fetchTwseMisBatchWithRetry(chunks[idx], batchTimeout, 2200)
                : await fetchTwseMisBatch(chunks[idx], batchTimeout);
            allRows.push(...rows);
            if (idx < chunks.length - 1 && Date.now() - startMs < 3800) {
              await new Promise((r) => setTimeout(r, 80));
            }
          } catch (err) {
            console.warn(`[/api/quotes] TWSE MIS batch ${idx + 1} failed (${err.message})`);
            // Do NOT abort Batch 1 results if Batch 2 fails
          }
        }

        for (const raw of allRows) {
          const parsed = parseMisRow(raw, fetchedAt);
          if (!parsed) continue;
          if (parsed.code === "t00" && !taiex) taiex = parsed;
          else if (parsed.code === "o00") otcIndex = parsed;
          else if (!quotes[parsed.code]) quotes[parsed.code] = parsed;
        }
        misOk = Boolean(taiex || Object.keys(quotes).length > 0);
        if (misOk && !commercialOk) {
          dataStatus = "realtime";
        }
      }

      const lastGoodFresh =
        lastGoodTw.data && Date.now() - lastGoodTw.ts < TW_LAST_GOOD_MS && (lastGoodTw.data.misOk || lastGoodTw.data.commercialOk);

      // If MIS blips, keep the last official ticks instead of jumping to delayed Yahoo prices.
      if (!commercialOk && !misOk && lastGoodFresh) {
        const scoped = fillFromLastGood(lastGoodTw.data, allCodes);
        if (scoped && (scoped.taiex || Object.keys(scoped.quotes || {}).length)) {
          twResult = {
            ...scoped,
            fallback: true,
            dataStatus: "realtime",
            commercialError,
            source: "前次即時行情備援（官方來源短暫逾時）",
          };
          fromCache = true;
        }
      }

      // Tier 2: Yahoo Finance delayed fallback ONLY if both commercial & MIS failed completely
      if (!twResult && !commercialOk && !misOk) {
        source = "Yahoo Finance 延遲備援（非即時）";
        fallback = true;
        dataStatus = "delayed_fallback";
        const yfTaiex = await fetchYahooQuote("^TWII").catch(() => null);
        if (yfTaiex) {
          taiex = { code: "t00", name: "加權指數", ...yfTaiex, updatedAt: fetchedAt, quoteType: "yahoo" };
        }
        const fbList = [
          ...tseCodes.slice(0, 12).map((c) => ({ code: c, sym: `${c}.TW` })),
          ...otcCodes.slice(0, 6).map((c) => ({ code: c, sym: `${c}.TWO` })),
        ];
        const settled = await Promise.allSettled(fbList.map((x) => fetchYahooQuote(x.sym)));
        settled.forEach((r, idx) => {
          if (r.status === "fulfilled" && r.value) {
            const c = fbList[idx].code;
            quotes[c] = { code: c, ...r.value, updatedAt: fetchedAt, quoteType: "yahoo" };
          }
        });
        const yahooResult = { taiex, otcIndex, quotes, source, misOk, commercialOk, commercialError, fallback, dataStatus };
        twResult = fillFromLastGood(yahooResult, allCodes);
        twResult.source = source;
        twResult.fallback = true;
        twResult.dataStatus = dataStatus;
      }

      // Tier 3: Honest cache fallback if all external APIs timed out (never silently claims realtime!)
      if (!twResult && !taiex && Object.keys(quotes).length === 0) {
        dataStatus = "cache_fallback";
        if (lastGoodTw.data) {
          twResult = {
            ...fillFromLastGood(lastGoodTw.data, allCodes),
            fallback: true,
            dataStatus,
            commercialError,
            source: "既有記憶體快取備援（外部逾時）",
          };
          fromCache = true;
        } else if (prevHit?.data) {
          twResult = { ...prevHit.data, fallback: true, dataStatus, commercialError, source: "既有記憶體快取備援（外部逾時）" };
          fromCache = true;
        } else {
          twResult = buildStaticFallbackTw(tseCodes, otcCodes);
          twResult.dataStatus = dataStatus;
          twResult.commercialError = commercialError;
          fromCache = true;
        }
      } else if (!twResult) {
        twResult = fillFromLastGood({ taiex, otcIndex, quotes, source, misOk, commercialOk, commercialError, fallback, dataStatus }, allCodes);
      }

      if (twResult && (twResult.misOk || twResult.commercialOk || twResult.taiex || Object.keys(twResult.quotes || {}).length)) {
        rememberLastGood(twResult);
        twResult = fillFromLastGood(twResult, allCodes);
        if (twQuoteCache.size > 40) twQuoteCache.clear();
        twQuoteCache.set(cacheKey, { ts: now, data: twResult });
      }
    }

    const globalData = await globalPromise;
    const providerStatus = buildProviderStatus(providerCfg, twResult, scope, fetchedAt);
    const quoteTime =
      twResult.taiex?.time ||
      Object.values(twResult.quotes || {}).find((q) => q && q.time)?.time ||
      fetchedAt.slice(11, 19);

    // Drop any quote that is older than the last accepted tick for this instance.
    if (lastGoodTw.data) {
      twResult = fillFromLastGood(twResult, allCodes);
    }

    return res.status(200).json({
      ok: true,
      fetchedAt,
      quoteTime,
      timestamp: Date.now(),
      latencyMs: Date.now() - startMs,
      scope,
      dataStatus: twResult.dataStatus || (twResult.fallback ? "cache_fallback" : "realtime"),
      isMarketOpen: isTaiwanMarketOpenNow(),
      fromCache,
      fallback: Boolean(twResult.fallback),
      source: includeGlobal ? `${twResult.source} + Yahoo 全球` : twResult.source,
      misLive: Boolean(twResult.misOk || twResult.commercialOk),
      providerStatus,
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
    const fb = buildStaticFallbackTw(tseCodes, otcCodes);
    const { summary } = loadStaticLookup();
    const providerStatus = buildProviderStatus(providerCfg, fb, scope, fetchedAt);
    return res.status(200).json({
      ok: true,
      fetchedAt,
      quoteTime: fb.taiex?.time || "--",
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
