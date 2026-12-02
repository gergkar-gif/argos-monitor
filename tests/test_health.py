import sqlite3
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from argos import db as dbmod, health


class TestHealth(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.executescript(dbmod.SCHEMA)
        self.now = datetime(2026, 12, 2, 12, 0, 0, tzinfo=timezone.utc)

    def tearDown(self):
        self.db.close()

    def test_classify_feed_states(self):
        recent = (self.now - timedelta(hours=4)).isoformat(timespec="seconds")
        old_art = (self.now - timedelta(days=20)).isoformat(timespec="seconds")
        old_fetch = (self.now - timedelta(hours=60)).isoformat(timespec="seconds")

        self.assertEqual(health._classify_feed(None, None, self.now), "pending")
        self.assertEqual(
            health._classify_feed(
                {"last_ok_at": None, "last_error": None, "consecutive_errors": 0},
                None,
                self.now,
            ),
            "pending",
        )
        self.assertEqual(
            health._classify_feed(
                {"last_ok_at": recent, "last_error": None, "consecutive_errors": 0},
                recent,
                self.now,
            ),
            "live",
        )
        self.assertEqual(
            health._classify_feed(
                {"last_ok_at": recent, "last_error": None, "consecutive_errors": 0},
                old_art,
                self.now,
            ),
            "zombie",
        )
        self.assertEqual(
            health._classify_feed(
                {"last_ok_at": recent, "last_error": "HTTP 403", "consecutive_errors": 3},
                recent,
                self.now,
            ),
            "failing",
        )
        self.assertEqual(
            health._classify_feed(
                {"last_ok_at": old_fetch, "last_error": "HTTP 404", "consecutive_errors": 1},
                recent,
                self.now,
            ),
            "failing",
        )

    def test_evaluate_health_desk_rollups_and_issue_markdown(self):
        recent = (self.now - timedelta(hours=2)).isoformat(timespec="seconds")
        fake_packs = {
            "alpha": {
                "id": "alpha",
                "name": "Alpha",
                "sources": [
                    {"id": "a1", "name": "A1", "scope": "domestic", "feeds": [{"url": "https://a1.test/rss"}]},
                    {"id": "a2", "name": "A2", "scope": "domestic", "feeds": [{"url": "https://a2.test/rss"}]},
                ],
            },
            "beta": {
                "id": "beta",
                "name": "Beta",
                "sources": [
                    {"id": "b1", "name": "B1", "scope": "domestic", "feeds": [{"url": "https://b1.test/rss"}]},
                    {"id": "b2", "name": "B2", "scope": "domestic", "feeds": [{"url": "https://b2.test/rss"}]},
                    {"id": "b3", "name": "B3", "scope": "international", "feeds": [{"url": "https://b3.test/rss"}]},
                ],
            },
        }
        # Alpha: 2/2 live + recent articles -> healthy
        self.db.execute("INSERT INTO feed (id, source_id, url, active, last_ok_at, consecutive_errors) VALUES (1,'a1','https://a1.test/rss',1,?,0)", (recent,))
        self.db.execute("INSERT INTO feed (id, source_id, url, active, last_ok_at, consecutive_errors) VALUES (2,'a2','https://a2.test/rss',1,?,0)", (recent,))
        self.db.execute("INSERT INTO article (id, source_id, feed_id, url, title, published_at, fetched_at, country) VALUES (1,'a1',1,'https://a1.test/1','t',?,?, 'alpha')", (recent, recent))
        self.db.execute("INSERT INTO article (id, source_id, feed_id, url, title, published_at, fetched_at, country) VALUES (2,'a2',2,'https://a2.test/1','t',?,?, 'alpha')", (recent, recent))

        # Beta: 1 live, 2 failing -> 33% live -> critical
        self.db.execute("INSERT INTO feed (id, source_id, url, active, last_ok_at, last_error, consecutive_errors) VALUES (3,'b1','https://b1.test/rss',1,?,NULL,0)", (recent,))
        self.db.execute("INSERT INTO feed (id, source_id, url, active, last_ok_at, last_error, consecutive_errors) VALUES (4,'b2','https://b2.test/rss',1,NULL,'HTTP 403',5)")
        self.db.execute("INSERT INTO feed (id, source_id, url, active, last_ok_at, last_error, consecutive_errors) VALUES (5,'b3','https://b3.test/rss',1,NULL,'HTTP 404',4)")
        self.db.execute("INSERT INTO article (id, source_id, feed_id, url, title, published_at, fetched_at, country) VALUES (3,'b1',3,'https://b1.test/1','t',?,?, 'beta')", (recent, recent))
        self.db.commit()

        with patch("argos.health.packs.pack_ids", return_value=["alpha", "beta"]), \
             patch("argos.health.packs.load", side_effect=lambda cid: fake_packs[cid]):
            res = health.evaluate_health(self.db, now_dt=self.now)

        self.assertEqual(res["countries"]["alpha"]["status"], "healthy")
        self.assertEqual(res["countries"]["beta"]["status"], "critical")
        self.assertEqual(res["summary"]["healthy"], 1)
        self.assertEqual(res["summary"]["critical"], 1)
        self.assertEqual(len(res["issues"]), 1)
        md = health.format_issue_markdown(res)
        self.assertIn("[CRITICAL] Beta", md)
        self.assertIn("HTTP 403", md)

    def test_verify_export_gate(self):
        import json
        import tempfile
        from pathlib import Path

        now_iso = self.now.isoformat(timespec="seconds")
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            (p / "index.json").write_text(json.dumps({"countries": [{"id": "vietnam"}, {"id": "france"}]}), encoding="utf-8")
            (p / "health.json").write_text(json.dumps({"summary": {}}), encoding="utf-8")
            (p / "sources.json").write_text(json.dumps({
                "generated_at": now_iso,
                "telemetry": {
                    "vietnam": {"articles_indexed": 2000, "last_fetched": now_iso},
                    "france": {"articles_indexed": 2000, "last_fetched": now_iso},
                },
            }), encoding="utf-8")
            good_stories = [{"id": i, "category": "economics" if i % 2 else "foreign_policy"} for i in range(25)]
            good_payload = {"stories": good_stories, "totals": {"economics": 12, "foreign_policy": 13, "other": 0}}
            (p / "vietnam-7d.json").write_text(json.dumps(good_payload), encoding="utf-8")
            (p / "france-7d.json").write_text(json.dumps(good_payload), encoding="utf-8")
            self.assertTrue(health.verify_export(p))

            # Wiped active desk must fail gate
            (p / "vietnam-7d.json").write_text(json.dumps({"stories": [], "totals": {"other": 0}}), encoding="utf-8")
            with self.assertRaises(RuntimeError) as ctx:
                health.verify_export(p)
            self.assertIn("vietnam: 0 stories", str(ctx.exception))

            # NULL / 100% other classification must fail gate
            (p / "vietnam-7d.json").write_text(json.dumps(good_payload), encoding="utf-8")
            bad_cat = {"stories": [{"id": i, "category": None} for i in range(25)], "totals": {"economics": 0, "other": 25}}
            (p / "france-7d.json").write_text(json.dumps(bad_cat), encoding="utf-8")
            with self.assertRaises(RuntimeError) as ctx:
                health.verify_export(p)
            self.assertIn("france", str(ctx.exception))

    def test_cluster_clear_window_is_isolated(self):
        from argos import cluster
        self.db.execute("INSERT INTO story (id, country, window_days, category) VALUES (1, 'vietnam', 7, 'economics')")
        self.db.execute("INSERT INTO story (id, country, window_days, category) VALUES (2, 'vietnam', 1, 'economics')")
        self.db.execute("INSERT INTO story (id, country, window_days, category) VALUES (3, 'ukraine', 7, 'foreign_policy')")
        self.db.commit()

        cluster._clear_window(self.db, "vietnam", 7)
        self.db.commit()

        remaining = {(r["country"], r["window_days"]) for r in self.db.execute("SELECT country, window_days FROM story").fetchall()}
        self.assertEqual(remaining, {("vietnam", 1), ("ukraine", 7)})


if __name__ == "__main__":
    unittest.main()
