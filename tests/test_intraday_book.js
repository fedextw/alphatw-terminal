"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { pickNewerBook, pickNewerSummary } = require("../api/_lib/intraday-book");

function book(asOf, pricedAt, hours, equity) {
  return {
    asOf,
    lastTradeDate: asOf,
    pricedAt,
    equity,
    holdings: [{ code: "2330" }],
    hourlyNav: hours.map((time) => ({ time, equity })),
  };
}

test("newer ledger date wins even when its quote time is older", () => {
  const file = book("2026-12-16", "2026-12-17 09:53 (台灣時間)", ["2026-12-17 09:00"], 296303);
  const overlay = book("2026-12-15", "2026-12-17 11:20 (台灣時間)", ["2026-12-17 10:00", "2026-12-17 11:00"], 280000);
  const picked = pickNewerBook(file, overlay);
  assert.equal(picked.asOf, "2026-12-16");
  assert.equal(picked.equity, 296303);
  assert.deepEqual(picked.hourlyNav.map((row) => row.time), ["2026-12-17 09:00"]);
  assert.equal(picked.hourlyNav[0].equity, 296303);
});

test("same ledger date uses the later quote time and still keeps the other side's hours", () => {
  const file = book("2026-12-16", "2026-12-17 09:53 (台灣時間)", ["2026-12-17 09:00"], 296303);
  const overlay = book("2026-12-16", "2026-12-17 11:20 (台灣時間)", ["2026-12-17 10:00", "2026-12-17 11:00"], 297100);
  const picked = pickNewerBook(file, overlay);
  assert.equal(picked.equity, 297100);
  assert.equal(picked.pricedAt, "2026-12-17 11:20 (台灣時間)");
  assert.deepEqual(
    picked.hourlyNav.map((row) => row.time),
    ["2026-12-17 09:00", "2026-12-17 10:00", "2026-12-17 11:00"],
  );
});

test("duplicate hours keep the winning book's value", () => {
  const file = book("2026-12-16", "2026-12-17 09:53 (台灣時間)", ["2026-12-17 09:00"], 296303);
  const overlay = book("2026-12-16", "2026-12-17 11:20 (台灣時間)", ["2026-12-17 09:00", "2026-12-17 11:00"], 297100);
  const picked = pickNewerBook(file, overlay);
  const nine = picked.hourlyNav.find((row) => row.time === "2026-12-17 09:00");
  assert.equal(nine.equity, 297100);
  assert.equal(picked.hourlyNav.length, 2);
});

test("newer market trade date wins even when its update time is older", () => {
  const file = { updatedAt: "2026-12-17 09:53 (台灣時間)", dataHealth: { tradeDate: "2026-12-17" }, taiex: { price: 36800 } };
  const overlay = { updatedAt: "2026-12-17 11:40 (台灣時間)", dataHealth: { tradeDate: "2026-12-15" }, taiex: { price: 36000 } };
  const picked = pickNewerSummary(file, overlay);
  assert.equal(picked.dataHealth.tradeDate, "2026-12-17");
  assert.equal(picked.taiex.price, 36800);
});

test("same market trade date keeps the later update", () => {
  const file = { updatedAt: "2026-12-17 09:53 (台灣時間)", dataHealth: { tradeDate: "2026-12-17" }, taiex: { price: 36800 } };
  const overlay = { updatedAt: "2026-12-17 11:40 (台灣時間)", dataHealth: { tradeDate: "2026-12-17" }, taiex: { price: 36950 } };
  const picked = pickNewerSummary(file, overlay);
  assert.equal(picked.taiex.price, 36950);
});
