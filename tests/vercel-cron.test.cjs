const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("vercel.json 使用 Vercel 會執行的 crons，而不是 schedules", () => {
  const cfg = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
  assert.equal(cfg.schedules, undefined);
  assert.ok(Array.isArray(cfg.crons));
  const schedules = cfg.crons.map((job) => job.schedule);
  assert.ok(cfg.crons.every((job) => job.path === "/api/intraday-tick"));
  assert.ok(schedules.every((expr) => /^\d{1,2} \d{1,2} \* \* 1-5$/.test(expr)));
  for (let hour = 1; hour <= 5; hour++) {
    for (const minute of [0, 15, 30, 45]) {
      assert.ok(schedules.includes(`${minute} ${hour} * * 1-5`), `${minute} ${hour}`);
    }
  }
  assert.ok(schedules.includes("40 5 * * 1-5"));
});

test("盤中路由會刷新全市場 overlay，並讓 all_stocks 走同一層報價", () => {
  const tick = fs.readFileSync("api/intraday-tick.js", "utf8");
  const middleware = fs.readFileSync("middleware.js", "utf8");
  assert.match(tick, /fetchFullMarketQuotes/);
  assert.match(tick, /kind === "all"/);
  assert.match(middleware, /all_stocks\.json/);
});
