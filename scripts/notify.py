import argparse
import json
import os
import sys
from datetime import datetime, timezone, timedelta
import requests

TW_TZ = timezone(timedelta(hours=8))
SITE_URL = os.environ.get("ALPHATW_SITE_URL", "https://alphatw-terminal.vercel.app/")
STATE_PATH = "data/notify_state.json"


def load_summary(path="data/market_summary.json"):
    if not os.path.exists(path):
        print(f"[SKIP] {path} not found.")
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def load_notify_state():
    if not os.path.exists(STATE_PATH):
        return {}
    try:
        with open(STATE_PATH, "r", encoding="utf-8") as f:
            return json.load(f) or {}
    except Exception:
        return {}


def save_notify_state(date_str, channel_list):
    os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
    payload = {
        "lastSentDate": date_str,
        "lastSentAt": datetime.now(TW_TZ).strftime("%Y-%m-%d %H:%M:%S (台灣時間)"),
        "channels": channel_list,
    }
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def signed(val, fmt=".2f", suffix="%"):
    n = float(val or 0)
    sign = "+" if n > 0 else ""
    return f"{sign}{n:{fmt}}{suffix}"


def build_daily_0800_report(summary):
    """
    Daily 08:00 Taiwan Time structured briefing:
    Paragraph 1: Today's Market Summary, Suggested Position Level & Risk Focus
    Paragraph 2: Top 5 Curated Stock Picks (Price, Change%, Defensive Entry Zone, Target, Stop Loss, Core Highlights)
    Paragraph 3: Direct Website URL + Compliance Disclaimer
    """
    updated_at = summary.get("updatedAt", "--")
    taiex = summary.get("taiex") or {}
    breadth = summary.get("breadth") or {}
    regime = summary.get("marketRegime") or {}
    g_map = {g["symbol"]: g for g in (summary.get("globalMarkets") or [])}
    us_chain = summary.get("usSupplyChain") or {}
    adr = us_chain.get("tsmAdr") or {}
    themes = us_chain.get("themes") or []
    picks_obj = summary.get("picks") or {}
    alpha = picks_obj.get("alphaBuy") or []
    gems = picks_obj.get("hiddenGems") or []
    smart = summary.get("smartMoneyPicks") or []
    dh = summary.get("dataHealth") or {}
    risk_cnt = ((dh.get("sources") or {}).get("riskWarnings") or {}).get("count", 0)

    vix_price = g_map.get("^VIX", {}).get("price", regime.get("vix", 0))
    vix_note = "偏高警戒，宜分批低接" if vix_price >= 22 else "平穩健康"

    lines = [
        "☀️ 【AlphaTW 每日 08:00 晨間全方面分析日報】",
        f"🕒 更新基準：{updated_at}",
        "",
        "📌 一、今日盤勢與風險重點摘要",
        f"• 台股加權：{taiex.get('price', 0):,.2f} ({signed(taiex.get('changePct'))})｜漲 {breadth.get('up', 0)} / 跌 {breadth.get('down', 0)}",
        f"• 建議水位：{regime.get('level', '震盪整理')} → 持股 {regime.get('suggestedExposureRange', '55%~65%')}（{regime.get('stance', '分批布局')}）",
    ]

    us_parts = []
    for sym, label in (("^GSPC", "S&P500"), ("^IXIC", "那指"), ("^SOX", "費半")):
        if sym in g_map:
            us_parts.append(f"{label} {signed(g_map[sym]['changePct'], '.1f')}")
    if us_parts:
        lines.append(f"• 美股收盤：{'｜'.join(us_parts)}")

    if adr.get("usdPrice"):
        lines.append(
            f"• 台積電ADR：${adr['usdPrice']:.2f} ({signed(adr['changePct'], '.1f')})｜折合 {adr.get('twEquivPrice', 0):,.1f}元 (溢價 {signed(adr.get('premiumPct'), '.1f')})"
        )

    if themes:
        th_txt = "、".join(f"{t['name']}({t['direction']})" for t in themes[:2])
        lines.append(f"• 主流題材：{th_txt}")

    lines.append(f"• 風險提示：VIX {vix_price:.2f}（{vix_note}）｜官方注意/處置股 {risk_cnt} 檔")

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
    lines.append("🎯 二、今日精選推薦個股（Top 5｜避險分批參考）")
    for idx, (role, s) in enumerate(selected, 1):
        hl_parts = []
        if role == "大戶卡位":
            if s.get("major400Pct", 0) >= 50:
                hl_parts.append(f"大戶{s['major400Pct']:.0f}%")
            if s.get("instNetLots", 0) > 0:
                hl_parts.append(f"法人+{s['instNetLots']:,}張")
            if s.get("marginDiff", 0) < 0:
                hl_parts.append(f"融資{s['marginDiff']:,}張")
        if s.get("revYoY") and s.get("revYoY") > 0:
            hl_parts.append(f"YoY {signed(s['revYoY'], '.0f')}")
        if s.get("pe", 0) > 0:
            hl_parts.append(f"PE {s['pe']:.1f}x")
        if s.get("yield", 0) >= 3.5:
            hl_parts.append(f"息{s['yield']:.1f}%")
        highlight = " / ".join(hl_parts[:3]) or "量化評分領先"
        def_zone = s.get("defensiveZone") or s.get("entryZone") or s.get("buyZone") or "--"
        lines.append(
            f"{idx}. [{role}] {s['code']} {s['name']}｜{s['price']} ({signed(s['changePct'], '.1f')})｜{s.get('totalScore', 0)}分\n"
            f"   亮點：{highlight}\n"
            f"   避險進場 {def_zone}｜目標 {s.get('targetPrice', '--')}｜停損 {s.get('stopLoss', '--')}"
        )

    lines.append("")
    lines.append(f"🔗 完整 K 線、三批階梯與 AI 診斷：{SITE_URL}")
    lines.append("⚠️ 僅供研究參考、不構成投資建議，請分批布局並嚴守停損紀律。")
    return "\n".join(lines)


