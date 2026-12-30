"use strict";

const { fetchCnyes } = require("./cnyes-quotes");
const { syncTaiexSummary, dayOf } = require("./taiex-summary");

let cache = { until: 0, promise: null };

async function loadVolumes() {
  const volumes = new Map();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2200);
  const yahoo = (async () => {
    try {
      const resp = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/%5ETWII?range=10d&interval=1d", {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
        signal: ctrl.signal,
      });
      if (!resp.ok) return;
      const result = (await resp.json())?.chart?.result?.[0];
      const rows = result?.indicators?.quote?.[0]?.volume || [];
      for (let i = 0; i < (result?.timestamp || []).length; i++) {
        const volume = Number(rows[i]);
        if (Number.isFinite(volume) && volume > 0) {
          const day = new Date((result.timestamp[i] + 8 * 3600) * 1000).toISOString().slice(0, 10);
          volumes.set(day, { volume: Math.round(volume), source: "Yahoo Finance" });
        }
      }
    } catch {}
  })();
  let backup = null;
  const cnyes = fetchCnyes([{ code: "t00" }], 2200).then((data) => {
    const q = data && data.t00;
    if (q && Number(q.volume) > 0) backup = q;
  }).catch(() => {});
  try {
    await Promise.all([yahoo, cnyes]);
  } finally {
    clearTimeout(timer);
  }
  if (backup) {
    const day = dayOf(backup.date);
    if (!volumes.has(day)) volumes.set(day, { volume: Number(backup.volume), source: "鉅亨網（張）" });
  }
  return volumes;
}

async function fillMissingTaiexVolumes(summary) {
  const t = summary && summary.taiex;
  if (!t || !Array.isArray(t.candles)) return summary;
  const recent = t.candles.slice(-5);
  if (!recent.some((c) => c && !(Number(c.volume) > 0))) return summary;
  try {
    if (!cache.promise || Date.now() >= cache.until) {
      const entry = { until: Date.now() + 60 * 1000, promise: loadVolumes() };
      cache = entry;
    }
    const volumes = await cache.promise;
    for (const c of recent) {
      if (!c || Number(c.volume) > 0) continue;
      const found = volumes.get(dayOf(c.time));
      if (found) {
        c.volume = found.volume;
        c.volumeSource = found.source;
      }
    }
    syncTaiexSummary(t);
  } catch (err) {
    console.warn("[intraday-tick] index volume recovery failed:", err.message);
  }
  return summary;
}

module.exports = { fillMissingTaiexVolumes };
