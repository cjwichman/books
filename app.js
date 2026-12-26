(() => {
'use strict';

const CFG = window.BOOKS_CONFIG || {};
const SHELVES = [['reading', 'Reading'], ['tbr', 'To read'], ['read', 'Read'], ['dnf', 'DNF']];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const FIELDS = ['id', 'title', 'author', 'cover_url', 'source', 'source_id', 'shelf', 'started', 'finished', 'rating', 'created_at', 'updated_at', 'deleted'];
const STAR = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.6l2.85 6.05 6.65.9-4.85 4.6 1.2 6.6L12 17.55l-5.85 3.2 1.2-6.6L2.5 9.55l6.65-.9z"/></svg>';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const uuid = () => crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } }
};

const S = {
  demo: new URLSearchParams(location.search).has('demo'),
  user: null,
  books: [],
  outbox: {},            // id -> updated_at of the change waiting to reach the server
  view: 'library',
  shelf: 'reading',
  sort: 'author',
  year: new Date().getFullYear(),
  sheet: null,           // { book, isNew } or { menu: true }
  q: '',
  results: [],
  searching: false,
  searchFailed: false,
  authError: ''
};
let sb = null;

/* ---------- Local data ---------- */

const key = name => `books.${name}.${S.user.id}`;
function loadLocal() { S.books = store.get(key('data'), []); S.outbox = store.get(key('outbox'), {}); }
function saveLocal() { store.set(key('data'), S.books); store.set(key('outbox'), S.outbox); }
function saveUi() { store.set('books.ui', { shelf: S.shelf, sort: S.sort, view: S.view === 'add' ? 'library' : S.view }); }
const live = () => S.books.filter(b => !b.deleted);
const byId = id => S.books.find(b => b.id === id);

function put(book) {
  const b = { ...book, updated_at: new Date().toISOString() };
  const i = S.books.findIndex(x => x.id === b.id);
  if (i < 0) S.books.push(b); else S.books[i] = b;
  S.outbox[b.id] = b.updated_at;
  saveLocal();
  renderDot();
  flush();
  return b;
}

/* ---------- Sync ---------- */

let flushing = false;
async function flush() {
  if (!sb || !S.user || flushing || !navigator.onLine) return;
  const ids = Object.keys(S.outbox);
  if (!ids.length) return;
  flushing = true;
  try {
    const rows = ids.map(byId).filter(Boolean).map(b => Object.fromEntries(FIELDS.map(f => [f, b[f] ?? null])));
    rows.forEach(r => { r.deleted = !!r.deleted; });
    const { error } = await sb.from('books').upsert(rows);
    if (!error) {
      rows.forEach(r => { if (S.outbox[r.id] === r.updated_at) delete S.outbox[r.id]; });
      ids.filter(id => !byId(id)).forEach(id => delete S.outbox[id]);
      saveLocal();
    }
  } catch { /* offline, retried on the next trigger */ }
  flushing = false;
  renderDot();
  if (Object.keys(S.outbox).length && navigator.onLine) setTimeout(flush, 4000);
}

async function pull() {
  if (!sb || !S.user || !navigator.onLine) return;
  try {
    const remote = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('books').select(FIELDS.join(',')).range(from, from + 999);
      if (error) return;
      remote.push(...data);
      if (data.length < 1000) break;
    }
    const local = new Map(S.books.map(b => [b.id, b]));
    const seen = new Set();
    const merged = remote.map(r => { seen.add(r.id); return S.outbox[r.id] ? local.get(r.id) : normalizeRow(r); });
    S.books.forEach(b => { if (!seen.has(b.id) && S.outbox[b.id]) merged.push(b); });
    S.books = merged;
    saveLocal();
    renderMain();
  } catch { /* offline */ }
}
const normalizeRow = r => ({ ...r, rating: r.rating == null ? null : Number(r.rating) });
async function sync() { await flush(); await pull(); }

/* ---------- Formatting ---------- */

