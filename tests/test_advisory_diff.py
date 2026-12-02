import sqlite3
import unittest

from argos import crisis, db as dbmod


class TestAdvisoryDiffAndSanctions(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.executescript(dbmod.SCHEMA)

    def tearDown(self):
        self.db.close()

    def test_parse_us_level(self):
        self.assertEqual(crisis._parse_us_level("Yemen - Level 4: Do Not Travel"), 4)
        self.assertEqual(crisis._parse_us_level("Vietnam - Level 1: Exercise Normal Precautions"), 1)
        self.assertIsNone(crisis._parse_us_level("General notice"))

    def test_advisory_diff_upgrade_downgrade_and_steady(self):
        # First observation records baseline with no diff
        d0 = crisis._track_advisory_diff(
            self.db, "yemen", "us_state", 2, "Yemen - Level 2", "2026-11-01T00:00:00+00:00", "2026-12-01T00:00:00+00:00"
        )
        self.assertIsNone(d0)

        # Identical observation produces no diff
        d1 = crisis._track_advisory_diff(
            self.db, "yemen", "us_state", 2, "Yemen - Level 2", "2026-11-01T00:00:00+00:00", "2026-12-01T02:00:00+00:00"
        )
        self.assertIsNone(d1)

        # Upgrade from Level 2 -> Level 4
        d2 = crisis._track_advisory_diff(
            self.db, "yemen", "us_state", 4, "Yemen - Level 4: Do Not Travel", "2026-12-01T03:00:00+00:00", "2026-12-01T04:00:00+00:00"
        )
        self.assertIsNotNone(d2)
        self.assertEqual(d2["change"], "UPGRADE")
        self.assertEqual(d2["prev_level"], "Level 2")
        self.assertEqual(d2["new_level"], "Level 4")

        # Downgrade from Level 4 -> Level 3
        d3 = crisis._track_advisory_diff(
            self.db, "yemen", "us_state", 3, "Yemen - Level 3: Reconsider Travel", "2026-12-02T03:00:00+00:00", "2026-12-02T04:00:00+00:00"
        )
        self.assertIsNotNone(d3)
        self.assertEqual(d3["change"], "DOWNGRADE")
        self.assertEqual(d3["prev_level"], "Level 4")
        self.assertEqual(d3["new_level"], "Level 3")

    def test_sanctions_keyword_filter(self):
        self.assertIsNotNone(crisis.SANCTIONS_RE.search("Council adopts restrictive measures against Belarus"))
        self.assertIsNotNone(crisis.SANCTIONS_RE.search("OFAC announces new Iran sanctions designations"))
        self.assertIsNone(crisis.SANCTIONS_RE.search("Council approves fisheries quota agreement for 2027"))


if __name__ == "__main__":
    unittest.main()
