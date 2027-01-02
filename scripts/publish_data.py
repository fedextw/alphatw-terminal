#!/usr/bin/env python3
"""Persist every data refresh on a non-deploying branch; publish to main in windows."""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

TW = timezone(timedelta(hours=8))
MAIN = "main"
PENDING = "internal-pending-data"
TRADING_SLOTS = ((8, 0), (11, 30), (16, 30), (21, 0))
CLOSED_SLOTS = ((8, 0),)


def git(*args, input=None, env=None, check=True):
    e = os.environ.copy()
    e.update({
        "GIT_AUTHOR_NAME": "AlphaTW Bot",
        "GIT_AUTHOR_EMAIL": "bot@alphatw.local",
        "GIT_COMMITTER_NAME": "AlphaTW Bot",
        "GIT_COMMITTER_EMAIL": "bot@alphatw.local",
    })
    if env:
        e.update(env)
    p = subprocess.run(["git", *args], input=input, stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, env=e)
    if check and p.returncode:
        raise RuntimeError(f"git {args[0]} failed: {p.stderr.decode('utf-8', 'replace').strip()}")
    return p


def out(*args, **kw):
    return git(*args, **kw).stdout.decode("utf-8").strip()


def state_path():
    return Path(out("rev-parse", "--git-path", "alphatw-publish-state.json"))


def is_data(path):
    parts = path.split("/")
    return len(parts) == 2 and parts[0] == "data" and parts[1].endswith(".json")


def snapshot(commit):
    if not commit:
        return {}
    raw = git("ls-tree", "-z", commit, "--", "data/").stdout
    result = {}
    for entry in raw.split(b"\0"):
        if not entry:
            continue
        info, path = entry.decode("utf-8").split("\t", 1)
        mode, kind, sha = info.split()
        if kind == "blob" and is_data(path):
            result[path] = sha
    return result


def working():
    result = {}
    for p in sorted(Path("data").glob("*.json")):
        if p.is_file():
            result[p.as_posix()] = out("hash-object", "-w", "--", p.as_posix())
    return result


def blob(sha):
    return git("cat-file", "blob", sha).stdout


def trailer(commit, key):
    if not commit:
        return None
    msg = out("show", "-s", "--format=%B", commit)
    values = re.findall(r"^" + re.escape(key) + r":\s*(\S+)\s*$", msg, re.M)
    return values[-1] if values else None


def fetch_remote():
    refs = {}
    listing = out("ls-remote", "--heads", "origin", f"refs/heads/{MAIN}", f"refs/heads/{PENDING}")
    for line in listing.splitlines():
        sha, ref = line.split()
        refs[ref.removeprefix("refs/heads/")] = sha
    if MAIN not in refs:
        raise RuntimeError("main branch not found")
    specs = [f"+refs/heads/{b}:refs/remotes/origin/{b}" for b in (MAIN, PENDING) if b in refs]
    git("fetch", "--no-tags", "origin", *specs)
    main = out("rev-parse", f"refs/remotes/origin/{MAIN}")
    pending = out("rev-parse", f"refs/remotes/origin/{PENDING}") if PENDING in refs else None
    return main, pending


def merge(base, main, pending):
    result = {}
    conflicts = []
    for p in sorted(set(base) | set(main) | set(pending)):
        b, m, q = base.get(p), main.get(p), pending.get(p)
        if m == q:
            chosen = m
        elif q == b:
            chosen = m
        elif m == b:
            chosen = q
        else:
            conflicts.append(p)
            continue
        if chosen is not None:
            result[p] = chosen
    if conflicts:
        raise RuntimeError("Conflicting data changes; preserving both branches: " + ", ".join(conflicts))
    return result


def publications(main, since=None):
    args = ["log", "--first-parent", "--format=%H%x00%B%x00", main]
    if since:
        args = ["log", "--first-parent", "--format=%H%x00%B%x00", f"{since}..{main}"]
    raw = git(*args).stdout.decode("utf-8")
    parts = raw.split("\0")
    # Each record is <sha>\0<body>\0; subsequent records start after a newline.
    result = []
    for i in range(0, len(parts) - 1, 2):
        sha = parts[i].strip()
        body = parts[i + 1]
        slot = re.search(r"^AlphaTW-Deploy-Slot:\s*(\S+)\s*$", body, re.M)
        source = re.search(r"^AlphaTW-Source-Pending:\s*(\S+)\s*$", body, re.M)
        if slot:
            result.append({"commit": sha, "slot": slot.group(1),
                           "source": source.group(1) if source else None})
    return result