const parts = iso => iso ? iso.split('-').map(Number) : null;
function shortDate(iso, withYear) {
  const p = parts(iso); if (!p) return '';
  return `${MONTHS[p[1] - 1].slice(0, 3)} ${p[2]}${withYear ? ', ' + p[0] : ''}`;
}
function range(b) {
  if (b.started && b.finished) return `${shortDate(b.started)} – ${shortDate(b.finished)}`;
  return shortDate(b.finished || b.started);
}
const lastName = a => { const first = String(a || '').split(',')[0].trim().split(/\s+/); return norm(first[first.length - 1] + ' ' + first.slice(0, -1).join(' ')); };
const titleKey = t => norm(t).replace(/^(the|a|an) /, '');
function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return [150, 165, 42, 28, 190, 120, 12][h % 7]; }

function cover(b, cls = '') {
  const img = b.cover_url ? `<img src="${esc(b.cover_url)}" alt="" loading="lazy" onerror="this.remove()">` : '';
  return `<div class="cover ${cls}" style="--h:${hue(b.title)}"><span>${esc(b.title)}</span>${img}</div>`;
}
function stars(v, cls = '') {
  const five = STAR.repeat(5);
  return `<span class="stars ${cls}">${five}<span class="fill" style="width:${(v || 0) * 20}%">${five}</span></span>`;
}

/* ---------- Shell ---------- */

function renderGate() {
  $('#sheet').innerHTML = '';
  $('#app').innerHTML = `
    <div class="gate">
      <h1>Books</h1>
      <div class="rule"></div>
      <button class="btn gold" data-act="signin">Continue with Google</button>
      ${S.authError ? `<p class="err">${esc(S.authError)}</p>` : ''}
    </div>`;
}

function renderApp() {
  $('#app').innerHTML = `
    <header class="top">
      <h1 id="title"></h1>
      <div class="right"><span id="dot"></span>
        <button class="icon-btn" data-act="menu" aria-label="Menu"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg></button>
      </div>
    </header>
    <main id="main"></main>
    <nav class="tabs"><div class="in">
      <button class="tab" data-act="view" data-v="library">Library</button>
      <button class="tab add" data-act="view" data-v="add" aria-label="Add a book"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></button>
      <button class="tab" data-act="view" data-v="year">Year</button>
    </div></nav>`;
  renderMain();
  renderDot();
}

function renderDot() {
  const el = $('#dot'); if (!el) return;
  el.className = Object.keys(S.outbox).length && !S.demo ? 'dot' : '';
  el.title = el.className ? 'Changes waiting to sync' : '';
}

function renderMain() {
  const main = $('#main'); if (!main) return;
  $('#title').textContent = { library: 'Library', add: 'Add', year: 'Year' }[S.view];
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.v === S.view && S.view !== 'add'));
  if (S.view === 'library') main.innerHTML = libraryHtml();
  else if (S.view === 'year') main.innerHTML = yearHtml();
  else if (!$('#q')) { main.innerHTML = addHtml(); renderResults(); setTimeout(() => $('#q')?.focus(), 50); }
  else renderResults();
}

/* ---------- Library ---------- */

function libraryHtml() {
  const all = live();
  const count = s => all.filter(b => b.shelf === s).length;
  const chips = SHELVES.map(([k, label]) => `<button class="chip ${S.shelf === k ? 'on' : ''}" data-act="shelf" data-s="${k}">${label}<b>${count(k)}</b></button>`).join('')
    + `<button class="chip ${S.shelf === 'all' ? 'on' : ''}" data-act="shelf" data-s="all">All<b>${all.length}</b></button>`;
  const list = all.filter(b => S.shelf === 'all' || b.shelf === S.shelf);
  const k = S.sort === 'author' ? b => lastName(b.author) + ' ' + titleKey(b.title) : b => titleKey(b.title);
  list.sort((a, b) => k(a).localeCompare(k(b)));
  const sort = `<div class="sortrow">
      <button class="${S.sort === 'author' ? 'on' : ''}" data-act="sort" data-s="author">Author</button>
      <button class="${S.sort === 'title' ? 'on' : ''}" data-act="sort" data-s="title">Title</button>
    </div>`;
  return `<div class="bar">${chips}</div>${list.length > 1 ? sort : ''}
    ${list.length ? list.map(b => bookRow(b)).join('') : '<p class="empty">Nothing here yet</p>'}`;
}

function bookRow(b, detail) {
  const d = detail ?? [b.rating ? stars(b.rating) : '', b.shelf === 'read' || b.shelf === 'reading' ? esc(range(b)) : ''].filter(Boolean).join('');
  return `<button class="row" data-act="open" data-id="${b.id}">
      ${cover(b)}
      <div class="meta"><div class="t">${esc(b.title)}</div><div class="a">${esc(b.author || '')}</div>${d ? `<div class="d">${d}</div>` : ''}</div>
    </button>`;
}

/* ---------- Year ---------- */

function yearHtml() {
  const read = live().filter(b => b.shelf === 'read' && b.finished);
  const thisYear = new Date().getFullYear();
  const years = [...new Set(read.map(b => parts(b.finished)[0]).concat(thisYear))].sort((a, b) => a - b);
  if (!years.includes(S.year)) S.year = thisYear;
  const i = years.indexOf(S.year);
  const mine = read.filter(b => parts(b.finished)[0] === S.year).sort((a, b) => a.finished.localeCompare(b.finished));
  const byMonth = Array.from({ length: 12 }, () => []);
  mine.forEach(b => byMonth[parts(b.finished)[1] - 1].push(b));

  const W = 360, H = 150, top = 18, base = 122, step = W / 12, bw = 16;
  const max = Math.max(1, ...byMonth.map(m => m.length));
  const bars = byMonth.map((m, k) => {
    const x = k * step + (step - bw) / 2, h = m.length ? Math.max(4, (m.length / max) * (base - top)) : 2;
    return `<g data-act="month" data-m="${k}">
        <rect class="hit" x="${k * step}" y="0" width="${step}" height="${H}"/>
        <rect class="${m.length ? 'bar-r' : 'bar-0'}" x="${x}" y="${base - h}" width="${bw}" height="${h}" rx="3"/>
        ${m.length ? `<text class="c" x="${x + bw / 2}" y="${base - h - 5}">${m.length}</text>` : ''}
        <text x="${x + bw / 2}" y="${H - 8}">${MONTHS[k][0]}</text>
      </g>`;
  }).join('');

  const months = byMonth.map((m, k) => !m.length ? '' : `
      <div class="month" id="m${k}"><h2>${MONTHS[k]}</h2><span>${m.length}</span></div>
      ${m.map(b => bookRow(b, `${b.rating ? stars(b.rating) : ''}<span>${esc(range(b))}</span>`)).join('')}`).join('');

  return `
    <div class="yearnav">
      <button data-act="year" data-y="${years[i - 1] ?? ''}" ${i <= 0 ? 'disabled' : ''} aria-label="Previous year">‹</button>
      <span class="y">${S.year}</span>
      <button data-act="year" data-y="${years[i + 1] ?? ''}" ${i >= years.length - 1 ? 'disabled' : ''} aria-label="Next year">›</button>
    </div>
    <div class="total"><span class="n">${mine.length}</span><span class="l">${mine.length === 1 ? 'book' : 'books'} read</span></div>
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Books read per month">${bars}</svg>
    ${months || '<p class="empty">No finished books in ' + S.year + '</p>'}`;
}

/* ---------- Add: search ---------- */

function addHtml() {
  return `<div class="search"><input id="q" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Title or author" value="${esc(S.q)}"></div>
    <div id="results"></div>`;
}

