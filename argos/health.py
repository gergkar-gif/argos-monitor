"""Stage: automated feed integrity audit and per-desk health telemetry (site/data/health.json).

Classifies every active non-aggregator feed into live, zombie (200 OK but zero new articles for 14+ days),
failing (persistent HTTP/network errors), or pending (never fetched yet). Aggregates per-desk status
(healthy, degraded, critical) so desk officers can distinguish a quiet country from a blind desk.
"""
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import packs
from .export import SITE_DATA, _write

STALE_FETCH_HOURS = 48
ZOMBIE_DAYS = 14
DEAD_DESK_HOURS = 72
FAILING_ERRORS = 3
HARD_HTTP_RE = re.compile(r"\b(403|404|410|451)\b")


def _classify_feed(row, last_article_at, now_dt):
    """Classify a single feed row into 'live', 'zombie', 'failing', or 'pending'."""
    if row is None:
        return "pending"
    last_ok = row["last_ok_at"]
    last_err = row["last_error"] or ""
    consec = int(row["consecutive_errors"] or 0)

    if not last_ok and consec == 0 and not last_err:
        return "pending"

    fetch_cutoff = (now_dt - timedelta(hours=STALE_FETCH_HOURS)).isoformat(timespec="seconds")
    zombie_cutoff = (now_dt - timedelta(days=ZOMBIE_DAYS)).isoformat(timespec="seconds")

    if consec >= FAILING_ERRORS:
        return "failing"
    if HARD_HTTP_RE.search(last_err) and (not last_ok or last_ok < fetch_cutoff):
        return "failing"
    if last_ok and last_ok < fetch_cutoff and consec >= 1:
        return "failing"
    if not last_article_at or last_article_at < zombie_cutoff:
        return "zombie"
    return "live"


def evaluate_health(db, now_dt=None):
    """Compute feed integrity across all country packs from the SQLite database."""
    now_dt = now_dt or datetime.now(timezone.utc)
    cutoff_72h = (now_dt - timedelta(hours=DEAD_DESK_HOURS)).isoformat(timespec="seconds")

    feed_by_url = {
        r["url"]: r
        for r in db.execute(
            "SELECT id, source_id, url, active, last_ok_at, last_error, consecutive_errors, retry_after FROM feed"
        ).fetchall()
    }
    last_art_by_feed = {
        r["feed_id"]: r["last_at"]
        for r in db.execute(
            "SELECT feed_id, MAX(COALESCE(published_at, fetched_at)) AS last_at FROM article WHERE feed_id IS NOT NULL GROUP BY feed_id"
        ).fetchall()
    }
    arts_72h_by_country = {
        r["country"]: int(r["n"])
        for r in db.execute(
            "SELECT country, COUNT(*) AS n FROM article WHERE COALESCE(published_at, fetched_at) >= ? GROUP BY country",
            (cutoff_72h,),
        ).fetchall()
    }

    countries_out = {}
    issues = []
    totals = {"desks": 0, "healthy": 0, "degraded": 0, "critical": 0, "pending": 0,
              "live_feeds": 0, "failing_feeds": 0, "zombie_feeds": 0, "pending_feeds": 0}

    for cid in packs.pack_ids():
        pack = packs.load(cid)
        totals["desks"] += 1
        live = failing = zombie = pending = 0
        dom_live = dom_total = 0
        last_ok_max = None
        bad_feeds = []

        for src in pack["sources"]:
            if src.get("aggregator"):
                continue
            scope = src.get("scope", "domestic")
            for f in src.get("feeds", []):
                url = f["url"]
                frow = feed_by_url.get(url)
                last_art = last_art_by_feed.get(frow["id"]) if frow else None
                st = _classify_feed(frow, last_art, now_dt)
                if scope == "domestic":
                    dom_total += 1
                if frow and frow["last_ok_at"]:
                    if not last_ok_max or frow["last_ok_at"] > last_ok_max:
                        last_ok_max = frow["last_ok_at"]

                if st == "live":
                    live += 1
                    if scope == "domestic":
                        dom_live += 1
                elif st == "failing":
                    failing += 1
                    bad_feeds.append({
                        "source": src["name"],
                        "scope": scope,
                        "url": url,
                        "state": "failing",
                        "error": (frow["last_error"] or "fetch error")[:120] if frow else "missing",
                        "consecutive_errors": int(frow["consecutive_errors"] or 0) if frow else 0,
                    })
                elif st == "zombie":
                    zombie += 1
                    bad_feeds.append({
                        "source": src["name"],
                        "scope": scope,
                        "url": url,
                        "state": "zombie",
                        "last_article_at": last_art,
                    })
                else:
                    pending += 1

        total = live + failing + zombie + pending
        checked = live + failing + zombie
        a72 = arts_72h_by_country.get(cid, 0)

        if checked == 0:
            desk_status = "pending"
        else:
            ratio = live / float(checked)
            if ratio < 0.40 or (a72 == 0 and checked >= 3):
                desk_status = "critical"
            elif ratio < 0.70 or (dom_total >= 3 and dom_live < 2):
                desk_status = "degraded"
            else:
                desk_status = "healthy"

        totals[desk_status] += 1
        totals["live_feeds"] += live
        totals["failing_feeds"] += failing
        totals["zombie_feeds"] += zombie
        totals["pending_feeds"] += pending

        countries_out[cid] = {
            "status": desk_status,
            "live": live,
            "total": total,
            "failing": failing,
            "zombie": zombie,
            "pending": pending,
            "articles_72h": a72,
            "last_ok_at": last_ok_max,
        }
        if desk_status in ("degraded", "critical") or len(bad_feeds) >= 3:
            issues.append({
                "country": cid,
                "name": pack["name"],
                "status": desk_status,
                "live": live,
                "total": total,
                "articles_72h": a72,
                "bad_feeds": bad_feeds[:15],
            })

    issues.sort(key=lambda x: (0 if x["status"] == "critical" else (1 if x["status"] == "degraded" else 2), x["country"]))
    return {
        "generated_at": now_dt.isoformat(timespec="seconds"),
        "summary": totals,
        "countries": countries_out,
        "issues": issues,
    }


