const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { createMemoryStore, handleRoom, wipeRoom } = require("../api/_lib/room-core");

function request(method, body, cookie, extra = {}) {
  return {
    method,
    url: extra.url || "/api/room",
    headers: {
      host: "localhost:8765",
      origin: "http://localhost:8765",
      cookie: cookie || "",
      "x-forwarded-for": extra.ip || "203.0.113.10",
      ...extra.headers,
    },
    body,
  };
}

function cookieFrom(result) {
  const raw = result.headers["Set-Cookie"] || "";
  const match = raw.match(/alphatw_room=([^;]*)/);
  return match ? `alphatw_room=${match[1]}` : "";
}

test("沒設名稱也能看訊息，發言前才要求名稱", async () => {
  const store = createMemoryStore();
  const clock = () => 1_700_000_000_000;
  const guest = await handleRoom(request("GET"), store, clock);
  assert.equal(guest.body.ok, true);
  assert.deepEqual(guest.body.messages, []);
  assert.equal(guest.body.needsSetup, undefined);
  assert.equal(guest.body.admin, false);

  const missing = await handleRoom(request("POST", {
    action: "send",
    nickname: "   ",
    text: "嗨",
    clientId: "a".repeat(32),
  }), store, clock);
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, "請先設定名稱");

  const sent = await handleRoom(request("POST", {
    action: "send",
    nickname: "  小明  ",
    text: "<script>alert(1)</script>",
    clientId: "a".repeat(32),
  }), store, clock);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.message.nickname, "小明");
  assert.equal(sent.body.message.text, "<script>alert(1)</script>");
  assert.equal(JSON.stringify(sent.body).includes("blob.vercel-storage.com"), false);

  const visible = await handleRoom(request("GET"), store, clock);
  assert.equal(visible.body.messages[0].nickname, "小明");
  assert.equal(visible.body.messages[0].text.includes("<script>"), true);
});

test("名稱支援中文，限制 1 到 20 字，擋掉空白和控制字元", async () => {
  const store = createMemoryStore();
  let now = 1_700_000_000_000;
  const clock = () => now;
  const memory = createMemoryStore(clock);
  const send = (nickname, ip) => handleRoom(request("POST", {
    action: "send",
    nickname,
    text: "在",
    clientId: "b".repeat(32),
  }, "", { ip }), memory, clock);

  assert.equal((await send("台", "203.0.113.1")).status, 200);
  now += 5000;
  assert.equal((await send("一二三四五六七八九十一二三四五六七八九十", "203.0.113.2")).status, 200);
  now += 5000;
  assert.equal((await send("一二三四五六七八九十一二三四五六七八九十一", "203.0.113.3")).status, 400);
  now += 5000;
  assert.equal((await send("小 明", "203.0.113.4")).status, 400);
  now += 5000;
  assert.equal((await send("小\u0001明", "203.0.113.5")).status, 400);
  assert.equal((await handleRoom(request("POST", { action: "setup", password: "x" }), store, clock)).status, 400);
});

test("同一位址 5 秒內只能發一則，不同位址可以同時留著", async () => {
  let now = 1_700_000_000_000;
  const clock = () => now;
  const store = createMemoryStore(clock);
  const send = (ip, clientId, text) => handleRoom(request("POST", {
    action: "send",
    nickname: "訪客",
    text,
    clientId,
  }, "", { ip }), store, clock);

  assert.equal((await send("198.51.100.8", "c".repeat(32), "第一則")).status, 200);
  assert.equal((await send("198.51.100.8", "d".repeat(32), "太快")).status, 429);
  now += 5000;
  const [left, right] = await Promise.all([
    send("198.51.100.9", "e".repeat(32), "甲"),
    send("198.51.100.10", "f".repeat(32), "乙"),
  ]);
  assert.deepEqual([left.status, right.status], [200, 200]);
  const long = await handleRoom(request("POST", {
    action: "send",
    nickname: "訪客",
    text: "字".repeat(401),
    clientId: "g".repeat(32),
  }, "", { ip: "198.51.100.11" }), store, clock);
  assert.equal(long.status, 400);
  const saved = [];
  for (const blob of await store.list("chat/messages/")) saved.push((await store.getJson(blob.pathname)).text);
  assert.ok(saved.includes("第一則"));
  assert.ok(saved.includes("甲"));
  assert.ok(saved.includes("乙"));
  assert.equal(saved.includes("太快"), false);
});

test("沒有管理員環境變數就不能刪，設了變數才看得到刪除權限", async () => {
  let now = 1_700_000_000_000;
  const clock = () => now;
  const store = createMemoryStore(clock);
  const previous = process.env.CHAT_ADMIN_PASSWORD;
  delete process.env.CHAT_ADMIN_PASSWORD;
  try {
    const sent = await handleRoom(request("POST", {
      action: "send",
      nickname: "路人",
      text: "留著",
      clientId: "h".repeat(32),
    }), store, clock);
    const blocked = await handleRoom(request("POST", { action: "adminLogin", password: "anything" }), store, clock);
    assert.equal(blocked.status, 403);
    assert.equal(JSON.stringify(blocked.body).includes("anything"), false);
    const denied = await handleRoom(request("POST", { action: "delete", id: sent.body.message.id }), store, clock);
    assert.equal(denied.status, 403);

    process.env.CHAT_ADMIN_PASSWORD = "unit-admin-secret";
    const wrong = await handleRoom(request("POST", { action: "adminLogin", password: "nope" }), store, clock);
    assert.equal(wrong.status, 401);
    const login = await handleRoom(request("POST", {
      action: "adminLogin",
      password: process.env.CHAT_ADMIN_PASSWORD,
    }), store, clock);
    assert.equal(login.status, 200);
    assert.equal(JSON.stringify(login).includes(process.env.CHAT_ADMIN_PASSWORD), false);
    const removed = await handleRoom(request("POST", {
      action: "delete",
      id: sent.body.message.id,
    }, cookieFrom(login)), store, clock);
    assert.equal(removed.status, 200);
    const left = await handleRoom(request("GET"), store, clock);
    assert.equal(left.body.messages.length, 0);
  } finally {
    if (previous === undefined) delete process.env.CHAT_ADMIN_PASSWORD;
    else process.env.CHAT_ADMIN_PASSWORD = previous;
  }
});

test("畫面用純文字，儲存維持私有，每日流程沒有聊天室", () => {
  const client = fs.readFileSync("assets/room.js", "utf8");
  const blob = fs.readFileSync("api/_lib/room-blob.js", "utf8");
  const html = fs.readFileSync("index.html", "utf8");
  const workflow = fs.readFileSync(".github/workflows/update.yml", "utf8");
  assert.equal(client.includes("innerHTML"), false);
  assert.match(client, /textContent = message\.text/);
  assert.match(client, /localStorage/);
  assert.match(client, /管理員登入/);
  assert.equal(client.includes("幫別人開帳號"), false);
  assert.equal(client.includes("設定密碼並進入"), false);
  assert.match(blob, /access: "private"/);
  assert.equal(blob.includes('access: "public"'), false);
  assert.equal(workflow.includes("room"), false);
  const alpha = html.slice(html.indexOf('id="view-aiteam"'), html.indexOf('id="view-journal"'));
  assert.equal(alpha.includes("room-widget"), false);
  assert.equal(wipeRoom.length, 1);
});