function renderResults() {
  const el = $('#results'); if (!el) return;
  const q = S.q.trim();
  if (q.length < 2) { el.innerHTML = ''; return; }
  const have = new Map(live().map(b => [norm(b.title) + '|' + lastName(b.author), b]));
  const rows = S.results.map((r, i) => {
    const mine = have.get(norm(r.title) + '|' + lastName(r.author));
    return `<button class="row" data-act="${mine ? 'open' : 'pick'}" data-id="${mine ? mine.id : ''}" data-i="${i}">
        ${cover(r)}
        <div class="meta"><div class="t">${esc(r.title)}</div><div class="a">${esc([r.author, r.year].filter(Boolean).join(' · '))}</div></div>
        ${mine ? '<span class="have">In library</span>' : ''}
      </button>`;
  }).join('');
  const state = S.searching && !S.results.length ? '<p class="hint">Searching</p>'
    : !S.results.length ? `<p class="hint">${S.searchFailed ? 'Search is unavailable' : 'No matches'}</p>` : '';
  el.innerHTML = rows + state + `<button class="manual" data-act="manual">Add “${esc(q)}” by hand</button>`;
}

let searchTimer = 0, searchSeq = 0, searchCtl = null;
function onSearchInput(v) {
  S.q = v;
  clearTimeout(searchTimer);
  if (v.trim().length < 2) { searchSeq++; S.results = []; S.searching = false; renderResults(); return; }
  S.searching = true;
  renderResults();
  searchTimer = setTimeout(runSearch, 260);
}

function runSearch() {
  const q = S.q.trim(), seq = ++searchSeq;
  searchCtl?.abort();
  searchCtl = new AbortController();
  const signal = searchCtl.signal;
  // The last word is usually unfinished while typing, so a second query treats it as a prefix.
  const jobs = [openLibrary(q, signal)];
  if (/[a-z0-9]{2,}$/i.test(q)) jobs.push(openLibrary(q + '*', signal));
  if (CFG.googleBooksKey) jobs.push(googleBooks(q, signal));
  const slots = jobs.map(() => null);
  let left = jobs.length, failed = 0;
  jobs.forEach((job, i) => job.then(r => { slots[i] = r; }, () => { failed++; }).finally(() => {
    if (seq !== searchSeq) return;
    left--;
    S.results = merge(slots, q);
    S.searching = left > 0;
    S.searchFailed = failed === jobs.length;
    renderResults();
  }));
}

async function openLibrary(q, signal) {
  const url = 'https://openlibrary.org/search.json?limit=12&fields=key,title,author_name,cover_i,first_publish_year,edition_count&q=' + encodeURIComponent(q);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(res.status);
  return (await res.json()).docs.map(d => ({
    source: 'openlibrary', source_id: d.key, title: d.title,
    author: (d.author_name || []).slice(0, 2).join(', '),
    cover_url: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
    year: d.first_publish_year || '', weight: d.edition_count || 0
  }));
}

async function googleBooks(q, signal) {
  const url = 'https://www.googleapis.com/books/v1/volumes?maxResults=10&printType=books&fields=items(id,volumeInfo(title,authors,publishedDate,imageLinks/thumbnail))&key='
    + encodeURIComponent(CFG.googleBooksKey) + '&q=' + encodeURIComponent(q);
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(res.status);
  return ((await res.json()).items || []).map(v => ({
    source: 'googlebooks', source_id: v.id, title: v.volumeInfo.title,
    author: (v.volumeInfo.authors || []).slice(0, 2).join(', '),
    cover_url: v.volumeInfo.imageLinks?.thumbnail?.replace(/^http:/, 'https:') || null,
    year: (v.volumeInfo.publishedDate || '').slice(0, 4), weight: 0
  }));
}

// One entry per title and author. Entries whose title or author starts with the typed text come first.
function merge(slots, q) {
  const seen = new Map(), nq = norm(q);
  slots.filter(Boolean).flat().forEach(r => {
    if (!r.title) return;
    const k = norm(r.title) + '|' + lastName(r.author);
    const prev = seen.get(k);
    if (!prev) seen.set(k, r);
    else if (!prev.cover_url && r.cover_url) seen.set(k, { ...prev, cover_url: r.cover_url });
  });
  const score = r => (norm(r.title).startsWith(nq) ? 4 : norm(r.title).includes(nq) ? 2 : 0) + (norm(r.author).includes(nq) ? 2 : 0) + (r.cover_url ? 1 : 0);
  return [...seen.values()].map((r, i) => ({ r, i, s: score(r) })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.r).slice(0, 20);
}

/* ---------- Book sheet ---------- */

function draft(from) {
  return { id: uuid(), title: from.title || '', author: from.author || '', cover_url: from.cover_url || null,
    source: from.source || 'manual', source_id: from.source_id || null, shelf: 'tbr', started: null, finished: null,
    rating: null, created_at: new Date().toISOString(), deleted: false };
}

function setShelf(b, shelf) {
  b.shelf = shelf;
  if (shelf === 'reading' && !b.started) b.started = today();
  if (shelf === 'read' && !b.finished) b.finished = today();
}

function commit() { if (S.sheet && !S.sheet.isNew) S.sheet.book = put(S.sheet.book); }

function renderSheet() {
  const el = $('#sheet');
  if (!S.sheet) { el.innerHTML = ''; document.body.style.overflow = ''; return; }
  document.body.style.overflow = 'hidden';
  if (S.sheet.menu) {
    el.innerHTML = `<div class="scrim" data-act="close"><div class="panel menu">
        <div class="grab"></div>
        <p class="who">${esc(S.demo ? 'Demo. Nothing here is saved to an account.' : S.user.email || '')}</p>
        <button class="item" data-act="export">Export CSV</button>
        ${S.demo ? '' : '<button class="item" data-act="signout">Sign out</button>'}
      </div></div>`;
    return;
  }
  const { book: b, isNew } = S.sheet;
  const manual = isNew && b.source === 'manual';
  const dateField = (name, label) => `<div class="field"><label for="f-${name}">${label}</label><div class="v">
      <input id="f-${name}" type="date" data-f="${name}" value="${b[name] || ''}" class="${b[name] ? '' : 'unset'}" max="2100-12-31">
      ${b[name] ? `<button class="x" data-act="cleardate" data-f="${name}" aria-label="Clear ${label.toLowerCase()} date">×</button>` : ''}
    </div></div>`;
  el.innerHTML = `<div class="scrim" data-act="close"><div class="panel">
      <div class="grab"></div>
      <div class="hero">${cover(b, 'lg')}
        <div class="txt">${manual
          ? `<input data-f="title" placeholder="Title" value="${esc(b.title)}"><input data-f="author" placeholder="Author" value="${esc(b.author)}">`
          : `<div class="ti">${esc(b.title)}</div><div class="au">${esc(b.author || '')}</div>`}</div>
      </div>
      <div class="seg">${SHELVES.map(([k, label]) => `<button class="${b.shelf === k ? 'on' : ''}" data-act="setshelf" data-s="${k}">${label}</button>`).join('')}</div>
      ${dateField('started', 'Started')}
      ${dateField('finished', 'Finished')}
      <div class="rate">${stars(b.rating, 'input')}<div class="val">${b.rating ? b.rating.toFixed(1) : ''}</div></div>
      <div class="actions">${isNew
        ? '<button class="link" data-act="close-btn">Cancel</button><button class="btn gold" data-act="add">Add</button>'
        : '<button class="link danger" data-act="remove">Remove</button><button class="btn line" data-act="close-btn">Done</button>'}</div>
    </div></div>`;
}

function closeSheet() { S.sheet = null; renderSheet(); renderMain(); }

/* ---------- Rating input ---------- */

