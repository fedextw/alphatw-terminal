const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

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

const ctx = {};
vm.createContext(ctx);
vm.runInContext(["quoteStampMs", "isOlderQuoteStamp"].map(grab).join("\n"), ctx);

test("前端判定較舊成交時間不可覆蓋較新畫面", () => {
  const newer = ctx.quoteStampMs({ date: "20261224", time: "09:26:00" });
  assert.equal(ctx.isOlderQuoteStamp({ date: "20261224", time: "09:04:00" }, newer), true);
  assert.equal(ctx.isOlderQuoteStamp({ date: "20261223", time: "13:33:00" }, newer), true);
  assert.equal(ctx.isOlderQuoteStamp({ date: "20261224", time: "09:26:00" }, newer), false);
  assert.equal(ctx.isOlderQuoteStamp({ date: "20261224", time: "09:27:00" }, newer), false);
});

test("即時更新與快照重載都走單調合併", () => {
  assert.match(src, /function isOlderQuoteStamp/);
  assert.match(src, /if \(STATE\.lastLivePayload\) applyLiveQuotesPayload\(STATE\.lastLivePayload\)/);
  assert.match(src, /STATE\.allStocksUpdatedAt/);
  assert.match(src, /existing\._livePatched/);
  assert.match(src, /這次報價比已寫入的盤中快照更舊|isOlderQuoteStamp\(quote, item\._quoteStamp\)/);
});
