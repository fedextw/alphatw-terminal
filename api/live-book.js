"use strict";

const fs = require("fs");
const path = require("path");
const { pickNewerBook } = require("./_lib/intraday-book");
const { readOverlay } = require("./_lib/intraday-store");

function readFileBook() {
  const candidates = [
    path.join(process.cwd(), "data", "ai_team_book.json"),
    path.join(__dirname, "..", "data", "ai_team_book.json"),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  return null;
}

module.exports = async function handler(_req, res) {
  const fileBook = readFileBook();
  const overlay = await readOverlay();
  const book = pickNewerBook(fileBook, overlay && overlay.book);
  if (!book) {
    res.status(404).json({ ok: false });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(book);
};
