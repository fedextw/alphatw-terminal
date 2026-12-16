"use strict";

const fs = require("fs");
const path = require("path");
const { pickNewerSummary } = require("./_lib/intraday-book");
const { readOverlay } = require("./_lib/intraday-store");

function readFileSummary() {
  const candidates = [
    path.join(process.cwd(), "data", "market_summary.json"),
    path.join(__dirname, "..", "data", "market_summary.json"),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  return null;
}

module.exports = async function handler(_req, res) {
  const fileSummary = readFileSummary();
  const overlay = await readOverlay();
  const summary = pickNewerSummary(fileSummary, overlay && overlay.summary);
  if (!summary) {
    res.status(404).json({ ok: false });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(summary);
};