let rating = null;
function ratingAt(el, x) {
  const r = el.getBoundingClientRect();
  return Math.min(5, Math.max(0.5, Math.ceil(((x - r.left) / r.width) * 10) / 2));
}
function paintRating(el, v) {
  $('.fill', el).style.width = (v || 0) * 20 + '%';
  const val = el.parentElement.querySelector('.val'); if (val) val.textContent = v ? v.toFixed(1) : '';
}
document.addEventListener('pointerdown', e => {
  const el = e.target.closest('.stars.input'); if (!el || !S.sheet?.book) return;
  rating = { el, start: S.sheet.book.rating, x: e.clientX, moved: false, v: ratingAt(el, e.clientX) };
  el.setPointerCapture?.(e.pointerId);
  paintRating(el, rating.v);
});
document.addEventListener('pointermove', e => {
  if (!rating) return;
  if (Math.abs(e.clientX - rating.x) > 6) rating.moved = true;
  rating.v = ratingAt(rating.el, e.clientX);
  paintRating(rating.el, rating.v);
});
const endRating = () => {
  if (!rating || !S.sheet?.book) { rating = null; return; }
  // A tap on the current rating clears it.
  S.sheet.book.rating = !rating.moved && rating.v === rating.start ? null : rating.v;
  paintRating(rating.el, S.sheet.book.rating);
  rating = null;
  commit();
};
document.addEventListener('pointerup', endRating);
document.addEventListener('pointercancel', endRating);

/* ---------- Export ---------- */

function exportCsv() {
  const cols = ['title', 'author', 'shelf', 'started', 'finished', 'rating', 'cover_url', 'added'];
  const cell = v => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = live().sort((a, b) => (a.finished || a.started || a.created_at || '').localeCompare(b.finished || b.started || b.created_at || ''))
    .map(b => cols.map(c => cell(c === 'added' ? (b.created_at || '').slice(0, 10) : b[c])).join(','));
  const blob = new Blob(['\ufeff' + [cols.join(','), ...rows].join('\r\n')], { type: 'text/csv' });
  const name = `books-${today()}.csv`;
  const file = new File([blob], name, { type: 'text/csv' });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------- Events ---------- */

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]'); if (!t) return;
  const act = t.dataset.act;
  if (act === 'close') { if (e.target === t) closeSheet(); return; }
  switch (act) {
    case 'signin':
      S.authError = '';
      sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } })
        .then(({ error }) => { if (error) { S.authError = error.message; renderGate(); } });
      break;
    case 'signout': S.sheet = null; renderSheet(); await sb.auth.signOut(); break;
    case 'menu': S.sheet = { menu: true }; renderSheet(); break;
    case 'export': exportCsv(); break;
    case 'view': S.view = t.dataset.v; saveUi(); if (S.view !== 'add') $('#main').innerHTML = ''; renderMain(); window.scrollTo(0, 0); break;
    case 'shelf': S.shelf = t.dataset.s; saveUi(); renderMain(); break;
    case 'sort': S.sort = t.dataset.s; saveUi(); renderMain(); break;
    case 'year': S.year = Number(t.dataset.y); renderMain(); break;
    case 'month': $('#m' + t.dataset.m)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
    case 'open': { const b = byId(t.dataset.id); if (b) { S.sheet = { book: { ...b }, isNew: false }; renderSheet(); } break; }
    case 'pick': S.sheet = { book: draft(S.results[Number(t.dataset.i)]), isNew: true }; renderSheet(); break;
    case 'manual': S.sheet = { book: draft({ title: S.q.trim() }), isNew: true }; renderSheet(); break;
    case 'setshelf': setShelf(S.sheet.book, t.dataset.s); commit(); renderSheet(); break;
    case 'cleardate': S.sheet.book[t.dataset.f] = null; commit(); renderSheet(); break;
    case 'add': {
      const b = S.sheet.book;
      b.title = b.title.trim(); b.author = b.author.trim();
      if (!b.title) { $('#sheet [data-f="title"]')?.focus(); break; }
      put(b);
      S.shelf = b.shelf; S.view = 'library'; S.q = ''; S.results = []; saveUi();
      S.sheet = null; renderSheet(); $('#main').innerHTML = ''; renderMain(); window.scrollTo(0, 0);
      break;
    }
    case 'remove':
      if (confirm('Remove this book?')) { S.sheet.book.deleted = true; commit(); closeSheet(); }
      break;
    case 'close-btn': closeSheet(); break;
  }
});

