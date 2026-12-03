/* Argos Monitor page: reads the data files the pipeline wrote and renders the broadsheet. No framework. */
(() => {
  'use strict';

  const TOPICS = [
    { id: 'internal_politics', name: 'Politics & Governance' },
    { id: 'economics', name: 'Economy & Trade' },
    { id: 'foreign_policy', name: 'Diplomacy & Foreign Policy' },
    { id: 'defence_security', name: 'Defence & Security' },
    { id: 'society', name: 'Society & Rights' },
    { id: 'other', name: 'Other' },
  ];
  const PER_TOPIC_IN_OVERVIEW = 4;
  const TOPIC_PAGE_CHUNK = 48;
  const STALE_HOURS = 12;
  // Where coverage comes from; the middle label is the country's own ("Vietnamese-language outlets abroad").
  function scopes(cid = country.value) {
    const c = index.countries.find((x) => x.id === cid);
    return [['domestic', 'domestic outlets'], ['abroad_local', (c && c.abroad_label) || 'diaspora & abroad outlets'], ['international', 'international outlets']];
  }

  const $ = (sel) => document.querySelector(sel);
  const fmtDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  const fmtTime = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const fmtTimeTz = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
  function fmtUpdated(iso) {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return String(iso || '');
    const mins = Math.max(0, Math.round((Date.now() - ms) / 60000));
    const ago = mins < 2 ? 'just now'
      : mins < 60 ? `${mins} min ago`
      : mins < 2880 ? `${Math.round(mins / 60)} h ago`
      : `${Math.round(mins / 1440)} d ago`;
    return `${fmtTimeTz.format(new Date(ms))} (${ago})`;
  }
  function plainAlertKind(kind) {
    return ({
      'GDELT Live Event': 'News event',
      'GDACS': 'Disaster alert',
      'USGS': 'Earthquake',
      'NASA EONET': 'Natural event',
    })[kind] || kind;
  }
  function announceStatus(msg) {
    const el = $('#sr-status');
    if (el) el.textContent = msg;
  }

  // Build DOM with textContent only: headlines come from third-party feeds and are never treated as HTML.
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') el.setAttribute('style', v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(kid));
    }
    return el;
  }
  function safeUrl(u) {
    try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : '#'; } catch { return '#'; }
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const topicName = (id) => (TOPICS.find((t) => t.id === id) || {}).name || id;
  const topicVar = (id) => `--tab: var(--t-${id})`;
  const SHARED = window.ARGOS_SHARED || {};
  const fold = SHARED.fold || ((s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/ł/g, 'l').replace(/ı/g, 'i'));

  const index = window.ARGOS_INDEX;
  const REGIONS = SHARED.REGIONS || [];
  const regionId = SHARED.regionId || ((r) => `region:${(r || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`);
  const isRegionId = SHARED.isRegionId || ((v) => typeof v === 'string' && v.startsWith('region:'));
  const regionFromId = SHARED.regionFromId || (() => null);
  const getRegion = (cid) => (SHARED.getRegion ? SHARED.getRegion(cid, index && index.countries) : 'Other');
  const regionCountries = (reg) => ((index && index.countries) || []).filter((c) => getRegion(c.id) === reg);
  const isValidTarget = (id) => Boolean(id && ((isRegionId(id) && regionFromId(id) && regionCountries(regionFromId(id)).length > 0) || ((index && index.countries) || []).some((c) => c.id === id)));
  function getCountryName(id) {
    if (isRegionId(id)) return regionFromId(id) || id;
    const c = (index && index.countries || []).find((x) => x.id === id);
    if (c) return c.name;
    const p = (typeof COMMON_PARTNERS !== 'undefined' ? COMMON_PARTNERS : []).find((x) => x.id === id);
    if (p) return p.name;
    return id ? id.charAt(0).toUpperCase() + id.slice(1) : '';
  }

  const country = $('#country'), countrySearch = $('#country-search'), countryMenu = $('#country-menu'), countryArrow = $('#country-arrow');
  const period = $('#period'), topic = $('#topic'), results = $('#results'), qInput = $('#q'), qClear = $('#q-clear');
  let current = null;   // the loaded data file
  let homeView = 'briefing';   // 'briefing' | 'directory'
  let openTopic = 'all';
  let openRegion = 'all';
  let deskSort = 'attention';
  let deskFilter = '';
  let openSubType = 'all';
  let defenceSubFilter = 'all';
  let blindspotFilter = 'all';
  let exportOpen = false;
  let extra = {};   // extra stories revealed per topic in the overview ("Show more")
  const isDefenceIndustry = (s) => (s.themes || []).includes('Defence industry and procurement');
  const openStoryIds = new Set();
  const expandedThemes = new Set();
  const GLOBAL_VIEWS = new Set(['home', 'alerts', 'disasters', 'violence', 'relations']);
  const syncSearchClear = () => { if (qClear && qInput) qClear.hidden = !qInput.value; };
  const clearSearch = () => {
    if (!qInput) return;
    qInput.value = '';
    syncSearchClear();
    setHash(hashFor(openTopic));
    if (activeTab === 'home') renderHome();
    else if (activeTab === 'relations') renderRelations();
    else if (activeTab === 'alerts') renderAlerts();
    else if (activeTab === 'disasters' || activeTab === 'violence') renderEventMonitor(activeTab);
    else if (current) render(false);
    qInput.focus();
  };

  const prettyName = (cid) => (isRegionId(cid) ? (regionFromId(cid) || cid) : (((index && index.countries.find((x) => x.id === cid) || {}).name) || cid.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase())));

  // ---------- data loading (script tags, so it works when the page is opened from a folder) ----------
  function load(file) {
    const key = file.replace(/\.json$/, '');
    window.ARGOS_DATA = window.ARGOS_DATA || {};
    if (window.ARGOS_DATA[key]) return Promise.resolve(window.ARGOS_DATA[key]);
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      const v = (window.ARGOS_INDEX && window.ARGOS_INDEX.generated_at) ? `?v=${encodeURIComponent(window.ARGOS_INDEX.generated_at)}` : '';
      s.src = `data/${key}.js${v}`;
      s.onload = () => (window.ARGOS_DATA[key] ? resolve(window.ARGOS_DATA[key]) : reject(new Error('empty')));
      s.onerror = () => reject(new Error('missing'));
      document.head.append(s);
    });
  }

  // ---------- form ----------
  function fillSelect(sel, options, value) {
    sel.replaceChildren(...options.map(([v, label]) => h('option', { value: v, text: label })));
    if (value != null && options.some(([v]) => v === value)) sel.value = value;
  }
  let monitorCountry = 'all';
  let monitorPeriod = '7d';

  const MONITOR_PERIODS = [
    ['24h', 'Past 24 hours'],
    ['7d', 'Past 7 days'],
  ];

  const periodCutoff = (per) => {
    const now = Date.now();
    if (per === '24h') return now - 24 * 3600 * 1000;
    if (per === '7d') return now - 7 * 86400 * 1000;
    if (per === '14d') return now - 14 * 86400 * 1000;
    if (per === '30d') return now - 30 * 86400 * 1000;
    return 0;
  };

  function periodPicker(currentVal, onChange) {
    return h('div', { class: 'monitor-filter' },
      h('label', { for: 'mon-period-sel', text: 'Time Window:' }),
      h('select', {
        id: 'mon-period-sel',
        onchange: (e) => onChange(e.target.value)
      },
        ...MONITOR_PERIODS.map(([v, label]) =>
          h('option', { value: v, text: label, selected: v === currentVal }))
      )
    );
  }

  function countryPicker(currentVal, onChange) {
    const labelFor = (v) => (v === 'all' || !v ? 'All countries' : getCountryName(v));
    const searchEl = h('input', {
      id: 'mon-country-search',
      type: 'search',
      placeholder: 'All countries…',
      autocomplete: 'off',
      spellcheck: 'false',
      'data-1p-ignore': true,
      'data-lpignore': 'true',
      class: 'combobox-input notranslate',
      translate: 'no',
      role: 'combobox',
      'aria-expanded': 'false',
      'aria-controls': 'mon-country-menu',
    });
    searchEl.value = labelFor(currentVal);
    const arrowEl = h('button', {
      type: 'button',
      class: 'combobox-arrow',
      'aria-label': 'Toggle country and region list',
      tabindex: '-1',
      text: '▾',
    });
    const menuEl = h('div', {
      id: 'mon-country-menu',
      class: 'combobox-menu notranslate',
      translate: 'no',
      role: 'listbox',
      hidden: true,
    });
    const selectEl = h('select', { id: 'mon-country-sel', hidden: true },
      h('option', { value: currentVal || 'all', text: labelFor(currentVal), selected: true }));
    selectEl.value = currentVal || 'all';

    if (SHARED.setupCountryCombobox) {
      SHARED.setupCountryCombobox({
        countries: index.countries,
        searchEl,
        menuEl,
        arrowEl,
        selectEl,
        includeAll: true,
        includeRegions: true,
        isSelected: (c) => c.id === (currentVal || 'all'),
        getQuerySeed: () => (searchEl.value === labelFor(currentVal) ? '' : searchEl.value),
        onSelect: (cid) => onChange(cid),
        onCloseSync: () => { searchEl.value = labelFor(currentVal); },
      });
    }

    return h('div', { class: 'monitor-filter monitor-combobox notranslate', translate: 'no' },
      h('label', { for: 'mon-country-search', text: 'Country / Region:' }),
      h('div', { class: 'combobox-wrap' }, searchEl, arrowEl, menuEl),
      selectEl
    );
  }

  function fillCountrySelect(value) {
    const groups = new Map(REGIONS.map((r) => [r, []]));
    for (const c of index.countries) {
      const r = getRegion(c.id);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(c);
    }
    country.replaceChildren(
      ...[...groups.entries()].filter(([, list]) => list.length).map(([reg, list]) =>
        h('optgroup', { label: reg, class: 'notranslate', translate: 'no' },
          list.length > 1 && h('option', { value: regionId(reg), text: reg, class: 'notranslate', translate: 'no' }),
          ...list.map((c) => h('option', { value: c.id, text: c.name, class: 'notranslate', translate: 'no' }))))
    );
    if (isValidTarget(value)) country.value = value;
    else if (index.countries.length) country.value = index.countries[0].id;
    syncCountryInput(country.value);
  }

  function syncCountryInput(cid) {
    if (!countrySearch) return;
    if (activeTab === 'country' && cid && cid !== 'all') {
      const name = getCountryName(cid);
      if (name) countrySearch.value = name;
    } else {
      countrySearch.value = '';
    }
  }

  function setupCountryCombobox() {
    if (!countrySearch || !countryMenu || !SHARED.setupCountryCombobox) return;
    SHARED.setupCountryCombobox({
      countries: index.countries,
      searchEl: countrySearch,
      menuEl: countryMenu,
      arrowEl: countryArrow,
      selectEl: country,
      includeRegions: true,
      isSelected: (c) => c.id === country.value && activeTab === 'country',
      getQuerySeed: () => (countrySearch.value === getCountryName(country.value) ? '' : countrySearch.value),
      onSelect: (cid) => openCountry(cid),
      onCloseSync: () => syncCountryInput(country.value),
    });
  }
  // Desktop: wrapped tab strip. Mobile (<=45.99rem): native rolldown select so no menu ever scrolls sideways.
  function tabBar(items, activeId, onSelect, labelText, ariaLabel, ctxText) {
    return h('div', { class: 'tab-bar' },
      ctxText && h('div', { class: 'tab-ctx' },
        h('span', null, h('strong', { text: ctxText }))),
      h('ul', { class: 'tabs', role: 'list', 'aria-label': ariaLabel || labelText },
        items.map(([id, label, n, style]) =>
          h('li', null, h('button', {
            type: 'button',
            class: 'tab',
            style: style || '',
            'aria-pressed': String(activeId === id),
            onclick: () => onSelect(id),
          }, label, n != null && h('span', { class: 'n', text: String(n) }))))),
      h('label', { class: 'tab-rolldown' },
        h('span', { text: labelText }),
        h('select', {
          'aria-label': ariaLabel || labelText,
          onchange: (e) => onSelect(e.target.value),
        }, items.map(([id, label, n]) =>
          h('option', {
            value: id,
            selected: activeId === id,
            text: n != null ? `${label} (${n})` : label,
          })))));
  }

  function regionTabs(countFn, onChoose) {
    const active = REGIONS.filter((r) => countFn(r) > 0);
    if (active.length < 2) return null;
    const items = [['all', 'All regions', countFn('all')], ...active.map((r) => [r, r, countFn(r)])];
    return tabBar(items, openRegion, (id) => { openRegion = id; onChoose(); }, 'Region', 'Filter by region');
  }
  const ALL_PERIODS = [
    ['24h', 'Last 24 hours'],
    ['7d', 'Last 7 days'],
  ];

  function fillPeriods() {
    const c = index.countries.find((x) => x.id === country.value);
    const available = (c && c.periods && c.periods.length)
      ? c.periods.map((p) => [p.id, p.label])
      : ALL_PERIODS;
    fillSelect(period, available, period.value || (available[0] ? available[0][0] : '7d'));
    period.disabled = topic.disabled = activeTab !== 'country';
  }
  function fillTopics(value) {
    fillSelect(topic, [['all', 'All topics'], ...TOPICS.map((t) => [t.id, t.name])], value);
  }

  let lastCountry = index && index.countries[0] ? index.countries[0].id : '';
  let fallbackNotice = null;
  let activeTab = 'home';
  let renderSeq = 0;
  const normSlug = (v) => (typeof v === 'string' && !isRegionId(v) ? v.replace(/-/g, '_') : v);
  const hashFor = (t) => {
    const qPart = $('#q').value.trim() ? `/${encodeURIComponent($('#q').value.trim())}` : '';
    if (activeTab === 'home') return homeView === 'directory' ? `#home/directory${qPart}` : `#home${qPart ? '//' + qPart.slice(1) : ''}`;
    if (activeTab === 'relations') return selectedCountries.length ? `#relations/${selectedCountries.join(',')}/${relPeriod}` : '#relations';
    if (activeTab === 'alerts' || activeTab === 'disasters' || activeTab === 'violence') {
      const c = monitorCountry !== 'all' ? monitorCountry : 'all';
      return `#${activeTab}/${c}/${monitorPeriod}${qPart}`;
    }
    return `#${country.value}/${period.value}/${t}${qPart}`;
  };
  function readHash() {
    const rawHash = location.hash.replace(/^#/, '');
    const [hashPath, hashQuery] = rawHash.split('?');
    pendingStoryKey = null;
    if (hashQuery) {
      const sp = new URLSearchParams(hashQuery);
      if (sp.get('story')) pendingStoryKey = sp.get('story');
      if (sp.get('watch')) {
        const incoming = sp.get('watch').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 12);
        if (incoming.length) {
          const cur = watched();
          const merged = [...new Set([...cur, ...incoming])];
          try { localStorage.setItem('argos.watch', JSON.stringify(merged)); } catch {}
        }
      }
    }
    const [c, p, t, q] = hashPath.split('/');
    if (c === 'relations') {
      activeTab = 'relations';
      country.value = 'all';
      if (p) {
        if (p.includes(',')) {
          selectedCountries = p.split(',').filter(Boolean);
          if (t) relPeriod = t;
        } else {
          selectedCountries = [p];
          if (t && t !== '30d' && t !== '14d' && t !== '7d') {
            selectedCountries.push(t);
            if (q) relPeriod = q;
          } else if (t) {
            relPeriod = t;
          }
        }
      } else {
        selectedCountries = [];
      }
    } else if (c === 'alerts' || c === 'disasters' || c === 'violence') {
      activeTab = c;
      const np = normSlug(p);
      monitorCountry = (np && isValidTarget(np)) ? np : 'all';
      if (t && ['24h', '7d', '14d', '30d'].includes(t)) {
        monitorPeriod = (t === '14d' || t === '30d') ? '7d' : t;
        try { $('#q').value = q ? decodeURIComponent(q) : ''; } catch {}
      } else {
        if (c === 'alerts') monitorPeriod = '24h';
        try { $('#q').value = t ? decodeURIComponent(t) : ''; } catch {}
      }
    } else if (c === 'home' || !c) {
      activeTab = 'home';
      country.value = 'all';
      syncCountryInput('all');
      if (p === 'directory') {
        homeView = 'directory';
        try { $('#q').value = t ? decodeURIComponent(t) : ''; } catch {}
      } else {
        homeView = 'briefing';
        try { $('#q').value = t ? decodeURIComponent(t) : (p ? decodeURIComponent(p) : ''); } catch {}
      }
    } else {
      activeTab = 'country';
      const nc = normSlug(c);
      const cid = nc === 'country' ? (lastCountry || index.countries[0].id) : (isValidTarget(nc) ? nc : index.countries[0].id);
      country.value = cid;
      lastCountry = cid;
      syncCountryInput(cid);
      try { $('#q').value = q ? decodeURIComponent(q) : ''; } catch {}
    }
    fillPeriods();
    if (activeTab === 'country') {
      if (p && [...period.options].some((o) => o.value === p)) period.value = p;
      if (t && (t === 'all' || TOPICS.some((x) => x.id === t))) topic.value = t;
    }
  }

  // ---------- English, translated by the reader's own browser (decision D11) ----------
  function setHash(value) {
    if (location.protocol === 'file:') return;
    try { history.replaceState(null, '', value); } catch { /* not allowed here: ignore */ }
  }

  function setShowOriginal(on) {
    document.body.classList.toggle('show-orig', on);
    try { localStorage.setItem('argos.showOriginal', on ? '1' : '0'); } catch { /* storage not available: ignore */ }
  }
  try { if (localStorage.getItem('argos.showOriginal') === '1') document.body.classList.add('show-orig'); } catch { /* ignore */ }

  const T = { lang: 'en', state: 'checking', translators: new Map(), cache: new Map(), byText: new Map(), queue: [], running: false };
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);

  function track(el, text, lang, origEl) {
    if (!lang || lang === 'en') return;
    T.queue.push({ el, text, lang, origEl });
  }
  async function getTranslator(lang, button) {
    if (T.translators.has(lang)) return T.translators.get(lang);
    const tr = await Translator.create({
      sourceLanguage: lang, targetLanguage: 'en',
      monitor(m) { m.addEventListener('downloadprogress', (e) => { if (button) button.textContent = `Downloading English… ${Math.round(e.loaded * 100)}%`; }); },
    });
    T.translators.set(lang, tr);
    return tr;
  }
  async function translatePending() {
    if (T.state !== 'ready' || T.running) return;
    T.running = true;
    while (T.queue.length) {
      const it = T.queue.shift();
      if (!it.el.isConnected) continue;
      try {
        const key = `${it.lang}:${it.text}`;
        let en = T.cache.get(key);
        if (en == null) {
          const tr = await getTranslator(it.lang);
          en = await tr.translate(it.text);
          T.cache.set(key, en);
        }
        T.byText.set(it.text, en);
        it.el.textContent = en;
        it.el.lang = 'en';
        if (en.trim().toLowerCase() !== it.text.trim().toLowerCase()) {
          it.origEl.textContent = it.text;
          it.origEl.lang = it.lang;
          it.origEl.hidden = false;
        }
      } catch { /* keep the original text as it is */ }
    }
    // Pre-translate unrendered lead headlines in the current view so English search finds them too.
    const hm = window.ARGOS_HOME;
    const bgPool = activeTab === 'home' && hm
      ? [...Object.values(hm.story_bank || {}), ...(hm.most_reported || []), ...(hm.growing || [])]
      : (current && current.stories) || [];
    if (bgPool.length) {
      let added = 0;
      for (const s of bgPool) {
        const lang = s.headline && s.headline.language;
        const text = s.headline && s.headline.title;
        if (!lang || lang === 'en' || !text || T.byText.has(text)) continue;
        try {
          const key = `${lang}:${text}`;
          let en = T.cache.get(key);
          if (en == null) {
            const tr = await getTranslator(lang);
            en = await tr.translate(text);
            T.cache.set(key, en);
          }
          T.byText.set(text, en);
          added++;
        } catch { continue; }
      }
      if (added && ($('#q').value || '').trim()) {
        T.running = false;
        activeTab === 'home' ? renderHome() : render(false);
        return;
      }
    }
    T.running = false;
  }
  async function startTranslator(button) {
    const langs = T.lang === 'multi' ? [...new Set(T.queue.map((q) => q.lang))] : [T.lang];
    let ok = 0;
    for (const l of langs) {
      try { await getTranslator(l, button); ok++; } catch { /* skip unsupported script */ }
    }
    T.state = ok > 0 ? 'ready' : 'none';
  }
  function useLanguage(lang) {
    T.lang = lang; T.state = 'checking';
    initTranslator().then(() => { paintTranslationBar(); translatePending(); });
  }
  async function initTranslator() {
    if (T.lang === 'en') { T.state = 'none'; return; }
    if (typeof Translator === 'undefined') { T.state = 'none'; return; }
    try {
      const probe = T.lang === 'multi' ? 'vi' : T.lang;
      const a = await withTimeout(Translator.availability({ sourceLanguage: probe, targetLanguage: 'en' }), 4000);
      if (a === 'available') { T.state = 'ready'; }
      else if (a === 'downloadable' || a === 'downloading') T.state = 'offer';
      else T.state = 'none';
    } catch { T.state = 'none'; }
  }
  function paintTranslationBar() {
    const bar = $('#trans');
    if (!bar) return;
    if (T.lang === 'en') {
      bar.replaceChildren();
      return;
    }
    if (T.state === 'ready') {
      const on = document.body.classList.contains('show-orig');
      const toggle = h('button', { type: 'button', class: 'more', 'aria-pressed': String(on), text: on ? 'Hide original text' : 'Show original text' });
      toggle.addEventListener('click', () => { setShowOriginal(!document.body.classList.contains('show-orig')); paintTranslationBar(); });
      bar.replaceChildren(
        h('p', { class: 'notice quiet', text: 'English lines are machine translations made by your browser and can be wrong. The original text is hidden; every headline links to the original article.' }),
        toggle);
    } else if (T.state === 'offer') {
      const btn = h('button', { type: 'button', class: 'more offer', text: 'Translate headlines to English (one-time download of a small language pack)' });
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try { await startTranslator(btn); } catch { T.state = 'none'; }
        paintTranslationBar();
        translatePending();
      });
      bar.replaceChildren(btn);
    } else {
      bar.replaceChildren();
    }
  }

  // ---------- rendering ----------
  function trend(s) {
    if (s.last_24h == null || s.articles < 2) return null;
    if (s.last_24h === s.articles) return ['New', 'indigo', 'Every article is from the last 24 hours.'];
    if (s.last_24h >= 3 && s.last_24h * 2 >= s.articles) return ['Growing', 'indigo', 'Half or more of the articles are from the last 24 hours.'];
    if (s.last_24h === 0) return ['Quiet', 'indigo', 'No new articles in the last 24 hours.'];
    return null;
  }

  function openCountry(cid) {
    if (cid === 'home') {
      activeTab = 'home';
      homeView = 'briefing';
      syncCountryInput('all');
    } else if (cid === 'alerts' || cid === 'disasters' || cid === 'violence') {
      activeTab = cid;
      if (cid === 'alerts') { monitorPeriod = '24h'; showAllAlerts = false; }
      syncCountryInput('all');
    } else if (cid === 'relations') {
      activeTab = 'relations';
      syncCountryInput('all');
    } else {
      activeTab = 'country';
      if (isValidTarget(cid)) {
        country.value = cid;
        lastCountry = cid;
        syncCountryInput(cid);
      }
    }
    fillPeriods();
    defenceSubFilter = 'all';
    blindspotFilter = 'all';
    exportOpen = false;
    research();
    scrollTo({ top: 0, behavior: 'smooth' });
  }

  function closeStorySheet() {
    const bd = $('#sheet-backdrop');
    const sh = $('#story-sheet');
    if (bd) { bd.classList.remove('open'); bd.hidden = true; }
    if (sh) { sh.classList.remove('open'); sh.hidden = true; }
  }

  let pendingStoryKey = null;

  function storyPermalink(s) {
    const cid = s.country || country.value || 'vietnam';
    const per = (current && current.period) || period.value || '7d';
    const key = s.story_key || s.id;
    return `${location.origin}${location.pathname}#${cid}/${per}/all?story=${encodeURIComponent(key)}`;
  }

  const TRI_BUCKETS = [
    { id: 'domestic_state', label: 'Domestic State', short: 'State', cls: 'tri-state' },
    { id: 'domestic_independent', label: 'Domestic Indep.', short: 'Indep.', cls: 'tri-indep' },
    { id: 'exile', label: 'Exile / Diaspora', short: 'Exile', cls: 'tri-exile' },
    { id: 'international', label: 'International', short: 'Intl', cls: 'tri-intl' },
  ];
  const BLINDSPOT_META = {
    state_only: { label: 'State-only', cls: 'tri-bs-state', desc: 'Covered only by domestic state or official outlets; no independent, exile, or international pickup.' },
    exile_only: { label: 'Exile-only', cls: 'tri-bs-exile', desc: 'Reported only by diaspora or exile outlets; no domestic or international pickup.' },
    external_only: { label: 'External-only', cls: 'tri-bs-external', desc: 'Reported only by exile or international outlets; no domestic coverage detected.' },
    domestic_only: { label: 'Domestic-only', cls: 'tri-bs-domestic', desc: 'Covered domestically by multiple outlets with no exile or international pickup.' },
  };
  const STATE_ALIGNMENTS = new Set(['state_controlled', 'pro_government', 'pro_fidesz']);

  function storyTriangulation(s) {
    if (s && s.triangulation && s.triangulation.counts) return s.triangulation;
    // Fallback for cached JSONs written before triangulation export existed.
    const counts = { domestic_state: 0, domestic_independent: 0, exile: 0, international: 0 };
    const seen = { domestic_state: new Set(), domestic_independent: new Set(), exile: new Set(), international: new Set() };
    const reps = {};
    let reprints = 0;
    const srcs = (s && s.sources) || [];
    for (const r of srcs) {
      if ((r.sim ?? 100) < 93) continue;
      if (r.copy) { reprints++; continue; }
      const b = r.scope === 'abroad_local' ? 'exile'
        : r.scope === 'international' ? 'international'
        : (STATE_ALIGNMENTS.has(r.alignment) || r.kind === 'official' || r.kind === 'official_primary') ? 'domestic_state'
        : 'domestic_independent';
      seen[b].add(r.source);
      if (!reps[b]) reps[b] = r;
    }
    for (const { id } of TRI_BUCKETS) counts[id] = seen[id].size;
    const total = counts.domestic_state + counts.domestic_independent + counts.exile + counts.international;
    if (total === 0 && s && s.by_scope) {
      const dom = s.by_scope.domestic || 0;
      const stShare = (s.perspectives && s.perspectives.state_share) || 0;
      counts.domestic_state = Math.round(dom * stShare);
      counts.domestic_independent = Math.max(0, dom - counts.domestic_state);
      counts.exile = s.by_scope.abroad_local || 0;
      counts.international = s.by_scope.international || 0;
    }
    const ds = counts.domestic_state, di = counts.domestic_independent, ex = counts.exile, intl = counts.international;
    const dom = ds + di, ext = ex + intl;
    let blindspot = null;
    if (ds >= 2 && di === 0 && ext === 0) blindspot = 'state_only';
    else if (ex >= 2 && dom === 0 && intl === 0) blindspot = 'exile_only';
    else if (ext >= 2 && dom === 0) blindspot = 'external_only';
    else if (dom >= 3 && ext === 0) blindspot = 'domestic_only';
    const active = TRI_BUCKETS.filter(({ id }) => counts[id] > 0);
    const framing = active.length >= 2
      ? active.map(({ id }) => reps[id] && ({
          bucket: id, source: reps[id].source, title: reps[id].title, url: reps[id].url,
          language: reps[id].language, alignment: reps[id].alignment || 'unrated',
          ...(reps[id].en_title ? { en_title: reps[id].en_title } : {}),
        })).filter(Boolean)
      : [];
    return { counts, reprints, blindspot, framing };
  }

  function isTriangulatedStory(s) {
    const c = storyTriangulation(s).counts;
    return TRI_BUCKETS.filter(({ id }) => (c[id] || 0) > 0).length >= 2;
  }

  function blindspotBadge(tri) {
    if (!tri || !tri.blindspot || !BLINDSPOT_META[tri.blindspot]) return null;
    const m = BLINDSPOT_META[tri.blindspot];
    return h('span', { class: `stamp tri-bs ${m.cls}`, title: m.desc, text: m.label });
  }

  function triBarEl(tri, { compact = false } = {}) {
    if (!tri || !tri.counts) return null;
    const parts = TRI_BUCKETS.map((b) => ({ ...b, n: tri.counts[b.id] || 0 })).filter((b) => b.n > 0);
    const total = parts.reduce((acc, b) => acc + b.n, 0);
    if (!total) return null;
    if (compact && total < 2 && !tri.reprints && !tri.blindspot) return null;

    const bar = h('span', { class: 'tri-bar', role: 'img', 'aria-label': parts.map((p) => `${p.label}: ${p.n}`).join(', ') },
      parts.map((p) => h('i', { class: p.cls, style: `flex:${p.n} 1 0%`, title: `${p.label}: ${plural(p.n, 'independent outlet', 'independent outlets')}` })));
    const labels = parts.map((p) => h('span', { class: `tri-kv ${p.cls}`, text: `${compact ? p.short : p.label} ${p.n}` }));
    return h('div', { class: compact ? 'tri-strip compact' : 'tri-strip' },
      bar,
      h('span', { class: 'tri-counts' }, ...labels),
      tri.reprints > 0 && h('span', { class: 'tri-reprints', title: 'Syndicated wire reprints collapsed and counted once', text: `· ${plural(tri.reprints, 'reprint', 'reprints')} stripped` }),
      compact && blindspotBadge(tri),
      compact && (tri.framing && tri.framing.length >= 2) && h('span', { class: 'tri-framing-hint', text: `· ${tri.framing.length} framings` }));
  }

  function buildStoryCitation(s) {
    const title = (s.headline && (s.headline.en_title || T.byText.get(s.headline.title) || s.headline.title)) || '';
    const orig = (s.headline && s.headline.title && s.headline.title.trim() !== title.trim()) ? s.headline.title : '';
    const dateStr = s.last_seen ? fmtDay.format(new Date(s.last_seen)) : '';
    const topSrc = (s.sources && s.sources[0]) || {};
    const alignTag = topSrc.alignment && topSrc.alignment !== 'unrated' ? `, ${topSrc.alignment.replace(/_/g, ' ')}` : '';
    const primaryTag = s.official_primary ? ' [OFFICIAL PRIMARY]' : (s.evidence === 'OFFICIAL' ? ' [OFFICIAL SOURCE]' : '');
    const tri = storyTriangulation(s);
    const triParts = TRI_BUCKETS.filter((b) => (tri.counts[b.id] || 0) > 0).map((b) => `${b.label} ${tri.counts[b.id]}`);
    const bsMeta = tri.blindspot && BLINDSPOT_META[tri.blindspot];
    const lines = [
      `${s.headline ? s.headline.source : ''}${alignTag}${dateStr ? ` (${dateStr})` : ''}${primaryTag} — "${title}"`,
      orig ? `Original headline: ${orig}` : '',
      `Corroboration: ${plural(s.independent_sources || 1, 'independent outlet', 'independent outlets')}${tri.reprints > 0 ? ` (${plural(tri.reprints, 'reprint', 'reprints')} stripped)` : ''}${triParts.length ? ` [${triParts.join(' · ')}]` : ''}${bsMeta ? ` · Blindspot: ${bsMeta.label}` : ''}`,
      s.headline && s.headline.url ? `Source: ${safeUrl(s.headline.url)}` : '',
      `Argos link: ${storyPermalink(s)}`,
    ];
    const ex = s.excerpts && s.excerpts[0];
    if (ex && ex.text) {
      lines.push(`Verbatim quote: "${T.byText.get(ex.text) || ex.text}" — ${ex.source}`);
    }
    return lines.filter(Boolean).join('\n');
  }

  function openStorySheet(s) {
    const bd = $('#sheet-backdrop');
    const sh = $('#story-sheet');
    if (!bd || !sh || !s) return;

    const sc = scopes(s.country || country.value);
    const present = sc.filter(([id]) => s.by_scope && s.by_scope[id]);
    const hasEn = Boolean(s.headline && s.headline.en_title);
    const displayTitle = hasEn ? s.headline.en_title : (T.byText.get(s.headline.title) || s.headline.title);
    const origTitle = s.headline && s.headline.title && s.headline.title.trim() !== displayTitle.trim() ? s.headline.title : '';

    const scopeParts = present.map(([id, label]) => `${s.by_scope[id]} ${label}`);
    const scopeLine = `${plural(s.independent_sources || 1, 'independent outlet', 'independent outlets')}${scopeParts.length ? ': ' + scopeParts.join(' · ') : ''}`;
    let perspNote = '';
    if (s.official_primary) {
      perspNote = 'Includes a primary statutory document or official ministry/central-bank notice ([OFFICIAL PRIMARY]).';
    } else if (s.evidence === 'OFFICIAL') {
      perspNote = 'Includes at least one official government or ruling-party outlet ("officially stated", not independently verified).';
    } else if (s.perspectives) {
      const st = s.perspectives.state_share;
      const nAlign = Object.keys(s.perspectives.alignment || {}).length;
      const nBias = Object.keys(s.perspectives.bias || {}).length;
      if (st >= 0.7) perspNote = 'Coverage is predominantly from state or pro-government outlets.';
      else if (st >= 0.35) perspNote = 'Mixed coverage across state-affiliated and independent outlets.';
      else if (nAlign > 1 || nBias > 1) perspNote = 'Corroborated across multiple independent viewpoints.';
      else if ((s.independent_sources || 0) >= 2) perspNote = 'Corroborated across independent press.';
    }

    const rest = s.sources || [];
    const elecCluster = s.election_cluster && s.election_cluster.stories && s.election_cluster.stories.length ? s.election_cluster : null;
    let showAllSources = rest.length <= 15;

    const renderSourceItem = (r) => {
      const alignLabel = { official_primary: 'Official Primary', state_controlled: 'State', pro_government: 'Pro-Gov', pro_fidesz: 'Pro-Fidesz', public_broadcaster: 'Public', independent: 'Independent', opposition: 'Opposition' }[r.alignment] || (r.kind === 'official_primary' ? 'Official Primary' : null);
      const biasLabel = { left: 'Left', 'center-left': 'Center-Left', center: 'Center', 'center-right': 'Center-Right', right: 'Right', state_aligned: 'State-aligned' }[r.bias];
      const tag = [alignLabel, biasLabel].filter(Boolean).join(' · ');
      const rDisp = r.en_title || T.byText.get(r.title) || r.title;
      const a = h('a', { class: 't', href: safeUrl(r.url), target: '_blank', rel: 'noopener noreferrer', dir: 'auto', lang: r.en_title ? 'en' : (r.language || 'en'), text: rDisp });
      const o = h('span', { class: 'orig', hidden: true, dir: 'auto' });
      if (!r.en_title && r.language && r.language !== 'en' && !T.byText.has(r.title)) track(a, r.title, r.language, o);
      return h('li', null, a, o,
        h('span', { class: 'meta' },
          h('span', { class: 'stamp indigo', text: r.source }),
          tag && h('span', { text: tag }),
          r.sim != null && h('span', { class: 'typed', text: `${r.sim}%` }),
          r.published && h('span', { text: fmtTime.format(new Date(r.published)) }),
          r.copy && h('span', { text: 'reprint, counted once' })));
    };

    const sourcesContainer = h('div', { class: 'sheet-block' });
    const paintSources = () => {
      const visible = showAllSources ? rest : rest.slice(0, 12);
      const bands = [
        ['Direct match (> 93%)', visible.filter((r) => (r.sim ?? 100) >= 93)],
        ['Close coverage (85–93%)', visible.filter((r) => (r.sim ?? 100) >= 85 && (r.sim ?? 100) < 93)],
        ['Broader context (< 85%)', visible.filter((r) => (r.sim ?? 100) < 85)],
      ].filter(([, list]) => list.length > 0);
      sourcesContainer.replaceChildren(...[
        h('div', { class: 'sheet-label', text: `Corroborating Articles (${plural(rest.length || s.articles || 1, 'article', 'articles')})` }),
        elecCluster && h('div', { class: 'sim-band' },
          h('p', { class: 'band-head' }, h('b', { text: `${s.country_name || 'Country'} election cluster` }), ` (${elecCluster.count} stories)`),
          h('ul', { class: 'sources' }, elecCluster.stories.map((sub) => h('li', null,
            h('a', { class: 't', href: safeUrl(sub.url), target: '_blank', rel: 'noopener noreferrer', dir: 'auto', text: sub.en_title || sub.title }),
            h('span', { class: 'meta' }, h('span', { class: 'stamp indigo', text: sub.source }), h('span', { text: plural(sub.independent_sources || 1, 'outlet', 'outlets') })))))),
        ...bands.map(([label, list]) => h('div', { class: 'sim-band' },
          h('p', { class: 'band-head' }, h('b', { text: label }), ` (${list.length})`),
          h('ul', { class: 'sources' }, list.map(renderSourceItem)))),
        !showAllSources && rest.length > visible.length && h('button', {
          type: 'button',
          class: 'more',
          text: `Show all ${rest.length} articles`,
          onclick: () => { showAllSources = true; paintSources(); translatePending(); }
        }),
      ].filter(Boolean));
    };
    paintSources();

    const tri = storyTriangulation(s);
    const bsMeta = tri.blindspot && BLINDSPOT_META[tri.blindspot];
    const framingCards = (tri.framing && tri.framing.length >= 2) ? h('div', { class: 'sheet-block' },
      h('div', { class: 'sheet-label', text: `Side-by-Side Headline Framing (${tri.framing.length} perspectives)` }),
      h('div', { class: 'framing-grid' }, tri.framing.map((f) => {
        const bMeta = TRI_BUCKETS.find((x) => x.id === f.bucket) || { label: f.bucket, cls: 'tri-indep' };
        const alignLabel = { official_primary: 'Official Primary', state_controlled: 'State', pro_government: 'Pro-Gov', pro_fidesz: 'Pro-Fidesz', public_broadcaster: 'Public', independent: 'Independent', opposition: 'Opposition' }[f.alignment] || '';
        const fDisp = f.en_title || T.byText.get(f.title) || f.title;
        const fLink = h('a', { class: 'framing-hl', href: safeUrl(f.url), target: '_blank', rel: 'noopener noreferrer', dir: 'auto', lang: f.en_title ? 'en' : (f.language || 'en'), text: fDisp });
        const fOrig = h('p', { class: 'orig', hidden: !(f.en_title && f.title && f.title.trim() !== f.en_title.trim()), dir: 'auto', text: f.en_title ? f.title : '' });
        if (!f.en_title && f.language && f.language !== 'en' && !T.byText.has(f.title)) track(fLink, f.title, f.language, fOrig);
        return h('div', { class: `framing-card ${bMeta.cls}` },
          h('div', { class: 'framing-head' },
            h('span', { class: `framing-bucket ${bMeta.cls}`, text: bMeta.label }),
            h('span', { class: 'framing-src', text: alignLabel ? `${f.source} · ${alignLabel}` : f.source })),
          fLink,
          fOrig);
      }))) : null;

    const maxDay = s.per_day && s.per_day.length ? Math.max(...s.per_day.map((d) => d[1])) : 1;
    const titleLink = h('a', { href: safeUrl(s.headline.url), target: '_blank', rel: 'noopener noreferrer', dir: 'auto', lang: hasEn ? 'en' : s.headline.language, text: displayTitle });
    const titleOrigEl = origTitle ? h('p', { class: 'sheet-orig', dir: 'auto', lang: s.headline.language || '', text: `Original: ${origTitle}` }) : null;

    sh.replaceChildren(
      h('div', { class: 'sheet-head' },
        h('span', { class: 'sheet-kicker', text: s.country_name ? `${s.country_name} · Story Investigation` : 'Story Investigation' }),
        h('div', { class: 'sheet-head-actions' },
          h('button', {
            type: 'button',
            class: 'ctrl-btn',
            text: 'Copy citation',
            onclick: (e) => {
              const btn = e.currentTarget;
              const txt = buildStoryCitation(s);
              navigator.clipboard.writeText(txt).then(() => flashBtn(btn, 'Copied')).catch(() => prompt('Copy citation:', txt));
            }
          }),
          h('button', {
            type: 'button',
            class: 'ctrl-btn',
            text: 'Copy link',
            onclick: (e) => {
              const btn = e.currentTarget;
              const link = storyPermalink(s);
              navigator.clipboard.writeText(link).then(() => flashBtn(btn, 'Link copied')).catch(() => prompt('Copy story link:', link));
            }
          }),
          h('button', { type: 'button', class: 'ctrl-btn', text: 'Close', onclick: closeStorySheet }))),
      h('div', { class: 'sheet-body' },
        h('h2', { id: 'sheet-title', class: 'sheet-title' }, titleLink),
        titleOrigEl,
        (s.excerpts || []).length > 0 && h('div', { class: 'sheet-block' },
          h('div', { class: 'sheet-label', text: 'Verbatim Evidence' }),
          ...(s.excerpts || []).map((x) => {
            const qLang = s.headline.language !== 'en' ? s.headline.language : (T.lang !== 'multi' ? T.lang : 'en');
            const qText = T.byText.get(x.text) || x.text;
            const p = h('p', { dir: 'auto', lang: qLang, text: qText });
            const orig = h('p', { class: 'orig', hidden: true, dir: 'auto' });
            if (!T.byText.has(x.text)) track(p, x.text, qLang, orig);
            return h('blockquote', { class: 'sheet-quote' }, p, orig,
              h('footer', null, h('a', { href: safeUrl(x.url), target: '_blank', rel: 'noopener noreferrer', text: `${x.source} ↗` })));
          })),
        h('div', { class: 'sheet-block sheet-scope-box' },
          h('div', { class: 'sheet-label', style: 'margin-bottom:0', text: 'Coverage Triangulation' }),
          h('div', { text: `${plural(s.independent_sources || 1, 'independent outlet', 'independent outlets')}${tri.reprints > 0 ? ` (${plural(tri.reprints, 'syndicated reprint', 'syndicated reprints')} stripped)` : ''}` }),
          triBarEl(tri),
          bsMeta && h('div', { class: `sheet-blindspot ${bsMeta.cls}` },
            h('strong', { text: `Blindspot · ${bsMeta.label}: ` }),
            bsMeta.desc),
          perspNote && h('div', { class: 'sheet-scope-sub', text: perspNote }),
          s.first && s.articles > 2 && s.per_day && s.per_day.length && h('div', { class: 'timeline', style: 'margin-top:0.25rem' },
            h('span', { class: 'bars', 'aria-hidden': 'true' }, s.per_day.map(([day, n]) =>
              h('i', { style: `height:${Math.max(15, Math.round(100 * n / maxDay))}%`, title: `${fmtDay.format(new Date(day))}: ${plural(n, 'article', 'articles')}` }))),
            h('span', { text: `First seen in ${s.first.source}, ${fmtTime.format(new Date(s.first.at))}.` }))),
        framingCards,
        sourcesContainer)
    );

    bd.hidden = false;
    sh.hidden = false;
    requestAnimationFrame(() => {
      bd.classList.add('open');
      sh.classList.add('open');
    });
    translatePending();
  }

  function pillarSection(sec) {
    const stories = sec.shown;
    if (!stories.length) return null;
    const lead = stories[0];
    const rest = stories.slice(1);
    const leadHasEn = Boolean(lead.headline && lead.headline.en_title);
    const leadTitle = leadHasEn ? lead.headline.en_title : lead.headline.title;
    const leadOrig = h('p', { class: 'orig', hidden: !leadHasEn, dir: 'auto', text: leadHasEn ? lead.headline.title : '' });
    const leadTitleEl = h('h3', { class: 'headline', dir: 'auto', lang: leadHasEn ? 'en' : lead.headline.language, text: leadTitle });
    if (!leadHasEn) track(leadTitleEl, lead.headline.title, lead.headline.language, leadOrig);

    const leadQuote = (lead.excerpts && lead.excerpts[0]) ? (() => {
      const x = lead.excerpts[0];
      const qLang = lead.headline.language !== 'en' ? lead.headline.language : (T.lang !== 'multi' ? T.lang : 'en');
      const p = h('p', { dir: 'auto', lang: qLang, text: x.text });
      const o = h('p', { class: 'orig', hidden: true, dir: 'auto' });
      track(p, x.text, qLang, o);
      return h('blockquote', { class: 'strip' }, p, o);
    })() : null;

    const leadTri = storyTriangulation(lead);
    const leadBylineParts = [
      lead.country_name && isRegionId(country.value) && h('button', { type: 'button', class: 'hl-country', text: lead.country_name, onclick: (e) => { e.stopPropagation(); openCountry(lead.country); } }),
      h('span', { text: `${lead.headline.source} · ${plural(lead.independent_sources || 1, 'independent outlet', 'independent outlets')} · ${fmtDay.format(new Date(lead.last_seen))}` }),
      lead.evidence === 'OFFICIAL' && h('span', { class: 'hl-flag-official', text: '· Official source' }),
      (lead.themes || []).some((t) => /election/i.test(t)) && h('span', { class: 'hl-flag-election', text: '· Election' }),
    ].filter(Boolean);

    const leadEl = h('article', {
      class: 'pillar-lead',
      tabindex: '0',
      onclick: () => openStorySheet(lead),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openStorySheet(lead); } }
    },
      leadTitleEl,
      leadOrig,
      leadQuote,
      h('div', { class: 'slipline' }, ...leadBylineParts),
      triBarEl(leadTri, { compact: true }));

    const listEl = rest.length > 0 && h('ul', { class: 'headline-list' }, rest.map((s) => {
      const hasEn = Boolean(s.headline && s.headline.en_title);
      const disp = hasEn ? s.headline.en_title : s.headline.title;
      const tEl = h('div', { class: 'hl-title', dir: 'auto', lang: hasEn ? 'en' : s.headline.language, text: disp });
      const oEl = h('div', { class: 'orig', hidden: !hasEn, dir: 'auto', text: hasEn ? s.headline.title : '' });
      if (!hasEn) track(tEl, s.headline.title, s.headline.language, oEl);
      const sTri = storyTriangulation(s);
      const activeParts = TRI_BUCKETS.filter((b) => (sTri.counts[b.id] || 0) > 0);
      const splitNote = activeParts.length >= 2 ? activeParts.map((b) => `${b.short} ${sTri.counts[b.id]}`).join(' · ') : '';
      return h('li', {
        class: 'headline-item',
        tabindex: '0',
        onclick: () => openStorySheet(s),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openStorySheet(s); } }
      },
        tEl,
        oEl,
        h('div', { class: 'hl-byline' },
          s.country_name && isRegionId(country.value) && h('button', { type: 'button', class: 'hl-country', text: s.country_name, onclick: (e) => { e.stopPropagation(); openCountry(s.country); } }),
          h('span', { text: `${s.headline.source} · ${plural(s.independent_sources || 1, 'indep. outlet', 'indep. outlets')} · ${fmtDay.format(new Date(s.last_seen))}` }),
          sTri.reprints > 0 && h('span', { class: 'tri-reprints', title: 'Syndicated wire reprints collapsed and counted once', text: `(${plural(sTri.reprints, 'reprint', 'reprints')} stripped)` }),
          splitNote && h('span', { class: 'tri-inline-split', text: `· ${splitNote}` }),
          blindspotBadge(sTri),
          s.evidence === 'OFFICIAL' && h('span', { class: 'hl-flag-official', text: '· Official source' })));
    }));

    const showDefSub = sec.id === 'defence_security' && openTopic === 'defence_security' && sec.defIndCount > 0;
    const moreWrap = (sec.limit && sec.stories.length > sec.limit) && h('div', { class: 'pillar-more' },
      openTopic === 'all'
        ? [
            h('button', { type: 'button', class: 'desk-link', text: `Show ${Math.min(8, sec.stories.length - sec.limit)} more`, onclick: () => { extra[sec.id] = (extra[sec.id] || 0) + 8; render(false); } }),
            h('button', { type: 'button', class: 'desk-link', text: `Open all ${sec.name} (${sec.total}) →`, onclick: () => choose(sec.id) }),
          ]
        : [
            h('button', { type: 'button', class: 'desk-link', text: `Show ${Math.min(TOPIC_PAGE_CHUNK, sec.stories.length - sec.limit)} more`, onclick: () => { extra[sec.id] = (extra[sec.id] || 0) + TOPIC_PAGE_CHUNK; render(false); } }),
            h('button', { type: 'button', class: 'desk-link', text: `Show all ${sec.stories.length} stories`, onclick: () => { extra[sec.id + '_all'] = true; render(false); } }),
          ]);

    return h('section', { class: 'pillar', 'aria-labelledby': `d-${sec.id}` },
      h('div', { class: 'pillar-head' },
        h('h2', { id: `d-${sec.id}`, text: sec.name }),
        h('span', { class: 'count', text: plural(sec.total, 'story', 'stories') })),
      showDefSub && h('div', { class: 'agenda-filters', style: 'margin:0 0 0.85rem' },
        h('button', { type: 'button', class: 'agenda-filter-btn' + (defenceSubFilter === 'all' ? ' active' : ''), onclick: () => { defenceSubFilter = 'all'; render(false); } }, `All defence (${sec.defAllCount})`),
        h('button', { type: 'button', class: 'agenda-filter-btn' + (defenceSubFilter === 'industry' ? ' active' : ''), onclick: () => { defenceSubFilter = 'industry'; render(false); } }, `Defence industry (${sec.defIndCount})`)),
      leadEl,
      listEl,
      moreWrap);
  }

  function story(s, opts) {
    const sc = scopes(s.country || country.value);
    const present = sc.filter(([id]) => s.by_scope && s.by_scope[id]);
    const outlets = plural(s.independent_sources || 1, 'independent outlet', 'independent outlets');
    const clip = h('article', { class: 'clip clickable' + (opts.lead ? ' lead' : ''), style: `--i:${opts.i}` });

    const hasEn = Boolean(s.headline && s.headline.en_title);
    const displayTitle = hasEn ? s.headline.en_title : s.headline.title;
    const headLink = h('a', {
      href: safeUrl(s.headline.url),
      target: '_blank',
      rel: 'noopener noreferrer',
      dir: 'auto',
      lang: hasEn ? 'en' : s.headline.language,
      title: displayTitle,
      text: displayTitle,
      onclick: (e) => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          openStorySheet(s);
        }
      }
    });
    const headOrig = h('p', { class: 'orig', hidden: !hasEn, dir: 'auto', title: 'Original headline', text: hasEn ? s.headline.title : '' });
    if (!hasEn) {
      track(headLink, s.headline.title, s.headline.language, headOrig);
    }
    const shown = opts.lead ? (s.excerpts || []) : (s.excerpts || []).slice(0, 1);

    const rest = s.sources || [];
    const elecCluster = s.election_cluster && s.election_cluster.stories && s.election_cluster.stories.length ? s.election_cluster : null;
    const invText = elecCluster
      ? `Investigate · ${plural(s.articles || rest.length || 1, 'article', 'articles')} (+${elecCluster.count - 1} election)`
      : `Investigate · ${plural(s.articles || rest.length || 1, 'article', 'articles')}`;

    clip.append(...[
      h('div', null,
        h('h3', { class: 'headline' }, headLink),
        headOrig,
      ),
      shown.length > 0 && h('div', { class: 'strips' }, shown.map((x) => {
        const qLang = s.headline.language !== 'en' ? s.headline.language : (T.lang !== 'multi' ? T.lang : 'en');
        const main = h('p', { dir: 'auto', lang: qLang, text: x.text });
        const orig = h('p', { class: 'orig', hidden: true, dir: 'auto', title: 'Original quote' });
        track(main, x.text, qLang, orig);
        return h('blockquote', { class: 'strip' }, main, orig,
          x.source !== s.headline.source && h('footer', null, h('a', { class: 'stamp indigo', href: safeUrl(x.url), target: '_blank', rel: 'noopener noreferrer', text: x.source })));
      })),
      h('div', { class: 'slipline' },
        s.country_name && h('button', { type: 'button', class: 'stamp country-tag', title: `Open ${s.country_name} monitor`, text: s.country_name, onclick: () => openCountry(s.country) }),
        h('span', { text: `${s.headline.source}, ${fmtDay.format(new Date(s.last_seen))} · ${outlets}` }),
        present.length > 0 && h('span', { class: 'print-scope', text: `· ${present.map(([id, label]) => `${s.by_scope[id]} ${label}`).join(', ')}` }),
        s.evidence === 'OFFICIAL' && h('span', { class: 'stamp red', text: 'Official source' }),
        s.religious_traditions && s.religious_traditions.length > 0 && h('span', {
          class: 'stamp stamp-sectarian',
          title: `Religious & sectarian sensitivity: ${s.religious_traditions.join(', ')}`,
          text: `Religious sensitivity: ${s.religious_traditions.join(', ')}`
        }),
        h('button', {
          type: 'button',
          class: 'desk-link',
          text: invText,
          onclick: () => openStorySheet(s)
        }),
      ),
      triBarEl(storyTriangulation(s), { compact: true }),
    ].filter(Boolean));

    return clip;
  }

  function drawer(id, stories, total, limit, defAllCount = null, defIndCount = null) {
    const shown = limit ? stories.slice(0, limit) : stories;
    const countText = shown.length >= total ? `${total} stories` : `Top ${shown.length} of ${total} stories`;
    const showDefSub = id === 'defence_security' && openTopic === 'defence_security' && defIndCount > 0;
    const sec = h('section', { class: 'drawer', style: topicVar(id), 'aria-labelledby': `d-${id}` },
      h('div', { class: 'drawer-head' },
        h('h2', { id: `d-${id}`, text: topicName(id) }),
        h('span', { class: 'count', text: countText })),
      showDefSub && h('div', { class: 'agenda-filters', style: 'margin-bottom:0.85rem' },
        h('span', { class: 'meta', text: 'Focus:' }),
        h('button', {
          type: 'button',
          class: 'agenda-filter-btn' + (defenceSubFilter === 'all' ? ' active' : ''),
          onclick: () => { defenceSubFilter = 'all'; render(false); }
        }, `All defence (${defAllCount})`),
        h('button', {
          type: 'button',
          class: 'agenda-filter-btn' + (defenceSubFilter === 'industry' ? ' active' : ''),
          onclick: () => { defenceSubFilter = 'industry'; render(false); }
        }, `Defence industry & procurement (${defIndCount})`)
      ),
      h('div', { class: 'grid' }, shown.map((s, i) => story(s, { lead: i === 0, i }))),
    );
    if (limit && stories.length > limit) {
      if (openTopic === 'all') {
        sec.append(
          h('button', { type: 'button', class: 'more', onclick: () => { extra[id] = (extra[id] || 0) + 8; render(false); }, text: `Show ${Math.min(8, stories.length - limit)} more` }),
          h('button', { type: 'button', class: 'more', onclick: () => choose(id), text: `Open all ${topicName(id)} (${total})` })
        );
      } else {
        sec.append(
          h('button', { type: 'button', class: 'more', onclick: () => { extra[id] = (extra[id] || 0) + TOPIC_PAGE_CHUNK; render(false); }, text: `Show ${Math.min(TOPIC_PAGE_CHUNK, stories.length - limit)} more` }),
          h('button', { type: 'button', class: 'more', onclick: () => { extra[id + '_all'] = true; render(false); }, text: `Show all ${stories.length} stories` })
        );
      }
    }
    return sec;
  }

  const trText = (t) => (t ? `${t} ${T.byText.get(t) || ''}` : '');
  const storyText = (s) => fold([
    s.country_name || '',
    s.headline && s.headline.en_title ? s.headline.en_title : '',
    trText(s.headline.title),
    ...(s.sources || []).map((r) => `${trText(r.title)} ${r.source}`),
    ...(s.election_cluster && s.election_cluster.stories || []).map((r) => `${r.en_title || ''} ${trText(r.title)} ${r.source}`),
    ...(s.excerpts || []).map((x) => trText(x.text)),
  ].join(' '));
  const matchStory = (s, q) => storyText(s).includes(fold(q));

  const watched = () => { try { return JSON.parse(localStorage.getItem('argos.watch') || '[]'); } catch { return []; } };
  function setWatched(list) {
    try { localStorage.setItem('argos.watch', JSON.stringify(list)); } catch { /* storage not available: ignore */ }
    activeTab === 'home' ? renderHome() : render(false);
  }
  const pinnedDesks = () => { try { return JSON.parse(localStorage.getItem('argos.pins') || '[]'); } catch { return []; } };
  const isPinned = (cid) => pinnedDesks().includes(cid);
  function togglePin(cid) {
    const cur = pinnedDesks();
    const next = cur.includes(cid) ? cur.filter((x) => x !== cid) : [...cur, cid];
    try { localStorage.setItem('argos.pins', JSON.stringify(next)); } catch { /* storage not available: ignore */ }
    activeTab === 'home' ? renderHome() : render(false);
  }
  function pinnedBar() {
    const list = pinnedDesks().filter((cid) => isValidTarget(cid));
    if (!list.length) return null;
    return h('div', { class: 'watch', 'aria-label': 'Pinned desks' },
      h('span', { class: 'meta', text: 'Pinned desks' }),
      list.map((cid) => h('span', { class: 'chip' },
        h('button', { type: 'button', class: 'more', title: `Open ${getCountryName(cid)}`, text: `${getCountryName(cid)} →`, onclick: () => openCountry(cid) }),
        h('button', { type: 'button', class: 'x', 'aria-label': `Unpin ${getCountryName(cid)}`, text: '×', onclick: () => togglePin(cid) }))));
  }
  function watchbar(q, pool = current ? current.stories : []) {
    const list = watched();
    if (!list.length && !q) return null;
    return h('div', { class: 'watch' },
      h('span', { class: 'meta', text: 'Watching' }),
      list.map((w) => h('span', { class: 'chip' },
        h('button', { type: 'button', class: 'more', title: 'Show these stories',
          text: `${w} (${pool.filter((s) => matchStory(s, w)).length})`,
          onclick: () => { $('#q').value = w; syncSearchClear(); setHash(hashFor(openTopic)); activeTab === 'home' ? renderHome() : render(false); } }),
        h('button', { type: 'button', class: 'x', 'aria-label': `Stop watching ${w}`, text: '×', onclick: () => setWatched(list.filter((x) => x !== w)) }))),
      q && !list.includes(q) && h('button', { type: 'button', class: 'more', text: `Watch "${q}"`, onclick: () => setWatched([...list, q]) }),
      list.length > 0 && h('button', {
        type: 'button',
        class: 'more',
        title: 'Copy shareable watchlist link',
        text: 'Share watchlist',
        onclick: (e) => {
          const btn = e.currentTarget;
          const base = activeTab === 'home' ? 'home' : (country.value || 'home');
          const link = `${location.origin}${location.pathname}#${base}?watch=${encodeURIComponent(list.join(','))}`;
          navigator.clipboard.writeText(link).then(() => flashBtn(btn, 'Link copied')).catch(() => prompt('Copy watchlist link:', link));
        }
      }));
  }

  let archiveOpen = false;
  const archiveState = { from: '', to: '', allDesks: false, loading: false, error: null, available: true, stories: null };

  async function runArchiveQuery(cid) {
    archiveState.loading = true;
    archiveState.error = null;
    render(false);
    const params = new URLSearchParams();
    const qVal = ($('#q').value || '').trim();
    if (qVal) params.set('q', qVal);
    if (!archiveState.allDesks && cid && !isRegionId(cid) && cid !== 'all') params.set('country', cid);
    if (openTopic && openTopic !== 'all') params.set('category', openTopic);
    if (archiveState.from) params.set('from', archiveState.from);
    if (archiveState.to) params.set('to', archiveState.to);
    params.set('limit', '40');
    try {
      const res = await fetch(`/api/archive?${params.toString()}`, { cache: 'no-cache' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.available === false) {
        archiveState.available = false;
        archiveState.stories = [];
        archiveState.error = data.error || 'Archive API is unavailable in local preview or until Cloudflare D1 is bound.';
      } else {
        archiveState.available = true;
        archiveState.stories = data.stories || [];
      }
    } catch {
      archiveState.available = false;
      archiveState.stories = [];
      archiveState.error = 'Archive API is unavailable in local preview or offline mode.';
    } finally {
      archiveState.loading = false;
      render(false);
    }
  }

  const TOP_ALERTS_LIMIT = 15;
  let showAllAlerts = false;
  const getCrisis = () => { const raw = window.ARGOS_CRISIS; return raw && (raw.countries ? raw : raw.crisis); };
  const getHealth = () => { const raw = window.ARGOS_HEALTH; return raw && raw.countries ? raw : null; };
  if (!getHealth() && location.protocol !== 'file:') {
    fetch('data/health.json', { cache: 'no-cache' }).then((r) => r.ok ? r.json() : null).then((d) => {
      if (d && d.countries) { window.ARGOS_HEALTH = d; if (activeTab === 'country' && current) render(false); }
    }).catch(() => {});
  }
  const isHotAlert = (i) => /^(Red|Orange|Warning|Alert)$/.test(i.level || '') || /Level [34]/.test(i.title) || /^(GDELT Live Event|ACLED)$/.test(i.kind || '') || i.category === 'sanctions' || Boolean(i.diff && i.diff.change === 'UPGRADE');
  function alertDiffStamp(i) {
    if (!i || !i.diff) return null;
    const d = i.diff;
    if (d.change === 'UPGRADE') return h('span', { class: 'stamp diff-up', text: `LEVEL UPGRADE: ${d.prev_level} -> ${d.new_level}` });
    if (d.change === 'DOWNGRADE') return h('span', { class: 'stamp diff-down', text: `LEVEL DOWNGRADE: ${d.prev_level} -> ${d.new_level}` });
    return h('span', { class: 'stamp orange', text: 'ADVISORY UPDATED' });
  }
  const alertCutoff = (per) => {
    const c = getCrisis();
    const ref = (c && c.generated_at) ? Math.min(Date.now(), new Date(c.generated_at).getTime()) : Date.now();
    if (per === '24h') return ref - 24 * 3600 * 1000;
    if (per === '7d') return ref - 7 * 86400 * 1000;
    return 0;
  };

  function allCrisisAlerts({ dedup = true } = {}) {
    const c = getCrisis();
    const raw = [];
    if (c && c.countries) {
      for (const [cid, list] of Object.entries(c.countries)) {
        const cname = prettyName(cid);
        const region = getRegion(cid);
        for (const item of list) raw.push({ ...item, cid, cname, region, countries: [{ cid, cname }] });
      }
    }
    raw.sort((a, b) => (new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime()) || (isHotAlert(b) - isHotAlert(a)));
    if (!dedup) return raw;
    const byKey = new Map();
    for (const item of raw) {
      const k = `${item.kind}|${(item.title || '').toLowerCase()}`;
      const existing = byKey.get(k);
      if (existing) {
        if (!existing.countries.some((x) => x.cid === item.cid)) {
          existing.countries.push({ cid: item.cid, cname: item.cname });
        }
      } else {
        byKey.set(k, item);
      }
    }
    return [...byKey.values()];
  }

  function recent24hAlerts(inRegFn = () => true) {
    const cut24 = alertCutoff('24h');
    const all = allCrisisAlerts({ dedup: true }).filter(inRegFn);
    const h24 = all.filter((i) => i.date && new Date(i.date).getTime() >= cut24);
    return h24.length ? h24 : all;
  }

  function updateAlertBadge() {
    if (!$('#alert-count')) return;
    const cut24 = alertCutoff('24h');
    const h24 = allCrisisAlerts({ dedup: true }).filter((i) => i.date && new Date(i.date).getTime() >= cut24);
    const n = h24.length || allCrisisAlerts({ dedup: true }).length;
    $('#alert-count').textContent = n ? `[${n}]` : '';
  }

  function loadScriptFresh(src) {
    return new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = `${src}?t=${Date.now()}`;
      const done = () => { s.remove(); resolve(); };
      s.onload = done;
      s.onerror = done;
      document.head.append(s);
    });
  }

  function refreshCrisisAlerts() {
    const tasks = [loadScriptFresh('data/crisis.js')];
    const hmAgeMs = window.ARGOS_HOME && window.ARGOS_HOME.generated_at ? (Date.now() - Date.parse(window.ARGOS_HOME.generated_at)) : Infinity;
    if (hmAgeMs > 30 * 60 * 1000) {
      tasks.push(loadScriptFresh('data/index.js'), loadScriptFresh('data/home.js'));
    }
    Promise.all(tasks).then(() => {
      if (window.ARGOS_INDEX && window.ARGOS_INDEX.countries) {
        index.generated_at = window.ARGOS_INDEX.generated_at;
        index.countries = window.ARGOS_INDEX.countries;
        fillCountrySelect(lastCountry || country.value || index.countries[0].id);
        setupCountryCombobox();
      }
      updateAlertBadge();
      if (activeTab === 'alerts') renderAlerts();
      else if (activeTab === 'home') renderHome();
      else if (activeTab === 'disasters' || activeTab === 'violence') renderEventMonitor(activeTab);
      else if (current) render(false);
    });
  }

  function alerts() {
    const c = getCrisis();
    if (!c) return null;
    const isReg = isRegionId(country.value);
    const regName = isReg ? regionFromId(country.value) : null;
    const items = isReg
      ? allCrisisAlerts({ dedup: true })
          .filter((i) => i.region === regName || (i.countries || []).some((ct) => getRegion(ct.cid) === regName))
          .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime())
      : [...(c.countries[country.value] || [])]
          .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
    if (!items.length) return null;
    const topItems = items.slice(0, 3);
    return h('section', { class: 'alerts side-alert', 'aria-label': 'Official alerts' },
      h('h2', { text: `${plural(items.length, 'Official alert', 'Official alerts')} (top recent)` }),
      h('ul', null, topItems.map((item) => h('li', null,
        isReg && item.cname && h('button', { type: 'button', class: 'stamp country-tag', text: item.cname, onclick: () => openCountry(item.cid) }),
        h('span', { class: 'stamp ' + (isHotAlert(item) ? 'red' : 'indigo'), text: item.kind }),
        item.date && h('span', { class: 'meta', text: fmtTime.format(new Date(item.date)) }),
        h('a', { href: safeUrl(item.url), target: '_blank', rel: 'noopener noreferrer', text: item.title }),
        item.summary && h('p', { class: 'byline', text: item.summary })))),
      items.length > 3 && h('button', {
        type: 'button',
        class: 'desk-link',
        style: 'margin-top:0.5rem',
        text: `All ${items.length} alerts for ${prettyName(country.value)} →`,
        onclick: () => { monitorCountry = country.value; monitorPeriod = '7d'; openCountry('alerts'); }
      }));
  }

  function renderAlerts() {
    const c = getCrisis();
    const filterRegion = isRegionId(monitorCountry) ? regionFromId(monitorCountry) : null;
    const filterCountry = (!filterRegion && monitorCountry !== 'all') ? monitorCountry : null;
    const q = ($('#q').value || '').trim().toLowerCase();
    const cutoff = alertCutoff(monitorPeriod);
    const pool = allCrisisAlerts({ dedup: !filterCountry });
    const matchTarget = (i) => {
      if (filterCountry) return i.cid === filterCountry;
      if (filterRegion) return i.region === filterRegion || (i.countries || []).some((ct) => getRegion(ct.cid) === filterRegion);
      return true;
    };
    let all = pool.filter((i) => {
      if (!matchTarget(i)) return false;
      if (cutoff && (!i.date || new Date(i.date).getTime() < cutoff)) return false;
      if (q && !fold(`${i.cname} ${i.region} ${i.kind} ${i.title} ${i.summary || ''}`).includes(fold(q))) return false;
      return true;
    });
    let effectivePeriod = monitorPeriod;
    if (!all.length && monitorPeriod === '24h') {
      const cut7 = alertCutoff('7d');
      all = pool.filter((i) => {
        if (!matchTarget(i)) return false;
        if (cut7 && (!i.date || new Date(i.date).getTime() < cut7)) return false;
        if (q && !fold(`${i.cname} ${i.region} ${i.kind} ${i.title} ${i.summary || ''}`).includes(fold(q))) return false;
        return true;
      });
      if (all.length) effectivePeriod = '7d';
    }
    // Strictly organised by recency (newest first)
    all.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
    const shown = (showAllAlerts || filterCountry) ? all : all.slice(0, TOP_ALERTS_LIMIT);
    const targetName = filterRegion || (filterCountry ? prettyName(filterCountry) : null);
    const periodLabel = effectivePeriod === '24h' ? '0–24 hours (live)' : 'Past 7 days';
    const bar = h('div', { class: 'monitor-bar' },
      h('div', { class: 'monitor-filters' },
        countryPicker(monitorCountry, (val) => {
          monitorCountry = val;
          showAllAlerts = false;
          setHash(hashFor('all'));
          renderAlerts();
        }),
        periodPicker(monitorPeriod, (val) => {
          monitorPeriod = val;
          showAllAlerts = false;
          setHash(hashFor('all'));
          renderAlerts();
        })
      ),
      h('div', { class: 'monitor-filters' },
        targetName
          ? h('button', { type: 'button', class: 'desk-link', text: 'All countries →', onclick: () => { monitorCountry = 'all'; showAllAlerts = false; setHash(hashFor('all')); renderAlerts(); } })
          : h('span', { class: 'typed', text: shown.length < all.length ? `Top ${shown.length} most recent of ${all.length} (${periodLabel})` : `${all.length} active alerts (${periodLabel})` })
      )
    );

    results.replaceChildren(...[
      h('p', { class: 'result-line' },
        h('b', { text: targetName ? `Official & live alerts · ${targetName}` : '0–24h Live Crisis, Conflict & Official Alerts (Top Most Recent)' }),
        ` · ${periodLabel} · ${shown.length < all.length ? `showing top ${shown.length} of ${all.length}` : plural(all.length, 'alert', 'alerts')}${c ? ` · checked ${fmtTime.format(new Date(c.generated_at))}` : ''} · `,
        h('button', { type: 'button', class: 'desk-link', text: '← Back to Overview', onclick: () => openCountry('home') })),
      bar,
      shown.length
        ? h('div', { class: 'desk-wrap' },
          h('table', { class: 'desk-table' },
            h('thead', null, h('tr', null, ['Country', 'Region', 'Source', 'Alert / Advisory & Verbatim Details', 'Timestamp'].map((x) => h('th', { text: x })))),
            h('tbody', null, shown.map((i) => h('tr', null,
              h('td', { class: 'cell-head' },
                h('span', { class: 'desk-badges' },
                  ...(i.countries || [{ cid: i.cid, cname: i.cname }]).slice(0, 2).map((ct) =>
                    index.countries.some((x) => x.id === ct.cid)
                      ? h('button', { type: 'button', class: 'stamp country-tag', text: ct.cname, onclick: () => { monitorCountry = ct.cid; setHash(hashFor('all')); renderAlerts(); } })
                      : h('span', { class: 'stamp', text: ct.cname })))),
              h('td', { class: 'meta', text: i.region }),
              h('td', null,
                h('span', { class: 'stamp ' + (i.category === 'sanctions' ? 'sanctions' : (isHotAlert(i) ? 'red' : 'indigo')), text: i.kind }),
                alertDiffStamp(i)),
              h('td', { class: 'cell-body' },
                h('a', { href: safeUrl(i.url), target: '_blank', rel: 'noopener noreferrer', text: i.title }),
                i.summary && h('p', { class: 'byline', text: i.summary })),
              h('td', { class: 'typed', text: i.date ? fmtTime.format(new Date(i.date)) : '—' }))))))
        : h('p', { class: 'state', text: targetName ? `No active official alerts for ${targetName} in this window.` : 'No matching alerts in this window.' }),
      all.length > shown.length && h('button', {
        type: 'button',
        class: 'more',
        text: `Show all ${all.length} alerts (${periodLabel})`,
        onclick: () => { showAllAlerts = true; renderAlerts(); }
      }),
      h('p', { class: 'fine', text: 'Updated 0–24h around the clock. Sources: GDELT 2.0 real-time CAMEO conflict stream (verbatim headline verified), ACLED (optional API), Global Disaster Alert and Coordination System (GDACS Orange/Red), US Geological Survey (USGS M5.0+ earthquakes), NASA Earth Observatory (EONET), United Nations Peace & Security, International Crisis Group, Human Rights Watch (HRW), Long War Journal (LWJ), Médecins Sans Frontières (MSF), US OFAC / EU Council / UK OFSI sanctions notices, UK FCDO, and US Department of State travel advisories (with automated change diffs).' }),
    ].filter(Boolean));
  }

  // ---------- Disasters & Conflict/Security Monitors ----------
  const DISASTER_RULES = [
    ['Storm & Cyclone', /\b(typhoon|cyclone|hurricane|tropical storm|tornado|gale|sieu bao|ap thap nhiet doi|loc xoay|con bao|taufan|badai|bagyo|พายุ|မုန်တိုင်း|vihar|orkan|burza|tufao|ciclone|firtina|kasirga)\b/],
    ['Flood & Landslide', /\b(flood|floods|flooding|flash flood|landslide|mudslide|inundation|lu lut|ngap lut|ngap sau|sat lo|trieu cuong|banjir|longsor|baha|guho|น้ำท่วม|ดินถล่ม|ရေကြီး|arviz|powodz|poplava|heyelan|enchente|deslizamento)/],
    ['Earthquake & Volcano', /\b(earthquake|tremor|seismic|tsunami|volcano|volcanic|eruption|dong dat|nui lua|song than|gempa|gunung berapi|lindol|bulkan|แผ่นดินไหว|ငလျင်|foldrenges|trzesienie ziemi|zemljotres|deprem|yanardag|terremoto|zelzele)/],
    ['Wildfire & Drought', /\b(wildfire|forest fire|bushfire|drought|heatwave|chay rung|han han|kebakaran hutan|kekeringan|ไฟป่า|ภัยแล้ง|erdotuz|aszaly|pozar lasu|susa|orman yangini|kuraklik|incendio florestal|seca\b)/],
  ];

  // Co-occurrence requirements: religious sensitivity requires BOTH a confessional identity/symbol
  // AND an active conflict, violence, coercion, or persecution vector.
  const CONFLICT_IMPACT_PATTERN = /\b(attack|attacks|assault|clash|clashes|ambush|strike|strikes|airstrike|airstrikes|bomb|bombing|bombed|explosion|shoot|shooting|shot|gunmen|gunbattle|firefight|kill|killed|killing|murder|murdered|dead|death|fatalities|casualties|massacre|behead|beheaded|slaughter|kidnap|kidnapped|kidnapping|abduct|abducted|abduction|hostage|hostages|pogrom|lynch|lynched|arson|burned|burnt|firebomb|desecrat|vandaliz|persecut|persecution|terror|terrorist|terrorism|militant|militants|militia|militias|insurgent|insurgency|jihad|jihadist|extremis|extremist|ied|anti-conversion|blasphemy|forced conversion|expel|expels|expelled|expulsion|displaced|refugee|refugees|fled|fleeing|shelled|shelling|mortar|artillery|drone strike|air strike|missile strike|riot|riots|tear gas|curfew|martial law|coup|crackdown|looting|looted|raid|raided|mass grave|mass graves|tan cong|sat hai|giet|bat coc|khung bo|dot pha|pha huy|bao loan|khong kich|phao kich|giao tranh|merenylet|tamadas|gyilkossag|emberrablas|lefejezes|gyujtogatas|rombolas)\b/i;

  // Strict negative filter: exclude cultural, artistic, theatrical, and sports stories
  const CULTURAL_SPORTS_EXCLUDE = /\b(festival|dance|choreodrama|theatre|theater|concert|music|album|song|singer|film|movie|championship|tournament|league|match|coach|player|stadium|actor|actress|museum|art exhibition|ballet|opera|pfdk|football|soccer|basketball|baseball|cricket|tennis|golf)\b/i;

  const RELIGIOUS_RULES = [
    ['Judaism', /\b(synagogue|anti-semit|antisemit|jewish|judaism|kosher|rabbi|shul|yemenite jew|zsinagoga|zsido|antiszemita|bai do thai)\b/i],
    ['Christianity', /\b(christians|christianity|christian (?:faithful|minority|minorities|community|communities|group|groups|church|churches|pastor|priest|genocide|persecution|population|village|villages|family|families|civilian|civilians)|church|chapel|monastery|cathedral|priest|pastor|nuns|copt|coptic|chaldean|assyrian|maronite|evangelical|templom|lelkipasztor|lelkesz|puspok|kereszteny|nha tho|linh muc|giao dan)\b/i],
    ['Islam', /\b(mosque|minaret|imam|madrassa|madrasa|quran|koran|muslim|islam|islamic|islamist|rohingya|uyghur|uighur|ahmadiyya|hazara|shia|sunni|fatwa|mecset|muszlim|muzulman|nha tho hoi giao)\b/i],
    ['Other Faiths & Sites', /\b(yazidi|bahai|baha'i|hindutva|anti-conversion|blasphemy|sacred site|holy site|cemetery desecrat|pogrom|sectarian|interfaith|inter-communal|istenkaromlas|atterites|vallasi uldozes|giao phai)\b/i],
  ];

  const CONFLICT_PRIMARY_TRACKS = [
    ['all', 'All Conflict'],
    ['armed_clash', 'Armed Clashes'],
    ['insurgency', 'Insurgency & Terror'],
    ['unrest', 'Civil Unrest'],
    ['rel_all', 'Religious Sensitivity'],
  ];
  const CONFLICT_REL_SUBTRACKS = [
    ['rel_all', 'All faiths'],
    ['rel_jewish', 'Judaism'],
    ['rel_christian', 'Christianity'],
    ['rel_islam', 'Islam'],
    ['rel_other', 'Other faiths'],
  ];
  const CONFLICT_TRACKS = [...CONFLICT_PRIMARY_TRACKS, ...CONFLICT_REL_SUBTRACKS.slice(1)];

  const ARMED_CLASH_RE = /\b(airstrike|airstrikes|air strike|drone strike|missile strike|shelling|shelled|mortar|artillery|armed clash|clashes|firefight|gunbattle|gunmen|bombardment|incursion|ceasefire|cross-border|khong kich|phao kich|giao tranh)\b/i;
  const INSURGENCY_RE = /\b(terror|terrorist|terrorism|insurgent|insurgency|militant|militants|boko haram|iswap|al-shabaab|isis|daesh|jihad|jihadist|taliban|houthi|houthis|hezbollah|hamas|ied|suicide bomb|car bomb|ambush|kidnap|kidnapped|abduct|abducted|hostage|massacre|khung bo|bat coc)\b/i;
  const UNREST_RE = /\b(protest|protesters|riot|riots|demonstrat|curfew|martial law|coup|tear gas|water cannon|looting|crackdown|arson|bao loan|bieu tinh|thiet quan luat|dao chinh)\b/i;

  function matchConflictTrack(s, trackId) {
    if (!trackId || trackId === 'all') return true;
    const trads = s.religious_traditions || [];
    if (trackId === 'rel_all') return trads.length > 0;
    if (trackId === 'rel_jewish') return trads.includes('Judaism');
    if (trackId === 'rel_christian') return trads.includes('Christianity');
    if (trackId === 'rel_islam') return trads.includes('Islam');
    if (trackId === 'rel_other') return trads.includes('Other Faiths & Sacred Sites');
    const text = fold([s.headline && s.headline.title, (s.headline && s.headline.en_title) || '', T.byText.get((s.headline && s.headline.title) || '') || '', ...(s.sources || []).slice(0, 4).map((r) => r.title)].join(' '));
    if (CULTURAL_SPORTS_EXCLUDE.test(text)) return false;
    if (trackId === 'armed_clash') return s.violence_type === 'Armed Clash & Strike' || ARMED_CLASH_RE.test(text);
    if (trackId === 'insurgency') return s.violence_type === 'Insurgency & Terror' || INSURGENCY_RE.test(text);
    if (trackId === 'unrest') return s.violence_type === 'Civil Unrest & Crackdown' || UNREST_RE.test(text);
    return true;
  }

  function matchAlertConflictTrack(alert, trackId) {
    if (!trackId || trackId === 'all') return true;
    const hay = fold(`${alert.cname || ''} ${alert.region || ''} ${alert.kind || ''} ${alert.title || ''} ${alert.summary || ''}`);
    if (CULTURAL_SPORTS_EXCLUDE.test(hay)) return false;
    if (trackId.startsWith('rel_') && !CONFLICT_IMPACT_PATTERN.test(hay)) return false;
    if (trackId === 'rel_all') {
      return RELIGIOUS_RULES.some(([, re]) => re.test(hay));
    }
    if (trackId === 'rel_jewish') return RELIGIOUS_RULES[0][1].test(hay);
    if (trackId === 'rel_christian') return RELIGIOUS_RULES[1][1].test(hay);
    if (trackId === 'rel_islam') return RELIGIOUS_RULES[2][1].test(hay);
    if (trackId === 'rel_other') return RELIGIOUS_RULES[3][1].test(hay);
    if (trackId === 'armed_clash') return ARMED_CLASH_RE.test(hay);
    if (trackId === 'insurgency') return INSURGENCY_RE.test(hay);
    if (trackId === 'unrest') return UNREST_RE.test(hay);
    return true;
  }

  function tagEventStory(s) {
    const th = (s.themes || []).join(' ').toLowerCase();
    if (th.includes('sport') || th.includes('culture') || th.includes('entertainment') || s.category === 'sport_culture') return s;
    const leadText = fold([s.headline && s.headline.title, (s.headline && s.headline.en_title) || '', T.byText.get((s.headline && s.headline.title) || '') || '', ...(s.sources || []).slice(0, 3).map((r) => r.title)].join(' '));
    const dType = s.disaster_type || (DISASTER_RULES.find(([, re]) => re.test(leadText)) || [])[0] || null;

    let vType = s.violence_type || null;
    if (!vType && !CULTURAL_SPORTS_EXCLUDE.test(leadText)) {
      if (INSURGENCY_RE.test(leadText)) vType = 'Insurgency & Terror';
      else if (ARMED_CLASH_RE.test(leadText)) vType = 'Armed Clash & Strike';
      else if (UNREST_RE.test(leadText)) vType = 'Civil Unrest & Crackdown';
      else if (CONFLICT_IMPACT_PATTERN.test(leadText) && (s.category === 'defence_security' || th.includes('security') || th.includes('conflict') || th.includes('violence'))) {
        vType = 'Armed Clash & Strike';
      }
    }

    // Strict religious sensitivity: ONLY tag when BOTH a religious group/symbol AND an active conflict/harm event co-occur
    // within the SAME title or quote, while strictly excluding cultural, arts, festival, and sports articles.
    let relTraditions = null;
    const candidates = [
      [s.headline && s.headline.title, `${(s.headline && s.headline.en_title) || ''} ${T.byText.get((s.headline && s.headline.title) || '') || ''}`],
      ...(s.sources || []).slice(0, 3).map((r) => [r.title, ''])
    ];

    for (const [title, trans] of candidates) {
      if (!title) continue;
      const text = fold(`${title} ${trans}`);
      if (CULTURAL_SPORTS_EXCLUDE.test(text)) continue;
      if (!CONFLICT_IMPACT_PATTERN.test(text)) continue;
      const hits = [];
      for (const [trad, re] of RELIGIOUS_RULES) {
        if (re.test(text)) hits.push(trad);
      }
      if (hits.length) {
        relTraditions = hits;
        break;
      }
    }

    return {
      ...s,
      disaster_type: dType,
      violence_type: vType,
      religious_traditions: s.religious_traditions || relTraditions
    };
  }

  const storyRecency = (s) => new Date(s.last_seen || (s.headline && s.headline.published) || s.first_seen || 0).getTime();

  const loadedCountryPeriods = new Set();
  const loadedRegionPeriods = new Set();
  function ensureCountryPeriodLoaded(cid, per) {
    if (!cid || cid === 'all' || isRegionId(cid)) return;
    const key = `${cid}-${per}`;
    if (loadedCountryPeriods.has(key) || (window.ARGOS_DATA && window.ARGOS_DATA[key])) return;
    loadedCountryPeriods.add(key);
    load(`${key}.json`).then(() => {
      if (activeTab === 'disasters' || activeTab === 'violence') renderEventMonitor(activeTab);
    }).catch(() => {});
  }

  function ensureRegionPeriodLoaded(reg, per) {
    if (!reg) return;
    const rkey = `${reg}|${per}`;
    if (loadedRegionPeriods.has(rkey)) return;
    loadedRegionPeriods.add(rkey);
    const pending = regionCountries(reg)
      .map((c) => `${c.id}-${per}`)
      .filter((k) => !loadedCountryPeriods.has(k) && !(window.ARGOS_DATA && window.ARGOS_DATA[k]));
    if (!pending.length) return;
    pending.forEach((k) => loadedCountryPeriods.add(k));
    Promise.allSettled(pending.map((k) => load(`${k}.json`))).then(() => {
      if (activeTab === 'disasters' || activeTab === 'violence') renderEventMonitor(activeTab);
    });
  }

  function collectEventPool(mode, per = monitorPeriod, filterCountry = null, filterRegion = null) {
    const hm = window.ARGOS_HOME || {};
    const seen = new Set();
    const out = [];
    const isDis = mode === 'disasters';
    const cutoff = periodCutoff(per);

    const add = (s, cid, cname, region) => {
      if (!s || seen.has(s.id)) return;
      if (cutoff && storyRecency(s) < cutoff) return;
      const th = (s.themes || []).join(' ').toLowerCase();
      if (th.includes('sport') || th.includes('culture') || th.includes('entertainment') || s.category === 'sport_culture') return;
      const tagged = tagEventStory({ ...s, country: s.country || cid, country_name: s.country_name || cname, region: s.region || region || getRegion(s.country || cid) });
      const keep = isDis
        ? Boolean(tagged.disaster_type)
        : (tagged.category !== 'sport_culture' && (
           Boolean(tagged.violence_type)
           || (tagged.themes || []).includes('Civil unrest and armed conflict')
           || (tagged.themes || []).includes('Sectarian and confessional violence')
           || Boolean(tagged.religious_traditions && tagged.religious_traditions.length)
        ));
      if (keep) { seen.add(s.id); out.push(tagged); }
    };

    const preset = isDis ? (hm.disasters || []) : (hm.violent_events || []);
    preset.forEach((s) => add(s));
    [...(hm.most_reported || []), ...(hm.growing || [])].forEach((s) => add(s));

    for (const c of index.countries) {
      const d = window.ARGOS_DATA && window.ARGOS_DATA[`${c.id}-${per}`];
      if (d && d.stories) d.stories.forEach((s) => add(s, c.id, c.name, getRegion(c.id)));
    }
    if (filterCountry) ensureCountryPeriodLoaded(filterCountry, per);
    else if (filterRegion) ensureRegionPeriodLoaded(filterRegion, per);
    return out.sort((a, b) => storyRecency(b) - storyRecency(a));
  }

  function renderEventMonitor(mode) {
    T.queue.length = 0;
    const isDis = mode === 'disasters';
    const filterRegion = isRegionId(monitorCountry) ? regionFromId(monitorCountry) : null;
    const filterCountry = (!filterRegion && monitorCountry !== 'all') ? monitorCountry : null;
    const cutoff = periodCutoff(monitorPeriod);

    const allStories = collectEventPool(mode, monitorPeriod, filterCountry, filterRegion).filter((s) => {
      if (filterCountry && s.country !== filterCountry) return false;
      if (filterRegion && (s.region || getRegion(s.country)) !== filterRegion) return false;
      return true;
    });
    allStories.sort((a, b) => storyRecency(b) - storyRecency(a));

    const allOfficial = allCrisisAlerts().filter((i) => {
      if (filterCountry && i.cid !== filterCountry) return false;
      if (filterRegion && i.region !== filterRegion && !(i.countries || []).some((ct) => getRegion(ct.cid) === filterRegion)) return false;
      if (cutoff && (!i.date || new Date(i.date).getTime() < cutoff)) return false;
      const hay = fold(`${i.cname} ${i.region} ${i.kind} ${i.title} ${i.summary || ''}`);
      if (isDis) return /^(GDACS|USGS|NASA EONET)$/.test(i.kind) || /\b(disaster|earthquake|flood|typhoon|cyclone|volcano|wildfire)\b/.test(hay);
      return /^(GDELT Live Event|ACLED|UN Peace & Security|Crisis Group|Human Rights Watch|Long War Journal|MSF Crisis Update)$/.test(i.kind)
        || /travel/i.test(i.kind)
        || /\b(terror|unrest|conflict|armed|violence|violent|kidnap|martial|security|war|attack|strike|clash)\b/.test(hay);
    });
    allOfficial.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

    if (isDis) {
      if (openSubType !== 'all' && !DISASTER_RULES.some(([label]) => label === openSubType)) openSubType = 'all';
    } else {
      if (openSubType !== 'all' && !CONFLICT_TRACKS.some(([id]) => id === openSubType)) openSubType = 'all';
    }

    const stories = isDis
      ? (openSubType !== 'all' ? allStories.filter((s) => s.disaster_type === openSubType) : allStories)
      : (openSubType !== 'all' ? allStories.filter((s) => matchConflictTrack(s, openSubType)) : allStories);

    const filteredOfficial = isDis
      ? allOfficial
      : (openSubType !== 'all' ? allOfficial.filter((i) => matchAlertConflictTrack(i, openSubType)) : allOfficial);

    const targetName = filterRegion || (filterCountry ? prettyName(filterCountry) : null);
    const periodLabel = (MONITOR_PERIODS.find(([v]) => v === monitorPeriod) || [])[1] || 'Past 7 days';
    const ctxText = `${isDis ? 'Disasters' : 'Conflict & Security'} · ${targetName || 'All countries'} · ${periodLabel}`;
    const isRelTrack = !isDis && openSubType.startsWith('rel_');
    const subTabs = isDis
      ? tabBar(
          [['all', 'All types', allStories.length], ...DISASTER_RULES.map(([label]) => [label, label, allStories.filter((s) => s.disaster_type === label).length])],
          openSubType,
          (id) => { openSubType = id; renderEventMonitor(mode); },
          'Event',
          'Filter by event type')
      : tabBar(
          CONFLICT_PRIMARY_TRACKS.map(([id, label]) => [id, label, allStories.filter((s) => matchConflictTrack(s, id)).length]),
          isRelTrack ? 'rel_all' : openSubType,
          (id) => { openSubType = id; renderEventMonitor(mode); },
          'Track',
          'Filter by conflict track');
    const relSubBar = isRelTrack && h('div', { class: 'sub-track-bar', role: 'group', 'aria-label': 'Religious sensitivity filter' },
      h('span', { class: 'sub-track-label', text: 'Faith focus:' }),
      ...CONFLICT_REL_SUBTRACKS.map(([id, label]) => {
        const n = allStories.filter((s) => matchConflictTrack(s, id)).length;
        return h('button', {
          type: 'button',
          class: 'agenda-filter-btn' + (openSubType === id ? ' active' : ''),
          text: `${label} (${n})`,
          onclick: () => { openSubType = id; renderEventMonitor(mode); }
        });
      }));

    const titleText = targetName
      ? (isDis ? `Disasters & Severe Weather · ${targetName}` : `Conflict & Security · ${targetName}`)
      : (isDis ? 'Natural Disasters & Severe Weather Monitor' : 'Conflict & Security Monitor (Live Events, Field Monitors & Press)');

    const bar = h('div', { class: 'monitor-bar' },
      h('div', { class: 'monitor-filters' },
        countryPicker(monitorCountry, (val) => {
          monitorCountry = val;
          setHash(hashFor('all'));
          renderEventMonitor(mode);
        }),
        periodPicker(monitorPeriod, (val) => {
          monitorPeriod = val;
          setHash(hashFor('all'));
          renderEventMonitor(mode);
        })
      ),
      targetName
        ? h('button', { type: 'button', class: 'desk-link', text: `View all country ${isDis ? 'disasters' : 'conflict & security alerts'}`, onclick: () => { monitorCountry = 'all'; setHash(hashFor('all')); renderEventMonitor(mode); } })
        : h('span', { class: 'typed', text: `${allStories.length} clusters · ${allOfficial.length} official alerts (${periodLabel})` })
    );

    results.replaceChildren(...[
      h('p', { class: 'result-line' },
        h('b', { text: titleText }),
        ` · ${periodLabel} · ${plural(filteredOfficial.length, isDis ? 'official sensor alert' : 'live event & conflict report', isDis ? 'official sensor alerts' : 'live events & conflict reports')} · ${plural(stories.length, isDis ? 'reported disaster cluster' : 'kinetic conflict & unrest cluster', isDis ? 'reported disaster clusters' : 'kinetic conflict & unrest clusters')} · `,
        h('button', { type: 'button', class: 'desk-link', text: '← Back to Overview', onclick: () => openCountry('home') })),
      bar,
      subTabs,
      relSubBar,
      filteredOfficial.length > 0 && h('section', { class: 'drawer' },
        h('div', { class: 'drawer-head' },
          h('h2', { text: isDis ? 'Official satellite & seismic sensor alerts' : 'Real-time violence events, field monitors & official advisories' }),
          h('span', { class: 'count', text: isDis ? 'GDACS · USGS · NASA EONET' : 'GDELT 2.0 · UN · Crisis Group · HRW · LWJ · MSF · FCDO · State Dept' })),
        h('div', { class: 'desk-wrap' },
          h('table', { class: 'desk-table' },
            h('thead', null, h('tr', null, ['Country', 'Region', 'Source', 'Event / Advisory & Details', 'Date'].map((x) => h('th', { text: x })))),
            h('tbody', null, filteredOfficial.map((i) => h('tr', null,
              h('td', { class: 'cell-head' }, h('button', { type: 'button', class: 'stamp country-tag', text: i.cname, onclick: () => { monitorCountry = i.cid; setHash(hashFor('all')); renderEventMonitor(mode); } })),
              h('td', { class: 'meta', text: i.region }),
              h('td', null, h('span', { class: 'stamp ' + (isHotAlert(i) ? 'red' : 'indigo'), text: i.kind })),
              h('td', { class: 'cell-body' },
                h('a', { href: safeUrl(i.url), target: '_blank', rel: 'noopener noreferrer', text: i.title }),
                i.summary && h('p', { class: 'byline', text: i.summary })),
              h('td', { class: 'typed', text: i.date ? fmtDay.format(new Date(i.date)) : '—' }))))))),
      stories.length > 0
        ? homeSection(
            isDis ? 'Reported disaster & severe weather clusters (most recent first)' : 'Reported kinetic conflict, terror & unrest story clusters (most recent first)',
            'Organized by recency across monitored feeds',
            stories.slice(0, 36))
        : h('p', { class: 'state', text: targetName ? `No matching reported events for ${targetName}.` : 'No matching reported story clusters.' }),
      h('div', { id: 'trans', class: 'trans' }),
    ].filter(Boolean));
    paintTranslationBar();
    translatePending();
  }

  // ---------- Bilateral & Joint Affairs Monitor ----------
  const COMMON_PARTNERS = [
    { id: 'eu', name: 'European Union', terms: ['european union', 'eu', 'brussels', 'european commission', 'european council', 'európai unió', 'brüsszel', 'európai bizottság', 'bruxelles', 'liên minh châu âu'] },
    { id: 'us', name: 'United States', terms: ['united states', 'usa', 'u.s.', 'washington', 'white house', 'amerika', 'egyesült államok', 'trump', 'américain', 'mỹ', 'hoa kỳ'] },
    { id: 'china', name: 'China', terms: ['china', 'chinese', 'beijing', 'kína', 'kínai', 'peking', 'xi jinping', 'chine', 'pekin', 'trung quốc', '中国', '中國', '习近平', '習近平', '北京'] },
    { id: 'russia', name: 'Russia', terms: ['russia', 'russian', 'moscow', 'oroszország', 'orosz', 'moszkva', 'kremlin', 'kreml', 'putin', 'putyin', 'росси', 'москв', 'кремл', 'путин', 'nga'] },
    { id: 'ukraine', name: 'Ukraine', terms: ['ukraine', 'ukrainian', 'kyiv', 'ukrajna', 'ukrán', 'kijev', 'kárpátalja', 'zelensky', 'zelenskyy', 'zelenszkij', 'україн', 'київ', 'києв', 'зеленськ'] },
    { id: 'germany', name: 'Germany', terms: ['germany', 'german', 'berlin', 'németország', 'német', 'merz', 'deutschland'] },
    { id: 'uk', name: 'United Kingdom', terms: ['united kingdom', 'britain', 'british', 'london', 'egyesült királyság', 'nagy-britannia', 'anh quốc'] },
    { id: 'turkey', name: 'Turkey', terms: ['turkey', 'turkiye', 'turkish', 'ankara', 'törökország', 'török', 'erdogan', 'erdoğan', 'türkiye'] },
    { id: 'india', name: 'India', terms: ['india', 'indian', 'new delhi', 'delhi', 'modi', 'ấn độ'] },
    { id: 'japan', name: 'Japan', terms: ['japan', 'japanese', 'tokyo', 'japán', 'tokió', 'nhật bản', '日本', '東京', '高市'] },
    { id: 'south_korea', name: 'South Korea', terms: ['south korea', 'korean', 'seoul', 'dél-korea', 'szöul', 'hàn quốc', '한국', '대한민국', '서울'] },
  ];

  const QUICK_PRESETS = [
    [['czechia', 'hungary', 'poland', 'slovakia'], 'Visegrád Four (V4: CZ, HU, PL, SK)'],
    [['hungary', 'romania', 'slovakia', 'serbia', 'ukraine'], 'Carpathian Basin (HU, RO, SK, RS, UA)'],
    [['hungary', 'belgium', 'germany'], 'Hungary, EU & Germany (HU, BE, DE)'],
    [['hungary', 'serbia', 'bulgaria', 'turkey', 'azerbaijan'], 'Southern Energy Corridor (HU, RS, BG, TR, AZ)'],
    [['serbia', 'bosnia', 'montenegro', 'north_macedonia', 'albania', 'kosovo'], 'Western Balkans (RS, BA, ME, MK, AL, XK)'],
    [['kazakhstan', 'azerbaijan', 'georgia', 'turkey'], 'Middle Corridor & Turkic Vector (KZ, AZ, GE, TR)'],
    [['united_states', 'russia', 'ukraine'], 'US, Russia & Ukraine'],
    [['china', 'germany', 'united_states'], 'US, China & EU Trade'],
    [['armenia', 'azerbaijan'], 'Armenia & Azerbaijan'],
    [['japan', 'south_korea', 'taiwan'], 'East Asia Security (JP, KR, TW)'],
    [['cambodia', 'laos', 'vietnam'], 'Mekong Basin (KH, LA, VN)'],
    [['argentina', 'brazil', 'colombia'], 'South America (AR, BR, CO)'],
  ];

  let selectedCountries = [];
  let relPeriod = '7d';

  function getCountryTerms(id) {
    const c = index.countries.find((x) => x.id === id);
    const keepTerm = (x) => x && (x.length > 2 || (x.length >= 2 && /[\u3040-\u9fff\uac00-\ud7af]/.test(x))) && !(id === 'laos' && x === 'lao');
    if (c) {
      const list = [fold(c.name), fold(c.id), ...(c.mentions || []).map(fold)];
      return [...new Set(list.filter(keepTerm))];
    }
    const p = COMMON_PARTNERS.find((x) => x.id === id);
    if (p) {
      const list = [fold(p.name), fold(p.id), ...p.terms.map(fold)];
      return [...new Set(list.filter(keepTerm))];
    }
    if (id) {
      return [fold(id)];
    }
    return [];
  }

  function buildTermRegex(terms) {
    const clean = terms.filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!clean.length) return null;
    return new RegExp(`(?:^|[^a-z0-9])(?:${clean.join('|')})(?=$|[^a-z0-9])`, 'i');
  }

  async function loadCountryStories(cid, per) {
    const c = index.countries.find((x) => x.id === cid);
    if (!c) return [];
    const p = c.periods.find((x) => x.id === per) || c.periods.find((x) => x.id === '7d') || c.periods[0];
    if (!p) return [];
    try {
      const d = await load(p.file);
      return ((d && d.stories) || []).map((s) => ({ ...s, country: s.country || cid, country_name: s.country_name || c.name }));
    } catch {
      return [];
    }
  }

  function bilateralDeltaPanel(matchedStories, selectedCountries, relPeriod) {
    if (!matchedStories || !matchedStories.length) return null;

    const deltas = matchedStories.map((s) => s.delta).filter(Boolean);
    const currTotal = deltas.reduce((acc, d) => acc + (d.curr || 0), 0);
    const prevTotal = deltas.reduce((acc, d) => acc + (d.prev || 0), 0);
    const netArticles = currTotal - prevTotal;
    const ratio = prevTotal > 0 ? (currTotal / prevTotal).toFixed(2) + 'x' : currTotal > 0 ? `${currTotal}x` : '1.0x';

    const nNew = deltas.filter((d) => d.state === 'new').length;
    const nSurge = deltas.filter((d) => d.state === 'surging').length;
    const nCooling = deltas.filter((d) => d.state === 'cooling').length;
    const nIntl = deltas.filter((d) => d.scope_shift === 'international_pickup').length;
    const nDiaspora = deltas.filter((d) => d.scope_shift === 'diaspora_pickup').length;
    const nStateSurge = deltas.filter((d) => d.state_surge).length;

    // Category distribution
    const catCounts = {};
    for (const s of matchedStories) {
      const c = s.category || 'other';
      catCounts[c] = (catCounts[c] || 0) + 1;
    }
    const topCatEntry = Object.entries(catCounts).sort((a, b) => b[1] - a[1])[0];
    const topCatName = topCatEntry ? topicName(topCatEntry[0]) : null;
    const topCatPct = topCatEntry ? Math.round((topCatEntry[1] / matchedStories.length) * 100) : 0;

    let overallState = 'steady';
    if (prevTotal === 0 && currTotal >= 2) overallState = 'new';
    else if (netArticles >= 3 && (currTotal / Math.max(1, prevTotal)) >= 1.75) overallState = 'surging';
    else if (-netArticles >= 3 && (currTotal / Math.max(1, prevTotal)) <= 0.40) overallState = 'cooling';

    const sign = netArticles > 0 ? '+' : '';
    const arrow = netArticles > 0 ? '↑' : (netArticles < 0 ? '↓' : '·');

    let statusStamp = null;
    if (overallState === 'surging') statusStamp = h('span', { class: 'stamp stamp-surge', text: `Surging (${sign}${netArticles})` });
    else if (overallState === 'cooling') statusStamp = h('span', { class: 'stamp stamp-cooling', text: 'Cooling' });

    const notes = [];
    if (nSurge > 0 && overallState !== 'surging') notes.push(`${nSurge} surging`);
    if (nIntl > 0) notes.push(`${nIntl} intl pickup`);
    if (nDiaspora > 0) notes.push(`${nDiaspora} picked up abroad`);
    if (nStateSurge > 0) notes.push(`${nStateSurge} state coverage rising`);

    return h('div', { class: 'bilateral-delta-panel', role: 'region', 'aria-label': 'Bilateral delta comparisons' },
      h('div', { class: 'bilateral-delta-head' },
        h('strong', { text: selectedCountries.length === 2 ? 'Bilateral News Cycle Momentum' : 'Multilateral News Cycle Momentum' }),
        h('span', { class: 'meta', text: `(vs prior ${relPeriod === '24h' ? '24h' : '7d'}): ` }),
        h('span', { class: 'typed', text: `${currTotal} articles across ${matchedStories.length} joint stories (${arrow} ${sign}${netArticles} articles · ${ratio} velocity)` })
      ),
      h('div', { class: 'bilateral-delta-body' },
        (statusStamp || notes.length > 0) && h('div', { class: 'bilateral-delta-pills' },
          statusStamp,
          notes.length > 0 && h('span', { class: 'meta', text: notes.join(' · ') })),
        topCatName && h('div', { class: 'bilateral-delta-cat' },
          h('span', { class: 'meta', text: 'Lead Focus: ' }),
          h('strong', { text: `${topCatName} (${topCatPct}%)` })
        )
      )
    );
  }

  async function renderRelations() {
    const seq = ++renderSeq;
    T.queue.length = 0;
    const names = selectedCountries.map(getCountryName);
    const titleStr = names.join(names.length === 2 ? ' & ' : ', ');

    const unselectedCountries = index.countries.filter((c) => !selectedCountries.includes(c.id));
    const unselectedPartners = COMMON_PARTNERS.filter((p) => !selectedCountries.includes(p.id));
    const activePresetIdx = QUICK_PRESETS.findIndex(([cids]) =>
      cids.length === selectedCountries.length && cids.every((c, i) => c === selectedCountries[i])
    );

    const chips = h('div', { class: 'country-chips' },
      ...selectedCountries.map((cid) =>
        h('span', { class: 'country-chip notranslate', translate: 'no' },
          getCountryName(cid),
          h('button', {
            type: 'button',
            class: 'x',
            title: `Remove ${getCountryName(cid)}`,
            'aria-label': `Remove ${getCountryName(cid)}`,
            onclick: () => {
              selectedCountries = selectedCountries.filter((x) => x !== cid);
              setHash(hashFor('all'));
              renderRelations();
            }
          }, '×')
        )
      ),
      h('select', {
        class: 'add-country-sel notranslate',
        translate: 'no',
        onchange: (e) => {
          const val = e.target.value;
          if (val && !selectedCountries.includes(val)) {
            selectedCountries.push(val);
            setHash(hashFor('all'));
            renderRelations();
          }
        }
      },
        h('option', { value: '', text: '+ Add country / partner…' }),
        h('optgroup', { label: 'Major Partners & Powers', class: 'notranslate', translate: 'no' },
          ...unselectedPartners.map((p) => h('option', { value: p.id, text: p.name, class: 'notranslate', translate: 'no' }))),
        ...REGIONS.flatMap((r) => {
          const items = unselectedCountries.filter((c) => getRegion(c.id) === r);
          return items.length ? [h('optgroup', { label: r, class: 'notranslate', translate: 'no' }, ...items.map((c) => h('option', { value: c.id, text: c.name, class: 'notranslate', translate: 'no' })))] : [];
        })
      ),
      selectedCountries.length > 0 && h('button', {
        type: 'button',
        class: 'desk-link',
        text: 'Clear',
        onclick: () => {
          selectedCountries = [];
          setHash(hashFor('all'));
          renderRelations();
        }
      })
    );

    const bar = h('div', { class: 'bilateral-bar' },
      h('div', { class: 'bilateral-controls' },
        h('div', { class: 'field' },
          h('span', { text: selectedCountries.length === 2 ? 'Bilateral Partners' : 'Countries' }),
          chips
        ),
        h('label', { class: 'field' },
          h('span', { text: 'Quick preset' }),
          h('select', {
            id: 'rel-sel-preset',
            onchange: (e) => {
              const idx = Number(e.target.value);
              if (e.target.value !== '' && !Number.isNaN(idx) && QUICK_PRESETS[idx]) {
                selectedCountries = [...QUICK_PRESETS[idx][0]];
                setHash(hashFor('all'));
                renderRelations();
              }
            }
          },
            h('option', { value: '', text: 'Choose a preset…', selected: activePresetIdx === -1 }),
            ...QUICK_PRESETS.map(([, label], idx) =>
              h('option', { value: String(idx), text: label, selected: idx === activePresetIdx })))),
        h('label', { class: 'field' },
          h('span', { text: 'Time Window' }),
          h('select', {
            id: 'rel-sel-period',
            onchange: (e) => { relPeriod = e.target.value; setHash(hashFor('all')); renderRelations(); }
          },
            [['7d', 'Last 7 days'], ['24h', 'Last 24 hours']].map(([v, label]) =>
              h('option', { value: v, text: label, selected: v === relPeriod })))),
      )
    );

    if (selectedCountries.length < 2) {
      const featuredPresets = [0, 10, 7, 1, 4, 9].map((i) => QUICK_PRESETS[i]).filter(Boolean);
      results.replaceChildren(
        h('p', { class: 'result-line' },
          h('b', { text: 'Joint & Multilateral Affairs' }),
          ' · ',
          h('button', { type: 'button', class: 'desk-link', text: '← Back to Overview', onclick: () => openCountry('home') })),
        bar,
        h('p', {
          class: 'byline',
          text: selectedCountries.length === 0
            ? 'Add two or more countries above, or choose a diplomatic corridor below:'
            : `Add at least one more country above to see where ${names[0]} appeared in the news together with it.`
        }),
        selectedCountries.length === 0 && h('div', { class: 'preset-grid' },
          featuredPresets.map(([cids, label]) => h('button', {
            type: 'button',
            class: 'preset-card',
            onclick: () => { selectedCountries = [...cids]; setHash(hashFor('all')); renderRelations(); }
          },
            h('strong', { text: label }),
            h('span', { text: cids.map(getCountryName).join(' · ') }))))
      );
      return;
    }

    const loadingState = h('p', { class: 'state', text: `Analyzing reporting for ${titleStr}…` });
    results.replaceChildren(
      h('p', { class: 'result-line' },
        h('b', { text: `Joint & Multilateral Affairs · ${titleStr}` }),
        ` · ${relPeriod === '24h' ? 'Last 24 hours' : 'Last 7 days'} · `,
        h('button', { type: 'button', class: 'desk-link', text: '← Back to Overview', onclick: () => openCountry('home') })),
      bar,
      loadingState
    );

    // Fetch datasets for all monitored desks in selectedCountries
    const monitoredSelected = selectedCountries.filter((cid) => index.countries.some((x) => x.id === cid));
    const rawDatasets = await Promise.all(monitoredSelected.map((cid) => loadCountryStories(cid, relPeriod)));
    if (seq !== renderSeq || activeTab !== 'relations') return;

    // Combine pool: all stories from selected desks + global pool (ARGOS_HOME)
    const hm = window.ARGOS_HOME;
    const globalPool = hm ? [...(hm.most_reported || []), ...(hm.growing || [])] : [];
    const pool = [...rawDatasets.flat(), ...globalPool];

    // Deduplicate stories by headline URL or story ID
    const seen = new Set();
    const candidateStories = [];
    for (const s of pool) {
      const hUrl = s.headline && s.headline.url;
      const hTitle = s.headline && s.headline.title;
      const key = hUrl || (hTitle ? `${hTitle}|${s.country || ''}` : String(s.id));
      if (!seen.has(key)) {
        seen.add(key);
        candidateStories.push(s);
      }
    }

    // Matching: story must involve EVERY selected country via word-boundary regex
    const regexMap = new Map(selectedCountries.map((cid) => [cid, buildTermRegex(getCountryTerms(cid))]));
    const storyInvolvesCountry = (s, cid) => {
      if (s.country === cid) return true;
      const re = regexMap.get(cid);
      if (!re) return false;
      return re.test(storyText(s));
    };

    const matchedStories = candidateStories.filter((s) =>
      selectedCountries.every((cid) => storyInvolvesCountry(s, cid))
    );

    // Sort by recency
    matchedStories.sort((a, b) => storyRecency(b) - storyRecency(a));

    loadingState.remove();
    const deltaPanel = bilateralDeltaPanel(matchedStories, selectedCountries, relPeriod);
    results.replaceChildren(
      h('p', { class: 'result-line' },
        h('b', { text: `Joint & Multilateral Affairs · ${titleStr}` }),
        ` · ${plural(matchedStories.length, 'story', 'stories')} found · ${relPeriod === '24h' ? 'Last 24 hours' : 'Last 7 days'} · `,
        h('button', { type: 'button', class: 'desk-link', text: '← Back to Overview', onclick: () => openCountry('home') })),
      bar,
      deltaPanel,
      matchedStories.length
        ? h('div', { class: 'grid' }, matchedStories.map((s, i) => story(s, { lead: i === 0, i })))
        : h('p', { class: 'state', text: `No stories found involving all selected partners (${titleStr}) in the ${relPeriod === '24h' ? 'last 24 hours' : 'last 7 days'}.` }),
      h('p', { class: 'fine' },
        `Cross-country intelligence monitor: cross-references reporting across monitored desks to isolate joint communiqués, multilateral agreements, diplomatic summits, territorial disputes, and trade interaction.`
      ),
      h('div', { id: 'trans', class: 'trans' })
    );
    paintTranslationBar();
    translatePending();
  }

  // ---------- Overview homepage (scales to any number of countries via site/data/home.js) ----------
  function homeSection(title, sub, list) {
    if (!list || !list.length) return null;
    return h('section', { class: 'drawer' },
      h('div', { class: 'drawer-head' }, h('h2', { text: title }), h('span', { class: 'count', text: sub })),
      h('div', { class: 'grid' }, list.map((s, i) => story(s, { lead: i === 0, i }))));
  }

  function renderCountryExtras(extras, countryName) {
    if (!extras || !extras.length) return null;
    const lateItems = [];
    const listEl = h('ul', { class: 'compact-extras-list' }, extras.map((sub) => {
      const subHasEn = Boolean(sub.en_title);
      const subTitle = subHasEn ? sub.en_title : sub.title;
      const subLang = subHasEn ? 'en' : (sub.language || 'en');
      const a = h('a', { href: safeUrl(sub.url), target: '_blank', rel: 'noopener noreferrer', lang: subLang, text: subTitle });
      const o = h('span', { class: 'orig', hidden: !subHasEn, text: subHasEn ? sub.title : '' });
      if (!subHasEn) lateItems.push([a, sub.title, subLang, o]);
      return h('li', null, a, o,
        h('span', { class: 'compact-meta', text: ` ${sub.source} · ${plural(sub.outlets || 1, 'outlet', 'outlets')}` }));
    }));
    const det = h('details', { class: 'compact-extras' },
      h('summary', { text: `+${extras.length} more ${countryName || 'country'} ${extras.length === 1 ? 'story' : 'stories'}` }),
      listEl);
    det.addEventListener('toggle', () => {
      if (!det.open) return;
      lateItems.splice(0).forEach((it) => track(...it));
      translatePending();
    });
    return det;
  }

  function compactRow(s, rank, extras) {
    const hasEn = Boolean(s.headline && s.headline.en_title);
    const displayTitle = hasEn ? s.headline.en_title : s.headline.title;
    const headLink = h('a', {
      class: 'compact-title',
      href: safeUrl(s.headline.url),
      target: '_blank',
      rel: 'noopener noreferrer',
      dir: 'auto',
      lang: hasEn ? 'en' : s.headline.language,
      title: displayTitle,
      text: displayTitle,
      onclick: (e) => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          openStorySheet(s);
        }
      }
    });
    const headOrig = h('span', { class: 'orig', hidden: !hasEn, title: 'Original headline', text: hasEn ? s.headline.title : '' });
    if (!hasEn) track(headLink, s.headline.title, s.headline.language, headOrig);

    const badge = s.evidence === 'OFFICIAL'
      ? h('span', { class: 'stamp red', text: 'Official source' })
      : null;

    const outlets = plural(s.independent_sources, 'outlet', 'outlets');
    const rowExtras = extras && extras.length ? extras
      : (s.election_cluster && s.election_cluster.stories && s.election_cluster.stories.length
          ? s.election_cluster.stories.map((x) => ({ ...x, outlets: x.independent_sources || 1 }))
          : null);
    return h('li', { class: 'compact-row' },
      h('span', { class: 'compact-rank', text: `${rank}.` }),
      s.country_name && h('button', {
        type: 'button',
        class: 'stamp country-tag compact-country',
        title: `Open ${s.country_name} monitor`,
        text: s.country_name,
        onclick: () => openCountry(s.country),
      }),
      h('div', { class: 'compact-body' },
        headLink,
        headOrig,
        h('span', { class: 'compact-meta', text: `${s.headline.source} · ${outlets}` }),
        renderCountryExtras(rowExtras, s.country_name),
      ),
      badge && h('span', { class: 'compact-badge' }, badge),
    );
  }

  function themeSection(sec, shown, totalAvailable, isExpanded, onToggle) {
    if (!shown || !shown.length) return null;
    const cap = Math.min(10, totalAvailable);
    const remaining = cap - 6;
    const moreMap = sec.more || {};
    const leadExtras = moreMap[String(shown[0].id)] || null;
    const sectionEl = h('section', { class: 'drawer theme-drawer', 'aria-labelledby': `th-${sec.id}` },
      h('div', { class: 'drawer-head' },
        h('div', { class: 'theme-head-left' },
          h('span', { class: 'theme-dot', style: `background:${sec.color || 'var(--ink)'}`, 'aria-hidden': 'true' }),
          h('h2', { id: `th-${sec.id}`, text: sec.name }),
          sec.desc && h('span', { class: 'theme-desc', text: `· ${sec.desc}` })),
        h('span', { class: 'count', text: `Showing ${shown.length} of ${totalAvailable}` })),
      h('div', { class: 'theme-lead' },
        story(shown[0], { lead: true, i: 0, themeId: sec.id }),
        leadExtras && h('div', { class: 'theme-lead-extras' }, renderCountryExtras(leadExtras, shown[0].country_name))),
      shown.length > 1 && h('ol', { class: 'compact-list', start: '2' },
        shown.slice(1).map((s, idx) => compactRow(s, idx + 2, moreMap[String(s.id)]))),
      remaining > 0 && h('button', {
        type: 'button',
        class: 'more theme-more',
        'aria-expanded': String(isExpanded),
        text: isExpanded ? 'Collapse to top 6' : `Show top ${cap} (+${remaining} more)`,
        onclick: onToggle,
      }),
    );
    return sectionEl;
  }

  function renderHome() {
    const hm = window.ARGOS_HOME;
    if (!hm) { openCountry(index.countries[0].id); return; }
    T.queue.length = 0;
    const q = ($('#q').value || '').trim().toLowerCase();
    const c = getCrisis();
    const allDesks = [...(hm.desks || [])].map((d) => ({
      ...d,
      region: d.region || getRegion(d.id),
      nAlerts: (c && c.countries && c.countries[d.id] || []).length,
    }));
    if (openRegion !== 'all' && !allDesks.some((d) => d.region === openRegion)) openRegion = 'all';
    const inReg = (x) => openRegion === 'all' || (x.region || getRegion(x.country || x.id)) === openRegion;
    const filter = (arr, limit) => (arr || [])
      .filter((s) => inReg(s) && (!q || matchStory(s, q)))
      .slice(0, limit);
    const allAlerts = recent24hAlerts(inReg);
    const bank = hm.story_bank || {};
    const hasThemes = Array.isArray(hm.themes) && hm.themes.length > 0 && Object.keys(bank).length > 0;
    const pool = (hasThemes
      ? Object.values(bank)
      : [...(hm.elections || []), ...(hm.growing || []), ...(hm.most_reported || [])])
      .filter((s, i, a) => inReg(s) && a.findIndex((x) => x.id === s.id) === i);

    const deskQuery = q;
    const desks = allDesks.filter((d) => {
      if (!inReg(d)) return false;
      if (!deskQuery) return true;
      return d.name.toLowerCase().includes(deskQuery)
        || d.region.toLowerCase().includes(deskQuery)
        || (d.lead && d.lead.title && d.lead.title.toLowerCase().includes(deskQuery))
        || (d.lead && d.lead.en_title && d.lead.en_title.toLowerCase().includes(deskQuery));
    }).sort((a, b) => {
      if (deskSort === '24h') return (b.stories_24h - a.stories_24h) || (b.stories_7d - a.stories_7d);
      if (deskSort === '7d') return (b.stories_7d - a.stories_7d) || (b.stories_24h - a.stories_24h);
      if (deskSort === 'az') return a.name.localeCompare(b.name);
      return (b.nAlerts - a.nAlerts)
        || ((b.elections || 0) - (a.elections || 0))
        || ((b.surging || 0) - (a.surging || 0))
        || (b.stories_24h - a.stories_24h)
        || (b.stories_7d - a.stories_7d);
    });

    const regCount = (r) => r === 'all' ? allDesks.length : allDesks.filter((d) => d.region === r).length;
    const regionOpts = [['all', 'All regions', regCount('all')], ...REGIONS.filter((r) => regCount(r) > 0).map((r) => [r, r, regCount(r)])];
    const cut24 = alertCutoff('24h');
    const has24hAlerts = allAlerts.some((i) => i.date && new Date(i.date).getTime() >= cut24);
    const leadAlert = allAlerts[0];
    const dirSortLabels = [['attention', 'Attention'], ['24h', '24h'], ['7d', '7d'], ['az', 'A–Z']];
    const switchHomeView = (view) => {
      homeView = view;
      setHash(hashFor('all'));
      renderHome();
    };

    const regionPickerEl = regionOpts.length > 2 && h('label', { class: 'desk-region home-region' },
      h('span', { text: 'Region' }),
      h('select', {
        'aria-label': 'Filter by region',
        onchange: (e) => { openRegion = e.target.value; renderHome(); }
      }, regionOpts.map(([id, label, n]) => h('option', {
        value: id,
        selected: openRegion === id,
        text: `${label} (${n})`
      }))));

    let themeBlocks = [];
    let totalThemeStories = 0;
    let electionsList = [], growingList = [], mostReportedList = [];
    if (hasThemes) {
      const HOME_THEME_ORDER = ['elections', 'domestic_politics', 'diplomacy', 'economy_investment', 'violent_events', 'energy_infra', 'defence_industry', 'trade'];
      const orderedThemes = [...hm.themes].sort((a, b) => {
        const ia = HOME_THEME_ORDER.indexOf(a.id);
        const ib = HOME_THEME_ORDER.indexOf(b.id);
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      });
      const seenPreviewIds = new Set();
      for (const sec of orderedThemes) {
        const full = (sec.ids || [])
          .map((sid) => bank[sid])
          .filter((s) => s && inReg(s) && (!q || matchStory(s, q)));
        if (!full.length) continue;
        // Deduplicate across the visible top-6 previews so headlines don't repeat while scrolling.
        const fresh = full.filter((s) => !seenPreviewIds.has(String(s.id)));
        const preview = (fresh.length >= Math.min(3, full.length) ? fresh : full).slice(0, 6);
        preview.forEach((s) => seenPreviewIds.add(String(s.id)));
        const isExp = expandedThemes.has(sec.id);
        let shown = preview;
        if (isExp) {
          const inPreview = new Set(preview.map((s) => String(s.id)));
          const rest = full.filter((s) => !inPreview.has(String(s.id)));
          shown = [...preview, ...rest].slice(0, 10);
        }
        totalThemeStories += shown.length;
        themeBlocks.push(themeSection(sec, shown, full.length, isExp, () => {
          if (expandedThemes.has(sec.id)) expandedThemes.delete(sec.id);
          else expandedThemes.add(sec.id);
          renderHome();
        }));
      }
    } else {
      const seenIds = new Set();
      const takeUnique = (arr, limit) => {
        const out = filter(arr, arr ? arr.length : 0).filter((s) => !seenIds.has(s.id)).slice(0, limit);
        out.forEach((s) => seenIds.add(s.id));
        return out;
      };
      electionsList = takeUnique(hm.elections, 4);
      growingList = takeUnique(hm.growing, 6);
      mostReportedList = takeUnique(hm.most_reported, openRegion === 'all' ? 6 : 4);
    }

    const noBriefingMatches = Boolean(q) && desks.length === 0 && (hasThemes ? totalThemeStories === 0 : (!electionsList.length && !growingList.length && !mostReportedList.length));
    const noDirMatches = Boolean(q) && desks.length === 0;

    const deckHeader = h('div', { class: 'home-deck' },
      h('div', { class: 'home-deck-left' },
        h('div', { class: 'home-deck-tabs', role: 'tablist', 'aria-label': 'Home view' },
          h('button', {
            type: 'button',
            class: 'home-deck-tab',
            role: 'tab',
            'aria-selected': String(homeView === 'briefing'),
            onclick: () => switchHomeView('briefing'),
          }, "Today's Briefing"),
          h('button', {
            type: 'button',
            class: 'home-deck-tab',
            role: 'tab',
            'aria-selected': String(homeView === 'directory'),
            onclick: () => switchHomeView('directory'),
          }, 'World Directory', h('span', { class: 'n', text: String(allDesks.length) }))),
        regionPickerEl),
      h('span', { class: 'home-deck-meta' },
        `Past 24 hours · Updated ${fmtUpdated(hm.generated_at)}`,
        q && [' · ', h('button', { type: 'button', class: 'desk-link', text: 'Clear search', onclick: clearSearch })]));

    const crisisBlock = allAlerts.length > 0 && h('section', { class: 'crisis-strip crisis-inline', 'aria-labelledby': 'home-alerts-heading' },
      h('div', { class: 'crisis-lead' },
        h('h2', { id: 'home-alerts-heading', class: 'crisis-heading', text: `${has24hAlerts ? 'Last 24h alerts' : 'Latest alerts (none in last 24h)'} · ${allAlerts.length}` }),
        leadAlert && h('span', { class: 'crisis-top-inline' },
          h('button', { type: 'button', class: 'desk-link', text: leadAlert.cname, onclick: () => openCountry(leadAlert.cid) }),
          ` — `,
          h('a', { href: safeUrl(leadAlert.url), target: '_blank', rel: 'noopener noreferrer', text: leadAlert.title }))),
      h('div', { class: 'crisis-actions' },
        h('button', { type: 'button', class: 'desk-link', text: `All ${allAlerts.length} →`, onclick: () => openCountry('alerts') })));

    const directorySection = desks.length > 0 && h('section', { class: 'drawer' },
      h('div', { class: 'desk-controls' },
        h('div', { class: 'desk-filters' },
          h('div', { class: 'desk-sorts', role: 'group', 'aria-label': 'Sort countries' },
            h('span', { class: 'meta', text: 'Sort:' }),
            dirSortLabels.map(([id, label]) => h('button', {
              type: 'button',
              class: 'agenda-filter-btn' + (deskSort === id ? ' active' : ''),
              text: label,
              onclick: () => { deskSort = id; renderHome(); }
            })))),
        h('details', { class: 'dir-legend' },
          h('summary', { text: 'How to read' }),
          h('p', { text: 'Ranked by active alerts, elections, and surging coverage. Select any country for its full brief. 24h / 7d count grouped stories, not raw reprints.' }))),
      h('div', { class: 'desk-wrap' },
        h('table', { class: 'desk-table' },
          h('thead', null, h('tr', null,
            h('th', { text: 'Country' }),
            h('th', { text: 'Region' }),
            h('th', { text: '24h' }),
            h('th', { text: '7d' }),
            h('th', { text: 'Signals' }),
            h('th', { text: 'Lead story (24h)' }))),
          h('tbody', null, desks.map((d) => {
            const sigs = [];
            if (d.nAlerts) sigs.push(h('span', { class: 'stamp red', text: `${d.nAlerts} alert${d.nAlerts > 1 ? 's' : ''}` }));
            if (d.elections) sigs.push(h('span', { class: 'stamp purple', text: 'Election' }));
            return h('tr', null,
              h('td', { class: 'cell-head' }, h('button', { type: 'button', class: 'desk-link', text: `${d.name} →`, onclick: () => openCountry(d.id) })),
              h('td', { class: 'meta', text: d.region }),
              h('td', { class: 'typed', 'data-label': '24h', text: String(d.stories_24h) }),
              h('td', { class: 'typed', 'data-label': '7d', text: String(d.stories_7d) }),
              h('td', { 'data-label': 'Signals' }, sigs.length ? h('span', { class: 'desk-badges' }, sigs) : h('span', { class: 'meta', text: '—' })),
              h('td', { class: 'cell-body' }, d.lead ? (() => {
                const cl = d.lead.language || (index.countries.find((x) => x.id === d.id) || {}).language || 'en';
                const hasEn = Boolean(d.lead.en_title);
                const disp = hasEn ? d.lead.en_title : d.lead.title;
                const a = h('a', { href: safeUrl(d.lead.url), target: '_blank', rel: 'noopener noreferrer', dir: 'auto', lang: hasEn ? 'en' : cl, text: disp });
                const o = h('span', { class: 'orig', hidden: !hasEn, dir: 'auto', text: hasEn ? d.lead.title : '' });
                if (!hasEn) track(a, d.lead.title, cl, o);
                return [a, o, h('span', { class: 'meta', text: ` (${d.lead.source} · ${plural(d.lead.outlets || 1, 'outlet', 'outlets')})` })];
              })() : '—'));
          })))));

    if (homeView === 'directory') {
      results.replaceChildren(...[
        deckHeader,
        pinnedBar(),
        noDirMatches && h('div', { class: 'empty-state' },
          h('span', { text: `No countries match "${$('#q').value.trim()}".` }),
          h('button', { type: 'button', class: 'more', text: 'Clear search', onclick: clearSearch })),
        directorySection,
        h('div', { id: 'trans', class: 'trans' }),
      ].filter(Boolean));
      announceStatus(noDirMatches ? 'No matching countries.' : `${desks.length} countries shown in World Directory.`);
    } else {
      const matchingDesksStrip = q && desks.length > 0 && h('div', { class: 'desk-matches' },
        h('span', { text: `Matching desks (${desks.length})` }),
        ...desks.slice(0, 8).map((d) => h('button', { type: 'button', class: 'desk-link', text: `${d.name} →`, onclick: () => openCountry(d.id) })),
        desks.length > 8 && h('button', { type: 'button', class: 'desk-link', text: `View all ${desks.length} in Directory →`, onclick: () => switchHomeView('directory') }));
      const emptyStoryMsg = !q && (hasThemes ? totalThemeStories === 0 : (!electionsList.length && !growingList.length && !mostReportedList.length)) && h('div', { class: 'empty-state' },
        h('span', { text: openRegion !== 'all' ? `No briefing stories in ${openRegion} right now.` : 'No briefing stories loaded yet.' }),
        openRegion !== 'all'
          ? h('button', { type: 'button', class: 'more', text: 'Show all regions', onclick: () => { openRegion = 'all'; renderHome(); } })
          : h('button', { type: 'button', class: 'more', text: `Open World Directory (${allDesks.length})`, onclick: () => switchHomeView('directory') }));

      results.replaceChildren(...[
        deckHeader,
        pinnedBar(),
        watchbar(q, pool),
        crisisBlock,
        matchingDesksStrip,
        noBriefingMatches && h('div', { class: 'empty-state' },
          h('span', { text: `No countries or stories match "${$('#q').value.trim()}".` }),
          h('button', { type: 'button', class: 'more', text: 'Clear search', onclick: clearSearch })),
        emptyStoryMsg,
        ...(hasThemes
          ? themeBlocks
          : [
              homeSection('Elections & ballot coverage', 'Priority diplomatic & electoral tracking', electionsList),
              homeSection('Fastest growing (last 24 hours)', 'Most new coverage in the last 24 hours', growingList),
              homeSection('Most reported (last 7 days)', 'Ranked by independent outlet count', mostReportedList),
            ]),
        h('p', { class: 'fine' },
          h('button', { type: 'button', class: 'desk-link', text: `Browse all ${allDesks.length} country desks in World Directory →`, onclick: () => { switchHomeView('directory'); scrollTo({ top: 0, behavior: 'smooth' }); } })),
        h('div', { id: 'trans', class: 'trans' }),
      ].filter(Boolean));
      announceStatus(noBriefingMatches ? 'No matching countries or stories.' : "Today's Briefing loaded.");
    }
    paintTranslationBar();
    translatePending();
  }

  function deskBalance(d) {
    const delta = d.agenda_delta;
    if (!delta) return null;
    const items = Object.entries(delta)
      .map(([cat, info]) => ({ cat, name: topicName(cat), ...info }))
      .filter((x) => x.curr > 0)
      .sort((a, b) => (a.cat === 'other') - (b.cat === 'other') || b.curr - a.curr);
    if (!items.length) return null;

    const baseline = items[0].baseline || (d.period === '24h' ? 'prior 24h' : 'prior 7d');
    const baseLabel = baseline === '7d' ? 'vs 7d avg' : `vs ${baseline}`;

    return h('section', { class: 'alerts desk-balance', 'aria-label': 'Desk balance' },
      h('div', { class: 'desk-balance-head' },
        h('h2', { text: 'Desk balance' }),
        h('span', { class: 'meta', text: baseLabel })),
      h('table', { class: 'desk-balance-table' },
        h('thead', null,
          h('tr', null,
            h('th', { text: 'Domain' }),
            h('th', { class: 'num', text: 'Share' }),
            h('th', { class: 'num', text: baseline === '7d' ? 'vs 7d' : 'Shift' }))),
        h('tbody', null,
          items.map((it) => {
            const pct = Math.round(it.share_pct);
            const pp = Math.round(it.share_delta_pct);
            const showShift = it.cat !== 'other' && Math.abs(pp) >= 5;
            const shiftText = showShift ? `${pp > 0 ? '+' : ''}${pp} pp` : '—';
            const shiftClass = showShift ? (pp > 0 ? 'num shift-up' : 'num shift-dn') : 'num shift-flat';
            const isActive = openTopic === it.cat;
            return h('tr', { class: isActive ? 'active' : null },
              h('td', null,
                h('button', {
                  type: 'button',
                  class: 'balance-topic',
                  title: `${it.name}: ${plural(it.curr, 'article', 'articles')} (${pct}%)`,
                  onclick: () => choose(it.cat),
                }, it.name),
                h('span', { class: 'balance-track', 'aria-hidden': 'true' },
                  h('i', { style: `width:${Math.max(3, pct)}%;background:var(--${topicVar(it.cat)})` }))),
              h('td', { class: 'num', title: plural(it.curr, 'article', 'articles'), text: `${pct}%` }),
              h('td', { class: shiftClass, text: shiftText }));
          }))));
  }

  function flashBtn(btn, msg) {
    const orig = btn.textContent;
    btn.textContent = msg;
    setTimeout(() => { if (btn.isConnected) btn.textContent = orig; }, 2200);
  }

  function regionDesksPanel(regName, desks) {
    if (!desks || !desks.length) return null;
    return h('section', { class: 'alerts', 'aria-label': `Country desks in ${regName}` },
      h('h2', { text: `Desks in ${regName} (${desks.length})` }),
      h('div', { class: 'region-desks-list' }, desks.map((c) =>
        h('button', {
          type: 'button',
          class: 'stamp country-tag',
          title: `Open ${c.name} desk`,
          text: c.name,
          onclick: () => openCountry(c.id),
        }))));
  }

  async function loadRegionData(reg, per) {
    const desks = regionCountries(reg);
    const loaded = await Promise.all(desks.map(async (c) => {
      try {
        const d = await load(`${c.id}-${per}.json`);
        return { desk: c, data: d };
      } catch {
        if (per !== '7d') {
          try {
            const d = await load(`${c.id}-7d.json`);
            return { desk: c, data: d };
          } catch { return null; }
        }
        return null;
      }
    }));

    const byUrl = new Map();
    const aggDelta = {};
    let latestMs = 0;
    let latestIso = (index && index.generated_at) || new Date().toISOString();
    let baselineLabel = per === '24h' ? '7d' : 'prior 7d';

    for (const entry of loaded) {
      if (!entry || !entry.data) continue;
      const { desk, data } = entry;
      const ms = Date.parse(data.generated_at || '');
      if (!Number.isNaN(ms) && ms > latestMs) { latestMs = ms; latestIso = data.generated_at; }

      if (data.agenda_delta) {
        for (const [cat, info] of Object.entries(data.agenda_delta)) {
          if (!aggDelta[cat]) aggDelta[cat] = { curr: 0, prev: 0 };
          aggDelta[cat].curr += info.curr || 0;
          aggDelta[cat].prev += info.prev || 0;
          if (info.baseline) baselineLabel = info.baseline;
        }
      }

      for (const s of (data.stories || [])) {
        const tagged = { ...s, country: s.country || desk.id, country_name: s.country_name || desk.name, region: reg };
        const dedupKey = (s.headline && s.headline.url) || `${desk.id}:${s.id}`;
        const prev = byUrl.get(dedupKey);
        if (!prev || (tagged.score || 0) > (prev.score || 0) || (tagged.independent_sources || 0) > (prev.independent_sources || 0)) {
          byUrl.set(dedupKey, tagged);
        }
      }
    }

    const stories = [...byUrl.values()].sort((a, b) => (b.score || 0) - (a.score || 0) || (b.independent_sources || 0) - (a.independent_sources || 0));
    const totals = Object.fromEntries(TOPICS.map((t) => [t.id, 0]));
    for (const s of stories) {
      totals[s.category] = (totals[s.category] || 0) + 1;
    }

    const totalCurr = Object.values(aggDelta).reduce((a, b) => a + b.curr, 0);
    const totalPrev = Object.values(aggDelta).reduce((a, b) => a + b.prev, 0);
    let agenda_delta = null;
    if (totalCurr > 0) {
      agenda_delta = {};
      for (const [cat, info] of Object.entries(aggDelta)) {
        const share_pct = (info.curr / totalCurr) * 100;
        const prev_pct = totalPrev > 0 ? (info.prev / totalPrev) * 100 : share_pct;
        agenda_delta[cat] = {
          curr: info.curr,
          prev: info.prev,
          share_pct,
          share_delta_pct: share_pct - prev_pct,
          baseline: baselineLabel,
        };
      }
    }

    return {
      isRegion: true,
      region: reg,
      desks,
      period: per,
      days: per === '24h' ? 1 : 7,
      generated_at: latestIso,
      stories,
      totals,
      agenda_delta,
    };
  }

  function buildBriefMarkdown({ countryObj, periodLabel, updated, filterParts, sections }) {
    const totalShown = sections.reduce((acc, s) => acc + s.shown.length, 0);
    const isReg = Boolean(countryObj.isRegion);
    const lines = [
      isReg ? '# ARGOS MONITOR · REGIONAL BRIEF' : '# ARGOS MONITOR · COUNTRY BRIEF',
      isReg
        ? `TARGET: ${countryObj.name.toUpperCase()} (${countryObj.desks.length} DESKS)`
        : `TARGET: ${countryObj.name.toUpperCase()} (${getRegion(countryObj.id).toUpperCase()})`,
      `WINDOW: ${periodLabel}`,
      `UPDATED: ${updated.toUTCString()}`,
      `FILTERS: ${filterParts.length ? filterParts.join(' · ') : 'None (top-reported order by category)'}`,
      `COVERAGE: ${plural(totalShown, 'story', 'stories')} across ${plural(sections.length, 'category', 'categories')}`,
      '',
    ];
    for (const sec of sections) {
      lines.push(`## ${sec.name.toUpperCase()} (${sec.shown.length}${sec.shown.length < sec.stories.length ? ` of ${sec.stories.length}` : ''})`, '');
      sec.shown.forEach((s, idx) => {
        const enTitle = s.headline.en_title || T.byText.get(s.headline.title) || s.headline.title;
        const countryPrefix = isReg && s.country_name ? `[${s.country_name}] ` : '';
        const tri = storyTriangulation(s);
        const bsMeta = tri.blindspot && BLINDSPOT_META[tri.blindspot];
        const flags = [
          s.evidence === 'OFFICIAL' ? '[OFFICIAL SOURCE]' : '',
          bsMeta ? `[BLINDSPOT: ${bsMeta.label.toUpperCase()}]` : '',
          s.delta && s.delta.state === 'surging' ? `[SURGING ${s.delta.net > 0 ? '+' : ''}${s.delta.net}]` : '',
          s.delta && s.delta.state === 'new' ? '[NEW TODAY]' : '',
          s.delta && s.delta.scope_shift === 'international_pickup' ? '[INTL PICKUP]' : '',
          `(${plural(s.independent_sources, 'independent outlet', 'independent outlets')}${tri.reprints > 0 ? `, ${plural(tri.reprints, 'reprint', 'reprints')} stripped` : ''}, ${plural(s.articles, 'article', 'articles')})`,
        ].filter(Boolean).join(' ');
        lines.push(`### ${idx + 1}. ${countryPrefix}${enTitle} ${flags}`);
        lines.push(`Source: ${s.headline.source} · ${safeUrl(s.headline.url)}`);
        const triParts = TRI_BUCKETS.filter((b) => (tri.counts[b.id] || 0) > 0).map((b) => `${b.label} ${tri.counts[b.id]}`);
        let perspLabel = '';
        if (s.perspectives) {
          const sh = s.perspectives.state_share;
          const nAlign = Object.keys(s.perspectives.alignment || {}).length;
          const nBias = Object.keys(s.perspectives.bias || {}).length;
          if (sh >= 0.7) perspLabel = 'Mostly state media';
          else if (sh >= 0.35) perspLabel = 'Mixed state & independent';
          else if (nAlign > 1 || nBias > 1) perspLabel = 'Multiple viewpoints';
          else if (s.independent_sources >= 2) perspLabel = 'Independent press';
        }
        if (triParts.length || perspLabel) {
          lines.push(`Triangulation: ${triParts.join(' · ') || '—'}${perspLabel ? ` | Perspective: ${perspLabel}` : ''}`);
        }
        if (s.headline.language !== 'en' && enTitle.trim() !== s.headline.title.trim()) {
          lines.push(`Original (${s.headline.source}): "${s.headline.title}"`);
        }
        const ex = s.excerpts && s.excerpts[0];
        if (ex && ex.text) {
          lines.push('', `> "${T.byText.get(ex.text) || ex.text}"`, `> — ${ex.source} (${safeUrl(ex.url)})`);
        }
        const outlets = [...new Set((s.sources || []).map((r) => r.source))];
        if (outlets.length) {
          const shownOutlets = outlets.slice(0, 5);
          lines.push(`Outlets: ${shownOutlets.join(', ')}${outlets.length > 5 ? ` +${outlets.length - 5} more` : ''}`);
        }
        lines.push('');
      });
    }
    lines.push('---', 'Compiled deterministically from stored articles · Argos Monitor');
    return lines.join('\n');
  }

  function balanceByCountry(list) {
    if (list.length < 2) return list;
    const buckets = new Map();
    for (const s of list) {
      const k = s.country || '_';
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(s);
    }
    if (buckets.size < 2) return list;
    const out = [];
    for (let round = 0; out.length < list.length; round++) {
      const tier = [];
      for (const arr of buckets.values()) {
        if (round < arr.length) tier.push(arr[round]);
      }
      tier.sort((a, b) => (b.score || 0) - (a.score || 0) || (b.independent_sources || 0) - (a.independent_sources || 0));
      out.push(...tier);
    }
    return out;
  }

  function matchBlindspotFilter(s, f) {
    if (!f || f === 'all') return true;
    if (f === 'triangulated') return isTriangulatedStory(s);
    return storyTriangulation(s).blindspot === f;
  }

  function deskTriangulationPanel(baseStories) {
    if (!baseStories || !baseStories.length) return null;
    const totals = { domestic_state: 0, domestic_independent: 0, exile: 0, international: 0 };
    const bsCounts = { triangulated: 0, state_only: 0, exile_only: 0, external_only: 0, domestic_only: 0 };
    let totalReprints = 0;
    for (const s of baseStories) {
      const tri = storyTriangulation(s);
      let active = 0;
      for (const b of TRI_BUCKETS) {
        const n = tri.counts[b.id] || 0;
        if (n > 0) {
          totals[b.id] += n;
          active++;
        }
      }
      if (active >= 2) bsCounts.triangulated++;
      if (tri.blindspot && bsCounts[tri.blindspot] != null) bsCounts[tri.blindspot]++;
      totalReprints += tri.reprints || 0;
    }
    const barParts = TRI_BUCKETS.map((b) => ({ ...b, n: totals[b.id] })).filter((b) => b.n > 0);
    const totalOutlets = barParts.reduce((a, b) => a + b.n, 0);
    if (!totalOutlets) return null;

    const filterDefs = [
      ['all', 'All stories', baseStories.length, ''],
      bsCounts.triangulated > 0 && ['triangulated', 'Triangulated (2+ buckets)', bsCounts.triangulated, ''],
      bsCounts.state_only > 0 && ['state_only', 'State-only', bsCounts.state_only, 'tri-bs-state'],
      bsCounts.exile_only > 0 && ['exile_only', 'Exile-only', bsCounts.exile_only, 'tri-bs-exile'],
      bsCounts.external_only > 0 && ['external_only', 'External-only', bsCounts.external_only, 'tri-bs-external'],
      bsCounts.domestic_only > 0 && ['domestic_only', 'Domestic-only', bsCounts.domestic_only, 'tri-bs-domestic'],
    ].filter(Boolean);

    return h('section', { class: 'tri-panel no-print', 'aria-label': 'Coverage triangulation and blindspots' },
      h('div', { class: 'tri-panel-head' },
        h('div', { class: 'tri-panel-title' },
          h('strong', { text: 'Coverage Triangulation & Blindspots' }),
          h('span', { class: 'meta', text: `${plural(totalOutlets, 'independent outlet-story', 'independent outlet-stories')}${totalReprints > 0 ? ` · ${plural(totalReprints, 'syndicated reprint', 'syndicated reprints')} stripped` : ''}` })),
        h('div', { class: 'tri-panel-legend' },
          barParts.map((p) => h('span', { class: `tri-kv ${p.cls}`, text: `${p.label} ${Math.round(p.n / totalOutlets * 100)}%` })))),
      h('div', { class: 'tri-bar tri-bar-lg', role: 'img', 'aria-label': barParts.map((p) => `${p.label}: ${Math.round(p.n / totalOutlets * 100)}%`).join(', ') },
        barParts.map((p) => h('i', { class: p.cls, style: `flex:${p.n} 1 0%`, title: `${p.label}: ${p.n} (${Math.round(p.n / totalOutlets * 100)}%)` }))),
      filterDefs.length > 1 && h('div', { class: 'tri-filters', role: 'group', 'aria-label': 'Filter by coverage blindspot' },
        filterDefs.map(([fid, label, cnt, cls]) => h('button', {
          type: 'button',
          class: `tri-filter-btn${cls ? ` ${cls}` : ''}${blindspotFilter === fid ? ' active' : ''}`,
          'aria-pressed': String(blindspotFilter === fid),
          title: BLINDSPOT_META[fid] ? BLINDSPOT_META[fid].desc : (fid === 'triangulated' ? 'Stories corroborated across two or more source buckets' : 'Show all stories'),
          onclick: () => { blindspotFilter = fid; render(false); },
        }, `${label} `, h('span', { class: 'n', text: String(cnt) })))));
  }

  function render(animate = true) {
    const d = current;
    results.classList.toggle('still', !animate);
    T.queue.length = 0;
    const q = ($('#q').value || '').trim().toLowerCase();
    const updated = new Date(d.generated_at);
    const ageH = (Date.now() - updated) / 3.6e6;
    const detectedPeriod = (d && d.period) || (d && d.days === 1 ? '24h' : '7d');
    if (period.querySelector(`option[value="${detectedPeriod}"]`)) {
      period.value = detectedPeriod;
    }
    const periodLabel = (period.options[period.selectedIndex] ? period.options[period.selectedIndex].text : (detectedPeriod === '24h' ? 'Last 24 hours' : 'Last 7 days')).toLowerCase();
    const cutoff = periodCutoff(detectedPeriod);
    const windowStories = cutoff ? (d.stories || []).filter((s) => storyRecency(s) >= cutoff) : (d.stories || []);
    const baseStories = q ? windowStories.filter((s) => matchStory(s, q)) : windowStories;
    if (blindspotFilter !== 'all' && !baseStories.some((s) => matchBlindspotFilter(s, blindspotFilter))) {
      blindspotFilter = 'all';
    }
    const stories = blindspotFilter === 'all' ? baseStories : baseStories.filter((s) => matchBlindspotFilter(s, blindspotFilter));
    const triPanel = deskTriangulationPanel(baseStories);
    const validTopics = new Set(TOPICS.map((t) => t.id));
    const storyTopic = (s) => (s && validTopics.has(s.category) ? s.category : 'other');
    // Always derive counts from the actual rendered stories array so headers never contradict the canvas.
    const count = (id) => stories.filter((s) => storyTopic(s) === id).length;
    const isReg = isRegionId(country.value);
    const regName = isReg ? regionFromId(country.value) : null;
    const byTopic = (id) => {
      const list = stories.filter((s) => storyTopic(s) === id);
      return (isReg && !q) ? balanceByCountry(list) : list;
    };
    const totalStories = stories.length;

    const tabs = tabBar(
      [['all', 'All topics', totalStories], ...TOPICS.map((t) => [t.id, t.name, count(t.id), topicVar(t.id)])],
      openTopic,
      (id) => choose(id),
      'Topic',
      'Filter by topic');

    const order = openTopic === 'all'
      ? TOPICS.map((t) => t.id).filter((id) => byTopic(id).length)
          .sort((a, b) => (a === 'other') - (b === 'other') || byTopic(b)[0].score - byTopic(a)[0].score)
      : (byTopic(openTopic).length ? [openTopic] : []);
    const activeSections = order.map((id) => {
      const baseList = byTopic(id);
      const isDefTab = id === 'defence_security' && openTopic === 'defence_security';
      const defIndList = isDefTab ? baseList.filter(isDefenceIndustry) : null;
      if (isDefTab && defenceSubFilter === 'industry' && (!defIndList || !defIndList.length)) {
        defenceSubFilter = 'all';
      }
      const list = (isDefTab && defenceSubFilter === 'industry' && defIndList) ? defIndList : baseList;
      const limit = openTopic === 'all'
        ? 5 + (extra[id] || 0)
        : (Boolean(extra[id + '_all']) || list.length <= TOPIC_PAGE_CHUNK ? 0 : Math.min(list.length, TOPIC_PAGE_CHUNK + (extra[id] || 0)));
      return {
        id, name: topicName(id), stories: list, total: list.length,
        defAllCount: isDefTab ? baseList.length : null,
        defIndCount: defIndList ? defIndList.length : null,
        limit, shown: limit ? list.slice(0, limit) : list,
      };
    });

    const staleTag = ageH > STALE_HOURS ? ` (${ageH < 48 ? Math.round(ageH) + 'h' : Math.round(ageH / 24) + 'd'} old)` : '';
    const staleEmptyMsg = (!q && windowStories.length === 0 && (d.stories || []).length > 0)
      ? `No stories in the ${periodLabel} — this snapshot was last updated ${fmtTime.format(updated)}${staleTag}.`
      : null;

    let mainBody;
    if (activeSections.length) {
      mainBody = h('div', { class: 'pillars-grid' + (openTopic !== 'all' ? ' single-topic' : '') },
        activeSections.map((sec) => pillarSection(sec)));
    } else if (openTopic === 'all') {
      mainBody = h('p', { class: 'state quiet', text: staleEmptyMsg || (q ? `No stories match "${q}" here.` : `No stories found for ${getCountryName(country.value)} in this time period.`) });
    } else {
      mainBody = h('p', { class: 'state', text: staleEmptyMsg || (q ? `No stories match "${q}" here.` : `No ${topicName(openTopic).toLowerCase()} stories in this period.`) });
    }

    const countryObj = isReg
      ? { id: country.value, name: regName, isRegion: true, desks: regionCountries(regName) }
      : (index.countries.find((x) => x.id === country.value) || index.countries[0]);

    // Quiet single-line official alert strip for this country/region
    const crisisObj = getCrisis();
    const deskAlerts = crisisObj
      ? (isReg
          ? allCrisisAlerts({ dedup: true }).filter((i) => i.region === regName || (i.countries || []).some((ct) => getRegion(ct.cid) === regName))
          : [...(crisisObj.countries && crisisObj.countries[country.value] || [])])
          .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime())
      : [];
    const quietAlertStrip = deskAlerts.length > 0 && h('div', { class: 'quiet-alert', role: 'region', 'aria-label': 'Official alerts' },
      h('div', { class: 'crisis-lead' },
        h('span', { class: 'crisis-heading', text: `Official Alert${deskAlerts.length > 1 ? `s (${deskAlerts.length})` : ''}` }),
        h('span', { class: 'crisis-top-inline' },
          h('a', { href: safeUrl(deskAlerts[0].url), target: '_blank', rel: 'noopener noreferrer', text: deskAlerts[0].title }),
          deskAlerts[0].kind && ` (${deskAlerts[0].kind}${deskAlerts[0].date ? `, ${fmtDay.format(new Date(deskAlerts[0].date))}` : ''})`)),
      deskAlerts.length > 1 && h('button', {
        type: 'button',
        class: 'desk-link',
        text: `All ${deskAlerts.length} alerts →`,
        onclick: () => { monitorCountry = country.value; monitorPeriod = '7d'; openCountry('alerts'); }
      }));

    // Quiet Auxiliary Footer Section: Coverage balance & regional desk links
    const balanceItems = d.agenda_delta
      ? Object.entries(d.agenda_delta)
          .map(([cat, info]) => ({ cat, name: topicName(cat), ...info }))
          .filter((x) => x.curr > 0)
          .sort((a, b) => (a.cat === 'other') - (b.cat === 'other') || b.curr - a.curr)
      : [];
    const auxBlock = (balanceItems.length > 0 || isReg) && h('section', { class: 'aux-section', 'aria-label': 'Additional context' },
      balanceItems.length > 0 && h('div', null,
        h('div', { class: 'aux-title', text: `Coverage Balance (${periodLabel})` }),
        h('div', { class: 'aux-balance-list' }, balanceItems.map((it) => {
          const pct = Math.round(it.share_pct);
          const pp = Math.round(it.share_delta_pct);
          const shift = it.cat !== 'other' && Math.abs(pp) >= 5 ? ` (${pp > 0 ? '+' : ''}${pp} pp)` : '';
          return h('button', {
            type: 'button',
            class: 'aux-balance-btn',
            onclick: () => choose(it.cat),
          }, `${it.name} `, h('strong', { text: `${pct}%${shift}` }));
        }))),
      isReg && h('div', null,
        h('div', { class: 'aux-title', text: `Desks in ${regName} (${countryObj.desks.length})` }),
        h('div', { class: 'region-desks-list' }, countryObj.desks.map((c) =>
          h('button', { type: 'button', class: 'stamp country-tag', text: c.name, onclick: () => openCountry(c.id) })))));

    const filterParts = [
      openTopic !== 'all' ? topicName(openTopic) : null,
      blindspotFilter !== 'all' ? `Coverage: ${blindspotFilter === 'triangulated' ? 'Triangulated' : ((BLINDSPOT_META[blindspotFilter] || {}).label || blindspotFilter)}` : null,
      q ? `Search: "${q}"` : null,
    ].filter(Boolean);
    const exportedCount = activeSections.reduce((n, sec) => n + sec.shown.length, 0);
    const makeMd = () => buildBriefMarkdown({ countryObj, periodLabel, updated, filterParts, sections: activeSections });
    const showOrigOn = document.body.classList.contains('show-orig');
    const canToggleOrig = isReg || (countryObj && countryObj.language && countryObj.language !== 'en');

    const healthData = getHealth();
    const deskHealth = (!isReg && healthData && healthData.countries) ? healthData.countries[country.value] : null;
    const healthPill = deskHealth && deskHealth.total > 0 && h('span', {
      class: `health-pill ${deskHealth.status}`,
      title: `Feed integrity: ${deskHealth.live} live, ${deskHealth.failing} failing, ${deskHealth.zombie} silent (14d+) of ${deskHealth.total} non-aggregator feeds`,
      text: deskHealth.status === 'healthy'
        ? `${deskHealth.live}/${deskHealth.total} feeds live`
        : `${deskHealth.status.toUpperCase()}: ${deskHealth.live}/${deskHealth.total} feeds live`,
    });
    const healthBanner = deskHealth && (deskHealth.status === 'degraded' || deskHealth.status === 'critical') && h('div', {
      class: `health-banner ${deskHealth.status}`,
      role: 'status',
    },
      h('strong', { text: deskHealth.status === 'critical' ? 'Coverage degraded (critical): ' : 'Partial feed degradation: ' }),
      `${deskHealth.live} of ${deskHealth.total} non-aggregator feeds are live (${deskHealth.failing} failing, ${deskHealth.zombie} silent 14d+). Low story volume on this desk may reflect feed outages rather than quiet ground conditions. `,
      h('a', { href: '/about#feed-integrity', text: 'View feed integrity report →' }));

    results.replaceChildren(...[
      fallbackNotice && h('p', { class: 'notice quiet', text: fallbackNotice }),
      h('header', { class: 'print-head' },
        h('div', { class: 'print-agency' },
          h('span', { text: isReg ? 'ARGOS MONITOR · REGIONAL BRIEF' : 'ARGOS MONITOR · COUNTRY BRIEF' }),
          h('span', { text: 'UNCLASSIFIED // OSINT' })),
        h('h2', { class: 'print-title', text: `${countryObj.name} · ${periodLabel}` }),
        h('p', { class: 'print-meta', text: `Updated ${fmtTimeTz.format(updated)} · ${plural(exportedCount, 'story', 'stories')} shown${filterParts.length ? ` · Filters: ${filterParts.join(' · ')}` : ''}` })),
      h('div', { class: 'edition-head' },
        h('div', null,
          h('h1', { class: 'edition-title', text: countryObj.name }),
          h('p', { class: 'edition-meta' },
            `${isReg ? `${countryObj.desks.length} desks · ` : ''}${plural(totalStories, 'story', 'stories')} · ${periodLabel} · updated ${fmtTime.format(updated)}${staleTag}`,
            healthPill && ' · ',
            healthPill)),
        h('div', { class: 'edition-actions' },
          h('div', { class: 'period-switch', role: 'group', 'aria-label': 'Time window' },
            [...ALL_PERIODS.map(([pid, plabel]) => h('button', {
              type: 'button',
              'aria-pressed': String(!archiveOpen && detectedPeriod === pid),
              text: pid === '24h' ? 'Past 24 hours' : 'Past 7 days',
              onclick: () => {
                archiveOpen = false;
                if (detectedPeriod === pid) { render(false); return; }
                if (period.querySelector(`option[value="${pid}"]`)) period.value = pid;
                research();
              }
            })),
            h('button', {
              type: 'button',
              'aria-pressed': String(archiveOpen),
              text: 'Archive',
              onclick: () => {
                archiveOpen = !archiveOpen;
                if (archiveOpen && archiveState.stories === null) runArchiveQuery(country.value);
                else render(false);
              }
            })]),
          canToggleOrig && h('button', {
            type: 'button',
            class: 'ctrl-btn',
            'aria-pressed': String(showOrigOn),
            text: showOrigOn ? 'Original text: On' : 'Original text',
            onclick: () => { setShowOriginal(!document.body.classList.contains('show-orig')); render(false); }
          }),
          h('button', {
            type: 'button',
            class: 'ctrl-btn',
            'aria-pressed': String(isPinned(country.value)),
            text: isPinned(country.value) ? 'Pinned' : (isReg ? '+ Pin region' : '+ Pin desk'),
            onclick: () => togglePin(country.value)
          }),
          !isReg && h('a', {
            class: 'ctrl-btn',
            href: `feeds/${encodeURIComponent(country.value)}.xml`,
            target: '_blank',
            rel: 'noopener noreferrer',
            title: 'Subscribe to this country desk in any RSS reader',
            text: 'RSS',
          }),
          exportedCount > 0 && h('button', {
            type: 'button',
            class: 'ctrl-btn',
            'aria-expanded': String(exportOpen),
            text: 'Export / Print',
            onclick: () => { exportOpen = !exportOpen; render(false); }
          }))),
      exportOpen && exportedCount > 0 && h('div', { class: 'export-bar no-print', role: 'region', 'aria-label': isReg ? 'Export regional brief' : 'Export country brief' },
        h('span', { class: 'meta', text: `Export ${plural(exportedCount, 'story', 'stories')}${filterParts.length ? ` (${filterParts.join(' · ')})` : ''}:` }),
        h('button', { type: 'button', class: 'agenda-filter-btn', text: 'Print / Save PDF', onclick: () => { exportOpen = false; render(false); setTimeout(() => window.print(), 20); } }),
        h('button', { type: 'button', class: 'agenda-filter-btn', text: 'Copy Markdown', onclick: (e) => {
          const btn = e.currentTarget;
          const md = makeMd();
          navigator.clipboard.writeText(md).then(() => flashBtn(btn, 'Copied!')).catch(() => prompt('Copy brief markdown:', md));
        } }),
        h('button', { type: 'button', class: 'agenda-filter-btn', text: 'Download .md', onclick: (e) => {
          const btn = e.currentTarget;
          const blob = new Blob([makeMd()], { type: 'text/markdown;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `argos-${countryObj.id.replace(':', '-')}-${detectedPeriod}-brief.md`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          flashBtn(btn, 'Downloaded!');
        } })),
      healthBanner,
      archiveOpen && h('section', { class: 'archive-bar no-print', 'aria-label': 'Historical archive search' },
        h('div', { class: 'archive-controls' },
          h('strong', { text: 'Multi-Year Archive (D1)' }),
          h('label', null, 'From ', h('input', { type: 'date', value: archiveState.from, onchange: (e) => { archiveState.from = e.target.value; } })),
          h('label', null, 'To ', h('input', { type: 'date', value: archiveState.to, onchange: (e) => { archiveState.to = e.target.value; } })),
          h('label', { class: 'archive-check' },
            h('input', { type: 'checkbox', checked: archiveState.allDesks || null, onchange: (e) => { archiveState.allDesks = e.target.checked; } }),
            ' All desks'),
          h('button', { type: 'button', class: 'ctrl-btn', text: archiveState.loading ? 'Searching…' : 'Search archive', onclick: () => runArchiveQuery(country.value) })),
        archiveState.error && h('p', { class: 'fine', text: archiveState.error }),
        !archiveState.loading && archiveState.available && Array.isArray(archiveState.stories) && (
          archiveState.stories.length
            ? h('ul', { class: 'archive-list' }, archiveState.stories.map((s) => h('li', null,
                h('span', { class: 'stamp', text: (s.last_seen || '').slice(0, 10) }),
                archiveState.allDesks && s.country && h('span', { class: 'stamp indigo', text: prettyName(s.country) }),
                h('button', {
                  type: 'button',
                  class: 'archive-link',
                  text: (s.headline && (s.headline.en_title || s.headline.title)) || 'Untitled',
                  onclick: () => openStorySheet({ ...s, country_name: prettyName(s.country || country.value) }),
                }),
                h('span', { class: 'meta', text: `${s.headline ? s.headline.source : ''} · ${plural(s.independent_sources || 1, 'outlet', 'outlets')}` }))))
            : h('p', { class: 'fine', text: 'No archived stories match these filters.' }))),
      quietAlertStrip,
      triPanel,
      watchbar(q),
      tabs,
      mainBody,
      auxBlock,
      h('div', { id: 'trans', class: 'trans' }),
    ].filter(Boolean));
    paintTranslationBar();
    translatePending();
    if (pendingStoryKey) {
      const targetKey = pendingStoryKey;
      pendingStoryKey = null;
      const match = (d.stories || []).find((s) => String(s.story_key || '') === targetKey || String(s.id || '') === targetKey);
      if (match) openStorySheet(match);
    }
  }

  function choose(id) {
    openTopic = id;
    defenceSubFilter = 'all';
    topic.value = id;
    setHash(hashFor(id));
    render(false);
    if (id !== 'all') results.scrollIntoView({ block: 'start' });
  }

  async function research() {
    const seq = ++renderSeq;
    closeStorySheet();
    const slip = $('#slip');
    if (slip) {
      slip.hidden = activeTab !== 'country' && activeTab !== 'home';
      slip.classList.toggle('slip-home', activeTab === 'home');
      slip.classList.toggle('slip-country', activeTab === 'country');
    }
    if ($('#q')) $('#q').placeholder = activeTab === 'home' ? 'Filter directory & stories…' : 'Words in a headline or quote';
    syncSearchClear();
    fillPeriods();
    if (activeTab === 'country' && country.value) lastCountry = country.value;
    if ($('#nav-home')) $('#nav-home').setAttribute('aria-current', activeTab === 'home' ? 'page' : 'false');
    if ($('#nav-country')) $('#nav-country').setAttribute('aria-current', activeTab === 'country' ? 'page' : 'false');
    if ($('#nav-relations')) $('#nav-relations').setAttribute('aria-current', activeTab === 'relations' ? 'page' : 'false');
    if ($('#nav-alerts')) $('#nav-alerts').setAttribute('aria-current', activeTab === 'alerts' ? 'page' : 'false');
    if ($('#nav-disasters')) $('#nav-disasters').setAttribute('aria-current', activeTab === 'disasters' ? 'page' : 'false');
    if ($('#nav-violence')) $('#nav-violence').setAttribute('aria-current', activeTab === 'violence' ? 'page' : 'false');
    if (activeTab === 'home') {
      setHash(hashFor('all'));
      renderHome();
      useLanguage('multi');
      return;
    }
    if (activeTab === 'relations') {
      useLanguage('multi');
      setHash(hashFor('all'));
      renderRelations();
      return;
    }
    if (activeTab === 'alerts') {
      useLanguage('en');
      setHash(hashFor('all'));
      renderAlerts();
      return;
    }
    if (activeTab === 'disasters' || activeTab === 'violence') {
      setHash(hashFor('all'));
      renderEventMonitor(activeTab);
      useLanguage('multi');
      return;
    }
    if (isRegionId(country.value)) {
      const targetId = country.value;
      const reg = regionFromId(targetId);
      const desks = regionCountries(reg);
      const reqPeriod = period.value || '7d';
      useLanguage('multi');
      openTopic = topic.value;
      setHash(hashFor(topic.value)); extra = {};
      results.replaceChildren(h('p', { class: 'state', text: `Loading ${reg} (${desks.length} desks)…` }));
      let regData = await loadRegionData(reg, reqPeriod);
      if (seq !== renderSeq || country.value !== targetId || activeTab !== 'country') return;
      fallbackNotice = null;
      const cut = periodCutoff(reqPeriod);
      const recentCount = cut ? regData.stories.filter((s) => storyRecency(s) >= cut).length : regData.stories.length;
      if (reqPeriod === '24h' && recentCount === 0) {
        regData = await loadRegionData(reg, '7d');
        if (seq !== renderSeq || country.value !== targetId || activeTab !== 'country') return;
        if (period.querySelector('option[value="7d"]')) period.value = '7d';
        fallbackNotice = `No stories in the last 24 hours across ${reg}. Showing the last 7 days instead.`;
      }
      current = regData;
      render();
      return;
    }
    const c = index.countries.find((x) => x.id === country.value) || index.countries[0];
    const targetFile = `${c.id}-${period.value}.json`;
    useLanguage(c.language);
    openTopic = topic.value;
    setHash(hashFor(topic.value)); extra = {};
    results.replaceChildren(h('p', { class: 'state', text: 'Loading…' }));
    try {
      const loaded = await load(targetFile);
      if (seq !== renderSeq || activeTab !== 'country') return;
      current = loaded;
      fallbackNotice = null;
      render();
    } catch {
      try {
        const requestedLabel = period.options[period.selectedIndex] ? period.options[period.selectedIndex].text : '24-hour';
        const loaded7 = await load(`${c.id}-7d.json`);
        if (seq !== renderSeq || activeTab !== 'country') return;
        current = loaded7;
        if (period.querySelector('option[value="7d"]')) {
          period.value = '7d';
        }
        fallbackNotice = `No separate ${requestedLabel} snapshot was found for ${c.name}. Showing the last 7 days instead.`;
        render();
      } catch {
        results.replaceChildren(h('p', { class: 'state error',
          text: 'Could not load the results for this choice. Keep the "data" folder next to this page, and run the collector if it is missing.' }));
      }
    }
  }

  // ---------- start ----------
  if (!index) {
    results.replaceChildren(h('p', { class: 'state error', text: 'No data found. Run "python run.py" once, then reload this page.' }));
    return;
  }
  fillCountrySelect(lastCountry || index.countries[0].id);
  setupCountryCombobox();
  fillTopics('all');
  updateAlertBadge();
  setInterval(() => refreshCrisisAlerts(), 5 * 60 * 1000);
  readHash();
  $('#home-link').addEventListener('click', (e) => { e.preventDefault(); openCountry('home'); });
  if ($('#nav-home')) $('#nav-home').addEventListener('click', (e) => { e.preventDefault(); activeTab = 'home'; openCountry('home'); });
  if ($('#nav-country')) $('#nav-country').addEventListener('click', (e) => { e.preventDefault(); activeTab = 'country'; openCountry(lastCountry || index.countries[0].id); });
  if ($('#nav-relations')) $('#nav-relations').addEventListener('click', (e) => { e.preventDefault(); activeTab = 'relations'; openCountry('relations'); });
  if ($('#nav-alerts')) $('#nav-alerts').addEventListener('click', (e) => { e.preventDefault(); activeTab = 'alerts'; openCountry('alerts'); });
  if ($('#nav-disasters')) $('#nav-disasters').addEventListener('click', (e) => { e.preventDefault(); openSubType = 'all'; activeTab = 'disasters'; openCountry('disasters'); });
  if ($('#nav-violence')) $('#nav-violence').addEventListener('click', (e) => { e.preventDefault(); openSubType = 'all'; activeTab = 'violence'; openCountry('violence'); });
  $('#slip').addEventListener('submit', (e) => { e.preventDefault(); research(); });
  country.addEventListener('change', () => {
    openCountry(country.value);
  });
  period.addEventListener('change', research);
  topic.addEventListener('change', research);
  let qTimer = null;
  const applySearch = () => {
    setHash(hashFor(openTopic));
    if (activeTab === 'home') renderHome();
    else if (activeTab === 'relations') renderRelations();
    else if (activeTab === 'alerts') renderAlerts();
    else if (activeTab === 'disasters' || activeTab === 'violence') renderEventMonitor(activeTab);
    else if (current) render(false);
  };
  $('#q').addEventListener('input', () => {
    syncSearchClear();
    clearTimeout(qTimer);
    qTimer = setTimeout(applySearch, 150);
  });
  if (qClear) qClear.addEventListener('click', clearSearch);
  syncSearchClear();
  const totop = $('#totop');
  addEventListener('scroll', () => { totop.hidden = scrollY < 800; }, { passive: true });
  totop.addEventListener('click', () => scrollTo({ top: 0, behavior: 'smooth' }));
  if ($('#sheet-backdrop')) $('#sheet-backdrop').addEventListener('click', closeStorySheet);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('#story-sheet') && !$('#story-sheet').hidden) closeStorySheet();
  });
  window.addEventListener('hashchange', () => { readHash(); research(); scrollTo({ top: 0 }); });
  research();
})();
