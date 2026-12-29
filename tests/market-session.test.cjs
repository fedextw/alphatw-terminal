const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const quotes = require("../api/quotes");

const at = (iso) => new Date(iso + "+08:00");

test("quotes API：休市日與週末 isMarketOpen 為 false，一般交易日盤中為 true", () => {
  assert.equal(typeof quotes.isTaiwanMarketOpenNow, "function");
  assert.equal(quotes.isTaiwanMarketOpenNow(at("2026-12-25T09:13:00")), false);
  assert.equal(quotes.isTaiwanMarketOpenNow(at("2026-12-25T13:35:00")), false);
  assert.equal(quotes.isTaiwanMarketOpenNow(at("2026-12-26T10:00:00")), false);
  assert.equal(quotes.isTaiwanMarketOpenNow(at("2026-12-27T10:00:00")), false);
  assert.equal(quotes.isTaiwanMarketOpenNow(at("2026-12-24T09:00:00")), true);
  assert.equal(quotes.isTaiwanMarketOpenNow(at("2026-12-24T13:35:00")), true);
  assert.equal(quotes.isTaiwanMarketOpenNow(at("2026-12-24T13:36:00")), false);
  assert.equal(quotes.isTaiwanMarketOpenNow(at("2026-12-24T08:59:00")), false);
});

test("頁首與研究報價時段改走資料燈休市清單", () => {
  const script = fs.readFileSync("assets/app.js", "utf8");
  const html = fs.readFileSync("index.html", "utf8");
  assert.match(script, /AlphaTWLamp\.inTradingHours/);
  assert.match(script, /台股休市中（最新收盤結算）/);
  assert.match(html, /data-lamp\.js\?v=20261229-intraday2/);
  assert.match(html, /app\.js\?v=20261229-intraday2/);
});
