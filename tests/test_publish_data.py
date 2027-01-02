import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import publish_data as pub


def run(*args, cwd=None):
    return subprocess.check_output(["git", *args], cwd=cwd, stderr=subprocess.STDOUT).decode().strip()


def dt(value):
    return datetime.fromisoformat(value + "+08:00")


class PublishDataTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = os.getcwd()
        base = Path(self.tmp.name)
        self.remote = base / "remote.git"
        self.work = base / "work"
        run("init", "--bare", "-b", "main", str(self.remote))
        run("init", "-b", "main", str(self.work))
        os.chdir(self.work)
        run("config", "user.name", "Test")
        run("config", "user.email", "test@example.invalid")
        Path("data").mkdir()
        Path("assets").mkdir()
        shutil.copy(ROOT / "assets/data-lamp.js", "assets/data-lamp.js")
        shutil.copy(ROOT / "vercel.json", "vercel.json")
        Path("app.txt").write_text("original code")
        self.write("all_stocks.json", {"updatedAt": "0", "stocks": [{"code": "2330", "price": 100}],
                                      "dataHealth": {"updatedAt": "0", "sources": {"twseQuotes": {"ok": True, "lastSuccessAt": "0"}}}})
        self.write("notify_state.json", {"lastSentDate": "2027-01-02"})
        self.write("ai_team_book.json", {"trades": []})
        run("add", ".")
        run("commit", "-m", "initial")
        run("remote", "add", "origin", str(self.remote))
        run("push", "-u", "origin", "main")
        self.old_pause = pub.pause
        pub.pause = lambda attempt: None

    def tearDown(self):
        pub.pause = self.old_pause
        os.chdir(self.old)
        self.tmp.cleanup()

    def write(self, name, data):
        Path("data", name).write_text(json.dumps(data), encoding="utf-8")

    def read(self, name):
        return json.loads(Path("data", name).read_text(encoding="utf-8"))

    def remote_data(self, name, branch="main"):
        return json.loads(run("--git-dir", str(self.remote), "show", f"{branch}:data/{name}"))

    def head(self, branch="main"):
        return run("--git-dir", str(self.remote), "rev-parse", branch)

    def count(self):
        return int(run("--git-dir", str(self.remote), "rev-list", "--count", "main")) - 1

    def quiet(self, fn, *args):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return fn(*args)

    def checkout_main(self):
        run("fetch", "origin", "+refs/heads/main:refs/remotes/origin/main")
        run("reset", "--hard", "origin/main")

    def prepare(self):
        self.checkout_main()
        self.quiet(pub.prepare)

    def price(self, value, stamp="1"):
        d = self.read("all_stocks.json")
        d["stocks"][0]["price"] = value
        d["updatedAt"] = stamp
        d["dataHealth"]["updatedAt"] = stamp
        d["dataHealth"]["sources"]["twseQuotes"]["lastSuccessAt"] = stamp
        self.write("all_stocks.json", d)

    def refresh(self, when, value=None):
        self.prepare()
        if value is not None:
            self.price(value, when)
        self.quiet(pub.finish, lambda: dt(when))

    def developer(self, path, content):
        self.checkout_main()
        Path(path).write_text(content, encoding="utf-8")
        run("add", ".")
        run("commit", "-m", "developer change")
        run("push", "origin", "main")

    def test_trading_day_has_four_windows_and_preserves_pending_state(self):
        times = ["01:00", "08:00", "08:10", "09:30", "11:29", "11:30", "12:00",
                 "16:29", "16:30", "17:20", "21:05", "22:20"]
        for i, t in enumerate(times, 1):
            self.prepare()
            self.price(100 + i, t)
            self.write("notify_state.json", {"lastSentDate": "2027-01-04"})
            book = self.read("ai_team_book.json")
            self.assertEqual(book["trades"], list(range(1, i)))
            book["trades"].append(i)
            self.write("ai_team_book.json", book)
            # The market pipeline restores data before retrying.
            run("restore", "--", "data")
            self.assertEqual(self.read("ai_team_book.json")["trades"], list(range(1, i)))
            if i > 1:
                self.assertEqual(self.read("notify_state.json")["lastSentDate"], "2027-01-04")
            self.price(100 + i, t)
            self.write("notify_state.json", {"lastSentDate": "2027-01-04"})
            book["trades"] = list(range(1, i + 1))
            self.write("ai_team_book.json", book)
            self.quiet(pub.finish, lambda t=t: dt("2027-01-04T" + t))
        self.assertEqual(self.count(), 4)
        self.assertEqual(self.remote_data("all_stocks.json")["stocks"][0]["price"], 111)
        self.assertEqual(self.remote_data("all_stocks.json", pub.PENDING)["stocks"][0]["price"], 112)

    def test_timestamp_only_and_notification_changes_do_not_deploy(self):
        self.prepare()
        self.price(100, "later")
        self.write("notify_state.json", {"lastSentDate": "2027-01-04"})
        self.quiet(pub.finish, lambda: dt("2027-01-04T08:00"))
        self.assertEqual(self.count(), 0)
        self.prepare()
        self.assertEqual(self.read("notify_state.json")["lastSentDate"], "2027-01-04")
        self.price(101, "even later")
        self.quiet(pub.finish, lambda: dt("2027-01-04T08:20"))
        self.assertEqual(self.count(), 1)
        self.assertEqual(self.remote_data("notify_state.json")["lastSentDate"], "2027-01-04")

    def test_weekends_and_holidays_deploy_once(self):
        for day in ["2027-01-01", "2027-01-02", "2027-01-03"]:
            before = self.count()
            for i, t in enumerate(["00:02", "08:00", "12:00", "21:05"]):
                self.refresh(f"{day}T{t}", 200 + before * 10 + i)
                if t == "00:02":
                    self.assertEqual(self.count(), before)
            self.assertEqual(self.count(), before + 1)

    def test_unchanged_window_can_publish_later_change(self):
        self.refresh("2027-01-04T16:30", 100)
        self.assertEqual(self.count(), 0)
        self.refresh("2027-01-04T17:20", 105)
        self.assertEqual(self.count(), 1)
        self.refresh("2027-01-04T17:40", 106)
        self.assertEqual(self.count(), 1)
        # A delayed run still publishes the latest available window once.
        self.refresh("2027-01-04T23:30", 107)
        self.assertEqual(self.count(), 2)

    def test_developer_code_and_data_are_preserved(self):
        self.refresh("2027-01-04T08:00", 110)
        self.refresh("2027-01-04T09:00", 120)
        self.developer("app.txt", "new code")
        self.developer("data/ai_team_book.json", json.dumps({"trades": ["manual"]}))

        self.prepare()
        self.assertEqual(self.read("all_stocks.json")["stocks"][0]["price"], 120)
        self.assertEqual(self.read("ai_team_book.json")["trades"], ["manual"])
        self.price(130)
        self.quiet(pub.finish, lambda: dt("2027-01-04T11:30"))
        self.assertEqual(run("--git-dir", str(self.remote), "show", "main:app.txt"), "new code")
        self.assertEqual(self.remote_data("ai_team_book.json")["trades"], ["manual"])

        self.developer("data/ai_team_book.json", json.dumps({"trades": ["after publication"]}))
        self.prepare()
        self.assertEqual(self.read("ai_team_book.json")["trades"], ["after publication"])
        self.assertEqual(self.read("all_stocks.json")["stocks"][0]["price"], 130)

    def test_concurrent_main_push_during_pipeline(self):
        self.refresh("2027-01-04T08:00", 110)
        self.refresh("2027-01-04T09:00", 120)
        self.prepare()
        self.price(130)
        # Simulate another clone pushing a code change while this pipeline runs.
        other = Path(self.tmp.name) / "other"
        run("clone", "-q", str(self.remote), str(other))
        run("config", "user.name", "Other", cwd=other)
        run("config", "user.email", "other@example.invalid", cwd=other)
        (other / "app.txt").write_text("concurrent code")
        run("add", ".", cwd=other)
        run("commit", "-m", "concurrent", cwd=other)
        run("push", "origin", "main", cwd=other)
        self.quiet(pub.finish, lambda: dt("2027-01-04T11:30"))
        self.assertEqual(run("--git-dir", str(self.remote), "show", "main:app.txt"), "concurrent code")
        self.assertEqual(self.remote_data("all_stocks.json")["stocks"][0]["price"], 130)

    def test_failed_publication_keeps_data_for_next_run(self):
        self.prepare()
        self.price(150)
        original = pub.push

        def fail_main(commit, branch):
            if branch == "main":
                return False
            return original(commit, branch)

        pub.push = fail_main
        try:
            with self.assertRaises(RuntimeError):
                self.quiet(pub.finish, lambda: dt("2027-01-04T08:00"))
        finally:
            pub.push = original
        self.assertEqual(self.count(), 0)
        self.assertEqual(self.remote_data("all_stocks.json", pub.PENDING)["stocks"][0]["price"], 150)
        self.refresh("2027-01-04T08:10")
        self.assertEqual(self.remote_data("all_stocks.json")["stocks"][0]["price"], 150)

    def test_pending_branch_is_disabled_in_vercel(self):
        cfg = json.loads((ROOT / "vercel.json").read_text())
        self.assertIs(cfg["git"]["deploymentEnabled"][pub.PENDING], False)
        self.assertNotIn("main", cfg["git"]["deploymentEnabled"])


if __name__ == "__main__":
    unittest.main()
