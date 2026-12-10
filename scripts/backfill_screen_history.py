"""Fill monthly revenue, single-quarter results, and OTC institutional history from MOPS/TPEx."""
import sys
import time
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from mops_history import (
    fetch_revenue_month, fetch_statement, fetch_tpex_institutional, merge_snapshot,
    quarter_id, recent_revenue_months, single_quarter_metrics,
)
from screen_history import PATH, fill_institutional, load, save, set_fundamental_series, set_revenue_series


def backfill_revenue(history):
    months = recent_revenue_months(date(2026, 10, 1), 15)
    months.append((115, 11, "2026-11"))
    kept = []
    by_code = {}
    for roc_year, month, iso in months:
        listed = fetch_revenue_month(roc_year, month, "sii")
        cabinet = fetch_revenue_month(roc_year, month, "otc")
        merged = dict(listed)
        merged.update(cabinet)
        print(f"[revenue] {iso} listed={len(listed)} otc={len(cabinet)}", flush=True)
        if len(merged) < 800:
            print(f"[revenue] skip {iso}", flush=True)
            continue
        kept.append(iso)
        for code in set(by_code) | set(merged):
            series = by_code.setdefault(code, [])
            while len(series) < len(kept) - 1:
                series.append(None)
            series.append(merged.get(code))
        time.sleep(0.15)
    set_revenue_series(history, kept, by_code)
    return kept


def backfill_statements(history):
    seasons = [(114, 1), (114, 2), (114, 3), (114, 4), (115, 1), (115, 2), (115, 3)]
    snapshots = []
    for roc_year, season in seasons:
        quarter = quarter_id(roc_year, season)
        income, balance = {}, {}
        for market in ("sii", "otc"):
            for page, target in (("t163sb04", income), ("t163sb05", balance)):
                for attempt in range(3):
                    try:
                        target.update(fetch_statement(page, roc_year, season, market))
                        break
                    except OSError as exc:
                        print(f"[statement] {quarter} {market} {page} attempt {attempt + 1} {type(exc).__name__}", flush=True)
                        time.sleep(1.5)
            time.sleep(0.2)
        merged = merge_snapshot(income, balance)
        print(f"[statement] {quarter} codes={len(merged)}", flush=True)
        if len(merged) < 800:
            print(f"[statement] skip {quarter}", flush=True)
            continue
        snapshots.append((quarter, merged))
    quarters, derived = single_quarter_metrics(snapshots)
    set_fundamental_series(history, quarters, derived)
    return quarters


def backfill_otc_institutional(history):
    for iso in list(history.get("instDates") or []):
        try:
            rows = fetch_tpex_institutional(date.fromisoformat(iso))
        except OSError as exc:
            print(f"[inst] {iso} {type(exc).__name__}", flush=True)
            continue
        filled = fill_institutional(history, iso, rows)
        print(f"[inst] {iso} rows={len(rows)} filled={filled}", flush=True)
        time.sleep(0.2)


def main():
    history = load(PATH)
    months = backfill_revenue(history)
    quarters = backfill_statements(history)
    backfill_otc_institutional(history)
    save(history, PATH)
    print(f"[done] months={months} quarters={quarters}", flush=True)


if __name__ == "__main__":
    main()
