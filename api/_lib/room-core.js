const { randomBytes, scryptSync, timingSafeEqual } = require("crypto");

const COOKIE = "alphatw_room";
const MAX_TEXT = 400;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 72;
const SEND_GAP_MS = 5000;
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;
const USER_RE = /^[A-Za-z0-9_\u4e00-\u9fff]{2,16}$/;
const MESSAGE_ID_RE = /^[0-9]{13}-[a-f0-9]{12}$/;
const SESSION_ID_RE = /^[a-f0-9]{48}$/;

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

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const actual = Buffer.from(parts[2], "hex");
  const expected = scryptSync(String(password), parts[1], 32);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

function userPath(username) {
  return `chat/users/${encodeURIComponent(username)}.json`;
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
  const text = String(value ?? "").replace(/\r\n/g, "\n").replace(/\u0000/g, "").trim();
  if (!text) return { error: "請輸入訊息" };
  if ([...text].length > MAX_TEXT) return { error: `訊息請在 ${MAX_TEXT} 字以內` };
  return { text };
}

function cleanPassword(value) {
  const password = String(value ?? "");
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
    return { error: `密碼請用 ${MIN_PASSWORD} 到 ${MAX_PASSWORD} 個字` };
  }
  return { password };
}

function cleanUsername(value) {
  const username = String(value ?? "").trim();
  if (!USER_RE.test(username)) return { error: "帳號請用 2 到 16 個中文、英數或底線" };
  return { username };
}

function messageId(clock) {
  return `${String(clock()).padStart(13, "0")}-${randomBytes(6).toString("hex")}`;
}

function existsError(error) {
  const message = String(error?.message || "").toLowerCase();
  return error?.code === "exists" || message.includes("already exist");
}

async function wipeRoom(store) {
  const blobs = await store.list("chat/");
  for (const blob of blobs) {
    if (String(blob.pathname || "").startsWith("chat/")) await store.del(blob.pathname);
  }
  return blobs.length;
}

function result(status, body, headers) {
  return { status, body, headers: headers || {} };
}

async function readSession(store, req, clock) {
  const id = readCookie(req, COOKIE);
  if (!SESSION_ID_RE.test(id)) return null;
  const row = await store.getJson(`chat/sessions/${id}.json`);
  if (!row || !row.username || Number(row.expiresAt) <= clock()) return null;
  if (!USER_RE.test(row.username)) return null;
  return { id, username: row.username, admin: row.username === "boss" };
}

async function openSession(store, req, username, clock) {
  const id = randomBytes(24).toString("hex");
  await store.putNew(`chat/sessions/${id}.json`, { username, expiresAt: clock() + SESSION_MS });
  return result(200, { ok: true, authenticated: true, username, admin: username === "boss" }, {
    "Set-Cookie": cookieHeader(id, req, false),
  });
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
  const picked = newer.slice(-80);
  const messages = [];
  for (const id of picked) {
    const row = await store.getJson(`chat/messages/${id}.json`);
    if (!row || typeof row.text !== "string" || typeof row.username !== "string") continue;
    messages.push({
      id,
      username: row.username,
      text: row.text,
      createdAt: row.createdAt,
    });
  }
  return messages;
}

