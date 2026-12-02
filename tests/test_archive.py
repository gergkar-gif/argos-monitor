import json
import tempfile
import unittest
from pathlib import Path

from argos import archive


class TestArchive(unittest.TestCase):
    def test_story_to_row_excludes_full_text_and_generates_stable_key(self):
        story = {
            "id": 42,
            "story_key": "abc123def456",
            "category": "foreign_policy",
            "first_seen": "2026-12-01T01:00:00+00:00",
            "last_seen": "2026-12-01T08:00:00+00:00",
            "independent_sources": 4,
            "articles": 6,
            "evidence": "OFFICIAL",
            "official_primary": True,
            "perspectives": {"state_share": 0.25},
            "themes": ["Diplomacy", "Trade"],
            "headline": {
                "title": "Trade agreement signed",
                "en_title": "Trade agreement signed",
                "url": "https://example.org/trade-1",
                "source": "MFA",
                "language": "en",
            },
            "excerpts": [{"text": "The ministers signed the treaty.", "source": "MFA", "scope": "domestic", "url": "https://example.org/trade-1"}],
            "sources": [{"title": "Trade agreement signed", "url": "https://example.org/trade-1", "source": "MFA", "scope": "domestic", "kind": "official_primary"}],
        }
        row = archive.story_to_row("vietnam", story)
        self.assertIsNotNone(row)
        self.assertEqual(row[0], "abc123def456")
        self.assertEqual(row[1], "vietnam")
        self.assertEqual(row[2], "2026-12-01")
        self.assertEqual(row[14], 1)  # official_primary
        self.assertAlmostEqual(row[15], 0.25)

    def test_collect_rows_deduplicates_across_7d_and_24h(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            sample = {
                "country": "vietnam",
                "stories": [{
                    "story_key": "k1",
                    "category": "economics",
                    "first_seen": "2026-12-01T00:00:00+00:00",
                    "last_seen": "2026-12-01T05:00:00+00:00",
                    "headline": {"title": "GDP rises", "url": "https://ex.org/1", "source": "VnExpress"},
                }],
            }
            (p / "vietnam-7d.json").write_text(json.dumps(sample), encoding="utf-8")
            (p / "vietnam-24h.json").write_text(json.dumps(sample), encoding="utf-8")
            rows = archive.collect_rows(p)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0][0], "k1")

    def test_select_desk_stories_caps_and_backfills(self):
        # Rich desk: 60 corroborated + 20 single-source -> capped at MAX_STORIES_PER_DESK corroborated
        rich = [{"independent_sources": 3} for _ in range(60)] + [{"independent_sources": 1} for _ in range(20)]
        picked_rich = archive._select_desk_stories(rich)
        self.assertEqual(len(picked_rich), archive.MAX_STORIES_PER_DESK)
        self.assertTrue(all(s["independent_sources"] == 3 for s in picked_rich))
        # Thin desk: 2 corroborated + 15 single-source -> backfilled to MIN_STORIES_PER_DESK
        thin = [{"independent_sources": 2} for _ in range(2)] + [{"independent_sources": 1} for _ in range(15)]
        picked_thin = archive._select_desk_stories(thin)
        self.assertEqual(len(picked_thin), archive.MIN_STORIES_PER_DESK)
        # Upsert SQL skips no-op updates so FTS5 triggers don't burn D1 write quota
        sql, _ = archive.build_batch_sql([(i,) * 19 for i in range(1)])
        self.assertIn("WHERE excluded.independent_sources > archived_story.independent_sources", sql)

    def test_run_noops_without_credentials(self):
        self.assertEqual(archive.run(None), 0)


if __name__ == "__main__":
    unittest.main()