document.addEventListener('input', e => {
  if (e.target.id === 'q') { onSearchInput(e.target.value); return; }
  const f = e.target.dataset?.f;
  if (f && e.target.type !== 'date' && S.sheet?.book) S.sheet.book[f] = e.target.value;
});
document.addEventListener('change', e => {
  const f = e.target.dataset?.f;
  if (!f || e.target.type !== 'date' || !S.sheet?.book) return;
  S.sheet.book[f] = e.target.value || null;
  commit();
  renderSheet();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && S.sheet) closeSheet();
  if (e.key === 'Enter' && e.target.id === 'q') e.target.blur();
});
addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.user && !S.demo) sync(); });

/* ---------- Start ---------- */

function onSession(session) {
  const u = session?.user || null;
  if (u && S.user && u.id === S.user.id) return;
  if (!u) { S.user = null; S.books = []; S.outbox = {}; renderGate(); return; }
  S.user = { id: u.id, email: u.email };
  loadLocal();
  renderApp();
  sync();
}

function seedDemo() {
  const y = new Date().getFullYear();
  const mk = (title, author, shelf, started, finished, rating) =>
    ({ ...draft({ title, author }), shelf, started, finished, rating, updated_at: new Date().toISOString() });
  S.books = [
    mk('Lonesome Dove', 'Larry McMurtry', 'reading', `${y}-12-20`, null, null),
    mk('Unbearable', 'Irin Carmon', 'read', `${y}-01-01`, `${y}-01-07`, 4),
    mk('Next Time Will Be Our Turn', 'Jesse Q. Sutanto', 'read', `${y}-01-08`, `${y}-01-11`, 3.5),
    mk('One Golden Summer', 'Carley Fortune', 'read', `${y}-01-12`, `${y}-01-16`, 3),
    mk('Hot Desk', 'Laura Dickerman', 'read', `${y}-01-22`, `${y}-01-24`, 4.5),
    mk('The Sisters', 'Jonas Hassen Khemiri', 'read', `${y}-01-25`, `${y}-02-08`, 5),
    mk('Stay with Me', 'Ayobami Adebayo', 'read', `${y}-03-02`, `${y}-03-09`, 4),
    mk('Americanah', 'Chimamanda Ngozi Adichie', 'read', `${y}-06-01`, `${y}-06-14`, 4.5),
    mk('Purple Hibiscus', 'Chimamanda Ngozi Adichie', 'tbr', null, null, null),
    mk('We Should All Be Feminists', 'Chimamanda Ngozi Adichie', 'tbr', null, null, null),
    mk('After the Tall Timber', 'Renata Adler', 'dnf', `${y}-09-03`, null, null)
  ];
  saveLocal();
}

async function start() {
  const ui = store.get('books.ui', {});
  if (ui.shelf) S.shelf = ui.shelf;
  if (ui.sort) S.sort = ui.sort;
  if (ui.view) S.view = ui.view;

  if (S.demo) {
    S.user = { id: 'demo', email: '' };
    loadLocal();
    if (!S.books.length) seedDemo();
    renderApp();
    return;
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

  const params = new URLSearchParams(location.search);
  if (params.get('error_description')) S.authError = params.get('error_description');

  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { flowType: 'pkce' } });
  sb.auth.onAuthStateChange((_event, session) => setTimeout(() => onSession(session), 0));
  const { data } = await sb.auth.getSession();
  if (!data.session && !S.user) renderGate();
  if (location.search && (params.has('code') || params.has('error'))) history.replaceState(null, '', location.pathname);
}

start();
})();
