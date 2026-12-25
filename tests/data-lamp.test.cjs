const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../assets/data-lamp.js");

const at = (iso) => new Date(iso + "+08:00");
const dh = (twse, tpex) => ({ tradeDate: twse, sources: { twseQuotes: { dataDate: twse }, tpexQuotes: { dataDate: tpex } } });

test("休市日與週末盤中時段不算開盤，一般交易日 09:00–13:30 仍開盤", () => {
  assert.equal(L.isTradingDay("2026-12-25"), false);
  assert.equal(L.inTradingHours(at("2026-12-25T09:13:00")), false);
  assert.equal(L.inTradingHours(at("2026-12-25T10:00:00")), false);
  assert.equal(L.inTradingHours(at("2026-12-26T10:00:00")), false); // 週六
  assert.equal(L.inTradingHours(at("2026-12-27T10:00:00")), false); // 週日
  assert.equal(L.inTradingHours(at("2026-12-24T09:00:00")), true);
  assert.equal(L.inTradingHours(at("2026-12-24T13:30:00")), true);
  assert.equal(L.inTradingHours(at("2026-12-24T13:31:00")), false);
  assert.equal(L.inTradingHours(at("2026-12-24T08:59:00")), false);
  assert.equal(L.isMarketOpen(at("2026-12-24T13:35:00"), 13 * 60 + 35), true);
  assert.equal(L.isMarketOpen(at("2026-12-25T13:35:00"), 13 * 60 + 35), false);
});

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

test("證交所收盤檔落後、但盤後同步已補滿全市場：以補到的交易日判斷，不誤報過期", () => {
  const synced = { tradeDate: "2026-12-14", totalSecurities: 2330, intradaySyncedCount: 2323,
    sources: { twseQuotes: { dataDate: "2026-12-11" }, tpexQuotes: { dataDate: "2026-12-14" } } };
  assert.equal(L.evaluate(synced, at("2026-12-15T08:20:00")).label, "資料正常");
  assert.equal(L.evaluate(synced, at("2026-12-14T23:30:00")).label, "資料正常");
  // 同步沒補滿、或根本沒同步：仍以來源日期判斷，照樣亮紅燈
  assert.equal(L.evaluate({ ...synced, intradaySyncedCount: 100 }, at("2026-12-15T08:20:00")).label, "資料過期");
  assert.equal(L.evaluate({ ...synced, intradaySyncedCount: 0 }, at("2026-12-15T08:20:00")).label, "資料過期");
  // 整個交易日真的沒更新（tradeDate 也停在 12/11）：照樣亮紅燈
  assert.equal(L.evaluate({ ...synced, tradeDate: "2026-12-11" }, at("2026-12-15T08:20:00")).label, "資料過期");
  // 補到的日期比應有的舊：照樣亮紅燈
  const old = { ...synced, tradeDate: "2026-12-11", sources: { twseQuotes: { dataDate: "2026-12-10" }, tpexQuotes: { dataDate: "2026-12-11" } } };
  assert.equal(L.evaluate(old, at("2026-12-15T08:20:00")).label, "資料過期");
});

test("盤中全市場清單超過 20 分鐘就轉黃，並寫出落後分鐘", () => {
  const stale = L.evaluateFreshness({
    now: at("2026-12-24T10:41:00"),
    fullMarketAt: "2026-12-24 09:41:18 (台灣時間)",
    liveAt: "2026-12-24 10:38:15",
    closeLamp: { ok: true, label: "資料正常" },
  });
  assert.equal(stale.tone, "warn");
  assert.equal(stale.label, "全市場清單落後 59 分鐘");
  const fresh = L.evaluateFreshness({
    now: at("2026-12-24T10:00:00"),
    fullMarketAt: "2026-12-24 09:45:00 (台灣時間)",
    liveAt: "2026-12-24 09:59:10",
    closeLamp: { ok: true, label: "資料正常" },
  });
  assert.equal(fresh.tone, "ok");
  assert.equal(fresh.label, "資料新鮮");
});

test("非盤中不因清單分鐘差轉黃；收盤資料過期仍亮紅燈", () => {
  const after = L.evaluateFreshness({
    now: at("2026-12-24T16:00:00"),
    fullMarketAt: "2026-12-24 09:41:18 (台灣時間)",
    closeLamp: { ok: true, label: "資料正常", title: "ok" },
  });
  assert.equal(after.tone, "ok");
  const expired = L.evaluateFreshness({
    now: at("2026-12-24T19:00:00"),
    fullMarketAt: "2026-12-23 16:30:00 (台灣時間)",
    closeLamp: { ok: false, label: "資料過期", title: "收盤資料還停在舊日" },
  });
  assert.equal(expired.tone, "bad");
  assert.equal(expired.label, "資料過期");
});

test("六個來源日期收成一行短寫", () => {
  assert.equal(
    L.compactSourceDates([
      ["上市", "2026-12-23"],
      ["上櫃", "2026-12-23"],
      ["集保", "2026-12-18"],
      ["月營收", "2026-11"],
      ["季報", "2026Q3"],
      ["法人", "2026-12-23"],
    ]),
    "上市櫃 12/23 · 集保 12/18 · 月營收 11月 · 季報 Q3 · 法人 12/23",
  );
});
