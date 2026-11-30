/**
 * AlphaTW Pro Max — Independent Global & Foreign Indices Endpoint (/api/indices)
 *
 * Completely decoupled from the 2,300+ Taiwan stock batch pipeline so global macro,
 * US major indices, Asia/Europe indices, VIX, FX & commodities refresh independently
 * at higher frequency (10-15s) with strict timeout protection and graceful fallback.
 */

const fs = require("fs");
const path = require("path");

const HTTP_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
};

const CORE_MACRO_DEFS = [
  { symbol: "^GSPC", name: "S&P 500", group: "美股" },
  { symbol: "^IXIC", name: "那斯達克", group: "美股" },
  { symbol: "^SOX", name: "費城半導體", group: "美股" },
  { symbol: "^DJI", name: "道瓊工業", group: "美股" },
  { symbol: "^VIX", name: "VIX 恐慌指數", group: "風險" },
  { symbol: "DX-Y.NYB", name: "美元指數", group: "匯率" },
  { symbol: "GC=F", name: "黃金期貨", group: "商品" },
  { symbol: "CL=F", name: "WTI 原油", group: "商品" },
];

const ASIA_EUROPE_DEFS = [
  { symbol: "^N225", name: "日經 225", group: "亞股" },
  { symbol: "^KS11", name: "韓國 KOSPI", group: "亞股" },
  { symbol: "^HSI", name: "香港恆生", group: "亞股" },
  { symbol: "^GDAXI", name: "德國 DAX", group: "歐股" },
  { symbol: "^FTSE", name: "英國富時", group: "歐股" },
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

// Warm-instance micro-cache (6s TTL protects Yahoo from burst floods while serving 10-15s polling cleanly)
const CACHE_TTL_MS = 6000;
let bundleCache = { ts: 0, data: null };
const perSymbolCache = new Map(); // symbol -> last valid quote object
let staticFallbackSummary = null;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parsePosNum(v) {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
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

function loadStaticSummary() {
  if (staticFallbackSummary) return staticFallbackSummary;
  try {
    const p = path.join(process.cwd(), "data", "market_summary.json");
    if (fs.existsSync(p)) {
      staticFallbackSummary = JSON.parse(fs.readFileSync(p, "utf8"));
    }
  } catch {}
  return staticFallbackSummary;
}

async function fetchYahooIndex(symbol, timeoutMs = 3600) {
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  for (const host of hosts) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(
        symbol
      )}?range=5d&interval=1d`;
      const resp = await fetch(url, { headers: HTTP_HEADERS, signal: ctrl.signal });
      if (!resp.ok) continue;
      const data = await resp.json();
      const result = data?.chart?.result?.[0];
      if (!result) continue;

      const meta = result.meta || {};
      const closes = (result.indicators?.quote?.[0]?.close || []).filter(
        (v) => v != null && Number.isFinite(v) && v > 0
      );
      const price = parsePosNum(meta.regularMarketPrice) ?? (closes.length ? closes[closes.length - 1] : null);
      if (price == null) continue;

      // Prefer previous trading day's close from daily series or chartPreviousClose
      let prevClose = parsePosNum(meta.previousClose) ?? parsePosNum(meta.chartPreviousClose);
      if (closes.length >= 2) {
        const lastSeries = closes[closes.length - 1];
        const prevSeries = closes[closes.length - 2];
        // If regularMarketPrice matches latest bar close, prevSeries is the true prior session close
        if (Math.abs(price - lastSeries) / Math.max(price, 1) < 0.005) {
          prevClose = prevSeries;
        }
      }
      if (!prevClose || prevClose <= 0) prevClose = price;

      const change = round2(price - prevClose);
      const changePct = prevClose > 0 ? round2((change / prevClose) * 100) : 0;
      const ts = Number(meta.regularMarketTime || 0);
      let marketTime = "";
      if (ts > 0) {
        const d = new Date((ts + 8 * 3600) * 1000);
        marketTime = `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")} ${String(
          d.getUTCHours()
        ).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
      }
      return {
        symbol,
        price: round2(price),
        prevClose: round2(prevClose),
        change,
        changePct,
        marketTime,
        marketState: meta.marketState || "",
        live: true,
      };
    } catch {
      // Try backup Yahoo host
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const startMs = Date.now();
  const fetchedAt = getTaiwanNowString();
  const force = req.query.force === "1";
  const includeLeaders = req.query.includeLeaders !== "0";

  if (!force && bundleCache.data && Date.now() - bundleCache.ts < CACHE_TTL_MS) {
    return res.status(200).json({
      ...bundleCache.data,
      fromCache: true,
      latencyMs: Date.now() - startMs,
    });
  }

  try {
    const allDefs = [
      ...CORE_MACRO_DEFS,
      ...ASIA_EUROPE_DEFS,
      ...(includeLeaders ? US_LEADER_DEFS : []),
      { symbol: "TWD=X", name: "USD/TWD", group: "匯率" },
    ];
    const symbols = allDefs.map((d) => d.symbol);

    const settled = await Promise.allSettled(symbols.map((sym) => fetchYahooIndex(sym, 3600)));
    const liveMap = {};
    let liveHits = 0;

    settled.forEach((resItem, idx) => {
      const sym = symbols[idx];
      if (resItem.status === "fulfilled" && resItem.value) {
        liveMap[sym] = resItem.value;
        perSymbolCache.set(sym, { ...resItem.value, cachedAt: fetchedAt });
        liveHits++;
      }
    });

    // If ALL external fetches failed, serve warm bundle cache or static market_summary fallback (never error-crash!)
    if (liveHits === 0) {
      if (bundleCache.data) {
        return res.status(200).json({
          ...bundleCache.data,
          ok: true,
          fromCache: true,
          fallback: true,
          dataStatus: "cache_fallback",
          source: "前次快取備援（外部指數端點暫時逾時）",
          latencyMs: Date.now() - startMs,
        });
      }
      const staticSum = loadStaticSummary();
      return res.status(200).json({
        ok: true,
        fetchedAt: staticSum?.updatedAt || fetchedAt,
        timestamp: Date.now(),
        latencyMs: Date.now() - startMs,
        fromCache: true,
        fallback: true,
        dataStatus: "cache_fallback",
        source: "靜態快照備援（外部指數端點暫時逾時）",
        liveCount: 0,
        totalCount: CORE_MACRO_DEFS.length + ASIA_EUROPE_DEFS.length,
        globalMarkets: staticSum?.globalMarkets || [],
        asiaEuropeMarkets: [],
        usLeaders: staticSum?.usSupplyChain?.usLeaders || [],
        usdTwd: staticSum?.usSupplyChain?.usdTwd || null,
      });
    }

    const staticSum = loadStaticSummary();
    const staticGlobalBySym = new Map((staticSum?.globalMarkets || []).map((g) => [g.symbol, g]));
    const staticLeaderBySym = new Map((staticSum?.usSupplyChain?.usLeaders || []).map((u) => [u.symbol, u]));

    const resolveEntry = (def, extraStaticMap) => {
      const fresh = liveMap[def.symbol];
      if (fresh) {
        return {
          ...def,
          price: fresh.price,
          change: fresh.change,
          changePct: fresh.changePct,
          marketTime: fresh.marketTime,
          marketState: fresh.marketState,
          fromFallback: false,
        };
      }
      const cached = perSymbolCache.get(def.symbol);
      if (cached) {
        return {
          ...def,
          price: cached.price,
          change: cached.change,
          changePct: cached.changePct,
          marketTime: cached.marketTime,
          fromFallback: true,
        };
      }
      const st = extraStaticMap.get(def.symbol);
      if (st) {
        return {
          ...def,
          price: st.price,
          change: st.change,
          changePct: st.changePct,
          marketTime: "",
          fromFallback: true,
        };
      }
      return null;
    };

    const globalMarkets = CORE_MACRO_DEFS.map((d) => resolveEntry(d, staticGlobalBySym)).filter(Boolean);
    const asiaEuropeMarkets = ASIA_EUROPE_DEFS.map((d) => resolveEntry(d, staticGlobalBySym)).filter(Boolean);
    const usLeaders = includeLeaders
      ? US_LEADER_DEFS.map((d) => resolveEntry(d, staticLeaderBySym)).filter(Boolean)
      : [];
    const usdTwd =
      liveMap["TWD=X"]?.price ||
      perSymbolCache.get("TWD=X")?.price ||
      staticSum?.usSupplyChain?.usdTwd ||
      null;

    const indexTotal = CORE_MACRO_DEFS.length + ASIA_EUROPE_DEFS.length;
    const indexLiveCount = [...CORE_MACRO_DEFS, ...ASIA_EUROPE_DEFS].filter((d) => Boolean(liveMap[d.symbol])).length;
    const dataStatus = indexLiveCount === indexTotal ? "live" : indexLiveCount >= 6 ? "partial_fallback" : "cache_fallback";

    const payload = {
      ok: true,
      fetchedAt,
      timestamp: Date.now(),
      latencyMs: Date.now() - startMs,
      fromCache: false,
      fallback: dataStatus !== "live",
      dataStatus,
      source:
        dataStatus === "live"
          ? "Yahoo Finance 全球與亞歐指數即時通道"
          : `Yahoo 全球指數（${indexLiveCount}/${indexTotal} 即時，其餘前次備援）`,
      liveCount: indexLiveCount,
      totalCount: indexTotal,
      globalMarkets,
      asiaEuropeMarkets,
      usLeaders,
      usdTwd,
    };

    bundleCache = { ts: Date.now(), data: payload };
    return res.status(200).json(payload);
  } catch (err) {
    console.error("[/api/indices] error:", err);
    if (bundleCache.data) {
      return res.status(200).json({
        ...bundleCache.data,
        ok: true,
        fromCache: true,
        fallback: true,
        dataStatus: "cache_fallback",
        source: "前次快取備援（暫時例外）",
        latencyMs: Date.now() - startMs,
      });
    }
    const staticSum = loadStaticSummary();
    return res.status(200).json({
      ok: true,
      fetchedAt: staticSum?.updatedAt || fetchedAt,
      timestamp: Date.now(),
      latencyMs: Date.now() - startMs,
      fromCache: true,
      fallback: true,
      dataStatus: "cache_fallback",
      source: "靜態快照備援（外部端點異常）",
      liveCount: 0,
      totalCount: CORE_MACRO_DEFS.length + ASIA_EUROPE_DEFS.length,
      globalMarkets: staticSum?.globalMarkets || [],
      asiaEuropeMarkets: [],
      usLeaders: staticSum?.usSupplyChain?.usLeaders || [],
      usdTwd: staticSum?.usSupplyChain?.usdTwd || null,
    });
  }
};
