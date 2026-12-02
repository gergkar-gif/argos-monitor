"""Stage: sync exported story metadata (never full article text) to Cloudflare D1 for multi-year FTS5 search.

No-ops cleanly when CLOUDFLARE_D1_DATABASE_ID, CLOUDFLARE_ACCOUNT_ID, or CLOUDFLARE_API_TOKEN is not set.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import os
import urllib.error
import urllib.request

from .export import SITE_DATA

BATCH_SIZE = 5          # 5 rows x 19 columns = 95 params (<= Cloudflare D1 100-param limit)
MAX_WORKERS = 8
MAX_SOURCES_ARCHIVED = 8
MAX_EXCERPTS_ARCHIVED = 3
MAX_STORIES_PER_DESK = 40   # keep daily D1 writes well below the 100k/day free-tier cap (FTS5 multiplies writes ~5-8x)
MIN_STORIES_PER_DESK = 10   # backfill thin desks that have few corroborated stories

UPSERT_PREFIX = (
    "INSERT INTO archived_story ("
    "story_key, country, story_date, first_seen, last_seen, category, title, en_title, url, "
    "source_name, language, independent_sources, articles, evidence, official_primary, state_share, "
    "themes_json, excerpts_json, sources_json"
    ") VALUES "
)
UPSERT_SUFFIX = (
    " ON CONFLICT(story_key) DO UPDATE SET "
    "last_seen=MAX(archived_story.last_seen, excluded.last_seen), "
    "story_date=MAX(archived_story.story_date, excluded.story_date), "
    "en_title=COALESCE(excluded.en_title, archived_story.en_title), "
    "independent_sources=MAX(archived_story.independent_sources, excluded.independent_sources), "
    "articles=MAX(archived_story.articles, excluded.articles), "
    "evidence=CASE WHEN excluded.evidence='OFFICIAL' THEN 'OFFICIAL' ELSE archived_story.evidence END, "
    "official_primary=MAX(archived_story.official_primary, excluded.official_primary), "
    "state_share=excluded.state_share, "
    "themes_json=excluded.themes_json, "
    "excerpts_json=CASE WHEN length(excluded.excerpts_json) > 2 THEN excluded.excerpts_json ELSE archived_story.excerpts_json END, "
    "sources_json=excluded.sources_json "
    "WHERE excluded.independent_sources > archived_story.independent_sources "
    "OR (excluded.evidence = 'OFFICIAL' AND archived_story.evidence != 'OFFICIAL')"
)
_ROW_PH = "(" + ",".join("?" * 19) + ")"


def build_batch_sql(batch):
    sql = UPSERT_PREFIX + ",".join(_ROW_PH for _ in batch) + UPSERT_SUFFIX
    params = [v for row in batch for v in row]
    return sql, params


def make_story_key(country, story):
    if story.get("story_key"):
        return str(story["story_key"])
    h = story.get("headline") or {}
    seed = f"{country or ''}|{h.get('url') or h.get('title') or ''}"
    return hashlib.sha1(seed.encode("utf-8", errors="ignore")).hexdigest()[:12]


def story_to_row(country, s):
    """Convert an exported story dict into a bounded D1 parameter tuple (no full article text)."""
    h = s.get("headline") or {}
    title = (h.get("title") or "").strip()
    url = (h.get("url") or "").strip()
    if not (title and url):
        return None
    last_seen = (s.get("last_seen") or s.get("first_seen") or "")[:32]
    first_seen = (s.get("first_seen") or last_seen)[:32]
    story_date = (last_seen or first_seen)[:10]
    if len(story_date) != 10:
        return None

    excerpts = [
        {
            "text": (x.get("text") or "")[:400],
            "source": x.get("source") or "",
            "scope": x.get("scope") or "",
            "url": x.get("url") or "",
        }
        for x in (s.get("excerpts") or [])[:MAX_EXCERPTS_ARCHIVED]
        if x.get("text")
    ]
    sources = [
        {
            "title": (r.get("title") or "")[:240],
            "url": r.get("url") or "",
            "source": r.get("source") or "",
            "scope": r.get("scope") or "",
            "kind": r.get("kind") or "media",
            "language": r.get("language") or "",
            "published": r.get("published") or "",
            "alignment": r.get("alignment") or "unrated",
            "bias": r.get("bias") or "unrated",
        }
        for r in (s.get("sources") or [])[:MAX_SOURCES_ARCHIVED]
    ]
    persp = s.get("perspectives") or {}
    return (
        make_story_key(country, s),
        country,
        story_date,
        first_seen,
        last_seen,
        s.get("category") or "other",
        title[:300],
        (h.get("en_title") or "")[:300] or None,
        url,
        (h.get("source") or "")[:120],
        (h.get("language") or "")[:12] or None,
        int(s.get("independent_sources") or 1),
        int(s.get("articles") or 1),
        s.get("evidence") or "REPORTED",
        1 if s.get("official_primary") else 0,
        float(persp.get("state_share") or 0.0),
        json.dumps(s.get("themes") or [], ensure_ascii=False, separators=(",", ":")),
        json.dumps(excerpts, ensure_ascii=False, separators=(",", ":")),
        json.dumps(sources, ensure_ascii=False, separators=(",", ":")),
    )


def _select_desk_stories(stories):
    """Select notable stories per desk: corroborated/official first (up to MAX), backfilled to MIN for thin desks."""
    notable = [s for s in stories if (s.get("independent_sources") or 1) >= 2 or s.get("official_primary")]
    picked = notable[:MAX_STORIES_PER_DESK]
    if len(picked) < MIN_STORIES_PER_DESK:
        seen = {id(s) for s in picked}
        for s in stories:
            if id(s) not in seen:
                picked.append(s)
                seen.add(id(s))
                if len(picked) >= MIN_STORIES_PER_DESK:
                    break
    return picked


def collect_rows(site_data_dir=SITE_DATA):
    """Collect deduplicated notable story rows from exported 24h JSON files (or 7d+24h when ARGOS_ARCHIVE_FULL=1)."""
    # shortcut: 6-hour cadence only needs 24h notable stories to stay well under D1's 100k rows/day free tier; set ARGOS_ARCHIVE_FULL=1 for 7d backfill
    patterns = ("*-7d.json", "*-24h.json") if os.environ.get("ARGOS_ARCHIVE_FULL") == "1" else ("*-24h.json",)
    by_key = {}
    for pattern in patterns:
        for f in sorted(site_data_dir.glob(pattern)):
            try:
                d = json.loads(f.read_text(encoding="utf-8"))
            except Exception:
                continue
            cid = d.get("country")
            if not cid:
                continue
            for s in _select_desk_stories(d.get("stories") or []):
                row = story_to_row(cid, s)
                if row and row[0] not in by_key:
                    by_key[row[0]] = row
    return list(by_key.values())


def _d1_query(account_id, db_id, token, sql, params):
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/d1/database/{db_id}/query"
    body = json.dumps({"sql": sql, "params": list(params)}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "ArgosMonitor/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    if not data.get("success"):
        raise RuntimeError(f"D1 API error: {data.get('errors')}")
    return data


def run(db=None):
    account_id = (os.environ.get("CLOUDFLARE_ACCOUNT_ID") or "").strip()
    db_id = (os.environ.get("CLOUDFLARE_D1_DATABASE_ID") or "").strip()
    token = (os.environ.get("CLOUDFLARE_API_TOKEN") or "").strip()
    if not (account_id and db_id and token):
        print("archive: CLOUDFLARE_D1_DATABASE_ID / credentials not set; skipping D1 sync")
        return 0

    rows = collect_rows(SITE_DATA)
    if not rows:
        print("archive: no exported stories found to sync")
        return 0

    batches = [rows[i:i + BATCH_SIZE] for i in range(0, len(rows), BATCH_SIZE)]
    synced = 0
    errors = 0

    def _send(batch):
        sql, params = build_batch_sql(batch)
        _d1_query(account_id, db_id, token, sql, params)
        return len(batch)

    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        futs = [pool.submit(_send, b) for b in batches]
        for fut in as_completed(futs):
            try:
                synced += fut.result()
            except (urllib.error.URLError, RuntimeError, TimeoutError) as e:
                errors += 1
                if errors <= 5:
                    print(f"archive: batch failed: {e}")
                if errors >= 20:
                    print("archive: aborting after 20 D1 batch errors")
                    for rem in futs:
                        rem.cancel()
                    break
    print(f"archive: synced {synced}/{len(rows)} stories to Cloudflare D1 ({len(batches)} batches, {errors} errors)")
    return synced
