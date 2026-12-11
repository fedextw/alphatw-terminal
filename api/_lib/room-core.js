const { createHash, randomBytes, timingSafeEqual } = require("crypto");

const COOKIE = "alphatw_room";
const MAX_TEXT = 400;
const MAX_NICK = 20;
const SEND_GAP_MS = 5000;
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;
const MESSAGE_ID_RE = /^[0-9]{13}-[a-f0-9]{12}$/;
const SESSION_ID_RE = /^[a-f0-9]{48}$/;
const CLIENT_ID_RE = /^[a-f0-9]{16,64}$/;

function createMemoryStore(clock = () => Date.now()) {
  const files = new Map();
  return {
    async putNew(pathname, value) {
      if (files.has(pathname)) {
        const error = new Error("already exists");
        error.code = "exists";
        throw error;
      }
      files.set(pathname, { text: JSON.stringify(value), uploadedAt: new Date(clock()) });
    },
    async getJson(pathname) {
      const row = files.get(pathname);
      return row ? JSON.parse(row.text) : null;
    },
    async list(prefix) {
      const blobs = [];
      for (const [pathname, row] of files) {
        if (pathname.startsWith(prefix)) blobs.push({ pathname, uploadedAt: row.uploadedAt });
      }
      return blobs;
    },
    async del(pathname) {
      files.delete(pathname);
    },
  };
}

function header(req, name) {
  const value = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
  if (Array.isArray(value)) return String(value[0] || "");
  return String(value || "");
}

function readCookie(req, name) {
  for (const part of header(req, "cookie").split(";")) {
    const text = part.trim();
    const eq = text.indexOf("=");
    if (eq === -1) continue;
    if (text.slice(0, eq) === name) return decodeURIComponent(text.slice(eq + 1));
  }
  return "";
}

