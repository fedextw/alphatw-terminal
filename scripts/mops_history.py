"""Official MOPS monthly revenue and quarterly statements.

Income-statement files are year-to-date. A later season becomes a single quarter
only by subtracting the prior official cumulative figure in the same year.
Gross margin is single-quarter gross profit divided by single-quarter revenue.
ROE is single-quarter net income attributable to the parent divided by that
quarter's ending parent equity. Missing inputs stay missing.
"""
import re
from datetime import date

try:
    from .screen_history import fill_fundamentals, record_fundamentals
except ImportError:
    from screen_history import fill_fundamentals, record_fundamentals
from html.parser import HTMLParser
from urllib.parse import urlencode
from urllib.request import Request, urlopen

REVENUE_URL = "https://mopsov.twse.com.tw/nas/t21/{market}/t21sc03_{year}_{month}_0.html"
STATEMENT_URL = "https://mopsov.twse.com.tw/mops/web/ajax_{page}"
TPEX_INST_URL = "https://www.tpex.org.tw/web/stock/3insti/daily_trade/3itrade_hedge_result.php"
CODE = re.compile(r"^[1-9]\d{3}$")
# TPEx 3itrade_hedge columns: 10 = 外陸資合計買賣超股數, 13 = 投信買賣超股數.
TPEX_FOREIGN_DIFF = 10
TPEX_TRUST_DIFF = 13


