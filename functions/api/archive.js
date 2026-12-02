// Cloudflare Pages Function: GET /api/archive
// Queries Cloudflare D1 (binding: env.ARGOS_ARCHIVE_DB) with FTS5 full-text search.

function sanitizeFtsQuery(raw) {
  const tokens = String(raw || '')
    .replace(/["'*():^~]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (!tokens.length) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' AND ');
}

function parseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export async function onRequestGet({ request, env }) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
  };

  if (!env || !env.ARGOS_ARCHIVE_DB) {
    return new Response(
      JSON.stringify({ available: false, error: 'Archive database is not configured yet.', stories: [] }),
      { status: 503, headers }
    );
  }

  const url = new URL(request.url);
  const qRaw = (url.searchParams.get('q') || '').trim();
  const country = (url.searchParams.get('country') || 'all').trim().toLowerCase();
  const category = (url.searchParams.get('category') || 'all').trim().toLowerCase();
  const from = (url.searchParams.get('from') || '').trim();
  const to = (url.searchParams.get('to') || '').trim();
  const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '30', 10) || 30));
  const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);

  const ftsQuery = sanitizeFtsQuery(qRaw);
  const where = [];
  const params = [];

  if (country && country !== 'all' && !country.startsWith('region:')) {
    where.push('s.country = ?');
    params.push(country);
  }
  if (category && category !== 'all') {
    where.push('s.category = ?');
    params.push(category);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    where.push('s.story_date >= ?');
    params.push(from);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    where.push('s.story_date <= ?');
    params.push(to);
  }

  let sql;
  if (ftsQuery) {
    where.push('archived_story_fts MATCH ?');
    params.push(ftsQuery);
    sql = `
      SELECT s.*
      FROM archived_story_fts
      JOIN archived_story s ON s.rowid = archived_story_fts.rowid
      WHERE ${where.join(' AND ')}
      ORDER BY s.story_date DESC, s.independent_sources DESC
      LIMIT ? OFFSET ?
    `;
  } else {
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    sql = `
      SELECT s.*
      FROM archived_story s
      ${clause}
      ORDER BY s.story_date DESC, s.independent_sources DESC
      LIMIT ? OFFSET ?
    `;
  }
  params.push(limit, offset);

  try {
    const { results } = await env.ARGOS_ARCHIVE_DB.prepare(sql).bind(...params).all();
    const stories = (results || []).map((r) => ({
      id: r.story_key,
      story_key: r.story_key,
      country: r.country,
      archived: true,
      category: r.category,
      first_seen: r.first_seen,
      last_seen: r.last_seen,
      articles: r.articles,
      independent_sources: r.independent_sources,
      evidence: r.evidence,
      official_primary: Boolean(r.official_primary),
      perspectives: { state_share: r.state_share || 0, alignment: {}, bias: {} },
      themes: parseJson(r.themes_json, []),
      headline: {
        title: r.title,
        en_title: r.en_title || null,
        url: r.url,
        source: r.source_name,
        language: r.language || 'en',
      },
      excerpts: parseJson(r.excerpts_json, []),
      sources: parseJson(r.sources_json, []),
    }));
    return new Response(
      JSON.stringify({ available: true, count: stories.length, offset, stories }),
      { status: 200, headers }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ available: false, error: String(err && err.message ? err.message : err), stories: [] }),
      { status: 500, headers }
    );
  }
}
