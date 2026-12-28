const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const insights = require(path.join(root, "assets", "study-insights.js"));

test("潛力股／優質好股新進與掉出榜比對（使用真實站上資料，不編造理由）", () => {
  const summary = JSON.parse(fs.readFileSync(path.join(root, "data", "market_summary.json"), "utf8"));
  const journal = JSON.parse(fs.readFileSync(path.join(root, "data", "pick_journal.json"), "utf8"));
  const rawAll = JSON.parse(fs.readFileSync(path.join(root, "data", "all_stocks.json"), "utf8"));
  const allStocks = Array.isArray(rawAll) ? rawAll : rawAll.stocks || [];

  const pot = insights.computeScreenDiff("potential", summary, journal, allStocks);
  assert.ok(pot, "應能比對前後兩期潛力股名單");
  assert.ok(pot.prevDate < pot.currentDate, "前一期日期必須早於當期日期");
  for (const item of pot.added) {
    assert.ok(item.reason.length > 5, "新進榜應有白話入選原因");
    assert.ok(!/YoY|ROE|EPS|MDD|OOS/i.test(item.reason), "白話理由不應出現英文縮寫");
  }
  for (const item of pot.removed) {
    assert.ok(item.reason.includes("暫時退出名單"), "掉出榜應有白話退出原因");
    assert.ok(!/YoY|ROE|EPS|MDD|OOS/i.test(item.reason), "白話理由不應出現英文縮寫");
  }

  const qual = insights.computeScreenDiff("quality", summary, journal, allStocks);
  assert.ok(qual, "應能比對前後兩期優質好股名單");
  assert.equal(qual.label, "優質好股");
});

test("選股名單比對在沒有前期紀錄時回傳 null，不自己拿同一天來比", () => {
  const summary = { screen: { latestPriceDate: "2026-12-18", potential: [{ code: "2330", name: "台積電" }] } };
  const sameDayJournal = { cohorts: [{ sourceTradeDate: "2026-12-18", groups: { potentialScreen: [{ code: "2330", name: "台積電" }] } }] };
  assert.equal(insights.computeScreenDiff("potential", summary, sameDayJournal, []), null);
});

test("AI 團隊本週實戰摘要：真實帳本進出、損益、與大盤差距、最接近停損與目標價", () => {
  const book = JSON.parse(fs.readFileSync(path.join(root, "data", "ai_team_book.json"), "utf8"));
  const w = insights.computeAiTeamWeeklySummary(book);
  assert.ok(w);
  assert.equal(w.asOf, book.asOf);
  assert.equal(w.holdingCount, book.holdings.length);
  assert.equal(w.totalPnl, book.equity - book.startCash);
  assert.ok(Math.abs(w.vsTaiexPct - (book.returnPct - book.taiexReturnPct)) < 1e-9);
  assert.ok(w.closestStop && w.closestStop.code, "有持股時應找出最接近停損價標的");
  assert.ok(w.closestTarget && w.closestTarget.code, "有持股時應找出最接近目標價標的");
});

test("與加權指數對照卡：用真實帳本淨值、報酬與持股損益，不編數字", () => {
  const book = JSON.parse(fs.readFileSync(path.join(root, "data", "ai_team_book.json"), "utf8"));
  const card = insights.computeAiTeamBenchmarkCard(book);
  assert.ok(card);
  assert.equal(card.equity, book.equity);
  assert.equal(card.returnPct, book.returnPct);
  assert.equal(card.taiexReturnPct, book.taiexReturnPct);
  assert.ok(Math.abs(card.vsTaiexPct - (book.returnPct - book.taiexReturnPct)) < 1e-9);
  const ranked = [...book.holdings].sort((a, b) => a.pnl - b.pnl || String(a.code).localeCompare(String(b.code)));
  const worst = ranked.filter((h) => h.pnl < 0).slice(0, 3);
  assert.deepEqual(card.drags.map((h) => h.code), worst.map((h) => h.code));
  const best = [...ranked].reverse().filter((h) => h.pnl > 0).slice(0, 2);
  assert.deepEqual(card.helps.map((h) => h.code), best.map((h) => h.code));
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const script = fs.readFileSync(path.join(root, "assets", "app.js"), "utf8");
  assert.match(script, /與加權指數對照/);
  assert.match(script, /computeAiTeamBenchmarkCard/);
  assert.match(html, /study-insights\.js\?v=20261226-bench1/);
  assert.match(html, /pick-journal\.js\?v=20261226-holiday1/);
});

test("AI 團隊本週實戰摘要：空手與無交易時誠實回傳空值不編數字", () => {
  const emptyBook = {
    asOf: "2026-12-18",
    startCash: 300000,
    equity: 300000,
    returnPct: 0,
    taiexReturnPct: 0,
    holdings: [],
    trades: [],
    navHistory: [],
  };
  const w = insights.computeAiTeamWeeklySummary(emptyBook);
  assert.equal(w.tradeCount, 0);
  assert.equal(w.holdingCount, 0);
  assert.equal(w.closestStop, null);
  assert.equal(w.closestTarget, null);
});

test("未來 48 小時重點事件提醒：只收今天／明天／後天的法說、除權息與月營收法定期限", () => {
  const events = [
    { code: "2330", name: "台積電", type: "法說公告", title: "法人說明會", scheduled: "2027-01-08" },
    { code: "2317", name: "鴻海", type: "除權息", title: "除權息（息）", date: "2027-01-09", scheduled: "2027-01-09", detail: "每股現金 5 元" },
    { code: "2454", name: "聯發科", type: "除權息", title: "除權息（息）", date: "2027-01-12", scheduled: "2027-01-12" },
    { code: "2609", name: "陽明", type: "月營收", period: "2026-11" },
    { code: "2303", name: "聯電", type: "法說公告", title: "已過期", scheduled: "2027-01-07" },
  ];
  const upcoming = insights.collectUpcoming48hEvents(events, "2027-01-08");
  assert.equal(upcoming.length, 3);
  assert.deepEqual(
    upcoming.map((e) => [e.code, e.type, e.whenLabel]),
    [
      ["2330", "法說會", "今天"],
      ["2317", "除權息", "明天"],
      ["2609", "月營收期限", "後天"],
    ]
  );
  // 沒有未來 48 小時事件時回傳空陣列（畫面自動收合）
  assert.deepEqual(insights.collectUpcoming48hEvents(events, "2027-01-20"), []);
});

test("首頁與選股頁掛載節點、腳本順序與 Service Worker 快取清單完整", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  for (const id of ["homeUpcoming48h", "homePotentialDiff", "homeQualityDiff", "screenDiffBox"]) {
    assert.ok(html.includes(`id="${id}"`), `index.html 應包含 #${id}`);
  }
  const idxInsights = html.indexOf("/assets/study-insights.js");
  const idxRadar = html.indexOf("/assets/event-radar.js");
  const idxApp = html.indexOf("/assets/app.js");
  assert.ok(idxInsights > 0 && idxInsights < idxRadar && idxRadar < idxApp, "study-insights.js 必須在 event-radar.js 與 app.js 之前載入");
  assert.ok(sw.includes("/assets/study-insights.js"), "sw.js 應納入 study-insights.js");
});
