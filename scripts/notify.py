import argparse
import json
import os
import sys
from datetime import datetime, timezone, timedelta
import requests

TW_TZ = timezone(timedelta(hours=8))
SITE_URL = os.environ.get("ALPHATW_SITE_URL", "https://alphatw-terminal.vercel.app/")


def load_summary(path="data/market_summary.json"):
    if not os.path.exists(path):
        print(f"[SKIP] {path} not found.")
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def detect_phase(now_tw=None):
    now_tw = now_tw or datetime.now(TW_TZ)
    hm = now_tw.hour * 100 + now_tw.minute
    if 730 <= hm <= 859:
        return "morning"
    if 900 <= hm <= 1335:
        return "intraday"
    return "close"


def signed(val, fmt=".2f", suffix="%"):
    n = float(val or 0)
    sign = "+" if n > 0 else ""
    return f"{sign}{n:{fmt}}{suffix}"


def build_morning_brief(summary):
    updated_at = summary.get("updatedAt", "--")
    g_map = {g["symbol"]: g for g in (summary.get("globalMarkets") or [])}
    us_chain = summary.get("usSupplyChain") or {}
    adr = us_chain.get("tsmAdr") or {}
    leaders = us_chain.get("usLeaders") or []
    themes = us_chain.get("themes") or []

    lines = [
        "☀️ 【AlphaTW 晨間開盤戰報】台美股連動風向",
        f"🕒 同步時間：{updated_at}",
        "━━━━━━━━━━━━━━━━━━━━",
        "🌐 隔夜美股三大指標：",
    ]
    for sym, label in (("^GSPC", "S&P 500"), ("^IXIC", "那斯達克"), ("^SOX", "費城半導體")):
        if sym in g_map:
            q = g_map[sym]
            lines.append(f"  • {label}：{q['price']:,.2f} ({signed(q['changePct'])})")

    if adr.get("usdPrice"):
        lines.append("")
        lines.append("🇹🇼 台積電 ADR 先行指標：")
        lines.append(
            f"  • TSM ADR：${adr['usdPrice']:.2f} ({signed(adr['changePct'])})｜USD/TWD {adr.get('usdTwd', 0):.2f}"
        )
        lines.append(
            f"  • 折合台股：{adr.get('twEquivPrice', 0):,.1f} 元 vs 現貨 {adr.get('tw2330Price', 0):,.1f} 元（溢價 {signed(adr.get('premiumPct'))}）"
        )

    if leaders:
        top_us = "｜".join(f"{u['symbol']} {signed(u['changePct'], '.1f')}" for u in leaders[:5])
        lines.append(f"  • 科技權值：{top_us}")

    if themes:
        lines.append("")
        lines.append("🔥 今日台股強勢連動題材：")
        for th in themes[:3]:
            stocks_str = "、".join(f"{s['code']}{s['name']}" for s in (th.get("stocks") or [])[:3])
            lines.append(
                f"  • 【{th['name']}】{th['direction']}（美股鏈 {signed(th['usAvgPct'], '.1f')}）→ 關注：{stocks_str}"
            )

    lines.append("━━━━━━━━━━━━━━━━━━━━")
    lines.append(f"🔗 進入 AlphaTW Pro Max 戰情室：{SITE_URL}")
    return "\n".join(lines)


def build_intraday_ignition(summary):
    ignitions = summary.get("ignitionPicks") or []
    if not ignitions:
        return None
    updated_at = summary.get("updatedAt", "--")
    lines = [
        "⚡ 【AlphaTW 盤中主力點火快訊】爆量突破偵測",
        f"🕒 偵測時間：{updated_at}",
        "━━━━━━━━━━━━━━━━━━━━",
    ]
    for idx, s in enumerate(ignitions[:5], 1):
        lines.append(
            f"{idx}. {s['code']} {s['name']}（{s['market']}·{s['sector']}）\n"
            f"   現價 {s['price']} ({signed(s['changePct'])})｜量比 🔥 {s.get('volRatio', 0):.1f}x｜成交 {s.get('volLots', 0):,} 張\n"
            f"   評分 {s.get('totalScore', 0)}｜建議區間 {s.get('buyZone', '--')}｜目標 {s.get('targetPrice', '--')}"
        )
    lines.append("━━━━━━━━━━━━━━━━━━━━")
    lines.append(f"🔗 立即查看即時 K 線與 AI 診斷：{SITE_URL}")
    return "\n".join(lines)