def should_send_now(mode, today_tw):
    if mode in ("daily", "force"):
        return True, "manual-flag"
    event_name = os.environ.get("GITHUB_EVENT_NAME", "").strip()
    event_sched = os.environ.get("GITHUB_EVENT_SCHEDULE", "").strip()

    # Manual GitHub Actions run always sends so user can test anytime
    if event_name == "workflow_dispatch":
        return True, "workflow_dispatch"

    # Scheduled morning crons (08:00 TW primary + 08:10 TW backup) with daily dedup
    state = load_notify_state()
    already_sent_today = state.get("lastSentDate") == today_tw

    if event_sched in ("0 0 * * *", "10 0 * * *"):
        if already_sent_today:
            return False, f"already-sent-today ({today_tw})"
        return True, f"schedule ({event_sched})"

    # Local / fallback Taiwan time window check (07:45 ~ 08:45)
    now_tw = datetime.now(TW_TZ)
    hm = now_tw.hour * 100 + now_tw.minute
    if not event_name and 745 <= hm <= 845 and not already_sent_today:
        return True, f"local-morning-window ({hm})"

    return False, f"non-0800-run (event={event_name}, schedule={event_sched})"


def send_telegram(token, chat_id, text):
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    resp = requests.post(
        url,
        json={"chat_id": chat_id, "text": text[:4000], "disable_web_page_preview": True},
        timeout=20,
    )
    if not resp.ok:
        raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:300]}")
    j = resp.json()
    if not j.get("ok"):
        raise RuntimeError(f"Telegram API error: {j.get('description')}")
    print(f"[OK] Telegram daily 08:00 briefing sent (message_id={j.get('result', {}).get('message_id')}).")


def send_discord(webhook_url, text):
    resp = requests.post(webhook_url, json={"content": text[:1990]}, timeout=20)
    if not resp.ok:
        raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:300]}")
    print("[OK] Discord daily 08:00 briefing sent.")


def main():
    parser = argparse.ArgumentParser(description="AlphaTW Daily 08:00 Comprehensive Stock Push Notifier")
    parser.add_argument("--mode", choices=["auto", "daily", "force"], default="auto")
    parser.add_argument("--dry-run", action="store_true", help="Print briefing without sending")
    args = parser.parse_args()

    summary = load_summary()
    if not summary:
        return 0

    today_tw = datetime.now(TW_TZ).strftime("%Y-%m-%d")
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

    allowed, reason = should_send_now(args.mode, today_tw)
    if not allowed:
        print(f"[SKIP] Push skipped: {reason}")
        return 0

    tg_token = (os.environ.get("TELEGRAM_BOT_TOKEN") or os.environ.get("TELEGRAM") or "").strip()
    tg_chat = (os.environ.get("TELEGRAM_CHAT_ID") or "").strip()
    discord_url = (os.environ.get("DISCORD_WEBHOOK_URL") or "").strip()

    print(
        f"[INFO] Trigger reason={reason} | tg_token_set={bool(tg_token)} | "
        f"tg_chat_set={bool(tg_chat)} | discord_set={bool(discord_url)}"
    )

    if not ((tg_token and tg_chat) or discord_url):
        print("[SKIP] No Telegram/Discord credentials configured in environment. Skipping cleanly.")
        return 0

    sent_channels = []
    if tg_token and tg_chat:
        try:
            send_telegram(tg_token, tg_chat, text)
            sent_channels.append("telegram")
        except Exception as e:
            print(f"[ERROR] Telegram send failed: {e}")

    if discord_url:
        try:
            send_discord(discord_url, text)
            sent_channels.append("discord")
        except Exception as e:
            print(f"[ERROR] Discord send failed: {e}")

    if sent_channels:
        save_notify_state(today_tw, sent_channels)
        print(f"[OK] Recorded notify state for {today_tw} ({', '.join(sent_channels)}).")

    return 0


if __name__ == "__main__":
    sys.exit(main())