function cookieHeader(id, req, clear) {
  const secure = header(req, "x-forwarded-proto").includes("https") || Boolean(process.env.VERCEL);
  const parts = [
    `${COOKIE}=${clear ? "" : id}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    clear ? "Max-Age=0" : "Max-Age=1209600",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function originOk(req) {
  if (req.method === "GET" || req.method === "HEAD") return true;
  const host = header(req, "host");
  const origin = header(req, "origin");
  const referer = header(req, "referer") || header(req, "referrer");
  const candidate = origin || referer;
  if (!candidate || !host) return false;
  try {
    return new URL(candidate).host === host;
  } catch {
    return false;
  }
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body) {
    try {
      return JSON.parse(req.body);
    } catch {
      return null;
    }
  }
  return {};
}

function cleanText(value) {
  const text = String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  if (!text) return { error: "請輸入訊息" };
  if ([...text].length > MAX_TEXT) return { error: `訊息請在 ${MAX_TEXT} 字以內` };
  return { text };
}

function cleanNick(value) {
  const nick = String(value ?? "").trim();
  const chars = [...nick];
  if (!chars.length) return { error: "請先設定名稱" };
  if (chars.length > MAX_NICK) return { error: `名稱請在 ${MAX_NICK} 字以內` };
  if (/[\s\u0000-\u001F\u007F]/.test(nick)) return { error: "名稱不能有空白或控制字元" };
  return { nick };
}

function messageId(clock) {
  return `${String(clock()).padStart(13, "0")}-${randomBytes(6).toString("hex")}`;
}

function result(status, body, headers) {
  return { status, body, headers: headers || {} };
}

function adminEnabled() {
  return Boolean(String(process.env.CHAT_ADMIN_PASSWORD || ""));
}

function passwordMatches(given) {
  const expected = String(process.env.CHAT_ADMIN_PASSWORD || "");
  const actual = Buffer.from(String(given ?? ""), "utf8");
  const wanted = Buffer.from(expected, "utf8");
  if (!expected || actual.length !== wanted.length) {
    timingSafeEqual(wanted.length ? wanted : Buffer.from("x"), wanted.length ? wanted : Buffer.from("x"));
    return false;
  }
  return timingSafeEqual(actual, wanted);
}

function clientAddress(req) {
  const forwarded = header(req, "x-forwarded-for").split(",")[0].trim();
  return forwarded || header(req, "x-real-ip") || "unknown";
}

function rateId(label, value) {
  return createHash("sha256").update(`${label}:${value}`).digest("hex").slice(0, 24);
}

async function limited(store, key, clock) {
  const recent = (await store.list(`chat/limits/${key}/`))
    .filter((blob) => clock() - new Date(blob.uploadedAt).getTime() < SEND_GAP_MS);
  return recent.length > 0;
}

async function readAdmin(store, req, clock) {
  const id = readCookie(req, COOKIE);
  if (!SESSION_ID_RE.test(id)) return null;
  const row = await store.getJson(`chat/admin-sessions/${id}.json`);
  if (!row || Number(row.expiresAt) <= clock()) return null;
  return { id };
}

async function listMessages(store, since) {
  const blobs = await store.list("chat/messages/");
  const ids = blobs
    .map((blob) => {
      const match = String(blob.pathname).match(/^chat\/messages\/([0-9]{13}-[a-f0-9]{12})\.json$/);
      return match ? match[1] : "";
    })
    .filter(Boolean)
    .sort();
  const newer = since && MESSAGE_ID_RE.test(since) ? ids.filter((id) => id > since) : ids;
  const messages = [];
  for (const id of newer.slice(-80)) {
    const row = await store.getJson(`chat/messages/${id}.json`);
    const nickname = typeof row?.nickname === "string" ? row.nickname : row?.username;
    if (!row || typeof row.text !== "string" || typeof nickname !== "string") continue;
    messages.push({ id, nickname, text: row.text, createdAt: row.createdAt });
  }
  return messages;
}

async function wipeRoom(store) {
  const blobs = await store.list("chat/");
  for (const blob of blobs) {
    if (String(blob.pathname || "").startsWith("chat/")) await store.del(blob.pathname);
  }
  return blobs.length;
}

async function handleRoom(req, store, clock = () => Date.now()) {
  if (!originOk(req)) return result(403, { ok: false, error: "請從網站本身操作" });
  const url = new URL(req.url || "/api/room", "http://localhost");
  const method = String(req.method || "GET").toUpperCase();

  if (method === "GET") {
    const admin = await readAdmin(store, req, clock);
    return result(200, {
      ok: true,
      messages: await listMessages(store, url.searchParams.get("since") || ""),
      admin: Boolean(admin),
      adminEnabled: adminEnabled(),
    });
  }

  if (method !== "POST") return result(405, { ok: false, error: "不支援這個操作" });
  const body = readBody(req);
  if (!body || typeof body !== "object") return result(400, { ok: false, error: "內容格式不對" });
  const action = String(body.action || "");

  if (action === "adminLogin") {
    if (!adminEnabled()) return result(403, { ok: false, error: "管理員功能未啟用" });
    if (!passwordMatches(body.password)) return result(401, { ok: false, error: "密碼不對" });
    const id = randomBytes(24).toString("hex");
    await store.putNew(`chat/admin-sessions/${id}.json`, { expiresAt: clock() + SESSION_MS });
    return result(200, { ok: true, admin: true }, { "Set-Cookie": cookieHeader(id, req, false) });
  }

  if (action === "adminLogout") {
    const admin = await readAdmin(store, req, clock);
    if (admin) await store.del(`chat/admin-sessions/${admin.id}.json`);
    return result(200, { ok: true, admin: false }, { "Set-Cookie": cookieHeader("", req, true) });
  }

  if (action === "delete") {
    const admin = await readAdmin(store, req, clock);
    if (!admin) return result(403, { ok: false, error: "只有管理員可以刪除訊息" });
    const id = String(body.id || "");
    if (!MESSAGE_ID_RE.test(id)) return result(400, { ok: false, error: "找不到這則訊息" });
    await store.del(`chat/messages/${id}.json`);
    return result(200, { ok: true });
  }

  if (action === "send") {
    const nick = cleanNick(body.nickname);
    if (nick.error) return result(400, { ok: false, error: nick.error });
    const cleaned = cleanText(body.text);
    if (cleaned.error) return result(400, { ok: false, error: cleaned.error });
    const keys = [rateId("ip", clientAddress(req))];
    if (CLIENT_ID_RE.test(String(body.clientId || ""))) keys.push(rateId("client", body.clientId));
    for (const key of keys) {
      if (await limited(store, key, clock)) return result(429, { ok: false, error: "請稍等幾秒再送" });
    }
    const stamp = messageId(clock);
    for (const key of keys) {
      await store.putNew(`chat/limits/${key}/${stamp}.json`, { at: clock() });
    }
    const createdAt = new Date(clock()).toISOString();
    await store.putNew(`chat/messages/${stamp}.json`, {
      id: stamp,
      nickname: nick.nick,
      text: cleaned.text,
      createdAt,
    });
    return result(200, {
      ok: true,
      message: { id: stamp, nickname: nick.nick, text: cleaned.text, createdAt },
    });
  }

  return result(400, { ok: false, error: "不支援這個操作" });
}

module.exports = {
  COOKIE,
  MAX_TEXT,
  MAX_NICK,
  SEND_GAP_MS,
  createMemoryStore,
  handleRoom,
  wipeRoom,
};
