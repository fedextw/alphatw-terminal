/**
 * AlphaTW Pro Max — Pluggable Market Data Provider Adapter Layer
 *
 * Reads optional commercial real-time quote credentials from environment variables:
 *   - MARKET_DATA_PROVIDER : "auto" (default) | "fugle" | "custom" | "public"
 *   - MARKET_DATA_API_KEY  : Generic API key (or provider-specific FUGLE_API_KEY)
 *   - FUGLE_API_KEY        : Fugle MarketData v1 API key (https://developer.fugle.tw/)
 *   - MARKET_DATA_API_URL  : Optional custom real-time quote REST endpoint
 *
 * When no API key is configured, returns cleanly with `apiKeyConfigured: false`
 * so /api/quotes seamlessly falls back to existing free public feeds + static snapshots.
 */

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parsePosNum(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(/,/g, "");
  if (!s || s === "-" || s === "--" || s === "N/A") return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 3800) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function getProviderConfig() {
  const rawProvider = String(process.env.MARKET_DATA_PROVIDER || "auto").trim().toLowerCase();
  const genericKey = String(process.env.MARKET_DATA_API_KEY || "").trim();
  const fugleKey = String(process.env.FUGLE_API_KEY || "").trim();
  const customUrl = String(process.env.MARKET_DATA_API_URL || "").trim();

  let resolvedCommercial = null;
  if (rawProvider !== "public") {
    if (rawProvider === "fugle" && (fugleKey || genericKey)) {
      resolvedCommercial = "fugle";
    } else if (rawProvider === "custom" && customUrl) {
      resolvedCommercial = "custom";
    } else if (rawProvider === "auto") {
      if (fugleKey) resolvedCommercial = "fugle";
      else if (customUrl) resolvedCommercial = "custom";
      else if (genericKey) resolvedCommercial = "fugle";
    }
  }

  return {
    configuredProvider: rawProvider || "auto",
    resolvedCommercial,
    apiKeyConfigured: Boolean(genericKey || fugleKey),
    apiUrlConfigured: Boolean(customUrl),
    hasCommercialProvider: Boolean(resolvedCommercial),
    envHints: ["MARKET_DATA_PROVIDER", "MARKET_DATA_API_KEY", "FUGLE_API_KEY", "MARKET_DATA_API_URL"],
    _key: resolvedCommercial === "fugle" ? fugleKey || genericKey : genericKey,
    _url: customUrl,
  };
}

/**
 * Fugle MarketData v1.0 Intraday Quote Adapter
 * Endpoint: GET https://api.fugle.tw/marketdata/v1.0/stock/intraday/quote/{symbol}
 */
async function fetchFugleSingle(symbol, apiKey, fetchedAt) {
  const url = `https://api.fugle.tw/marketdata/v1.0/stock/intraday/quote/${encodeURIComponent(symbol)}`;
  const resp = await fetchWithTimeout(
    url,
    {
      headers: {
        "X-API-KEY": apiKey,
        Accept: "application/json",
      },
    },
    3500
  );
  if (!resp.ok) return null;
  const d = await resp.json();
  const price =
    parsePosNum(d.lastPrice) ??
    parsePosNum(d.closePrice) ??
    parsePosNum(d.openPrice) ??
    parsePosNum(d.previousClose);
  if (price == null) return null;
  const prevClose = parsePosNum(d.previousClose) ?? price;
  const change = d.change != null ? round2(d.change) : round2(price - prevClose);
  const changePct =
    d.changePercent != null
      ? round2(d.changePercent)
      : prevClose > 0
      ? round2((change / prevClose) * 100)
      : 0;
  const volLots = Math.round((Number(d.total?.tradeVolume || 0) || 0));
  return {
    code: symbol === "IX0001" ? "t00" : symbol,
    name: String(d.name || symbol).trim(),
    price: round2(price),
    prevClose: round2(prevClose),
    change,
    changePct,
    open: round2(parsePosNum(d.openPrice) ?? price),
    high: round2(parsePosNum(d.highPrice) ?? price),
    low: round2(parsePosNum(d.lowPrice) ?? price),
    volLots,
    time: String(fetchedAt).slice(11, 19),
    date: String(d.date || "").replace(/-/g, ""),
    updatedAt: fetchedAt,
    quoteType: "commercial_api",
  };
}

/**
 * Generic Custom Commercial REST Quote Adapter
 * Supports `{symbols}` template in URL or appends `?symbols=2330,2454`
 */
