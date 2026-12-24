const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("vercel.json 使用 Vercel 會執行的 crons，而不是 schedules", () => {
  const cfg = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
  assert.equal(cfg.schedules, undefined);
  assert.ok(Array.isArray(cfg.crons));
  assert.equal(cfg.crons.length, 2);
  assert.deepEqual(cfg.crons[0], { path: "/api/intraday-tick", schedule: "*/15 1-5 * * 1-5" });
  assert.deepEqual(cfg.crons[1], { path: "/api/intraday-tick", schedule: "40 5 * * 1-5" });
});

test("盤中路由會刷新全市場 overlay，並讓 all_stocks 走同一層報價", () => {
  const tick = fs.readFileSync("api/intraday-tick.js", "utf8");
  const middleware = fs.readFileSync("middleware.js", "utf8");
  assert.match(tick, /fetchFullMarketQuotes/);
  assert.match(tick, /kind === "all"/);
  assert.match(middleware, /all_stocks\.json/);
});
