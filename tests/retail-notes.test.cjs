const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { plainStockLine, rankInstStreaks, rankMarginDrops, marketReading, sectorLabels } = require("../assets/retail-notes.js");

test("個股一句話只用現有數字，不自己發明", () => {
  const line = plainStockLine({
    code: "2330",
    name: "台積電",
    market: "上市",
    revYoY: 12.5,
    pe: 20.2,
    instNetLots: 300,
    price: 100,
    fairValue: 120,
    screenPassed: ["excludeLandmines", "revenueGrowth", "trendUp", "noChase", "profitQuality"],
    riskFlags: [],
  });
  assert.match(line, /月營收比去年同月增加 12.5%/);
  assert.match(line, /本益比 20.2 倍/);
  assert.match(line, /法人買超 300 張/);
  assert.match(line, /低於網站用本益比等算出的合理價/);
  assert.match(line, /優質好股/);
  assert.equal(plainStockLine({ code: "0050", name: "元大台灣50", market: "ETF", yield: 1.2 }), "元大台灣50是指數股票型基金，殖利率 1.20%。");
});

test("法人連續買超至少三天，融資減少用實際張數", () => {
  const history = {
    foreignNet: { 1101: [1, 2, 3], 1102: [5, -1, 2] },
    trustNet: { 1101: [0, 0, 0], 1102: [1, 1, 1] },
  };
  const stocks = [
    { code: "1101", name: "台泥", market: "上市", volLots: 800, marginDiff: -20 },
    { code: "1102", name: "亞泥", market: "上市", volLots: 900, marginDiff: -5 },
    { code: "0050", name: "台灣50", market: "ETF", volLots: 9000, marginDiff: -100 },
  ];
  const streaks = rankInstStreaks(history, stocks, 8);
  assert.deepEqual(streaks.map((row) => row.code), ["1101", "1102"]);
  assert.equal(streaks[0].side, "外資");
  assert.equal(streaks[0].days, 3);
  assert.equal(streaks[1].side, "投信");
  const drops = rankMarginDrops(stocks, 8);
  assert.deepEqual(drops.map((row) => row.code), ["1101", "1102"]);
});

test("盤後一句話會挑出漲最多和跌最多的產業", () => {
  const reading = marketReading({
    taiex: { changePct: -1.2 },
    breadth: { up: 20, down: 80, flat: 0 },
    sectorHeatmap: [
      { sector: "水泥", avgChangePct: -0.4 },
      { sector: "航運", avgChangePct: 1.8 },
      { sector: "鋼鐵", avgChangePct: -2.1 },
    ],
  });
  assert.equal(reading.changePct, -1.2);
  assert.equal(reading.upShare, 20);
  assert.equal(reading.best.sector, "航運");
  assert.equal(reading.worst.sector, "鋼鐵");
  assert.equal(sectorLabels(reading.best, reading.worst).best, "漲最多的產業");
  assert.equal(sectorLabels({ sector: "食品", avgChangePct: -1.5 }, { sector: "半導體", avgChangePct: -6 }).best, "跌得比較少的產業");
});

test("目前的市場檔可以排出法人連續買超和融資減少", () => {
  const history = JSON.parse(fs.readFileSync("data/screen_history.json", "utf8"));
  const stocks = JSON.parse(fs.readFileSync("data/all_stocks.json", "utf8")).stocks;
  const streaks = rankInstStreaks(history, stocks, 8);
  const drops = rankMarginDrops(stocks, 8);
  assert.equal(streaks.length, 8);
  assert.ok(streaks.every((row) => row.days >= 3 && row.name));
  assert.equal(drops.length, 8);
  assert.ok(drops.every((row) => row.marginDiff < 0));
});