def build_close_daily_report(summary):
    updated_at = summary.get("updatedAt", "--")
    taiex = summary.get("taiex") or {}
    breadth = summary.get("breadth") or {}
    smart = (summary.get("smartMoneyPicks") or [])[:5]
    gems = ((summary.get("picks") or {}).get("hiddenGems") or [])[:5]
    if not smart and not gems:
        return None

    lines = [
        "🌙 【AlphaTW 盤後大戶提前佈局 & 資優選股日報】",
        f"🕒 更新時間：{updated_at}",
        f"📊 加權指數：{taiex.get('price', 0):,.2f} ({signed(taiex.get('changePct'))})｜上漲 {breadth.get('up', 0)} / 下跌 {breadth.get('down', 0)}",
        "━━━━━━━━━━━━━━━━━━━━",
        "🎯 【Top 5 大戶提前佈局雷達】（近20日漲幅 ≤ 10%）",
    ]
    for idx, s in enumerate(smart, 1):
        inst_s = f"+{s.get('instNetLots', 0):,}" if s.get("instNetLots", 0) > 0 else f"{s.get('instNetLots', 0):,}"
        mrg_s = f"+{s.get('marginDiff', 0):,}" if s.get("marginDiff", 0) > 0 else f"{s.get('marginDiff', 0):,}"
        lines.append(
            f"{idx}. {s['code']} {s['name']}｜現價 {s['price']} ({signed(s['changePct'])})\n"
            f"   大戶 {s.get('major400Pct', 0):.1f}%｜法人 {inst_s}張｜融資 {mrg_s}張\n"
            f"   買進 {s.get('entryZone', '--')}｜目標 {s.get('targetPrice', '--')}｜停損 {s.get('stopLoss', '--')}"
        )

    lines.append("")
    lines.append("💎 【Top 5 潛在資優黑馬股】（高營收成長＋合理 PE）")
    for idx, s in enumerate(gems, 1):
        lines.append(
            f"{idx}. {s['code']} {s['name']}｜現價 {s['price']}｜YoY {signed(s.get('revYoY'), '.1f')}｜PE {s.get('pe', 0):.1f}x\n"
            f"   買進 {s.get('buyZone', '--')}｜目標 {s.get('targetPrice', '--')}｜停損 {s.get('stopLoss', '--')}"
        )

    lines.append("━━━━━━━━━━━━━━━━━━━━")
    lines.append(f"🔗 開啟 AlphaTW Pro Max 完整圖表：{SITE_URL}")
    return "\n".join(lines)


def build_message(summary, mode="auto"):
    phase = detect_phase() if mode == "auto" else mode
    if phase == "morning":
        return phase, build_morning_brief(summary)
    if phase == "intraday":
        return phase, build_intraday_ignition(summary)
    return "close", build_close_daily_report(summary)


def send_telegram(token, chat_id, text):
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    resp = requests.post(
        url,
        json={"chat_id": chat_id, "text": text, "disable_web_page_preview": True},
        timeout=15,
    )
    resp.raise_for_status()
    print("[OK] Telegram push notification sent.")


def send_discord(webhook_url, text):
    resp = requests.post(webhook_url, json={"content": text[:1990]}, timeout=15)
    resp.raise_for_status()
    print("[OK] Discord webhook notification sent.")


def main():
    parser = argparse.ArgumentParser(description="AlphaTW 3-Phase VIP Push Notifier")
    parser.add_argument("--mode", choices=["auto", "morning", "intraday", "close"], default="auto")
    parser.add_argument("--dry-run", action="store_true", help="Print formatted briefing without sending")
    args = parser.parse_args()

    summary = load_summary()
    if not summary:
        return 0

    phase, text = build_message(summary, args.mode)
    if args.dry_run:
        print(f"=== DRY RUN [{phase}] ===")
        print(text or "(No alert triggered for this phase)")
        return 0

    if not text:
        print(f"[SKIP] Phase '{phase}' has no alert payload to send.")
        return 0

    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    discord_url = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()

    if not ((tg_token and tg_chat) or discord_url):
        print(f"[SKIP] Phase '{phase}' ready, but no Telegram/Discord secrets configured. Skipping cleanly.")
        return 0

    if tg_token and tg_chat:
        try:
            send_telegram(tg_token, tg_chat, text)
        except Exception as e:
            print(f"[WARN] Telegram send failed (non-fatal): {e}")

    if discord_url:
        try:
            send_discord(discord_url, text)
        except Exception as e:
            print(f"[WARN] Discord send failed (non-fatal): {e}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
