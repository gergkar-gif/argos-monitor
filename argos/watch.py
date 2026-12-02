"""Stage: write site/watch.xml, an RSS feed of the exported stories that mention a word from watchlist.yaml.
Only headlines and links, as on the site. Subscribe to <site address>/watch.xml in any feed reader."""
import json
import re
from datetime import datetime, timezone
from email.utils import format_datetime
from xml.sax.saxutils import escape

import yaml

from . import packs
from .config import ROOT
from .export import SITE_DATA


def _rss_item(s, category_label, desc_prefix=""):
    h_obj = s.get("headline") or {}
    title = h_obj.get("en_title") or h_obj.get("title") or ""
    url = h_obj.get("url") or ""
    if not (title and url):
        return ""
    seen = s.get("last_seen") or s.get("first_seen") or datetime.now(timezone.utc).isoformat(timespec="seconds")
    try:
        pub = format_datetime(datetime.fromisoformat(seen))
    except ValueError:
        pub = format_datetime(datetime.now(timezone.utc))
    excerpts = s.get("excerpts") or []
    quote = f' — "{excerpts[0]["text"][:220]}"' if excerpts and excerpts[0].get("text") else ""
    indep = s.get("independent_sources", 1)
    arts = s.get("articles", 1)
    desc = f"{desc_prefix}{indep} independent outlets ({arts} articles){quote}"
    return (
        f"<item><title>{escape(title)}</title><link>{escape(url)}</link>"
        f"<guid>{escape(url)}</guid><category>{escape(category_label)}</category>"
        f"<description>{escape(desc)}</description><pubDate>{pub}</pubDate></item>"
    )


def write_desk_feeds(site_data_dir=None):
    """Write one RSS 2.0 feed per country desk (site/feeds/<country>.xml) for desk-officer readers."""
    base = site_data_dir or SITE_DATA
    feeds_dir = base.parent / "feeds"
    feeds_dir.mkdir(parents=True, exist_ok=True)
    written = 0
    for f in sorted(base.glob("*-7d.json")):
        d = json.loads(f.read_text(encoding="utf8"))
        cid = d.get("country")
        if not cid:
            continue
        stories = (d.get("stories") or [])[:40]
        body = "".join(_rss_item(s, s.get("category") or "other") for s in stories)
        label = cid.replace("_", " ").title()
        xml = (
            '<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel>'
            f"<title>Argos Monitor — {escape(label)} Desk</title>"
            f"<link>https://argosmonitor.uk/#country={escape(cid)}</link>"
            f"<description>Verified multi-source press brief for {escape(label)} (Argos Monitor)</description>"
            f"{body}</channel></rss>"
        )
        (feeds_dir / f"{cid}.xml").write_text(xml, encoding="utf8")
        written += 1
    print(f"watch: wrote {written} per-desk RSS feeds to {feeds_dir}")
    return written


def run(db=None):
    raw_words = [str(w).strip() for w in (yaml.safe_load((ROOT / "watchlist.yaml").read_text(encoding="utf8")) or {}).get("watch", []) if str(w).strip()]
    matchers = [(w, re.compile(packs._term_regex(w), re.I)) for w in raw_words]
    items = []
    for f in sorted(SITE_DATA.glob("*-7d.json")):
        d = json.loads(f.read_text(encoding="utf8"))
        for s in d["stories"]:
            h_obj = s.get("headline") or {}
            text = " ".join([
                h_obj.get("title") or "",
                h_obj.get("en_title") or "",
                *(r.get("title") or "" for r in s.get("sources", [])),
                *(x.get("text") or "" for x in s.get("excerpts", [])),
            ])
            hit = [w for w, rx in matchers if rx.search(text)]
            if hit:
                items.append((s["last_seen"], d["country"], hit, s))
    items.sort(key=lambda i: i[0], reverse=True)
    body = "".join(_rss_item(s, c, desc_prefix=f"{', '.join(hit)}: ") for _, c, hit, s in items[:100])
    (SITE_DATA.parent / "watch.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Argos Monitor watchlist</title>'
        f"<link>https://argosmonitor.uk/</link><description>Argos Monitor watchlist feed</description>{body}</channel></rss>",
        encoding="utf8")
    print(f"watch: {len(items)} stories match {len(raw_words)} words")
    write_desk_feeds(SITE_DATA)
