function hasAllPassed(stock, keys) {
  const passed = stock.screenPassed || [];
  return keys.every((key) => passed.includes(key));
}

const POTENTIAL_KEYS = ["excludeLandmines", "revenueGrowth", "trendUp", "noChase", "instStreak"];
const QUALITY_KEYS = ["excludeLandmines", "revenueGrowth", "trendUp", "noChase", "profitQuality"];

function plainStockLine(stock) {
  if (!stock || !stock.code) return "這檔股票的公開數據還不夠寫成一句結論。";
  const name = stock.name || stock.code;
  if (stock.market === "ETF") {
    const yieldText = Number(stock.yield) > 0 ? `，殖利率 ${Number(stock.yield).toFixed(2)}%` : "";
    return `${name}是指數股票型基金${yieldText}。`;
  }
  const bits = [];
  const flags = (stock.riskFlags || []).map(String);
  if (flags.some((flag) => flag.includes("處置") || flag.includes("全額交割"))) bits.push("交易受限，先不要當一般股票看");
  else if (flags.some((flag) => flag.includes("注意"))) bits.push("在注意股名單裡");
  const revenue = Number(stock.revYoY);
  if (Number.isFinite(revenue) && revenue !== 0) {
    bits.push(revenue > 0
      ? `月營收比去年同月增加 ${revenue.toFixed(1)}%`
      : `月營收比去年同月減少 ${Math.abs(revenue).toFixed(1)}%`);
  }
  const pe = Number(stock.pe);
  if (pe > 0) bits.push(`本益比 ${pe.toFixed(1)} 倍`);
  const inst = Number(stock.instNetLots);
  if (inst > 0) bits.push(`當天法人買超 ${Math.round(inst)} 張`);
  else if (inst < 0) bits.push(`當天法人賣超 ${Math.abs(Math.round(inst))} 張`);
  const price = Number(stock.price);
  const fair = Number(stock.fairValue);
  if (price > 0 && fair > 0) {
    if (price < fair * 0.98) bits.push("股價低於網站用本益比等算出的合理價");
    else if (price > fair * 1.05) bits.push("股價高於網站用本益比等算出的合理價");
    else bits.push("股價靠近網站用本益比等算出的合理價");
  }
  if (hasAllPassed(stock, POTENTIAL_KEYS) && hasAllPassed(stock, QUALITY_KEYS)) bits.push("同時符合潛力股和優質好股的條件");
  else if (hasAllPassed(stock, POTENTIAL_KEYS)) bits.push("符合潛力股的條件");
  else if (hasAllPassed(stock, QUALITY_KEYS)) bits.push("符合優質好股的條件");
  if (!bits.length) return `${name}的公開數據還不夠寫成一句結論。`;
  return `${name}：${bits.join("，")}。`;
}

function positiveRun(values) {
  let count = 0;
  const series = values || [];
  for (let index = series.length - 1; index >= 0; index -= 1) {
    const value = series[index];
    if (value == null || !(Number(value) > 0)) break;
    count += 1;
  }
  return count;
}

function rankInstStreaks(history, stocks, limit = 8) {
  const byCode = new Map((stocks || []).map((stock) => [String(stock.code), stock]));
  const foreign = (history && history.foreignNet) || {};
  const trust = (history && history.trustNet) || {};
  const rows = [];
  for (const code of new Set([...Object.keys(foreign), ...Object.keys(trust)])) {
    const stock = byCode.get(code);
    if (!stock || stock.market === "ETF") continue;
    const foreignDays = positiveRun(foreign[code]);
    const trustDays = positiveRun(trust[code]);
    const days = Math.max(foreignDays, trustDays);
    if (days < 3) continue;
    const useForeign = foreignDays >= trustDays;
    const series = useForeign ? foreign[code] || [] : trust[code] || [];
    rows.push({
      code,
      name: stock.name || code,
      price: stock.price,
      changePct: stock.changePct,
      days,
      side: useForeign ? "外資" : "投信",
      latestLots: series.length ? series[series.length - 1] : null,
    });
  }
  rows.sort((a, b) => b.days - a.days || Math.abs(b.latestLots || 0) - Math.abs(a.latestLots || 0) || a.code.localeCompare(b.code));
  return rows.slice(0, limit);
}

function rankMarginDrops(stocks, limit = 8) {
  return (stocks || [])
    .filter((stock) => stock.market !== "ETF" && Number(stock.marginDiff) < 0 && Number(stock.volLots) >= 500)
    .map((stock) => ({
      code: stock.code,
      name: stock.name || stock.code,
      marginDiff: Number(stock.marginDiff),
      price: stock.price,
      changePct: stock.changePct,
    }))
    .sort((a, b) => a.marginDiff - b.marginDiff || a.code.localeCompare(b.code))
    .slice(0, limit);
}

function sectorLabels(best, worst) {
  if (!best || !worst || best.sector === worst.sector) return null;
  return {
    best: Number(best.avgChangePct) >= 0 ? "漲最多的產業" : "跌得比較少的產業",
    worst: Number(worst.avgChangePct) <= 0 ? "跌最多的產業" : "漲得比較少的產業",
  };
}

function marketReading(summary) {
  const breadth = summary?.breadth || {};
  const denom = (Number(breadth.up) || 0) + (Number(breadth.down) || 0) + (Number(breadth.flat) || 0);
  const heat = (summary?.sectorHeatmap || []).filter((item) => Number.isFinite(Number(item.avgChangePct)));
  let best = null;
  let worst = null;
  for (const item of heat) {
    if (!best || Number(item.avgChangePct) > Number(best.avgChangePct)) best = item;
    if (!worst || Number(item.avgChangePct) < Number(worst.avgChangePct)) worst = item;
  }
  if (best && worst && best.sector === worst.sector) worst = null;
  const pct = Number(summary?.taiex?.changePct);
  return {
    changePct: Number.isFinite(pct) ? pct : null,
    upShare: denom ? Math.round((100 * (Number(breadth.up) || 0)) / denom) : null,
    best: best && worst ? best : best,
    worst,
  };
}

const RetailNotes = { plainStockLine, rankInstStreaks, rankMarginDrops, marketReading, sectorLabels };
if (typeof window !== "undefined") window.RetailNotes = RetailNotes;
if (typeof module !== "undefined" && module.exports) module.exports = RetailNotes;