async function handleRoom(req, store, clock = () => Date.now()) {
  if (!originOk(req)) return result(403, { ok: false, error: "請從網站本身操作" });
  const url = new URL(req.url || "/api/room", "http://localhost");
  const method = String(req.method || "GET").toUpperCase();

  if (method === "GET") {
    const session = await readSession(store, req, clock);
    if (!session) {
      const users = await store.list("chat/users/");
      return result(200, { ok: true, authenticated: false, needsSetup: users.length === 0 });
    }
    const messages = await listMessages(store, url.searchParams.get("since") || "");
    return result(200, {
      ok: true,
      authenticated: true,
      username: session.username,
      admin: session.admin,
      messages,
    });
  }

  if (method !== "POST") return result(405, { ok: false, error: "不支援這個操作" });
  const body = readBody(req);
  if (!body || typeof body !== "object") return result(400, { ok: false, error: "內容格式不對" });
  const action = String(body.action || "");

  if (action === "setup") {
    const users = await store.list("chat/users/");
    if (users.length > 0) return result(409, { ok: false, error: "管理員密碼已經設定，請改用登入" });
    const password = cleanPassword(body.password);
    if (password.error) return result(400, { ok: false, error: password.error });
    if (body.password !== body.confirm) return result(400, { ok: false, error: "兩次密碼不一樣" });
    try {
      await store.putNew(userPath("boss"), {
        username: "boss",
        passwordHash: hashPassword(password.password),
        createdAt: new Date(clock()).toISOString(),
      });
    } catch (error) {
      if (existsError(error)) return result(409, { ok: false, error: "管理員密碼已經設定，請改用登入" });
      throw error;
    }
    return openSession(store, req, "boss", clock);
  }

  if (action === "login") {
    const username = cleanUsername(body.username);
    const password = cleanPassword(body.password);
    if (username.error || password.error) return result(401, { ok: false, error: "帳號或密碼不對" });
    const user = await store.getJson(userPath(username.username));
    if (!user || !verifyPassword(password.password, user.passwordHash)) {
      return result(401, { ok: false, error: "帳號或密碼不對" });
    }
    return openSession(store, req, username.username, clock);
  }

  const session = await readSession(store, req, clock);
  if (!session) return result(401, { ok: false, error: "請先登入" });

  if (action === "logout") {
    await store.del(`chat/sessions/${session.id}.json`);
    return result(200, { ok: true, authenticated: false }, { "Set-Cookie": cookieHeader("", req, true) });
  }

  if (action === "send") {
    const cleaned = cleanText(body.text);
    if (cleaned.error) return result(400, { ok: false, error: cleaned.error });
    const recent = (await store.list(`chat/sends/${encodeURIComponent(session.username)}/`))
      .filter((blob) => clock() - new Date(blob.uploadedAt).getTime() < SEND_GAP_MS);
    if (recent.length > 0) return result(429, { ok: false, error: "請稍等幾秒再送" });
    const stamp = messageId(clock);
    const marker = `chat/sends/${encodeURIComponent(session.username)}/${stamp}.json`;
    await store.putNew(marker, { at: clock() });
    const createdAt = new Date(clock()).toISOString();
    await store.putNew(`chat/messages/${stamp}.json`, {
      id: stamp,
      username: session.username,
      text: cleaned.text,
      createdAt,
    });
    return result(200, {
      ok: true,
      message: { id: stamp, username: session.username, text: cleaned.text, createdAt },
    });
  }

  if (action === "delete") {
    if (!session.admin) return result(403, { ok: false, error: "只有管理員可以刪除訊息" });
    const id = String(body.id || "");
    if (!MESSAGE_ID_RE.test(id)) return result(400, { ok: false, error: "找不到這則訊息" });
    await store.del(`chat/messages/${id}.json`);
    return result(200, { ok: true });
  }

  if (action === "createAccount") {
    if (!session.admin) return result(403, { ok: false, error: "只有管理員可以新增帳號" });
    const username = cleanUsername(body.username);
    if (username.error) return result(400, { ok: false, error: username.error });
    if (username.username === "boss") return result(400, { ok: false, error: "管理員帳號已經存在" });
    const password = cleanPassword(body.password);
    if (password.error) return result(400, { ok: false, error: password.error });
    try {
      await store.putNew(userPath(username.username), {
        username: username.username,
        passwordHash: hashPassword(password.password),
        createdAt: new Date(clock()).toISOString(),
      });
    } catch (error) {
      if (existsError(error)) return result(409, { ok: false, error: "這個帳號已經有人使用" });
      throw error;
    }
    return result(200, { ok: true, username: username.username });
  }

  return result(400, { ok: false, error: "不支援這個操作" });
}

module.exports = {
  COOKIE,
  MAX_TEXT,
  SEND_GAP_MS,
  createMemoryStore,
  handleRoom,
  hashPassword,
  verifyPassword,
  wipeRoom,
};
