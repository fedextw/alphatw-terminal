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


def signed(val, fmt=".2f", suffix="%"):
    n = float(val or 0)
    sign = "+" if n > 0 else ""
    return f"{sign}{n:{fmt}}{suffix}"


def build_daily_0800_report(summary):
    """
    Daily 08:00 Taiwan Time comprehensive all-in-one briefing:
    - TAIEX + market breadth + US indices + TSM ADR premium + leading themes
    - Smart Money / Dividend / Hidden Gems summary
    - Detailed Top 5 curated stock recommendations (code, name, price, change%, score, highlights, buy zone, target, stop loss, R/R)
    """
    updated_at = summary.get("updatedAt", "--")
    taiex = summary.get("taiex") or {}
    breadth = summary.get("breadth") or {}
    g_map = {g["symbol"]: g for g in (summary.get("globalMarkets") or [])}
    us_chain = summary.get("usSupplyChain") or {}
    adr = us_chain.get("tsmAdr") or {}
    themes = us_chain.get("themes") or []
    picks_obj = summary.get("picks") or {}
    alpha = picks_obj.get("alphaBuy") or []
    gems = picks_obj.get("hiddenGems") or []
    divs = picks_obj.get("dividendVault") or []
    smart = summary.get("smartMoneyPicks") or []
    sm_stats = summary.get("smartMoneyStats") or {}

    up_ratio = float(breadth.get("upRatio") or 50)
    mkt_tone = "偏多強勢" if up_ratio >= 58 else ("偏空整理" if up_ratio <= 42 else "多空震盪")

    lines = [
        "☀️ 【AlphaTW 每日 08:00 全方面分析與精選推薦】",
        f"🕒 數據基準：{updated_at}",
        "━━━━━━━━━━━━━━━━━━",
        "📊 一、大盤與全球聯動分析",
        f"• 加權指數：{taiex.get('price', 0):,.2f} ({signed(taiex.get('changePct'))})｜{mkt_tone}",
        f"• 上市櫃騰落：漲 {breadth.get('up', 0)} / 跌 {breadth.get('down', 0)}（漲停 {breadth.get('limitUp', 0)} / 跌停 {breadth.get('limitDown', 0)}）",
    ]

    us_parts = []
    for sym, label in (("^GSPC", "S&P500"), ("^IXIC", "那指"), ("^SOX", "費半")):
        if sym in g_map:
            us_parts.append(f"{label} {signed(g_map[sym]['changePct'], '.1f')}")
    if us_parts:
        lines.append(f"• 美股收盤：{'｜'.join(us_parts)}")

    if adr.get("usdPrice"):
        lines.append(
            f"• 台積電ADR：${adr['usdPrice']:.2f} ({signed(adr['changePct'], '.1f')}) → 折合 {adr.get('twEquivPrice', 0):,.1f}元 (溢價 {signed(adr.get('premiumPct'), '.1f')})"
        )

    if themes:
        th_txt = "、".join(f"{t['name']}({t['direction']})" for t in themes[:2])
        lines.append(f"• 今日強勢題材：{th_txt}")

    div_top = divs[0] if divs else None
    div_note = f"{div_top['code']}{div_top['name']} {div_top['yield']}%" if div_top else "--"
    lines.append(
        f"• 三大池摘要：大戶低檔 {sm_stats.get('qualifiedCount', len(smart))}檔(均大戶{sm_stats.get('avgMajor400Pct', 0)}%)｜高息首選 {div_note}"
    )

    # Curate balanced Top 5 Recommendations (2 Alpha Strong Buy + 2 Hidden Gems + 1 Smart Money Whale, deduplicated)
    selected = []
    seen = set()

    def add_rec(pool, role_tag, limit):
        added = 0
        for s in pool:
            if added >= limit:
                break
            code = s.get("code")
            if not code or code in seen or "*" in s.get("name", ""):
                continue
            seen.add(code)
            selected.append((role_tag, s))
            added += 1

    add_rec(alpha, "強勢買進", 2)
    add_rec(gems, "資優黑馬", 2)
    add_rec(smart, "大戶卡位", 1)
    add_rec(alpha, "核心精選", max(0, 5 - len(selected)))

    lines.append("")
    lines.append("🎯 二、今日精選推薦股票（Top 5｜建議分批布局）")
    for idx, (role, s) in enumerate(selected, 1):
        hl_parts = []
        if role == "大戶卡位":
            if s.get("major400Pct", 0) >= 50:
                hl_parts.append(f"大戶 {s['major400Pct']:.0f}%")
            if s.get("instNetLots", 0) > 0:
                hl_parts.append(f"法人+{s['instNetLots']:,}張")
            if s.get("marginDiff", 0) < 0:
                hl_parts.append(f"融資{s['marginDiff']:,}張")
        if s.get("revYoY") and s.get("revYoY") > 0:
            hl_parts.append(f"YoY {signed(s['revYoY'], '.0f')}")
        if s.get("pe", 0) > 0:
            hl_parts.append(f"PE {s['pe']:.1f}x")
        if s.get("yield", 0) >= 3.5:
            hl_parts.append(f"息 {s['yield']:.1f}%")
        if role != "大戶卡位" and s.get("major400Pct", 0) >= 60:
            hl_parts.append(f"大戶 {s['major400Pct']:.0f}%")
        highlight = " / ".join(hl_parts[:3]) or "量化動能領先"
        buy_zone = s.get("entryZone") or s.get("buyZone") or "--"
        lines.append(
            f"{idx}. [{role}] {s['code']} {s['name']}｜{s['price']} ({signed(s['changePct'], '.1f')})｜{s.get('totalScore', 0)}分\n"
            f"   亮點：{highlight}\n"
            f"   買進 {buy_zone}｜目標 {s.get('targetPrice', '--')}｜停損 {s.get('stopLoss', '--')}｜風報 {s.get('rrRatio', '--')}:1"
        )

    lines.append("━━━━━━━━━━━━━━━━━━")
    lines.append("⚠️ 僅供研究參考、不構成投資建議，請分批進場並嚴守停損紀律。")
    lines.append(f"🔗 完整 K 線、回測與 AI 診斷：{SITE_URL}")
    return "\n".join(lines)