class _Rows(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self._row = None
        self._cell = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self._row = []
        elif tag in ("td", "th") and self._row is not None:
            self._cell = ""

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self._cell is not None and self._row is not None:
            self._row.append(" ".join(self._cell.split()))
            self._cell = None
        elif tag == "tr" and self._row is not None:
            if any(self._row):
                self.rows.append(self._row)
            self._row = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell += data


def parse_number(value):
    text = str(value or "").strip().replace(",", "")
    if text in ("", "--", "-", "—", "N/A", "nan", "None"):
        return None
    try:
        number = float(text)
    except ValueError:
        return None
    if number != number or number in (float("inf"), float("-inf")):
        return None
    return number


def _norm(label):
    return (label or "").replace("－", "-").replace("─", "-").replace("（", "(").replace("）", ")")


def _field(header, *needles, reject=()):
    for index, label in enumerate(header):
        text = _norm(label)
        if all(needle in text for needle in needles) and not any(item in text for item in reject):
            return index
    return None


def rows_by_header(rows, exact_length=True):
    """Yield (header, data row) for company lines under the current header."""
    header = None
    for row in rows:
        if row and row[0] == "公司代號":
            header = row
            continue
        if not header or not row or not CODE.match(row[0]):
            continue
        if exact_length and len(row) != len(header):
            continue
        yield header, row


def parse_revenue_html(raw):
    text = raw.decode("big5", errors="replace")
    parser = _Rows()
    parser.feed(text)
    found = {}
    for header, row in rows_by_header(parser.rows, exact_length=False):
        yoy_at = _field(header, "去年同月")
        if yoy_at is None or yoy_at >= len(row):
            continue
        yoy = parse_number(row[yoy_at])
        if yoy is not None:
            found[row[0]] = yoy
    return found


def statement_snapshot(rows, kind):
    """kind is 'income' or 'balance'. Values are the official cumulative or point-in-time figures."""
    found = {}
    for header, row in rows_by_header(rows):
        if kind == "income":
            indexes = {
                "rev": _field(header, "營業收入"),
                "gp": _field(header, "營業毛利", "淨額") or _field(header, "營業毛利"),
                "ni": _field(header, "母公司業主", reject=("綜合",)),
                "eps": _field(header, "基本每股盈餘"),
            }
        else:
            indexes = {
                "equity": _field(header, "歸屬於母公司業主", "權益", "合計") or _field(header, "權益總額") or _field(header, "權益總計"),
            }
        item = found.setdefault(row[0], {})
        for key, index in indexes.items():
            if index is None or index >= len(row) or key in item:
                continue
            item[key] = parse_number(row[index])
    return found


def _subtract(current, previous):
    if current is None or previous is None:
        return None
    return current - previous


def single_quarter_metrics(snapshots):
    """snapshots: ordered (quarter, {code: {eps, rev, gp, ni, equity}}) cumulative figures.

    Season 1 is already one quarter. Later seasons subtract the previous season
    in the same year. A missing prior cumulative figure stays missing.
    """
    quarters = []
    by_code = {}
    previous = {}
    previous_year = None
    for quarter, snapshot in snapshots:
        year, season = quarter[:4], int(quarter[-1])
        if previous_year != year or season == 1:
            previous = {}
            previous_year = year
        for code in set(snapshot) | set(by_code):
            current = snapshot.get(code) or {}
            prior = previous.get(code)
            if season == 1:
                eps, revenue, gross, income = current.get("eps"), current.get("rev"), current.get("gp"), current.get("ni")
            elif not prior:
                eps = revenue = gross = income = None
            else:
                eps = _subtract(current.get("eps"), prior.get("eps"))
                revenue = _subtract(current.get("rev"), prior.get("rev"))
                gross = _subtract(current.get("gp"), prior.get("gp"))
                income = _subtract(current.get("ni"), prior.get("ni"))
            equity = current.get("equity")
            margin = round(gross / revenue * 100, 4) if revenue and revenue > 0 and gross is not None else None
            roe = round(income / equity * 100, 4) if income is not None and equity not in (None, 0) else None
            by_code.setdefault(code, []).append((None if eps is None else round(eps, 4), margin, roe))
            previous[code] = current or None
        quarters.append(quarter)
    width = len(quarters)
    for series in by_code.values():
        if len(series) < width:
            series[:0] = [(None, None, None)] * (width - len(series))
    return quarters, by_code


def quarter_id(roc_year, season):
    return f"{int(roc_year) + 1911}Q{int(season)}"


def expected_statement_quarter(day):
    """Latest season whose statutory filing deadline has passed. Q4 is the annual report."""
    if day.month > 11 or (day.month == 11 and day.day >= 14):
        return f"{day.year}Q3"
    if day.month > 8 or (day.month == 8 and day.day >= 14):
        return f"{day.year}Q2"
    if day.month > 5 or (day.month == 5 and day.day >= 15):
        return f"{day.year}Q1"
    return f"{day.year - 1}Q4"


def _get(url, data=None, timeout=40):
    headers = {"User-Agent": "Mozilla/5.0 AlphaTW history", "Accept": "text/html,application/json"}
    body = None
    if data is not None:
        body = urlencode(data).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    request = Request(url, data=body, headers=headers)
    with urlopen(request, timeout=timeout) as response:
        return response.read()


def fetch_revenue_month(roc_year, month, market):
    url = REVENUE_URL.format(market=market, year=int(roc_year), month=int(month))
    try:
        raw = _get(url, timeout=40)
    except OSError:
        return {}
    if raw[:20].lstrip().lower().startswith(b"<!doctype html") and b"404" in raw[:400]:
        return {}
    return parse_revenue_html(raw)


def fetch_statement(page, roc_year, season, market, timeout=50):
    raw = _get(STATEMENT_URL.format(page=page), {
        "encodeURIComponent": "1", "step": "1", "firstin": "1", "off": "1", "isQuery": "Y",
        "TYPEK": market, "year": str(int(roc_year)), "season": str(int(season)),
    }, timeout=timeout)
    parser = _Rows()
    parser.feed(raw.decode("utf-8", "replace"))
    return statement_snapshot(parser.rows, "income" if page == "t163sb04" else "balance")


def merge_snapshot(income, balance):
    codes = set(income) | set(balance)
    merged = {}
    for code in codes:
        item = dict(income.get(code) or {})
        item.update(balance.get(code) or {})
        merged[code] = item
    return merged


def fetch_tpex_institutional(day):
    roc = f"{day.year - 1911}/{day.month:02d}/{day.day:02d}"
    # The date must keep its slashes. urlencode turns them into %2F and TPEx ignores the day.
    url = f"{TPEX_INST_URL}?l=zh-tw&o=json&se=AL&t=D&d={roc}"
    raw = _get(url, timeout=40)
    body = __import__("json").loads(raw.decode("utf-8", "replace"))
    tables = body.get("tables") or []
    if not tables:
        return []
    rows = []
    for row in tables[0].get("data") or []:
        code = str(row[0]).strip()
        if not CODE.match(code) or len(row) <= TPEX_TRUST_DIFF:
            continue
        foreign = parse_number(row[TPEX_FOREIGN_DIFF])
        trust = parse_number(row[TPEX_TRUST_DIFF])
        if foreign is None and trust is None:
            continue
        rows.append({
            "code": code,
            "market": "上櫃",
            "foreignNetLots": int(round((foreign or 0) / 1000.0)),
            "trustNetLots": int(round((trust or 0) / 1000.0)),
        })
    return rows


def statement_gap(history, quarter, missing_ratio=0.15):
    """True when this quarter is absent or too many names that reported before are still empty."""
    quarters = history.get("fundQuarters") or []
    if quarter not in quarters:
        return True
    index = quarters.index(quarter)
    tracked = 0
    missing = 0
    for series in (history.get("eps") or {}).values():
        if not any(value is not None for value in series[:index]):
            continue
        tracked += 1
        if index >= len(series) or series[index] is None:
            missing += 1
    if tracked == 0:
        return True
    return missing / tracked >= missing_ratio


def apply_statement_snapshots(history, snapshots):
    """Convert cumulative statements to single quarters and fill the history.

    Existing numbers are kept. Empty cells and a missing newer quarter are written.
    Snapshots must be contiguous from Q1; a gap would subtract the wrong season.
    """
    quarters, derived = single_quarter_metrics(snapshots)
    for index, quarter in enumerate(quarters):
        rows = []
        for code, triples in derived.items():
            eps, margin, roe = triples[index]
            if eps is None and margin is None and roe is None:
                continue
            rows.append({"code": code, "eps": eps, "grossMargin": margin, "roe": roe})
        if quarter in (history.get("fundQuarters") or []):
            fill_fundamentals(history, quarter, rows)
        else:
            record_fundamentals(history, quarter, rows)
    return quarters


def sync_statement_history(history, day):
    """Pull the latest official season and store single-quarter figures."""
    target = expected_statement_quarter(day)
    year = int(target[:4])
    season = int(target[-1])
    wanted = [f"{year}Q{q}" for q in range(1, season + 1)]
    if not any(statement_gap(history, quarter) for quarter in wanted):
        return target
    snapshots = []
    roc_year = year - 1911
    for quarter_no in range(1, season + 1):
        income, balance = {}, {}
        for market in ("sii", "otc"):
            for page, sink in (("t163sb04", income), ("t163sb05", balance)):
                for attempt in range(2):
                    try:
                        sink.update(fetch_statement(page, roc_year, quarter_no, market, timeout=20))
                        break
                    except OSError as exc:
                        print(f"[statement] {year}Q{quarter_no} {market} {page} {type(exc).__name__}", flush=True)
        merged = merge_snapshot(income, balance)
        eps_count = sum(1 for item in merged.values() if item.get("eps") is not None)
        quarter = f"{year}Q{quarter_no}"
        print(f"[statement] {quarter} eps={eps_count}", flush=True)
        if eps_count < 800:
            print(f"[statement] stop at {quarter}; later seasons would not be single-quarter", flush=True)
            break
        snapshots.append((quarter, merged))
    if snapshots:
        apply_statement_snapshots(history, snapshots)
    stored = history.get("fundQuarters") or []
    return stored[-1] if stored else ""


def recent_revenue_months(end, count=15):
    months = []
    year, month = end.year, end.month
    for _ in range(count):
        months.append((year - 1911, month, f"{year}-{month:02d}"))
        month -= 1
        if month == 0:
            year -= 1
            month = 12
    months.reverse()
    return months
