import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from scripts import notify


class NotificationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.state = Path(self.tmp.name) / "notify.json"
        mock_path = patch.object(notify, "STATE_PATH", self.state)
        mock_path.start()
        self.addCleanup(mock_path.stop)
        for name, kwargs in (
            ("load_summary", {"return_value": {"updatedAt": "snapshot"}}),
            ("build_daily_0800_report", {"return_value": "simulated briefing"}),
            ("send_telegram", {}),
            ("send_discord", {}),
        ):
            patcher = patch.object(notify, name, **kwargs)
            setattr(self, name, patcher.start())
            self.addCleanup(patcher.stop)
        # If any path accidentally reaches the real network, refuse the call.
        network = patch.object(notify.requests, "post", side_effect=AssertionError("no live sends"))
        network.start()
        self.addCleanup(network.stop)
        self.env = {
            "GITHUB_EVENT_NAME": "schedule",
            "GITHUB_EVENT_SCHEDULE": "0 0 * * *",
            "GITHUB_REF": "refs/heads/main",
            "ALPHATW_DEFAULT_BRANCH": "main",
            "TELEGRAM_BOT_TOKEN": "placeholder",
            "TELEGRAM_CHAT_ID": "placeholder",
        }

    def attempt(self, hour, minute=0, **kwargs):
        with redirect_stdout(io.StringIO()):
            return notify.run_delivery(datetime(2026, 12, 3, hour, minute, tzinfo=notify.TW_TZ), self.env, **kwargs)

    def test_late_previous_day_does_not_touch_state(self):
        self.state.write_text('{"lastSentDate":"2026-12-02"}')
        self.assertEqual(self.attempt(4, 56), 0)
        self.assertEqual(self.state.read_text(), '{"lastSentDate":"2026-12-02"}')
        self.send_telegram.assert_not_called()
        self.load_summary.assert_not_called()

    def test_primary_success_blocks_backup_and_keeps_original_stamp(self):
        self.assertEqual(self.attempt(8), 0)
        before = self.state.read_text()
        self.env["GITHUB_EVENT_SCHEDULE"] = "10 0 * * *"
        self.assertEqual(self.attempt(8, 10), 0)
        self.assertEqual(self.state.read_text(), before)
        self.assertEqual(json.loads(before)["channels"], ["telegram"])
        self.send_telegram.assert_called_once()

    def test_backup_retries_only_channel_explicitly_rejected(self):
        self.env["DISCORD_WEBHOOK_URL"] = "placeholder"
        self.send_telegram.side_effect = [notify.DeliveryRejected("simulated 429"), None]
        self.assertEqual(self.attempt(8), 1)
        self.assertEqual(json.loads(self.state.read_text())["channels"], ["discord"])
        self.env["GITHUB_EVENT_SCHEDULE"] = "10 0 * * *"
        self.assertEqual(self.attempt(8, 10), 0)
        self.assertEqual(json.loads(self.state.read_text())["channels"], ["discord", "telegram"])
        self.send_discord.assert_called_once()
        self.assertEqual(self.send_telegram.call_count, 2)

    def test_uncertain_delivery_not_repeated_or_marked_sent(self):
        self.send_telegram.side_effect = notify.DeliveryUncertain("simulated timeout")
        self.assertEqual(self.attempt(8), 1)
        self.assertEqual(self.attempt(8, 10), 1)
        doc = json.loads(self.state.read_text())
        self.assertNotIn("lastSentDate", doc)
        self.assertEqual(doc["channelStatus"], {"telegram": "uncertain"})
        self.send_telegram.assert_called_once()

    def test_preview_and_manual_are_never_live(self):
        self.env["GITHUB_REF"] = "refs/heads/preview"
        self.assertEqual(self.attempt(8), 0)
        self.assertEqual(self.attempt(13, dry_run=True), 0)
        self.env["GITHUB_REF"] = "refs/heads/main"
        self.env["GITHUB_EVENT_NAME"] = "workflow_dispatch"
        self.assertEqual(self.attempt(8), 0)
        self.assertFalse(self.state.exists())
        self.send_telegram.assert_not_called()

    def test_designated_dispatch_sends_once_and_blocks_repeat(self):
        self.env["GITHUB_EVENT_NAME"] = "workflow_dispatch"
        self.env["ALPHATW_MORNING_DISPATCH"] = "true"
        self.assertEqual(self.attempt(8), 0)
        before = self.state.read_text()
        self.assertEqual(json.loads(before)["lastSentDate"], "2026-12-03")
        self.send_telegram.assert_called_once()
        self.assertEqual(self.attempt(8, 5), 0)
        self.assertEqual(self.state.read_text(), before)
        self.send_telegram.assert_called_once()
        self.env["GITHUB_EVENT_NAME"] = "schedule"
        self.env.pop("ALPHATW_MORNING_DISPATCH", None)
        self.assertEqual(self.attempt(9, 35), 0)
        self.send_telegram.assert_called_once()

    def test_designated_dispatch_still_respects_window_and_branch(self):
        self.env["GITHUB_EVENT_NAME"] = "workflow_dispatch"
        self.env["ALPHATW_MORNING_DISPATCH"] = "true"
        self.assertEqual(self.attempt(7, 59), 0)
        self.send_telegram.assert_not_called()
        self.env["GITHUB_REF"] = "refs/heads/preview"
        self.assertEqual(self.attempt(8), 0)
        self.send_telegram.assert_not_called()
        self.assertFalse(self.state.exists())

    def test_outside_window_and_later_schedule_still_sends_once(self):
        self.assertEqual(self.attempt(7, 59), 0)
        self.send_telegram.assert_not_called()
        self.env["GITHUB_EVENT_SCHEDULE"] = "*/10 1-5 * * 1-5"
        self.assertEqual(self.attempt(8, 46), 0)
        self.send_telegram.assert_called_once()
        self.assertEqual(self.attempt(18, 36), 0)
        self.send_telegram.assert_called_once()

    def test_invalid_state_is_fail_closed(self):
        self.state.write_text("unreadable state")
        self.assertEqual(self.attempt(8), 1)
        self.send_telegram.assert_not_called()


if __name__ == "__main__":
    unittest.main()
