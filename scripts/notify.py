import argparse
import json
import os
import sys
import tempfile
from datetime import datetime, timezone, timedelta
import requests

TW_TZ = timezone(timedelta(hours=8))
SITE_URL = os.environ.get("ALPHATW_SITE_URL", "https://alphatw-terminal.vercel.app/")
STATE_PATH = "data/notify_state.json"
WINDOW_START = 8 * 60
WINDOW_END = 23 * 60 + 59


def load_summary(path="data/market_summary.json"):
    if not os.path.exists(path):
        print(f"[SKIP] {path} not found.")
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def load_notify_state():
    try:
        with open(STATE_PATH, "r", encoding="utf-8") as f:
            result = json.load(f)
        if not isinstance(result, dict):
            raise ValueError("invalid notification state")
        return result
    except FileNotFoundError:
        return {}


def update_notify_state(state, date_str, statuses, now):
    completed = sorted(channel for channel, status in statuses.items() if status == "accepted")
    payload = dict(state)
    payload.update({"attemptDate": date_str, "channelStatus": statuses})
    if completed:
        accepted_before = set(state.get("channels") or []) if state.get("lastSentDate") == date_str else set()
        payload.update({"lastSentDate": date_str, "channels": completed})
        if set(completed) - accepted_before:
            payload["lastSentAt"] = now.strftime("%Y-%m-%d %H:%M:%S (台灣時間)")
    parent = os.path.dirname(os.path.abspath(STATE_PATH))
    os.makedirs(parent, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=parent, delete=False) as f:
        tmp_path = f.name
    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
            f.write("\n")
        os.replace(tmp_path, STATE_PATH)
    finally:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
    return payload


def status_for_day(state, date_str):
    if state.get("attemptDate") == date_str:
        statuses = state.get("channelStatus")
        if not isinstance(statuses, dict) or any(v not in ("accepted", "uncertain") for v in statuses.values()):
            raise ValueError("invalid channel notification state")
        return dict(statuses)
    if state.get("lastSentDate") == date_str:
        return {channel: "accepted" for channel in (state.get("channels") or [])}
    return {}


def signed(val, fmt=".2f", suffix="%"):
    n = float(val or 0)
    sign = "+" if n > 0 else ""
    return f"{sign}{n:{fmt}}{suffix}"