async function fetchCustomApiQuotes(codes, apiUrl, apiKey, fetchedAt) {
  const joined = encodeURIComponent(codes.join(","));
  const url = apiUrl.includes("{symbols}")
    ? apiUrl.replace("{symbols}", joined)
    : `${apiUrl}${apiUrl.includes("?") ? "&" : "?"}symbols=${joined}`;
  const headers = { Accept: "application/json" };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers["X-API-KEY"] = apiKey;
  }
  const resp = await fetchWithTimeout(url, { headers }, 4500);
  if (!resp.ok) throw new Error(`Custom quote API HTTP ${resp.status}`);
  const payload = await resp.json();

  const quotes = {};
  let taiex = null;

  const normalizeOne = (codeKey, item) => {
    if (!item || typeof item !== "object") return;
    const code = String(item.code || item.symbol || codeKey || "").trim().toUpperCase();
    const price = parsePosNum(item.price ?? item.lastPrice ?? item.close);
    if (!code || price == null) return;
    const prevClose = parsePosNum(item.prevClose ?? item.previousClose) ?? price;
    const change = item.change != null ? round2(item.change) : round2(price - prevClose);
    const changePct =
      item.changePct != null || item.changePercent != null
        ? round2(item.changePct ?? item.changePercent)
        : prevClose > 0
        ? round2((change / prevClose) * 100)
        : 0;
    const row = {
      code,
      name: String(item.name || code).trim(),
      price: round2(price),
      prevClose: round2(prevClose),
      change,
      changePct,
      open: round2(parsePosNum(item.open) ?? price),
      high: round2(parsePosNum(item.high) ?? price),
      low: round2(parsePosNum(item.low) ?? price),
      volLots: Math.round(Number(item.volLots ?? item.volume ?? 0) || 0),
      time: String(item.time || fetchedAt.slice(11, 19)),
      date: String(item.date || "").replace(/-/g, ""),
      updatedAt: fetchedAt,
      quoteType: "commercial_api",
    };
    if (code === "T00" || code === "^TWII" || code === "IX0001") {
      taiex = { ...row, code: "t00" };
    } else {
      quotes[code] = row;
    }
  };

  if (payload.taiex && typeof payload.taiex === "object") {
    normalizeOne("t00", payload.taiex);
  }
  if (payload.quotes && typeof payload.quotes === "object" && !Array.isArray(payload.quotes)) {
    Object.entries(payload.quotes).forEach(([k, v]) => normalizeOne(k, v));
  } else {
    const arr = Array.isArray(payload) ? payload : Array.isArray(payload.data) ? payload.data : [];
    arr.forEach((item) => normalizeOne("", item));
  }
  return { taiex, quotes };
}

/**
 * Attempts to fetch quotes from configured commercial real-time provider.
 * Safe no-op when no API key / custom URL is set; returns clean error string on failure
 * so caller can seamlessly fall back to public feeds without crashing.
 */
async function fetchCommercialQuotes(codes, fetchedAt) {
  const cfg = getProviderConfig();
  if (!cfg.hasCommercialProvider) {
    return {
      attempted: false,
      ok: false,
      providerName: null,
      taiex: null,
      quotes: {},
      error: null,
      config: cfg,
    };
  }

  try {
    if (cfg.resolvedCommercial === "fugle") {
      const targetCodes = codes.slice(0, 20);
      const syms = ["IX0001", ...targetCodes];
      const settled = await Promise.allSettled(syms.map((s) => fetchFugleSingle(s, cfg._key, fetchedAt)));
      let taiex = null;
      const quotes = {};
      settled.forEach((res, idx) => {
        if (res.status === "fulfilled" && res.value) {
          if (idx === 0) taiex = res.value;
          else quotes[res.value.code] = res.value;
        }
      });
      const ok = Boolean(taiex || Object.keys(quotes).length > 0);
      return {
        attempted: true,
        ok,
        providerName: "Fugle 富果即時行情 API",
        taiex,
        quotes,
        error: ok ? null : "Fugle API 未回傳有效報價（請確認金鑰權限）",
        config: cfg,
      };
    }

    if (cfg.resolvedCommercial === "custom") {
      const { taiex, quotes } = await fetchCustomApiQuotes(codes, cfg._url, cfg._key, fetchedAt);
      const ok = Boolean(taiex || Object.keys(quotes).length > 0);
      return {
        attempted: true,
        ok,
        providerName: "自訂商業即時行情 API",
        taiex,
        quotes,
        error: ok ? null : "自訂行情端點未回傳有效報價",
        config: cfg,
      };
    }
  } catch (err) {
    return {
      attempted: true,
      ok: false,
      providerName: cfg.resolvedCommercial === "fugle" ? "Fugle 即時行情 API" : "自訂即時行情 API",
      taiex: null,
      quotes: {},
      error: err.message || "商業 API 連線失敗",
      config: cfg,
    };
  }

  return {
    attempted: false,
    ok: false,
    providerName: null,
    taiex: null,
    quotes: {},
    error: null,
    config: cfg,
  };
}

module.exports = {
  getProviderConfig,
  fetchCommercialQuotes,
};
