import json
import os
import sys
import requests

SITE_URL = os.environ.get("ALPHATW_SITE_URL", "https://alphatw-terminal.vercel.app/")


def load_summary(path="data/market_summary.json"):
    if not os.path.exists(path):
        print(f"[SKIP] {path} not found, skipping notification.")
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def build_message(summary):
    updated_at = summary.get("updatedAt", "--")
    taiex = summary.get("taiex", {})
    breadth = summary.get("breadth", {})
    picks = (summary.get("smartMoneyPicks") or [])[:5]
    if not picks:
        return None

    tx_price = taiex.get("price", 0)
    tx_pct = taiex.get("changePct", 0)
    tx_sign = "+" if tx_pct >= 0 else ""

    lines = [
        "🎯 【AlphaTW 大戶與主力提前佈局雷達】Top 5 異動快報",
        f"🕒 更新時間：{updated_at}",
        f"📊 加權指數：{tx_price:,.2f} ({tx_sign}{tx_pct:.2f}%)｜上漲 {breadth.get('up', 0)} / 下跌 {breadth.get('down', 0)}",
        "────────────────────",
    ]

    for idx, s in enumerate(picks, 1):
        chg_sign = "+" if s.get("changePct", 0) >= 0 else ""
        r20_sign = "+" if s.get("ret20d", 0) >= 0 else ""
        inst_sign = "+" if s.get("instNetLots", 0) >= 0 else ""
        mrg_sign = "+" if s.get("marginDiff", 0) >= 0 else ""
        signals = " / ".join(s.get("chipSignals", [])[:3]) or "主力低檔卡位"
        lines.append(
            f"{idx}. {s['code']} {s['name']}（{s['market']}·{s['sector']}）\n"
            f"   現價 {s['price']} ({chg_sign}{s['changePct']:.2f}%)｜20日 {r20_sign}{s.get('ret20d', 0):.1f}%（{s.get('stage', '低位階')}）\n"
            f"   400張大戶 {s.get('major400Pct', 0):.1f}%｜三大法人 {inst_sign}{s.get('instNetLots', 0):,}張｜融資 {mrg_sign}{s.get('marginDiff', 0):,}張\n"
            f"   卡位區間：{s.get('entryZone', '--')}｜評分 {s.get('smartMoneyScore', 0)}｜訊號：{signals}"
        )

    lines.append("────────────────────")
    lines.append(f"🔗 查看完整 30 檔與即時 K 線診斷：{SITE_URL}")
    return "\n".join(lines)


def send_telegram(token, chat_id, text):
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    resp = requests.post(
        url,
        json={
            "chat_id": chat_id,
            "text": text,
            "disable_web_page_preview": True,
        },
        timeout=15,
    )
    resp.raise_for_status()
    print("[OK] Telegram push notification sent.")


def send_discord(webhook_url, text):
    resp = requests.post(
        webhook_url,
        json={"content": text[:1990]},
        timeout=15,
    )
    resp.raise_for_status()
    print("[OK] Discord webhook notification sent.")


def main():
    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    discord_url = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()

    if not ((tg_token and tg_chat) or discord_url):
        print("[SKIP] Neither TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID nor DISCORD_WEBHOOK_URL is configured. Skipping push notification.")
        return 0

    summary = load_summary()
    if not summary:
        return 0

    text = build_message(summary)
    if not text:
        print("[SKIP] No smartMoneyPicks available to notify.")
        return 0

    if tg_token and tg_chat:
        try:
            send_telegram(tg_token, tg_chat, text)
        except Exception as e:
            print(f"[WARN] Telegram notification failed (non-fatal): {e}")

    if discord_url:
        try:
            send_discord(discord_url, text)
        except Exception as e:
            print(f"[WARN] Discord notification failed (non-fatal): {e}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