def should_send_now(mode):
    if mode in ("daily", "force"):
        return True
    # In GitHub Actions auto mode, ONLY send on the fixed 08:00 TW schedule ('0 0 * * *') or manual workflow_dispatch!
    event_name = os.environ.get("GITHUB_EVENT_NAME", "").strip()
    event_sched = os.environ.get("GITHUB_EVENT_SCHEDULE", "").strip()
    if event_name == "workflow_dispatch":
        return True
    if event_sched == "0 0 * * *":
        return True
    # Fallback local time window check (07:45 ~ 08:30 Taiwan time)
    now_tw = datetime.now(TW_TZ)
    hm = now_tw.hour * 100 + now_tw.minute
    if not event_name and 745 <= hm <= 830:
        return True
    return False


def send_telegram(token, chat_id, text):
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    resp = requests.post(
        url,
        json={"chat_id": chat_id, "text": text[:4000], "disable_web_page_preview": True},
        timeout=15,
    )
    resp.raise_for_status()
    print("[OK] Telegram daily 08:00 briefing sent.")


def send_discord(webhook_url, text):
    resp = requests.post(webhook_url, json={"content": text[:1990]}, timeout=15)
    resp.raise_for_status()
    print("[OK] Discord daily 08:00 briefing sent.")


def main():
    parser = argparse.ArgumentParser(description="AlphaTW Daily 08:00 Comprehensive Stock Push Notifier")
    parser.add_argument("--mode", choices=["auto", "daily", "force"], default="auto")
    parser.add_argument("--dry-run", action="store_true", help="Print briefing without sending")
    args = parser.parse_args()

    summary = load_summary()
    if not summary:
        return 0

    dh = summary.get("dataHealth") or {}
    print(
        f"[INFO] Loaded market_summary.json | updatedAt={summary.get('updatedAt')} | "
        f"health={dh.get('status', 'unknown')} | total={dh.get('totalSecurities', 0)}"
    )

    text = build_daily_0800_report(summary)
    if args.dry_run:
        print(f"=== DRY RUN [daily 08:00] (len={len(text)} chars) ===")
        print(text)
        return 0

    if not should_send_now(args.mode):
        print(
            f"[SKIP] Non-08:00 refresh run (event={os.environ.get('GITHUB_EVENT_NAME')}, schedule={os.environ.get('GITHUB_EVENT_SCHEDULE')}). Daily push is scheduled strictly for 08:00 Taiwan time."
        )
        return 0

    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    discord_url = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()

    if not ((tg_token and tg_chat) or discord_url):
        print("[SKIP] Daily 08:00 briefing ready, but no Telegram/Discord secrets configured. Skipping cleanly.")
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
