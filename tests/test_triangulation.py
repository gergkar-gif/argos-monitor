import sqlite3
import unittest

from argos import db as dbmod, export


def _make_db():
    mem = sqlite3.connect(":memory:")
    mem.row_factory = sqlite3.Row
    mem.executescript(dbmod.SCHEMA)
    return mem


class TestTriangulationExport(unittest.TestCase):
    def test_four_bucket_split_strips_syndication_and_builds_framing(self):
        mem = _make_db()
        sources = [
            ("vna", "VNA", "domestic", "wire", "state_controlled"),
            ("nhandan", "Nhan Dan", "domestic", "media", "state_controlled"),
            ("vnexp", "VnExpress", "domestic", "media", "independent"),
            ("rfa_vi", "RFA Vietnamese", "abroad_local", "media", "opposition"),
            ("reuters", "Reuters", "international", "wire", "independent"),
        ]
        for sid, name, scope, kind, align in sources:
            mem.execute(
                "INSERT INTO source (id, name, scope, kind, alignment, bias, factuality) VALUES (?, ?, ?, ?, ?, 'center', 'high')",
                (sid, name, scope, kind, align),
            )
        articles = [
            (1, "vna", "https://vna/1", "Tieu de nha nuoc", "vi", None),
            (2, "nhandan", "https://nd/2", "Tieu de nha nuoc (ban sao)", "vi", 1),  # syndicated copy of 1
            (3, "vnexp", "https://vne/3", "Bao doc lap dua tin", "vi", None),
            (4, "rfa_vi", "https://rfa/4", "Tin tu hai ngoai", "vi", None),
            (5, "reuters", "https://reuters/5", "International framing headline", "en", None),
        ]
        for aid, sid, url, title, lang, syn in articles:
            mem.execute(
                "INSERT INTO article (id, source_id, url, title, language, published_at, syndicated_of, relevant, country) "
                "VALUES (?, ?, ?, ?, ?, '2026-11-26T08:00:00+00:00', ?, 1, 'vietnam')",
                (aid, sid, url, title, lang, syn),
            )
        mem.execute("INSERT INTO translation (article_id, text_en) VALUES (1, 'State headline in English')")
        mem.execute(
            "INSERT INTO story (id, country, window_days, category, score, first_seen, last_seen, representative_article_id) "
            "VALUES (10, 'vietnam', 1, 'internal_politics', 9.0, '2026-11-26T08:00:00+00:00', '2026-11-26T08:00:00+00:00', 1)"
        )
        for aid in (1, 2, 3, 4, 5):
            mem.execute("INSERT INTO story_article (story_id, article_id, similarity) VALUES (10, ?, 0.97)", (aid,))

        s_row = mem.execute("SELECT * FROM story WHERE id=10").fetchone()
        st = export._story(mem, s_row)
        tri = st["triangulation"]

        self.assertEqual(tri["counts"], {
            "domestic_state": 1,
            "domestic_independent": 1,
            "exile": 1,
            "international": 1,
        })
        self.assertEqual(tri["reprints"], 1)
        self.assertIsNone(tri["blindspot"])
        self.assertEqual(st["by_scope"], {"domestic": 2, "abroad_local": 1, "international": 1})
        self.assertEqual([f["bucket"] for f in tri["framing"]], [
            "domestic_state", "domestic_independent", "exile", "international"
        ])
        self.assertEqual(tri["framing"][0]["en_title"], "State headline in English")
        mem.close()

    def test_blindspot_classifications(self):
        mem = _make_db()
        mem.execute("INSERT INTO source (id, name, scope, kind, alignment) VALUES ('st1', 'State 1', 'domestic', 'official', 'state_controlled')")
        mem.execute("INSERT INTO source (id, name, scope, kind, alignment) VALUES ('st2', 'State 2', 'domestic', 'media', 'pro_government')")
        mem.execute("INSERT INTO source (id, name, scope, kind, alignment) VALUES ('ex1', 'Exile 1', 'abroad_local', 'media', 'opposition')")
        mem.execute("INSERT INTO source (id, name, scope, kind, alignment) VALUES ('ex2', 'Exile 2', 'abroad_local', 'media', 'opposition')")
        mem.execute("INSERT INTO source (id, name, scope, kind, alignment) VALUES ('in1', 'Intl 1', 'international', 'wire', 'independent')")
        mem.execute("INSERT INTO source (id, name, scope, kind, alignment) VALUES ('di1', 'DomInd 1', 'domestic', 'media', 'independent')")
        mem.execute("INSERT INTO source (id, name, scope, kind, alignment) VALUES ('di2', 'DomInd 2', 'domestic', 'media', 'independent')")
        mem.execute("INSERT INTO source (id, name, scope, kind, alignment) VALUES ('di3', 'DomInd 3', 'domestic', 'media', 'independent')")

        def run_story(story_id, src_ids):
            mem.execute(
                "INSERT INTO story (id, country, window_days, category, score, first_seen, last_seen, representative_article_id) "
                "VALUES (?, 'vietnam', 1, 'internal_politics', 5.0, '2026-11-26T08:00:00+00:00', '2026-11-26T08:00:00+00:00', ?)",
                (story_id, story_id * 100),
            )
            for idx, sid in enumerate(src_ids):
                aid = story_id * 100 + idx
                mem.execute(
                    "INSERT INTO article (id, source_id, url, title, language, published_at, relevant, country) "
                    "VALUES (?, ?, ?, ?, 'en', '2026-11-26T08:00:00+00:00', 1, 'vietnam')",
                    (aid, sid, f"https://ex/{aid}", f"Title {aid}"),
                )
                mem.execute("INSERT INTO story_article (story_id, article_id, similarity) VALUES (?, ?, 0.98)", (story_id, aid))
            row = mem.execute("SELECT * FROM story WHERE id=?", (story_id,)).fetchone()
            return export._story(mem, row)["triangulation"]

        self.assertEqual(run_story(1, ["st1", "st2"])["blindspot"], "state_only")
        self.assertEqual(run_story(2, ["ex1", "ex2"])["blindspot"], "exile_only")
        self.assertEqual(run_story(3, ["ex1", "in1"])["blindspot"], "external_only")
        self.assertEqual(run_story(4, ["di1", "di2", "di3"])["blindspot"], "domestic_only")
        self.assertIsNone(run_story(5, ["di1", "di2"])["blindspot"])
        mem.close()


if __name__ == "__main__":
    unittest.main()