def pending_base(main, pending):
    base = trailer(pending, "AlphaTW-Base-Main")
    if not base:
        raise RuntimeError("Pending data branch has no base metadata")
    ancestry = git("merge-base", "--is-ancestor", base, main, check=False)
    if ancestry.returncode:
        raise RuntimeError("Pending data base is not an ancestor of main")
    for pub in publications(main, base):
        if pub["source"] == pending:
            return snapshot(pending)
    return snapshot(base)


def merge_during_run(start_main, latest_main, initial, local):
    """Keep this run's data unless a developer changed the same published file meanwhile."""
    result = {}
    conflicts = []
    for p in sorted(set(start_main) | set(latest_main) | set(initial) | set(local)):
        s, m, i, q = start_main.get(p), latest_main.get(p), initial.get(p), local.get(p)
        if m == s:
            chosen = q
        elif m == q or q == i:
            chosen = m
        else:
            conflicts.append(p)
            continue
        if chosen is not None:
            result[p] = chosen
    if conflicts:
        raise RuntimeError("Conflicting data changes; latest pipeline data remains pending: " + ", ".join(conflicts))
    return result


def prepare():
    main, pending = fetch_remote()
    main_data = snapshot(main)
    data = main_data
    if pending:
        data = merge(pending_base(main, pending), main_data, snapshot(pending))

    # Keep the checked-out code, but load the latest persisted pipeline state.
    for p in Path("data").glob("*.json"):
        if p.is_file() and p.as_posix() not in data:
            p.unlink()
    for p, sha in data.items():
        Path(p).write_bytes(blob(sha))
    git("add", "-A", "--", "data")
    state_path().write_text(json.dumps({
        "main": main, "pending": pending, "initial": working()
    }), encoding="utf-8")
    print(f"Prepared latest pipeline data from {'pending branch' if pending else 'main'}.")


def holidays():
    text = Path("assets/data-lamp.js").read_text(encoding="utf-8")
    block = text.split("const HOLIDAYS = new Set([", 1)[1].split("]);", 1)[0]
    return set(re.findall(r"20\d{2}-\d{2}-\d{2}", block))


def current_slot(now):
    now = now.astimezone(TW)
    day = now.date().isoformat()
    trading = now.weekday() < 5 and day not in holidays()
    slots = TRADING_SLOTS if trading else CLOSED_SLOTS
    active = [s for s in slots if (now.hour, now.minute) >= s]
    if not active:
        return None
    h, m = active[-1]
    return f"{day}/{'trading' if trading else 'closed'}/{h:02d}:{m:02d}"


def normalized(path, sha):
    if sha is None:
        return None
    if path == "data/notify_state.json":
        # Internal deduplication state is always saved, but does not itself require a deployment.
        return None
    data = json.loads(blob(sha))

    def drop(obj, *keys):
        if isinstance(obj, dict):
            for k in keys:
                obj.pop(k, None)

    if path in ("data/all_stocks.json", "data/market_summary.json"):
        drop(data, "updatedAt")
        health = data.get("dataHealth")
        drop(health, "updatedAt")
        if isinstance(health, dict):
            sources = health.get("sources") or {}
            if isinstance(sources, dict):
                for source in sources.values():
                    drop(source, "lastSuccessAt")
        if path == "data/market_summary.json":
            drop(data.get("researchPillars"), "updatedAt")
    elif path == "data/pick_journal.json":
        drop(data, "updatedAt")
        drop(data.get("captureStatus"), "checkedAt")
    elif path == "data/security_roster.json":
        drop(data.get("emergingQuotes"), "checkedAt")
        for market in (data.get("markets") or {}).values():
            drop(market, "checkedAt")
    return data


def meaningful_changes(published, candidate):
    changed = []
    for p in sorted(set(published) | set(candidate)):
        a, b = published.get(p), candidate.get(p)
        if a == b:
            continue
        if a is None or b is None:
            if p != "data/notify_state.json":
                changed.append(p)
            continue
        if normalized(p, a) != normalized(p, b):
            changed.append(p)
    return changed


