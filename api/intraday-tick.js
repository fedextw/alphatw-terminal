"use strict";

const fs = require("fs");
const path = require("path");
const { applyIntradayBook, patchSummary, inSession, pickNewerBook, pickNewerSummary } = require("./_lib/intraday-book");
const { readOverlay, writeOverlay } = require("./_lib/intraday-store");

function readJson(name) {
  const candidates = [
    path.join(process.cwd(), "data", name),
    path.join(__dirname, "..", "data", name),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  return null;
}

function num(value) {
  const parsed = Number(String(value || "").replace(/,/g, ""));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseRow(row) {
  const code = String(row.c || "").trim();
  const price = num(row.z) || num(String(row.b || "").split("_")[0]) || num(row.o);
  if (!code || !price) return null;
  return {
    code,
    price,
    prevClose: num(row.y),
    open: num(row.o),
    high: num(row.h),
    low: num(row.l),
    date: String(row.d || "").trim(),
    time: String(row.t || "").trim(),
  };
}

async function fetchMis(channels) {
  const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(channels.join("|"))}&json=1&delay=0&_=${Date.now()}`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0",
      Referer: "https://mis.twse.com.tw/stock/fibest.jsp",
    },
  });
  if (!resp.ok) throw new Error("行情來源暫時沒有回應");
  const json = await resp.json();
  const map = {};
  let index = null;
  for (const raw of json.msgArray || []) {
    const row = parseRow(raw);
    if (!row) continue;
    if (row.code === "t00") index = row;
    else map[row.code] = row;
  }
  return { map, index };
}

async function serve(res, kind) {
  const overlay = await readOverlay();
  if (kind === "book") {
    const book = pickNewerBook(readJson("ai_team_book.json"), overlay && overlay.book);
    if (!book) {
      res.status(404).json({ ok: false });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(book);
    return;
  }
  const summary = pickNewerSummary(readJson("market_summary.json"), overlay && overlay.summary);
  if (!summary) {
    res.status(404).json({ ok: false });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(summary);
}

module.exports = async function handler(req, res) {
  const kind = String((req.query && req.query.read) || "");
  if (kind === "book" || kind === "summary") {
    await serve(res, kind);
    return;
  }
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ ok: false });
    return;
  }
  const now = new Date();
  if (!inSession(now)) {
    res.status(200).json({ ok: true, skipped: "現在不是台股盤中或收盤後更新時段" });
    return;
  }
  try {
    const overlay = await readOverlay();
    const book = pickNewerBook(readJson("ai_team_book.json"), overlay && overlay.book);
    const summary = pickNewerSummary(readJson("market_summary.json"), overlay && overlay.summary);
    if (!book) {
      res.status(500).json({ ok: false, error: "讀不到模擬組合" });
      return;
    }
    const codes = (book.holdings || []).map((item) => item.code).filter(Boolean);
    const { map, index } = await fetchMis(["tse_t00.tw", ...codes.map((code) => `tse_${code}.tw`)]);
    const marked = applyIntradayBook(book, map, index, now);
    if (!marked.changed) {
      res.status(200).json({ ok: true, skipped: marked.reason || "沒有新報價" });
      return;
    }
    const nextSummary = patchSummary(summary || {}, index, Object.keys(map).length, now);
    await writeOverlay({ savedAt: marked.stamp, book: marked.book, summary: nextSummary });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      ok: true,
      pricedAt: marked.book.pricedAt,
      hour: marked.hour,
      hours: (marked.book.hourlyNav || []).map((row) => row.time),
      equity: marked.book.equity,
      updatedAt: nextSummary.updatedAt,
      taiex: nextSummary.taiex && nextSummary.taiex.price,
    });
  } catch (err) {
    const missing = err && err.code === "NO_BLOB";
    res.status(missing ? 500 : 502).json({ ok: false, error: missing ? "缺少雲端儲存" : "盤中更新沒有寫入" });
  }
};
