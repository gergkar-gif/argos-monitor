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

    def test_sharding_partitions_all_desks_and_merges_cleanly(self):
        import json
        import os
        import tempfile
        from pathlib import Path
        from argos import export, packs

        all_ids = packs.all_pack_ids()
        seen = []
        for i in range(4):
            with patch.dict(os.environ, {"ARGOS_SHARD": f"{i}/4"}):
                seen.extend(packs.pack_ids())
        self.assertEqual(sorted(seen), all_ids)
        self.assertEqual(len(seen), len(set(seen)))

        now_iso = self.now.isoformat(timespec="seconds")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            s0 = root / "shards" / "site-shard-0"
            s1 = root / "shards" / "site-shard-1"
            out = root / "out"
            s0.mkdir(parents=True)
            s1.mkdir(parents=True)

            stories = [{"id": i, "category": "economics" if i % 2 else "foreign_policy",
                        "score": 5.0, "headline": {"title": f"Story {i}", "url": f"https://ex/{i}", "source": "S", "language": "en"},
                        "sources": [], "themes": [], "independent_sources": 2} for i in range(24)]
            payload = {"stories": stories, "totals": {"economics": 12, "foreign_policy": 12, "other": 0}}
            for sd, cid, name in ((s0, "vietnam", "Vietnam"), (s1, "france", "France")):
                (sd / f"{cid}-7d.json").write_text(json.dumps(payload), encoding="utf-8")
                (sd / f"{cid}-24h.json").write_text(json.dumps(payload), encoding="utf-8")
                (sd / "index.json").write_text(json.dumps({"countries": [{"id": cid, "name": name, "region": "Test"}]}), encoding="utf-8")
                (sd / "sources.json").write_text(json.dumps({
                    "generated_at": now_iso,
                    "telemetry": {cid: {"articles_indexed": 1000, "last_fetched": now_iso}},
                    "sources": {cid: []},
                }), encoding="utf-8")
                (sd / "health.json").write_text(json.dumps({
                    "generated_at": now_iso,
                    "summary": {"desks": 1, "healthy": 1, "degraded": 0, "critical": 0, "live_feeds": 5, "failing_feeds": 0, "zombie_feeds": 0, "pending_feeds": 0},
                    "countries": {cid: {"status": "healthy", "live": 5, "total": 5, "failing": 0, "zombie": 0, "pending": 0}},
                    "issues": [],
                }), encoding="utf-8")

            count = export.merge_shards(root / "shards", out_dir=out)
            self.assertEqual(count, 2)
            self.assertTrue(health.verify_export(out))
            merged_health = json.loads((out / "health.json").read_text(encoding="utf-8"))
            self.assertEqual(merged_health["summary"]["desks"], 2)
            self.assertEqual(merged_health["summary"]["live_feeds"], 10)
            self.assertTrue((out / "home.json").exists())

    def test_write_desk_feeds_generates_valid_rss(self):
        import json
        import tempfile
        import xml.etree.ElementTree as ET
        from pathlib import Path
        from argos import watch

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "data"
            data_dir.mkdir()
            (data_dir / "vietnam-7d.json").write_text(json.dumps({
                "country": "vietnam",
                "stories": [{
                    "category": "foreign_policy",
                    "last_seen": "2026-12-02T03:00:00+00:00",
                    "independent_sources": 4,
                    "articles": 6,
                    "headline": {"title": "Hanoi & Tokyo sign pact", "url": "https://example.com/a?x=1&y=2"},
                    "excerpts": [{"text": "Official joint statement released today."}],
                }],
            }), encoding="utf-8")
            n = watch.write_desk_feeds(data_dir)
            self.assertEqual(n, 1)
            xml_path = Path(tmp) / "feeds" / "vietnam.xml"
            self.assertTrue(xml_path.exists())
            root = ET.fromstring(xml_path.read_text(encoding="utf-8"))
            items = root.findall("./channel/item")
            self.assertEqual(len(items), 1)
            self.assertIn("4 independent outlets", items[0].findtext("description"))
            self.assertIn("Official joint statement", items[0].findtext("description"))


if __name__ == "__main__":
    unittest.main()
