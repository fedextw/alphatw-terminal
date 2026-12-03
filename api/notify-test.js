// Live tests are intentionally unavailable until an authenticated admin tool exists.
module.exports = async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  return res.status(410).json({
    ok: false,
    error: "公開頁面已停用 Telegram 實發測試。請在 GitHub Actions 執行早報預演，不會發出訊息。"
  });
};
