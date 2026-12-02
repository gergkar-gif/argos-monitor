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

    def test_run_noops_without_credentials(self):
        self.assertEqual(archive.run(None), 0)


if __name__ == "__main__":
    unittest.main()