def format_issue_markdown(data):
    """Render a zero-emoji Markdown summary for the rolling GitHub Feed Integrity issue."""
    s = data.get("summary") or {}
    lines = [
        f"**Generated:** {data.get('generated_at', '')}",
        "",
        f"- **Desks:** {s.get('desks', 0)} total | {s.get('healthy', 0)} healthy | {s.get('degraded', 0)} degraded | {s.get('critical', 0)} critical",
        f"- **Non-aggregator feeds:** {s.get('live_feeds', 0)} live | {s.get('failing_feeds', 0)} failing | {s.get('zombie_feeds', 0)} zombie (14d+ silent)",
        "",
    ]
    issues = data.get("issues") or []
    if not issues:
        lines.append("All monitored desks are currently healthy.")
        return "\n".join(lines)

    lines.append("## Degraded & Critical Desks")
    lines.append("")
    for item in issues:
        tag = f"[{item['status'].upper()}]"
        lines.append(f"### {tag} {item['name']} (`{item['country']}`) — {item['live']}/{item['total']} live, {item['articles_72h']} articles (72h)")
        for bf in item.get("bad_feeds", []):
            if bf["state"] == "failing":
                lines.append(f"- **FAILING** ({bf['consecutive_errors']}x) {bf['source']}: `{bf['url']}` — {bf['error']}")
            else:
                last_a = bf.get("last_article_at") or "never"
                lines.append(f"- **ZOMBIE** (last article: {last_a}) {bf['source']}: `{bf['url']}`")
        lines.append("")
    return "\n".join(lines)


def run(db):
    data = evaluate_health(db)
    _write("health", data, "ARGOS_HEALTH")
    s = data["summary"]
    print(
        f"health: {s['desks']} desks ({s['healthy']} healthy, {s['degraded']} degraded, {s['critical']} critical); "
        f"feeds {s['live_feeds']} live, {s['failing_feeds']} failing, {s['zombie_feeds']} zombie"
    )
    return data


def verify_export(out_dir=None):
    """Hard pre-publish sanity gate for site/data/.

    Blocks Cloudflare Pages deploy if active desks were wiped to 0 stories,
    if story classification collapsed to NULL/'other', or if core telemetry files
    are missing.
    """
    base = Path(out_dir) if out_dir is not None else SITE_DATA
    errors = []

    for req in ("index.json", "sources.json", "health.json"):
        p = base / req
        if not p.exists() or p.stat().st_size == 0:
            errors.append(f"missing or empty required file: {req}")
    if errors:
        raise RuntimeError("gate: FAIL\n  - " + "\n  - ".join(errors))

    index = json.loads((base / "index.json").read_text(encoding="utf-8"))
    sources = json.loads((base / "sources.json").read_text(encoding="utf-8"))
    json.loads((base / "health.json").read_text(encoding="utf-8"))

    countries = index.get("countries") or []
    if not countries:
        raise RuntimeError("gate: FAIL — index.json lists 0 countries")

    telemetry = sources.get("telemetry") or {}
    gen_at = sources.get("generated_at") or ""
    try:
        ref_now = datetime.fromisoformat(gen_at.replace("Z", "+00:00")) if gen_at else datetime.now(timezone.utc)
    except ValueError:
        ref_now = datetime.now(timezone.utc)
    fresh_cutoff = (ref_now - timedelta(hours=DEAD_DESK_HOURS)).isoformat(timespec="seconds")

    populated = 0
    for c in countries:
        cid = c.get("id")
        if not cid:
            continue
        p7 = base / f"{cid}-7d.json"
        if not p7.exists():
            errors.append(f"{cid}: missing {cid}-7d.json")
            continue
        d7 = json.loads(p7.read_text(encoding="utf-8"))
        stories = d7.get("stories") or []
        totals = d7.get("totals") or {}
        if stories:
            populated += 1

        tel = telemetry.get(cid) or {}
        indexed = int(tel.get("articles_indexed") or 0)
        last_fetched = tel.get("last_fetched") or ""
        if indexed >= 500 and last_fetched >= fresh_cutoff and len(stories) == 0:
            errors.append(f"{cid}: 0 stories in 7d export despite {indexed} indexed articles (last_fetched={last_fetched})")

        if len(stories) >= 20:
            null_cats = sum(1 for s in stories if not s.get("category"))
            if null_cats / len(stories) > 0.05:
                errors.append(f"{cid}: {null_cats}/{len(stories)} stories missing category (NULL/empty)")
            real_cats = sum(1 for k, v in totals.items() if k != "other" and (v or 0) > 0)
            if real_cats == 0:
                errors.append(f"{cid}: classification collapsed into 'other' ({totals})")

    if populated == 0:
        errors.append("all desks have 0 stories in 7d exports")

    if errors:
        preview = "\n  - ".join(errors[:20])
        more = f"\n  ... and {len(errors) - 20} more" if len(errors) > 20 else ""
        raise RuntimeError(f"gate: FAIL ({len(errors)} issue(s)):\n  - {preview}{more}")

    print(f"gate: PASS — {populated}/{len(countries)} desks populated, classification and core telemetry verified")
    return True
