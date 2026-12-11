function createBlobStore() {
  const { del, get, list, put } = require("@vercel/blob");

  async function readText(stream) {
    if (!stream) return "";
    if (typeof stream.text === "function") return stream.text();
    const response = new Response(stream);
    return response.text();
  }

  return {
    async putNew(pathname, value) {
      await put(pathname, JSON.stringify(value), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: "application/json",
        cacheControlMaxAge: 60,
      });
    },
    async getJson(pathname) {
      const result = await get(pathname, { access: "private", useCache: false });
      if (!result || result.statusCode !== 200 || !result.stream) return null;
      const text = await readText(result.stream);
      return text ? JSON.parse(text) : null;
    },
    async list(prefix) {
      const blobs = [];
      let cursor;
      do {
        const page = await list({ prefix, cursor, limit: 1000 });
        for (const blob of page.blobs || []) {
          blobs.push({ pathname: blob.pathname, uploadedAt: new Date(blob.uploadedAt) });
        }
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return blobs;
    },
    async del(pathname) {
      if (!String(pathname).startsWith("chat/")) return;
      await del(pathname);
    },
  };
}

module.exports = { createBlobStore };
