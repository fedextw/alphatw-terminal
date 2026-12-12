const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { presetTrack } = require("../assets/pick-journal.js");

const src = fs.readFileSync("assets/app.js", "utf8");
function grab(name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name);
  let depth = 0, i = src.indexOf("{", start);
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) break;
  }
  return src.slice(start, i + 1);
}
const ctx = {
  FILTER_BADGE: { revenueGrowth: "營收連增", trendUp: "趨勢向上", instStreak: "法人連買", profitQuality: "獲利穩", noChase: "不追高", excludeLandmines: "排除地雷" },
  fmtNum: (n, d = 2) => Number(n).toFixed(d), fmtInt: (n) => Math.round(Number(n)).toLocaleString("en-US"), fmtPrice: (p) => Number(p).toFixed(2),
};
vm.createContext(ctx);
vm.runInContext(["plainWhy", "bookRiskLine", "bookPeakText"].map(grab).join("\n"), ctx);

test("今日重點的一句理由只用現有數字與已通過條件", () => {
  const a = ctx.plainWhy({ market: "上市", revYoY: 97.01, screenPassed: ["excludeLandmines", "revenueGrowth", "trendUp", "noChase"], riskFlags: ["⚠️ 追高注意"] });
  assert.equal(a.line, "月營收年增 97%、營收連增、趨勢向上、不追高");
  assert.equal(a.warn, "⚠️ 追高注意");
  const b = ctx.plainWhy({ market: "上市", revYoY: -3, screenPassed: [], riskFlags: [] });
  assert.equal(b.line, "綜合評分居前");
  const c = ctx.plainWhy({ market: "上櫃", revYoY: 5.6, pe: 11.6, tags: ["低本益比黑馬"], screenPassed: ["excludeLandmines"] });
  assert.equal(c.line, "月營收年增 5.6%、本益比 11.6 倍");
});

test("持股現價位置：離停損與目標的百分比、已跌破與已到目標", () => {
  const ok = ctx.bookRiskLine({ price: 100, stopPrice: 90, targetPrice: 125 });
  assert.match(ok, /離停損價還有 10\.0%（90\.00）/);
  assert.match(ok, /離目標價還差 25\.0%（125\.00）/);
  assert.doesNotMatch(ok, /book-risk-warn/);
  assert.match(ctx.bookRiskLine({ price: 100, stopPrice: 98, targetPrice: 125 }), /book-risk-warn/);
  assert.match(ctx.bookRiskLine({ price: 89, stopPrice: 90, targetPrice: 125 }), /已低於停損價 90\.00/);
  assert.match(ctx.bookRiskLine({ price: 130, stopPrice: 90, targetPrice: 125 }), /已到目標價 125\.00/);
  assert.equal(ctx.bookRiskLine({ price: null, stopPrice: 90 }), "");
  assert.equal(ctx.bookRiskLine({ price: 100 }), "");
});

test("團隊離最高值回落：只有一個收盤日就寫累積中，不編數字", () => {
  assert.match(ctx.bookPeakText({ equity: 299616, navHistory: [{ equity: 299616 }] }), /累積中/);
  assert.equal(ctx.bookPeakText({ equity: 310000, navHistory: [{ equity: 300000 }, { equity: 310000 }] }), "目前就是最高值");
  assert.equal(ctx.bookPeakText({ equity: 306900, navHistory: [{ equity: 300000 }, { equity: 310000 }, { equity: 306900 }] }), "離最高值（310,000）回落 1.0%");
});

function pick(net, bench) {
  return { outcomes: { d5: { status: "realized", netReturnPct: net, benchmarkGrossReturnPct: bench }, d20: { status: "pending" } } };
}
test("入選後表現：沒存過名單回 null；不到 20 檔標累積中；滿 20 檔才有平均", () => {
  assert.equal(presetTrack(null, "potentialScreen", 20), null);
  const none = presetTrack({ cohorts: [{ groups: { alphaBuy: [] } }] }, "potentialScreen", 20);
  assert.equal(none.listed, 0);
  assert.equal(none.enough, false);
  const few = presetTrack({ cohorts: [{ groups: { potentialScreen: [pick(1, 0), { outcomes: { d5: { status: "pending" } } }] } }] }, "potentialScreen", 20);
  assert.equal(few.enough, false);
  assert.equal(few.listed, 2);
  assert.equal(few.done, 1);
  const rows = Array.from({ length: 20 }, (_, i) => pick(i % 2 ? 2 : -1, 0.5));
  const full = presetTrack({ cohorts: [{ groups: { potentialScreen: rows } }] }, "potentialScreen", 20);
  assert.equal(full.enough, true);
  assert.equal(full.done, 20);
  assert.ok(Math.abs(full.mean - 0.5) < 1e-9);
  assert.ok(Math.abs(full.excess - 0) < 1e-9);
});

test("首頁有兩個入選後表現欄位，且預設隱藏", () => {
  const html = fs.readFileSync("index.html", "utf8");
  assert.match(html, /id="homePotentialTrack"[^>]*hidden/);
  assert.match(html, /id="homeQualityTrack"[^>]*hidden/);
});