def decision(main, candidate, now):
    slot = current_slot(now)
    if not slot:
        return False, None, "before the first publication window today"
    published = snapshot(main)
    day = slot.split("/", 1)[0]
    used = []
    # Only recent history is needed; include a margin for clock differences.
    since = (now.astimezone(TW) - timedelta(days=3)).isoformat()
    raw = out("log", "--first-parent", f"--since={since}", "--format=%B%x00", main)
    for body in raw.split("\0"):
        for match in re.findall(r"^AlphaTW-Deploy-Slot:\s*(\S+)\s*$", body, re.M):
            if match.startswith(day + "/"):
                used.append(match)
    if slot in used:
        return False, slot, "this publication window has already deployed"
    limit = 4 if "/trading/" in slot else 1
    if len(used) >= limit:
        return False, slot, "daily publication limit reached"
    changed = meaningful_changes(published, candidate)
    if not changed:
        return False, slot, "no meaningful data changes"
    return True, slot, "changed data: " + ", ".join(changed)


def make_commit(tree_base, data, parents, message):
    with tempfile.TemporaryDirectory() as tmp:
        env = {"GIT_INDEX_FILE": str(Path(tmp) / "index")}
        git("read-tree", tree_base, env=env)
        for p in snapshot(tree_base):
            git("update-index", "--force-remove", "--", p, env=env)
        for p, sha in sorted(data.items()):
            git("update-index", "--add", "--cacheinfo", f"100644,{sha},{p}", env=env)
        tree = out("write-tree", env=env)
    args = ["commit-tree", tree]
    for parent in dict.fromkeys(p for p in parents if p):
        args += ["-p", parent]
    return out(*args, input=message.encode("utf-8"))


def push(commit, branch):
    p = git("push", "origin", f"{commit}:refs/heads/{branch}", check=False)
    if p.returncode == 0:
        return True
    remote = out("ls-remote", "--heads", "origin", f"refs/heads/{branch}")
    if remote and remote.split()[0] == commit:
        return True
    print(f"Push to {branch} failed: {p.stderr.decode('utf-8', 'replace').strip()}", file=sys.stderr)
    return False


def pause(attempt):
    time.sleep(attempt * 4)


def finish(now_fn=lambda: datetime.now(TW)):
    state = json.loads(state_path().read_text(encoding="utf-8"))
    local = working()
    for p, sha in local.items():
        json.loads(blob(sha))

    main, pending = fetch_remote()
    if pending != state["pending"]:
        raise RuntimeError("Pending data branch changed during this run; refusing to overwrite it")

    start_main = state["main"]
    config = json.loads(git("show", f"{start_main}:vercel.json").stdout.decode("utf-8-sig"))
    deployments = (config.get("git") or {}).get("deploymentEnabled")
    if not isinstance(deployments, dict) or deployments.get(PENDING) is not False:
        raise RuntimeError("Pending branch deployments are not disabled")

    saved = None
    if pending or local != snapshot(start_main):
        message = (
            "chore: save AlphaTW data without deploying\n\n"
            f"AlphaTW-Base-Main: {start_main}\n"
        )
        saved = make_commit(start_main, local, [pending or start_main, start_main], message)
        for attempt in range(1, 5):
            if push(saved, PENDING):
                break
            if attempt == 4:
                raise RuntimeError("Could not save pending data")
            pause(attempt)
            _, remote_pending = fetch_remote()
            if remote_pending != pending:
                raise RuntimeError("Pending data branch changed concurrently")

    if saved is None:
        print("No data to publish.")
        return

    # Preserve developer changes made to main while the pipeline was running.
    for attempt in range(1, 5):
        main, _ = fetch_remote()
        candidate = merge_during_run(snapshot(start_main), snapshot(main), state["initial"], local)
        now = now_fn()
        deploy, slot, reason = decision(main, candidate, now)
        if not deploy:
            print(f"Data saved to {PENDING}; deployment skipped: {reason}.")
            return
        message = (
            "chore: update AlphaTW Pro Max full market data\n\n"
            f"AlphaTW-Deploy-Slot: {slot}\n"
            f"AlphaTW-Source-Pending: {saved}\n"
        )
        commit = make_commit(main, candidate, [main], message)
        if push(commit, MAIN):
            print(f"Published {slot}; {reason}.")
            return
        if attempt < 4:
            pause(attempt)
    raise RuntimeError("Could not publish to main; latest data remains saved in pending branch")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("prepare", "finish"))
    args = parser.parse_args()
    if args.action == "prepare":
        prepare()
    else:
        finish()


if __name__ == "__main__":
    main()