def build_daily_0800_report(summary):
    """
    Daily 08:00 Taiwan Time Deep Research Briefing (4 Core Pillars):
      0. Market & Global Macro Summary
      1. 【提早布局潛力股】 (Top 3: Price, Change%, Valuation/Rev Highlights, Defensive Zone, Target, Stop Loss)
      2. 【穩健存股標的】 (Top 3: Yield, PE, Dividend/Defense Highlights & Accumulation Tip)
      3. 【精選 ETF 觀察】 (Market-Cap x2 + High-Dividend/Strategy x2: Yield, Trait & Audience)
      4. 【大戶提前佈局觀察】 (Top 3: TDCC 400/1000-lot %, Holders, 3-Inst/Margin Flow + Weekly TDCC Disclaimer)
      5. Direct Website URL + Compliance Disclaimer
    """
    updated_at = summary.get("updatedAt", "--")
    taiex = summary.get("taiex") or {}
    breadth = summary.get("breadth") or {}
    regime = summary.get("marketRegime") or {}
    g_map = {g["symbol"]: g for g in (summary.get("globalMarkets") or [])}
    us_chain = summary.get("usSupplyChain") or {}
    adr = us_chain.get("tsmAdr") or {}
    themes = us_chain.get("themes") or []
    dh = summary.get("dataHealth") or {}
    risk_cnt = ((dh.get("sources") or {}).get("riskWarnings") or {}).get("count", 0)

    pillars = summary.get("researchPillars") or {}
    picks_obj = summary.get("picks") or {}
    early_list = pillars.get("earlyPositioning") or picks_obj.get("hiddenGems") or picks_obj.get("alphaBuy") or []
    div_list = pillars.get("steadyDividend") or [s for s in (picks_obj.get("dividendVault") or []) if s.get("market") != "ETF"]
    etf_obj = pillars.get("curatedEtfs") or {}
    mc_etfs = etf_obj.get("marketCap") or [e for e in (picks_obj.get("hotEtfs") or []) if e.get("etfCategory") == "市值型"]
    hd_etfs = etf_obj.get("highDivStrategy") or [e for e in (picks_obj.get("hotEtfs") or []) if e.get("etfCategory") != "市值型"]
    sm_obj = pillars.get("smartMoneyRadar") or {}
    sm_list = sm_obj.get("items") or summary.get("smartMoneyPicks") or []
    tdcc_date = sm_obj.get("tdccDate") or dh.get("tdccDate") or "--"

    vix_price = g_map.get("^VIX", {}).get("price", regime.get("vix", 0))
    vix_note = "偏高警戒，宜分批低接" if vix_price >= 22 else "平穩健康"
    dh_sources = dh.get("sources") or {}
    ok_cnt = sum(1 for v in dh_sources.values() if v.get("ok"))
    tot_cnt = len(dh_sources) or 13
    dh_warns = dh.get("warnings") or []
    health_line = (
        f"{ok_cnt}/{tot_cnt} 全源正常"
        if not dh_warns
        else f"{ok_cnt}/{tot_cnt} 正常（{len(dh_warns)} 項啟用前次快取備援）"
    )

    lines = [
        "☀️ 【AlphaTW 每日 08:00 免費公開數據・深度研究戰報】",
        f"🕒 數據基準：{updated_at}",
        f"📊 資料狀態：{health_line}｜全市場 {dh.get('totalSecurities', 0):,} 檔",
        "",
        "📌 大盤與全球重點摘要",
        f"• 台股加權：{taiex.get('price', 0):,.2f} ({signed(taiex.get('changePct'))})｜漲 {breadth.get('up', 0)} / 跌 {breadth.get('down', 0)}",
        f"• 倉位參考：{regime.get('level', '震盪整理')} → 建議持股 {regime.get('suggestedExposureRange', '55%~65%')}（{regime.get('stance', '分批布局')}）",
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
        lines.append(f"• 美股風向：{th_txt}｜VIX {vix_price:.2f}（{vix_note}）｜注意/處置 {risk_cnt} 檔")
    else:
        lines.append(f"• 風險提示：VIX {vix_price:.2f}（{vix_note}）｜注意/處置 {risk_cnt} 檔")

    # Pillar 1: 【提早布局潛力股】
    lines.append("")
    lines.append("🚀 一、【提早布局潛力股】（動能穩健・估值合理・尚未過熱）")
    early_selected = early_list[:3]
    early_codes = {s.get("code") for s in early_selected}
    for idx, s in enumerate(early_selected, 1):
        hl = s.get("researchHighlight") or f"YoY {signed(s.get('revYoY', 0), '.0f')} / PE {s.get('pe', 0):.1f}x"
        def_zone = s.get("defensiveZone") or s.get("buyZone") or "--"
        lines.append(
            f"{idx}. {s['code']} {s['name']}｜{s['price']} ({signed(s.get('changePct', 0), '.1f')})\n"
            f"   亮點：{hl}\n"
            f"   分批進場 {def_zone}｜目標 {s.get('targetPrice', '--')}｜停損 {s.get('stopLoss', '--')}"
        )

    # Pillar 2: 【穩健存股標的】 (prefer non-overlapping stocks so reader gets broader coverage)
    lines.append("")
    lines.append("🛡️ 二、【穩健存股標的】（殖利率與估值防禦兼備）")
    div_non_overlap = [s for s in div_list if s.get("code") not in early_codes]
    div_selected = (div_non_overlap + [s for s in div_list if s.get("code") in early_codes])[:3]
    for idx, s in enumerate(div_selected, 1):
        hl = s.get("researchHighlight") or f"殖利率 {s.get('yield', 0):.1f}% / PE {s.get('pe', 0):.1f}x"
        def_zone = s.get("defensiveZone") or s.get("buyZone") or "--"
        lines.append(
            f"{idx}. {s['code']} {s['name']}｜{s['price']}｜息 {s.get('yield', 0):.1f}% / PE {s.get('pe', 0):.1f}x\n"
            f"   防禦：{hl}｜逢回 {def_zone} 分批承接"
        )

    # Pillar 3: 【精選 ETF 觀察】
    lines.append("")
    lines.append("📦 三、【精選 ETF 觀察】（市值型 vs 高股息／策略型）")
    for e in mc_etfs[:2]:
        trait = e.get("etfTrait") or "追蹤權值大盤核心成長"
        aud = e.get("etfAudience") or "長期定期定額族"
        lines.append(
            f"• [市值型] {e['code']} {e['name']}｜{e['price']} ({signed(e.get('changePct', 0), '.1f')})｜息約 {e.get('yield', 0):.1f}%\n"
            f"  特色：{trait}｜適合：{aud}"
        )
    for e in hd_etfs[:2]:
        cat_tag = e.get("etfCategory") or "高股息"
        trait = e.get("etfTrait") or "高息現金流策略配置"
        aud = e.get("etfAudience") or "存股領息族"
        lines.append(
            f"• [{cat_tag}] {e['code']} {e['name']}｜{e['price']} ({signed(e.get('changePct', 0), '.1f')})｜息約 {e.get('yield', 0):.1f}%\n"
            f"  特色：{trait}｜適合：{aud}"
        )

    # Pillar 4: 【大戶提前佈局觀察】
    lines.append("")
    lines.append(f"🐋 四、【大戶提前佈局觀察】（集保基準 {tdcc_date}）")
    lines.append("※ 註：集保股權分散表（TDCC）為每週定期更新，法人與融資為盤後結算，非盤中即時數據。")
    for idx, s in enumerate(sm_list[:3], 1):
        m400 = s.get("major400Pct", 0)
        m1000 = s.get("major1000Pct", 0)
        holders = s.get("shareholders", 0)
        inst_net = s.get("instNetLots", 0)
        mrg_diff = s.get("marginDiff", 0)
        sigs = "、".join((s.get("chipSignals") or [])[:2]) or "籌碼集中觀察"
        lines.append(
            f"{idx}. {s['code']} {s['name']}｜{s['price']} ({signed(s.get('changePct', 0), '.1f')})｜{sigs}\n"
            f"   400張 {m400:.1f}% / 千張 {m1000:.1f}%｜股東 {holders:,}人｜法人 {inst_net:+,}張 / 融資 {mrg_diff:+,}張"
        )

    lines.append("")
    lines.append(f"🔗 完整四大戰報、多週期 K 線與選股器：{SITE_URL}")
    lines.append("⚠️ 本報告基於免費公開市場數據彙整，僅供研究參考、不構成投資建議，請分批布局並嚴守風險紀律。")
    return "\n".join(lines)


def _truthy(value):
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


def scheduled_window(now, env):
    # GitHub often starts the 08:00 cron many hours late, and a different cron can be the
    # one actually running at 08:00. Send once on any default-branch schedule after 08:00.
    # An external on-time trigger can use workflow_dispatch with send_morning_briefing=true.
    event = env.get("GITHUB_EVENT_NAME")
    designated_dispatch = event == "workflow_dispatch" and _truthy(env.get("ALPHATW_MORNING_DISPATCH"))
    if event != "schedule" and not designated_dispatch:
        return False, "not-morning-schedule"
    default_branch = env.get("ALPHATW_DEFAULT_BRANCH", "").strip()
    if not default_branch or env.get("GITHUB_REF") != f"refs/heads/{default_branch}":
        return False, "not-default-branch"
    now_tw = now.astimezone(TW_TZ)
    minutes = now_tw.hour * 60 + now_tw.minute
    if not WINDOW_START <= minutes <= WINDOW_END:
        return False, f"outside-taiwan-morning-window ({now_tw:%H:%M})"
    return True, "morning-dispatch" if designated_dispatch else "morning-schedule"


class DeliveryRejected(Exception):
    """The provider explicitly refused the attempt; backup may retry."""


class DeliveryUncertain(Exception):
    """The request may already have been accepted; don't risk duplicate delivery."""


def post_notification(url, body):
    try:
        resp = requests.post(url, json=body, timeout=(5, 15), allow_redirects=False)
    except (requests.exceptions.ConnectTimeout, requests.exceptions.InvalidURL):
        raise DeliveryRejected("connection was not established") from None
    except requests.exceptions.RequestException:
        raise DeliveryUncertain("network error; delivery not confirmed") from None
    if 400 <= resp.status_code < 500:
        raise DeliveryRejected(f"provider rejected HTTP {resp.status_code}")
    if not 200 <= resp.status_code < 300:
        raise DeliveryUncertain(f"provider returned HTTP {resp.status_code}; delivery not confirmed")
    return resp


def send_telegram(token, chat_id, text):
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    resp = post_notification(url, {"chat_id": chat_id, "text": text[:4000], "disable_web_page_preview": True})
    try:
        payload = resp.json()
    except ValueError:
        raise DeliveryUncertain("provider response could not be read") from None
    if not isinstance(payload, dict) or "ok" not in payload:
        raise DeliveryUncertain("provider response did not confirm delivery")
    if payload["ok"] is not True:
        raise DeliveryRejected("provider rejected the message")


def send_discord(webhook_url, text):
    post_notification(webhook_url, {"content": text[:1990]})


def run_delivery(now, env, *, dry_run=False):
    now_tw = now.astimezone(TW_TZ)
    today = now_tw.date().isoformat()
    if not dry_run:
        allowed, reason = scheduled_window(now_tw, env)
        if not allowed:
            print(f"[SKIP] {reason}; notification state untouched")
            return 0

    summary = load_summary()
    if not summary:
        print("[ERROR] No market summary available")
        return 1
    report = build_daily_0800_report(summary)
    if dry_run:
        print(f"=== DRY RUN (no messages, no state changes) | {now_tw:%Y-%m-%d %H:%M} Asia/Taipei ===")
        print(report)
        return 0

    token = (env.get("TELEGRAM_BOT_TOKEN") or env.get("TELEGRAM") or "").strip()
    chat = env.get("TELEGRAM_CHAT_ID", "").strip()
    discord = env.get("DISCORD_WEBHOOK_URL", "").strip()
    senders = {}
    if token and chat:
        senders["telegram"] = lambda: send_telegram(token, chat, report)
    if discord:
        senders["discord"] = lambda: send_discord(discord, report)
    if not senders:
        print("[ERROR] No delivery destination configured")
        return 1

    try:
        state = load_notify_state()
        statuses = status_for_day(state, today)
    except (OSError, ValueError):
        print("[ERROR] Unreadable delivery state; no message was sent")
        return 1

    failures = False
    for channel, send in senders.items():
        previous = statuses.get(channel)
        if previous:
            print(f"[SKIP] {channel}: {previous} today ({today})")
            failures |= previous == "uncertain"
            continue
        try:
            send()
        except DeliveryRejected as exc:
            print(f"[ERROR] {channel}: {exc}; backup may retry")
            failures = True
            continue
        except DeliveryUncertain as exc:
            print(f"[ERROR] {channel}: {exc}; backup will not duplicate")
            statuses[channel] = "uncertain"
            failures = True
        else:
            print(f"[OK] {channel}: accepted ({today}); handset receipt not verified")
            statuses[channel] = "accepted"
        state = update_notify_state(state, today, statuses, now_tw)
    return int(failures)


def main():
    parser = argparse.ArgumentParser(description="AlphaTW Taiwan Morning Briefing")
    parser.add_argument("--dry-run", action="store_true", help="Print briefing without sending or updating state")
    args = parser.parse_args()
    return run_delivery(datetime.now(TW_TZ), os.environ, dry_run=args.dry_run)


if __name__ == "__main__":
    sys.exit(main())
