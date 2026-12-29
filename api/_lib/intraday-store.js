"use strict";

const OVERLAY = "market/intraday-overlay.json";

function blob() {
  return require("@vercel/blob");
}

async function readOverlay(options = {}) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
  const attempts = options.strict ? 2 : 1;
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const { get } = blob();
      const result = await get(OVERLAY, { access: "private", useCache: false });
      if (!result || result.statusCode === 404) return null;
      if (result.statusCode !== 200 || !result.stream) {
        throw new Error("雲端盤中資料讀取失敗");
      }
      const text = typeof result.stream.text === "function"
        ? await result.stream.text()
        : await new Response(result.stream).text();
      return text ? JSON.parse(text) : null;
    } catch (err) {
      lastError = err;
    }
  }
  if (options.strict) throw lastError;
  return null;
}

async function writeOverlay(payload) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    const error = new Error("缺少雲端儲存，沒有寫入每小時紀錄");
    error.code = "NO_BLOB";
    throw error;
  }
  const { put } = blob();
  await put(OVERLAY, JSON.stringify(payload), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
}

module.exports = { readOverlay, writeOverlay };
