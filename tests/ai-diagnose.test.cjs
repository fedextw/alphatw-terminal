const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");

const script = fs.readFileSync("assets/app.js", "utf8");
const fn = script.slice(script.indexOf("function explainAiError"), script.indexOf("/* ---------- VIEW 5.2"));

test("個股 AI 按鈕不會靜默結束，並會把結果帶到看得見的地方", () => {
  assert.doesNotMatch(fn, /if \(!STATE\.ddData\) return/);
  assert.match(fn, /診斷中…/);
  assert.match(fn, /scrollIntoView/);
  assert.match(fn, /ddAiTopStatus/);
  assert.match(fn, /GEMINI_API_KEY/);
  assert.doesNotMatch(fn, /AIza|sk-|api[_-]?key\s*[:=]\s*["'][^"']+/i);
});
