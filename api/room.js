const { handleRoom } = require("./_lib/room-core");
const { createBlobStore } = require("./_lib/room-blob");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  try {
    const result = await handleRoom(req, createBlobStore());
    if (result.headers) {
      for (const [key, value] of Object.entries(result.headers)) res.setHeader(key, value);
    }
    res.status(result.status).json(result.body);
  } catch {
    res.status(500).json({ ok: false, error: "聊天室暫時無法使用" });
  }
};
