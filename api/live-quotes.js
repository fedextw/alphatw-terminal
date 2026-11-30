/**
 * AlphaTW Pro Max — Near-Real-Time Intraday Quote Engine (/api/live-quotes)
 * Dual-source architecture:
 *   1. Taiwan TAIEX (t00), OTC Index (o00) & Listed/OTC Stocks:
 *      Primary: TWSE MIS Official Real-Time API (mis.twse.com.tw)
 *      Fallback: Yahoo Finance v8/finance/chart
 *   2. Global Macro Indices, US Supply Chain Leaders & USD/TWD:
 *      Yahoo Finance v8/finance/chart (with 30s server-side micro-cache)
 *
 * Includes 8-second in-memory micro-cache per request signature to protect
 * free public endpoints from rate-limiting/IP bans while delivering near-real-time ticks.
 */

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

// Lightweight warm-instance micro-caches to protect free APIs from burst traffic
const twQuoteCache = new Map(); // key -> { ts, data }
let globalCache = { ts: 0, data: null };

const TW_CACHE_TTL_MS = 8000;
const GLOBAL_CACHE_TTL_MS = 30000;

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
  const parts = String(bookStr).split("_");
  for (const p of parts) {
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

function isTaiwanMarketOpenNow() {
  const tw = new Date(Date.now() + 8 * 3600 * 1000);
  const day = tw.getUTCDay();
  const hm = tw.getUTCHours() * 100 + tw.getUTCMinutes();
  return day >= 1 && day <= 5 && hm >= 900 && hm <= 1335;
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

async function fetchTwseMisBatch(exChannels) {
  if (!exChannels.length) return [];
  const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(
    exChannels.join("|")
  )}&json=1&delay=0&_=${Date.now()}`;
  const resp = await fetchWithTimeout(url, { headers: HTTP_HEADERS }, 7500);
  if (!resp.ok) throw new Error(`TWSE MIS HTTP ${resp.status}`);
  const json = await resp.json();
  return Array.isArray(json?.msgArray) ? json.msgArray : [];
}

function parseMisRow(row) {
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
      price = bestBid; // Conservative executable bid when MIS z is '-'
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
    quoteType,
  };
}

async function fetchYahooQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?range=5d&interval=1d`;
  const resp = await fetchWithTimeout(url, { headers: HTTP_HEADERS }, 4000);
  if (!resp.ok) return null;
  const data = await resp.json();
  const result = data?.chart?.result?.[0];
  if (!result) return null;
  const meta = result.meta || {};
  const closes = (result.indicators?.quote?.[0]?.close || []).filter((v) => v != null && Number.isFinite(v));
  const price = parseNum(meta.regularMarketPrice) ?? (closes.length ? closes[closes.length - 1] : null);
  if (price == null) return null;
  const prevClose =
    parseNum(meta.chartPreviousClose) ??
    parseNum(meta.previousClose) ??
    (closes.length >= 2 ? closes[closes.length - 2] : price);
  const change = round2(price - prevClose);
  const changePct = prevClose > 0 ? round2((change / prevClose) * 100) : 0;
  const ts = meta.regularMarketTime || 0;
  let twTime = "";
  if (ts > 0) {
    const d = new Date((ts + 8 * 3600) * 1000);
    twTime = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(
      d.getUTCSeconds()
    ).padStart(2, "0")}`;
  }
  return {
    symbol,
    price: round2(price),
    prevClose: round2(prevClose),
    change,
    changePct,
    high: parseNum(meta.regularMarketDayHigh) ?? round2(price),
    low: parseNum(meta.regularMarketDayLow) ?? round2(price),
    open: parseNum(meta.regularMarketOpen) ?? round2(price),
    volLots: Math.round((Number(meta.regularMarketVolume) || 0) / 1000),
    time: twTime,
    marketState: meta.marketState || "",
  };
}

async function fetchGlobalBundle() {
  const now = Date.now();
  if (globalCache.data && now - globalCache.ts < GLOBAL_CACHE_TTL_MS) {
    return globalCache.data;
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
    };
  }).filter(Boolean);

  const usdTwd = bySym["TWD=X"]?.price || null;
  const bundle = { globalMarkets, usLeaders, usdTwd };
  if (globalMarkets.length >= 4) {
    globalCache = { ts: now, data: bundle };
  }
  return bundle;
}

function sanitizeCodeList(raw, maxCount = 60) {
  if (!raw) return [];
  const seen = new Set();
  const out = [];
  for (const token of String(raw).split(",")) {
    const c = token.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
    if (c && !seen.has(c)) {
      seen.add(c);
      out.push(c);
      if (out.length >= maxCount) break;
    }
  }
  return out;
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    const tseCodes = sanitizeCodeList(req.query.tse || req.query.codes || "", 65);
    const otcCodes = sanitizeCodeList(req.query.otc || "", 35);
    const includeGlobal = req.query.includeGlobal !== "0";
    const force = req.query.force === "1";

    const cacheKey = `${tseCodes.join(",")}|${otcCodes.join(",")}`;
    const now = Date.now();
    let twResult = null;
    let fromCache = false;

    if (!force && twQuoteCache.has(cacheKey)) {
      const hit = twQuoteCache.get(cacheKey);
      if (now - hit.ts < TW_CACHE_TTL_MS) {
        twResult = hit.data;
        fromCache = true;
      }
    }

    const globalPromise = includeGlobal ? fetchGlobalBundle() : Promise.resolve(null);

    if (!twResult) {
      const channels = ["tse_t00.tw", "otc_o00.tw"];
      tseCodes.forEach((c) => channels.push(`tse_${c}.tw`));
      otcCodes.forEach((c) => channels.push(`otc_${c}.tw`));

      let taiex = null;
      let otcIndex = null;
      const quotes = {};
      let source = "TWSE MIS 官方即時";
      let misOk = false;

      // Query TWSE MIS in up to 2 sequential batches (max 31 channels/batch = 62 total)
      // Sequential small batches prevent TWSE MIS concurrent rate-limiting while covering full visible screener pages
      try {
        const capped = channels.slice(0, 62);
        const chunks = [];
        for (let i = 0; i < capped.length; i += 31) {
          chunks.push(capped.slice(i, i + 31));
        }
        const allRows = [];
        for (let idx = 0; idx < chunks.length; idx++) {
          const rows = await fetchTwseMisBatch(chunks[idx]);
          allRows.push(...rows);
          if (idx < chunks.length - 1) {
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        for (const raw of allRows) {
          const parsed = parseMisRow(raw);
          if (!parsed) continue;
          if (parsed.code === "t00") {
            taiex = parsed;
          } else if (parsed.code === "o00") {
            otcIndex = parsed;
          } else {
            quotes[parsed.code] = parsed;
          }
        }
        misOk = Boolean(taiex || Object.keys(quotes).length > 0);
      } catch (err) {
        console.warn("[live-quotes] TWSE MIS unavailable, falling back to Yahoo:", err.message);
      }

      // Automatic Fallback to Yahoo Finance if TWSE MIS failed from edge region
      if (!misOk) {
        source = "Yahoo Finance 備援行情";
        const yfTaiex = await fetchYahooQuote("^TWII").catch(() => null);
        if (yfTaiex) {
          taiex = { code: "t00", name: "加權指數", ...yfTaiex, quoteType: "yahoo" };
        }
        const fallbackCodes = [
          ...tseCodes.slice(0, 12).map((c) => ({ code: c, sym: `${c}.TW` })),
          ...otcCodes.slice(0, 6).map((c) => ({ code: c, sym: `${c}.TWO` })),
        ];
        const settled = await Promise.allSettled(fallbackCodes.map((x) => fetchYahooQuote(x.sym)));
        settled.forEach((r, idx) => {
          if (r.status === "fulfilled" && r.value) {
            const c = fallbackCodes[idx].code;
            quotes[c] = { code: c, ...r.value, quoteType: "yahoo" };
          }
        });
      }

      twResult = { taiex, otcIndex, quotes, source, misOk };
      if (twQuoteCache.size > 40) twQuoteCache.clear();
      twQuoteCache.set(cacheKey, { ts: now, data: twResult });
    }

    const globalData = await globalPromise;
    const isMarketOpen = isTaiwanMarketOpenNow();

    return res.status(200).json({
      ok: Boolean(twResult.taiex || Object.keys(twResult.quotes).length > 0 || globalData?.globalMarkets?.length),
      fetchedAt: getTaiwanNowString(),
      fetchedTs: Date.now(),
      isMarketOpen,
      fromCache,
      source: includeGlobal ? `${twResult.source} + Yahoo 全球` : twResult.source,
      misLive: twResult.misOk,
      taiex: twResult.taiex,
      otcIndex: twResult.otcIndex,
      quotes: twResult.quotes,
      quoteCount: Object.keys(twResult.quotes).length,
      globalMarkets: globalData?.globalMarkets || [],
      usLeaders: globalData?.usLeaders || [],
      usdTwd: globalData?.usdTwd || null,
    });
  } catch (err) {
    console.error("[/api/live-quotes] error:", err);
    return res.status(500).json({
      ok: false,
      fetchedAt: getTaiwanNowString(),
      error: err.message || "即時報價暫時無法連線",
    });
  }
};
