"use strict";

// 免費公開即時行情；證交所與 Yahoo 台灣股市同時異常時作為獨立備援。
const { applyChange } = require("./quote-session");

function num(v) {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}
function pos(v) {
  const n = num(v);
  return n != null && n > 0 ? n : null;
}

function cnyesId(code, otc = false) {
  if (code === "t00") return "TWS:TSE01:INDEX";
  if (code === "o00") return "TWS:OTC01:INDEX";
  return (otc ? "OTC:" : "TWS:") + code + ":STOCK";
}

async function fetchCnyes(items, timeoutMs = 2200) {
  if (!items.length) return {};
  const ids = new Map(items.map((x) => [cnyesId(String(x.code), x.otc), String(x.code)]));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch("https://ws.api.cnyes.com/ws/api/v1/quote/quotes/" + encodeURIComponent([...ids.keys()].join(",")), {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error("鉅亨 HTTP " + resp.status);
    const data = await resp.json();
    if (!data || !Array.isArray(data.data)) throw new Error("鉅亨行情回應格式不正確");
    const out = {};
    for (const row of data.data) {
      if (!row) continue;
      const code = ids.get(row["800013"]) || ids.get(row["0"]);
      if (!code) continue;
      const price = pos(row["6"]);
      let ts = num(row["200007"]);
      if (ts > 1e12) ts /= 1000;
      if (!price || !ts || ts <= 0) continue;
      // 除權息時 21 可能是原始收盤價；價格減去漲跌才是當日參考價。
      const change = num(row["11"]);
      const prev = change != null && price - change > 0
        ? Math.round((price - change) * 100) / 100 : pos(row["21"]);
      if (!prev) continue;
      const d = new Date((ts + 8 * 3600) * 1000).toISOString();
      const index = code === "t00" || code === "o00";
      out[code] = {
        code,
        name: String(row["200009"] || code),
        ...applyChange(price, prev),
        open: pos(row["19"]) || price,
        high: pos(row["12"]) || price,
        low: pos(row["13"]) || price,
        volLots: index ? 0 : Math.max(0, Math.round(num(row["200013"]) || 0)),
        ...(index && pos(row["200013"]) ? { volume: Math.round(pos(row["200013"])) } : {}),
        date: d.slice(0, 10).replace(/-/g, ""),
        time: d.slice(11, 19),
        quoteType: "cnyes",
        quoteSource: "鉅亨網",
        ...(pos(row["200067"]) ? { tradeValue: Math.round(pos(row["200067"]) / 1e8 * 1000) / 1000 } : {}),
      };
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchCnyes };
