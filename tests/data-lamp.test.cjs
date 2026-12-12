const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../assets/data-lamp.js");

const at = (iso) => new Date(iso + "+08:00");
const dh = (twse, tpex) => ({ tradeDate: twse, sources: { twseQuotes: { dataDate: twse }, tpexQuotes: { dataDate: tpex } } });

test("週末與假日不開盤：沿用最近一個營業日，不誤報過期", () => {
  assert.equal(L.expectedTradeDate(at("2026-12-13T06:30:00")), "2026-12-11"); // 週日
  assert.equal(L.expectedTradeDate(at("2026-12-12T23:00:00")), "2026-12-11"); // 週六晚
  assert.equal(L.expectedTradeDate(at("2026-12-25T20:00:00")), "2026-12-24"); // 休市日
  assert.equal(L.expectedTradeDate(at("2026-12-26T10:00:00")), "2026-12-24"); // 休市後的週六
  assert.equal(L.expectedTradeDate(at("2027-02-11T09:00:00")), "2027-02-01"); // 春節後第一天，前一個營業日是封關日
  assert.equal(L.evaluate(dh("2026-12-11", "2026-12-11"), at("2026-12-13T06:30:00")).ok, true);
});

test("營業日 18:00 以前以前一營業日為準，18:00 以後要當天收盤", () => {
  assert.equal(L.expectedTradeDate(at("2026-12-14T10:00:00")), "2026-12-11");
  assert.equal(L.expectedTradeDate(at("2026-12-14T17:59:00")), "2026-12-11");
  assert.equal(L.expectedTradeDate(at("2026-12-14T18:00:00")), "2026-12-14");
  assert.equal(L.evaluate(dh("2026-12-11", "2026-12-11"), at("2026-12-14T16:00:00")).ok, true);
  const late = L.evaluate(dh("2026-12-11", "2026-12-11"), at("2026-12-14T19:00:00"));
  assert.equal(late.ok, false);
  assert.equal(late.label, "資料過期");
});

test("上市、上櫃只要有一邊落後就亮紅燈；沒有日期時不亮綠燈", () => {
  assert.equal(L.evaluate(dh("2026-12-14", "2026-12-11"), at("2026-12-14T19:00:00")).ok, false);
  assert.equal(L.evaluate(dh("2026-12-14", "2026-12-14"), at("2026-12-14T19:00:00")).ok, true);
  assert.equal(L.evaluate({}, at("2026-12-14T19:00:00")).ok, false);
});
