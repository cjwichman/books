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
  readSort: 'date',      // The Read shelf keeps its own order
  year: new Date().getFullYear(),
  sheet: null,           // { book, isNew } or { menu: true }
  q: '',
  results: [],
  searching: false,
  searchFailed: false,
  authError: '',
  note: ''
};
let sb = null;

/* ---------- Local data ---------- */

const key = name => `books.${name}.${S.user.id}`;
function loadLocal() { S.books = store.get(key('data'), []); S.outbox = store.get(key('outbox'), {}); }
function saveLocal() { store.set(key('data'), S.books); store.set(key('outbox'), S.outbox); }
function saveUi() { store.set('books.ui', { shelf: S.shelf, sort: S.sort, readSort: S.readSort, view: S.view === 'add' ? 'library' : S.view }); }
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
  saveCovers();
  return b;
}

/* ---------- Sync ---------- */

// True only while the server would answer as the person whose library is open.
let syncTimer = 0;
async function signedInAs(id) {
  const { data } = await sb.auth.getSession();
  const yes = !!id && data.session?.user.id === id && S.user?.id === id;
  // The sign-in could not be renewed yet, so the whole sync is tried again shortly.
  clearTimeout(syncTimer);
  if (!yes && S.user && navigator.onLine) syncTimer = setTimeout(sync, 10000);
  return yes;
}

let flushing = false;
async function flush() {
  if (!sb || !S.user || flushing || !navigator.onLine) return;
  const ids = Object.keys(S.outbox);
  if (!ids.length) return;
  flushing = true;
  const owner = S.user.id;
  try {
    if (!await signedInAs(owner)) { flushing = false; return; }
    const rows = ids.map(byId).filter(Boolean).map(b => Object.fromEntries(FIELDS.map(f => [f, b[f] ?? null])));
    rows.forEach(r => { r.deleted = !!r.deleted; });
    const { error } = await sb.from('books').upsert(rows);
    if (!error && S.user?.id === owner) {
      rows.forEach(r => { if (S.outbox[r.id] === r.updated_at) delete S.outbox[r.id]; });
      ids.filter(id => !byId(id)).forEach(id => delete S.outbox[id]);
      saveLocal();
    }
  } catch { /* offline, retried on the next trigger */ }
  flushing = false;
  renderDot();
  if (S.user && Object.keys(S.outbox).length && navigator.onLine) setTimeout(flush, 4000);
}

async function pull() {
  if (!sb || !S.user || !navigator.onLine) return;
  const owner = S.user.id;
  try {
    if (!await signedInAs(owner)) return;
    const remote = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('books').select(FIELDS.join(',')).range(from, from + 999);
      if (error) return;
      remote.push(...data);
      if (data.length < 1000) break;
    }
    // Removed books stay on the server as marked rows, so an empty answer for a library that has synced is a fault.
    if (S.user?.id !== owner || (!remote.length && S.books.some(b => !S.outbox[b.id]))) return;
    const local = new Map(S.books.map(b => [b.id, b]));
    const seen = new Set();
    const merged = remote.map(r => { seen.add(r.id); return S.outbox[r.id] ? local.get(r.id) : normalizeRow(r); });
    S.books.forEach(b => { if (!seen.has(b.id) && S.outbox[b.id]) merged.push(b); });
    S.books = merged;
    saveLocal();
    renderMain();
    saveCovers();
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
// Years other than the given one are written out.
function range(b, year = new Date().getFullYear()) {
  const one = d => shortDate(d, parts(d)[0] !== year);
  if (!b.started || !b.finished) return b.finished || b.started ? one(b.finished || b.started) : '';
  const sameYear = parts(b.started)[0] === parts(b.finished)[0];
  return `${sameYear ? shortDate(b.started) : one(b.started)} – ${one(b.finished)}`;
}
const lastName = a => { const first = String(a || '').split(',')[0].trim().split(/\s+/); return norm(first[first.length - 1] + ' ' + first.slice(0, -1).join(' ')); };
const titleKey = t => norm(t).replace(/^(the|a|an) /, '');
function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return [150, 165, 42, 28, 190, 120, 12][h % 7]; }

function cover(b, cls = '') {
  const img = b.cover_url ? `<img data-src="${esc(b.cover_url)}" alt="">` : '';
  return `<div class="cover ${cls}" style="--h:${hue(b.title)}"><span>${esc(b.title)}</span>${img}</div>`;
}
const COVER_CACHE = 'books-covers-v1';   // Also named in sw.js.

// Lists are redrawn as text, so images already on screen are kept here and put back instead of being loaded again.
const images = new Map();
function newImage(src, lazy) {
  const img = new Image();
  img.alt = '';
  if (lazy) img.loading = 'lazy'; else img.decoding = 'sync';
  img.onerror = () => {
    images.delete(src);
    img.remove();
    // A failed download may have been saved. Dropping it lets the next visit try again.
    if (navigator.onLine) window.caches?.open(COVER_CACHE).then(c => c.delete(src)).catch(() => {});
  };
  img.src = src;
  return img;
}
function showCovers(root) {
  root.querySelectorAll('img[data-src]').forEach((slot, i) => {
    const src = slot.dataset.src;
    let img = images.get(src);
    if (!img || img.isConnected) {
      img = newImage(src, i > 11);
      if (!images.has(src)) images.set(src, img);
    }
    slot.replaceWith(img);
  });
  if (images.size > 600) for (const [src, img] of images) if (!img.isConnected) images.delete(src);
}

// Loads the covers for the first screen before it is drawn, waiting only briefly.
function firstCovers() {
  const list = S.view === 'library' ? libraryBooks().slice(0, 10).filter(b => b.cover_url) : [];
  const ready = list.map(b => {
    const img = newImage(b.cover_url);
    images.set(b.cover_url, img);
    return img.decode().catch(() => {});
  });
  return Promise.race([Promise.all(ready), new Promise(ok => setTimeout(ok, 250))]);
}

// Saves the covers of library books on the device, where sw.js finds them, and drops those no longer needed.
let coverTimer = 0;
function saveCovers() {
  if (!window.caches || S.demo) return;
  clearTimeout(coverTimer);
  coverTimer = setTimeout(async () => {
    try {
      const cache = await caches.open(COVER_CACHE);
      const want = new Set(live().map(b => b.cover_url || '').filter(u => /^https:\/\/(covers\.openlibrary\.org|books\.google\.com)\//.test(u)));
      const have = new Set((await cache.keys()).map(r => r.url));
      await Promise.all([...have].filter(u => !want.has(u)).map(u => cache.delete(u)));
      const missing = [...want].filter(u => !have.has(u));
      if (!missing.length) return;
      const saved = await Promise.all([...have].map(u => cache.match(u)));
      let blind = 100 - saved.filter(res => res?.type === 'opaque').length;
      const next = async () => {
        for (let u; navigator.onLine && (u = missing.shift());) {
          let res = await fetch(u).catch(() => null);
          // Without permission to read the image it can still be stored, but Chrome counts several MB for each one.
          if (!res && blind-- > 0) res = await fetch(u, { mode: 'no-cors' }).catch(() => null);
          if (res && (res.ok || res.type === 'opaque')) await cache.put(u, res);
        }
      };
      await Promise.all([next(), next(), next(), next()]);
    } catch { /* storage full or blocked, covers load from the network */ }
  }, 1000);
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
        <button class="icon-btn" data-act="theme" aria-label="Switch between light and dark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8.2"/><path d="M12 3.8a8.2 8.2 0 0 1 0 16.4z" fill="currentColor"/></svg></button>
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
  if (S.view === 'library') { main.innerHTML = libraryHtml(); showCovers(main); }
  else if (S.view === 'year') { main.innerHTML = yearHtml(); showCovers(main); }
  else if (!$('#q')) { main.innerHTML = addHtml(); renderResults(); setTimeout(() => $('#q')?.focus(), 50); }
  else renderResults();
}

/* ---------- Library ---------- */

const sortKey = () => S.shelf === 'read' ? 'readSort' : 'sort';
function libraryBooks() {
  const sort = S[sortKey()];
  const k = sort === 'author' ? b => lastName(b.author) + ' ' + titleKey(b.title) : b => titleKey(b.title);
  return live().filter(b => S.shelf === 'all' || b.shelf === S.shelf)
    .sort((a, b) => (sort === 'date' ? (b.finished || '').localeCompare(a.finished || '') : 0) || k(a).localeCompare(k(b)));
}

function libraryHtml() {
  const all = live();
  const count = s => all.filter(b => b.shelf === s).length;
  const chips = SHELVES.map(([k, label]) => `<button class="chip ${S.shelf === k ? 'on' : ''}" data-act="shelf" data-s="${k}">${label}<b>${count(k)}</b></button>`).join('')
    + `<button class="chip ${S.shelf === 'all' ? 'on' : ''}" data-act="shelf" data-s="all">All<b>${all.length}</b></button>`;
  const list = libraryBooks();
  const orders = [['author', 'Author'], ['title', 'Title']];
  if (S.shelf === 'read') orders.unshift(['date', 'Date']);
  const sort = `<div class="sortrow">${orders.map(([k, label]) =>
    `<button class="${S[sortKey()] === k ? 'on' : ''}" data-act="sort" data-s="${k}">${label}</button>`).join('')}</div>`;
  return `<div class="bar">${chips}</div>${list.length > 1 ? sort : ''}
    ${list.length ? list.map(b => bookRow(b)).join('') : '<p class="empty">Nothing here yet</p>'}`;
}

function bookRow(b, detail, tagged = S.view === 'library' && S.shelf === 'all') {
  const d = detail ?? [b.rating ? stars(b.rating) : '', b.shelf !== 'dnf' ? esc(range(b)) : ''].filter(Boolean).join('');
  // Lists that mix shelves say which shelf a book is on.
  const tag = tagged ? `<span class="tag">${SHELVES.find(([k]) => k === b.shelf)?.[1] || ''}</span>` : '';
  return `<button class="row" data-act="open" data-id="${b.id}">
      ${cover(b)}
      <div class="meta"><div class="t">${esc(b.title)}</div><div class="a">${esc(b.author || '')}</div>${d ? `<div class="d">${d}</div>` : ''}</div>
      ${tag}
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
      ${m.map(b => bookRow(b, `${b.rating ? stars(b.rating) : ''}<span>${esc(range(b, S.year))}</span>`)).join('')}`).join('');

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
    <div id="own"></div>
    <div id="wait" class="wait" role="img" aria-label="Searching" hidden><i></i><i></i><i></i></div>
    <div id="results"></div>`;
}

// A redraw waits while a finger or mouse button is down on the list, so the tap lands on the row it began on.
let pressing = false, redraw = false;
function renderResults() {
  const el = $('#results'); if (!el) return;
  if (pressing) { redraw = true; return; }
  const q = S.q.trim();
  // The dots live outside the results, so redrawing on each keystroke does not restart them.
  $('#wait').hidden = q.length < 2 || !S.searching || S.results.length > 0;
  const own = q.length < 2 ? [] : ownMatches(q);
  $('#own').innerHTML = own.map(b => bookRow(b, undefined, true)).join('');
  showCovers($('#own'));
  if (q.length < 2) { el.innerHTML = ''; return; }
  const keyOf = b => norm(b.title) + '|' + lastName(b.author);
  const have = new Map(live().map(b => [keyOf(b), b])), listed = new Set(own.map(keyOf));
  const rows = S.results.map((r, i) => {
    if (listed.has(keyOf(r))) return '';
    const mine = have.get(keyOf(r));
    return `<button class="row" data-act="${mine ? 'open' : 'pick'}" data-id="${mine ? mine.id : ''}" data-i="${i}">
        ${cover(r)}
        <div class="meta"><div class="t">${esc(r.title)}</div><div class="a">${esc([r.author, r.year].filter(Boolean).join(' · '))}</div></div>
        ${mine ? '<span class="have">In library</span>' : ''}
      </button>`;
  }).join('');
  const state = !S.searching && !S.results.length && (S.searchFailed || !own.length) ? `<p class="hint">${S.searchFailed ? 'Search is unavailable' : 'No matches'}</p>` : '';
  const none = !S.searching && !S.results.length && !own.length;
  el.innerHTML = rows + state + `<button class="${none ? 'btn gold by-hand' : 'manual'}" data-act="manual">Add “${esc(q)}” by hand</button>`;
  showCovers(el);
}

// "Title by Author" fills both fields, unless "by" may belong to the title.
function manualFields(q) {
  const m = q.match(/^(.+)\s+by\s+(\S+(?:\s+\S+){1,3})$/i);
  return m ? { title: m[1], author: m[2] } : { title: q };
}

let searchTimer = 0, searchSeq = 0, searchCtl = null;
function onSearchInput(v) {
  S.q = v;
  clearTimeout(searchTimer);
  if (v.trim().length < 2) { searchSeq++; S.results = []; S.searching = false; renderResults(); return; }
  S.searching = true;
  // Books already fetched for earlier keystrokes are matched right away.
  const known = merge([], v).rows;
  if (known.length) S.results = known;
  renderResults();
  searchTimer = setTimeout(runSearch, 260);
}

// Open Library and Google Books are asked together, and whichever answers first is shown.
const HOLD = 1200;       // Results that match only loosely wait this long for better ones.
const SETTLE = 2000;     // Rows then keep their places and new ones go below, unless a far better match arrives. Touching the list settles it at once.
const STALL = 2500;      // Open Library is considered stalled when nothing has arrived after this long.
let stallTimer = 0, holdTimer = 0, googleOff = false, touched = false;
function runSearch() {
  const q = S.q.trim(), seq = ++searchSeq;
  searchCtl?.abort();
  searchCtl = new AbortController();
  clearTimeout(stallTimer);
  clearTimeout(holdTimer);
  touched = false;
  const signal = searchCtl.signal, slots = [], began = Date.now();
  let left = 0, failed = 0, answered = false, firstShown = 0;
  const show = () => {
    const found = merge(slots, q);
    const ready = found.exact || !left || Date.now() - began >= HOLD;
    if (ready && (found.rows.length || !left)) {
      S.results = firstShown ? arrange(S.results, found.rows, touched || (Date.now() - firstShown > SETTLE && found.rows[0]?.rank < S.results[0]?.rank + 8)) : found.rows;
      if (found.rows.length) firstShown ||= Date.now();
    }
    S.searching = left > 0;
    S.searchFailed = failed > 0;
    renderResults();
  };
  const ask = (job, google) => {
    left++;
    job.then(r => { slots.push(r); if (!google) answered = true; }, () => { if (!google) failed++; }).finally(() => {
      if (seq !== searchSeq) return;
      left--;
      show();
    });
  };
  const jobs = queries(q);
  if (!jobs.length) { show(); return; }
  jobs.forEach(x => ask(openLibrary(x, signal)));
  if (CFG.googleBooksKey && q.length > 3) {
    ask(googleBooks(q, signal), true);
    // The plain Google search can miss a title made of common words, so after a stall the title is searched as typed.
    stallTimer = setTimeout(() => { if (seq === searchSeq && !answered) ask(googleBooks(`intitle:"${q.replace(/"/g, '')}"`, signal), true); }, STALL);
  }
  holdTimer = setTimeout(() => { if (seq === searchSeq && left && !firstShown) show(); }, HOLD);
}

// Fits newly arrived results into the list on screen. A cover already showing is kept, so images do not change.
function arrange(shown, rows, settled) {
  const old = new Map(shown.map(r => [r.key, r]));
  if (!settled) return rows.map(r => old.get(r.key)?.cover_url ? { ...r, cover_url: old.get(r.key).cover_url } : r);
  return [...shown, ...rows.filter(r => !shown.some(x => x.key === r.key || sameBook(x, r)))].slice(0, 30);
}

// Splits the typed text into words. "Title by Author" also yields the two sides.
function parseQuery(q) {
  const words = q.toLowerCase().normalize('NFC').replace(/['’]/g, '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  while (words.length > 1 && words[words.length - 1] === 'by') words.pop();
  const at = words.lastIndexOf('by');
  return at < 0 || words.length < 2 ? { words } : { words, title: words.slice(0, at), author: words.slice(at + 1) };
}

// Exact phrase, plus spellings with neighboring words joined ("understory") or a long word split ("under story").
function phrases(words) {
  const out = [words.join(' ')];
  if (words.length <= 5) words.slice(1).forEach((w, i) => out.push([...words.slice(0, i), words[i] + w, ...words.slice(i + 2)].join(' ')));
  if (words.length <= 2) words.forEach((w, i) => {
    for (let c = 3; w.length >= 7 && c <= w.length - 3; c++) out.push([...words.slice(0, i), w.slice(0, c), w.slice(c), ...words.slice(i + 1)].join(' '));
  });
  return out.map((p, i) => `"${p}"${i ? '' : '^5'}`).join(' OR ');
}

// Every word, with the last also matched as a prefix because it is usually unfinished while typing.
// Minor words are left out because they slow Open Library down. Exact words are covered by the phrase query.
function allWords(words) {
  const major = words.filter(w => !MINOR.has(w));
  const list = major.length ? major : words;
  const last = words[words.length - 1];
  return '(' + list.map((w, i) => i === list.length - 1 && w === last && w.length > 1 ? w + '*' : w).join(' AND ') + ')';
}

// Open Library queries for the typed text. One is sorted by date, since new books rank low by popularity.
function queries(q) {
  const { words, title, author } = parseQuery(q);
  if (!words.length) return [];
  // A single trailing letter is too broad to search for. The words before it are searched, and merge() applies the letter.
  if (!title && words.length > 1 && words[words.length - 1].length === 1) {
    const rest = allWords(words.slice(0, -1)).replace('*', '');
    return [`title:"${words.join(' ')}"`, `title:${rest}`, `author:${rest}`];
  }
  if (title && !title.length) return [`author:${allWords(author)}`];
  const out = [`title:(${phrases(words)})`, `title:${allWords(words)}`];
  if (words.length > 1 && !title) out.push({ q: out[1], sort: 'new' });
  if (title) return [...out, `title:(${phrases(title)}) AND author:${allWords(author)}`];
  out.push(`author:${allWords(words)}`);
  // The general search also covers authors' alternative names.
  if (words.length === 1) return [...out, words[0]];
  const pairs = [];
  for (let n = 1; n <= 2 && n < words.length; n++) {
    pairs.push(`(title:(${phrases(words.slice(0, -n))}) AND author:${allWords(words.slice(-n))})`);
    pairs.push(`(author:(${words.slice(0, n).join(' AND ')}) AND title:(${phrases(words.slice(n))} OR ${allWords(words.slice(n))}))`);
  }
  return [...out, pairs.join(' OR ')];
}

const searchCache = new Map();
async function openLibrary(query, signal) {
  const { q, sort = '' } = query.q ? query : { q: query };
  const id = sort + q;
  if (searchCache.has(id)) return searchCache.get(id);
  const url = 'https://openlibrary.org/search.json?lang=en&fields=key,title,author_name,cover_i,first_publish_year,edition_count,readinglog_count'
    // Edition titles make prefix searches time out, so only the others ask for them.
    + (q.includes('*') ? '&limit=100' : ',editions,editions.title&limit=30') + (sort && '&sort=' + sort) + '&q=' + encodeURIComponent(q);
  const get = async () => {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(res.status);
    return res.json();
  };
  // Quick failures are usually momentary, so they get one more try. Slow ones are timeouts on their side.
  const began = Date.now();
  const data = await get().catch(err => {
    if (signal.aborted || Date.now() - began > 3000) throw err;
    return new Promise(ok => setTimeout(ok, 500)).then(get);
  });
  const rows = data.docs.map(d => {
    // Works first published in another script carry that title. The matching edition has the English one.
    const edition = d.editions?.docs?.[0]?.title;
    return {
      source: 'openlibrary', source_id: d.key, title: edition && !norm(d.title) ? edition : d.title,
      author: (d.author_name || []).slice(0, 2).join(', '), authors: (d.author_name || []).join(' '),
      cover_url: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
      year: d.first_publish_year || '', weight: (d.edition_count || 0) + (d.readinglog_count || 0)
    };
  });
  if (searchCache.size >= 30) searchCache.delete(searchCache.keys().next().value);
  searchCache.set(id, rows);
  return rows;
}

// Counts one request to Google Books against this device's daily limit. False once the limit is reached.
function countGoogle() {
  const day = today(), used = store.get('books.google', {}), n = used.day === day ? used.n : 0;
  if (n >= (CFG.googleDailyLimit ?? 200)) return false;
  store.set('books.google', { day, n: n + 1 });
  return true;
}

async function googleBooks(q, signal) {
  const id = 'google ' + q;
  if (searchCache.has(id)) return searchCache.get(id);
  if (googleOff || !countGoogle()) throw new Error('Google Books is off');
  const url = 'https://www.googleapis.com/books/v1/volumes?maxResults=20&printType=books&fields=items(id,volumeInfo(title,authors,publishedDate,imageLinks/thumbnail))&key='
    + encodeURIComponent(CFG.googleBooksKey) + '&q=' + encodeURIComponent(q);
  const ctl = new AbortController(), stop = () => ctl.abort();
  signal.addEventListener('abort', stop);
  const limit = setTimeout(stop, 5000);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    // A refused key or a used-up quota will not recover soon, so this visit does without Google Books.
    if (res.status === 403 || res.status === 429) googleOff = true;
    if (!res.ok) throw new Error(res.status);
    const rows = ((await res.json()).items || []).map((v, i) => ({
      source: 'googlebooks', source_id: v.id,
      title: (v.volumeInfo.title || '').replace(/\s*[:(-]\s*(an? (novel|memoir|gma book club pick|read with jenna pick)|[^:(]*book club[^:(]*)\)?$/i, ''),
      author: (v.volumeInfo.authors || []).slice(0, 2).join(', '), authors: (v.volumeInfo.authors || []).join(' '),
      cover_url: v.volumeInfo.imageLinks?.thumbnail?.replace(/^http:/, 'https:').replace('&edge=curl', '') || null,
      year: (v.volumeInfo.publishedDate || '').slice(0, 4), weight: 20 - i
    }));
    if (searchCache.size >= 30) searchCache.delete(searchCache.keys().next().value);
    searchCache.set(id, rows);
    return rows;
  } finally {
    clearTimeout(limit);
    signal.removeEventListener('abort', stop);
  }
}

const MINOR = new Set(['a', 'an', 'and', 'by', 'in', 'of', 'the', 'to']);
const tokens = s => norm(String(s || '').replace(/['’]/g, '')).split(' ').filter(Boolean);
const pairsOf = w => w.slice(1).map((x, i) => w[i] + x);

// True when two words differ by a typing slip: one letter in a word of four to six, two in a longer one.
// Swapped neighbors count as one.
function nearly(a, b) {
  const most = a.length < 4 ? 0 : a.length < 7 ? 1 : 2;
  if (!most || Math.abs(a.length - b.length) > most) return false;
  let before = [], row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    before = row;
    row = next;
  }
  return row[b.length] <= most;
}

// Compares each typed word with the title and author together. Returns the share of words found and a rank.
function rate(r, words, now) {
  r.words ||= [tokens(r.title), tokens(r.authors ?? r.author)];
  const [title, author] = r.words;
  const titleJoined = pairsOf(title), typedJoined = pairsOf(words);
  const hit = (list, w) => list.includes(w) ? 1 : list.some(x => x.startsWith(w)) ? (w === words[words.length - 1] ? 0.9 : 0.7)
    : r.source === 'googlebooks' && list.some(x => nearly(w, x)) ? 0.6 : 0;
  const inTitle = words.map((w, i) => Math.max(hit(title, w), hit(titleJoined, w),
    ...[typedJoined[i - 1], typedJoined[i]].map(j => j && title.includes(j) ? 1 : 0)));
  const inAuthor = words.map(w => hit(author, w));
  const major = words.map((w, i) => i).filter(i => !MINOR.has(words[i]));
  const need = major.length ? major : words.map((w, i) => i);
  // An author stored in another script cannot be compared, so a match made by Open Library for this search is accepted.
  const foreign = now && r.author && !author.length;
  const found = need.filter(i => inTitle[i] || inAuthor[i] || foreign).length / need.length;
  const strength = need.reduce((sum, i) => sum + Math.max(inTitle[i], inAuthor[i], foreign ? 0.7 : 0), 0) / need.length;
  const typed = words.join('');
  const covered = title.filter((t, i) => words.some(w => t.startsWith(w) || (r.source === 'googlebooks' && nearly(w, t))) || typedJoined.includes(t)
    || words.includes(titleJoined[i]) || words.includes(titleJoined[i - 1])).length / (title.length || 1);
  const whole = title.join('').replace(/^the/, '');
  const exact = whole && typed.replace(/^the/, '').startsWith(whole) ? 4 : 0;
  const asTyped = words.join(' ').startsWith(title.join(' ')) ? 4 : 0;
  const bare = w => w.join(' ').replace(/^(the|a|an) /, '');
  const inOrder = bare(title).startsWith(bare(words)) ? 8 : (' ' + bare(title)).includes(' ' + bare(words)) ? 4 : 0;
  // Google Books gives the year of an edition, which says nothing about how new the book is.
  const recent = r.source !== 'googlebooks' && Number(r.year) >= new Date().getFullYear() - 1 ? 2 : 0;
  const all = list => need.every(i => list[i]);
  return { found, byAuthor: all(inAuthor), inName: all(inTitle),
    typo: need.some(i => Math.max(inTitle[i], inAuthor[i], foreign ? 0.7 : 0) === 0.6), rank: strength * 10 + covered * 6 + exact + asTyped + inOrder + recent + Math.log10(1 + r.weight) * 5 + (r.cover_url ? 1 : 0) };
}

function typedWords(q) {
  const all = parseQuery(q).words.map(w => norm(w)).filter(Boolean);
  return all.length > 1 ? all.filter(w => w !== 'by') : all;
}

// Books already in the library that contain every typed word, best match first.
function ownMatches(q) {
  const words = typedWords(q);
  if (!words.length) return [];
  return live().map(b => ({ b, ...rate({ title: b.title, author: b.author, weight: 0 }, words) }))
    .filter(x => x.found === 1).sort((a, b) => b.rank - a.rank).slice(0, 10).map(x => x.b);
}

const mainTitle = r => norm(r.title.split(/[:(]/)[0]);
// The same main title, with a shared author name or no author given.
function sameBook(a, b) {
  if (mainTitle(a) !== mainTitle(b)) return false;
  const x = tokens(a.authors ?? a.author), y = tokens(b.authors ?? b.author);
  return !x.length || !y.length || x.some(w => w.length > 2 && y.includes(w));
}

const GUIDE = /\b(study guide|reading guide|summary|summaries|sparknotes|cliffsnotes|supersummary|bookrags|instaread|workbook|lesson plans?|book analysis|analysis of)\b/;
function isGuide(r, words) {
  const m = norm(r.title + ' ' + r.author).match(GUIDE);
  return !!m && !words.some(w => w.length > 3 && m[0].includes(w));
}

// True when the typed text is more likely an author than a title, judged by how widely read the books on each side are.
// A single word is often both, as in "james", so the author must be far ahead.
function meansAuthor(rated, words) {
  // Titles often contain words such as "in" or "the". Names do not.
  if (words.some(w => MINOR.has(w))) return false;
  const by = rated.filter(x => x.byAuthor), about = rated.filter(x => x.inName && !x.byAuthor);
  const known = [...by, ...about].some(x => x.r.source === 'openlibrary');
  const most = list => Math.max(0, ...list.filter(x => !known || x.r.source === 'openlibrary').map(x => x.r.weight));
  return by.length > 1 && about.length > 0 && most(by) > most(about) * (words.length > 1 ? 1 : 20);
}

// One entry per title and author, best match first. Books fetched for earlier searches count when they contain every
// typed word. Partial matches come only from this search, and only when nothing contains every typed word, in which
// case exact is false. The same holds when every match rests on a corrected spelling.
function merge(slots, q) {
  const seen = new Map();
  const fresh = slots.filter(Boolean).flat(), current = new Set();
  const pool = [...searchCache.values()].flat(), keyOf = r => r.key ||= norm(r.title) + '|' + lastName(r.author);
  // The same work can arrive with and without its English title. The English one is used.
  const english = new Map();
  [...fresh, ...pool].forEach(r => { if (!keyOf(r).startsWith('|')) english.set(r.source_id, r); });
  const add = (row, now) => {
    if (!row.title) return;
    const r = keyOf(row).startsWith('|') && english.get(row.source_id) || row, k = r.key;
    if (now) current.add(k);
    const prev = seen.get(k);
    if (!prev) seen.set(k, r);
    else {
      // Open Library gives the first year of publication, so its entry is preferred.
      const [a, b] = prev.source === 'googlebooks' && r.source !== 'googlebooks' ? [r, prev] : [prev, r];
      seen.set(k, { ...a, cover_url: a.cover_url || b.cover_url, weight: Math.max(a.weight, b.weight) });
    }
  };
  fresh.forEach(r => add(r, true));
  pool.forEach(r => add(r, false));
  const words = typedWords(q);
  if (!words.length) return { rows: fresh.slice(0, 20), exact: true };
  const rated = [...seen.values()].map(r => ({ r, ...rate(r, words, current.has(r.key)) }));
  const full = rated.filter(x => x.found === 1);
  const kept = full.length ? full : rated.filter(x => x.found >= 0.5 && current.has(x.r.key));
  const author = meansAuthor(kept, words);
  kept.forEach(x => {
    if (author && x.inName && !x.byAuthor) x.rank -= 25;
    if (isGuide(x.r, words)) x.rank -= 20;
    if (x.typo) x.rank -= 6;
  });
  const rows = kept.sort((a, b) => b.rank - a.rank).map(x => x.r);
  // Google Books lists many editions, and entries without an author are usually repeats. Both give way to a fuller entry.
  const minor = r => r.source === 'googlebooks' || !r.author, once = [];
  const fuller = rows.filter(r => !minor(r));
  rows.forEach(r => { if (!minor(r) || ![...fuller, ...once].some(x => sameBook(x, r) && (x.author || !r.author))) once.push(r); });
  rated.forEach(x => { x.r.rank = x.rank; });
  return { rows: once.slice(0, 20), exact: full.some(x => !x.typo) };
}

/* ---------- Book sheet ---------- */

function draft(from) {
  return { id: uuid(), title: from.title || '', author: from.author || '', cover_url: from.cover_url || null,
    source: from.source || 'manual', source_id: from.source_id || null, shelf: 'tbr', started: null, finished: null,
    rating: null, created_at: new Date().toISOString(), deleted: false };
}

// Dates filled in by a shelf button are noted on the sheet, so a mistaken tap can be undone by tapping another shelf.
function setShelf(b, shelf) {
  const auto = S.sheet.auto || {};
  for (const f of ['started', 'finished']) if (auto[f] && auto[f] === b[f]) b[f] = null;
  if ((shelf === 'tbr' || shelf === 'reading') && b.finished === today()) b.finished = null;
  if (shelf === 'tbr' && b.started === today()) b.started = null;
  S.sheet.auto = {};
  S.sheet.moved = null;
  b.shelf = shelf;
  if (shelf === 'reading' && !b.started) S.sheet.auto.started = b.started = today();
  if (shelf === 'read' && (!b.finished || b.finished > today())) S.sheet.auto.finished = b.finished = today();
}

// Takes the date waiting in S.sheet.pending. While a date is still being typed or scrolled (final is false), one that
// makes no sense yet is left waiting. At the end such a date is turned down and the earlier one comes back.
// A finish date means the book was read, and a start date means reading has begun. DNF is left alone.
function settleDate(final) {
  const sheet = S.sheet, p = sheet?.pending;
  if (!p) return;
  const b = sheet.book, auto = sheet.auto ||= {};
  let { started, finished } = { ...b, [p.f]: p.v };
  if (p.f === 'finished' && started && finished < started && auto.started === started) started = null;
  const problem = p.v < '1900' ? 'Not a valid date' : p.v > today() ? 'That date is in the future'
    : started && finished && finished < started ? 'Finished is before started' : '';
  if (problem && !final) return;
  sheet.pending = null;
  sheet.problem = problem;
  if (problem) sheet.problemAt = Date.now();
  if (!problem) {
    b.started = started;
    b.finished = finished;
    delete auto[p.f];
    const from = b.shelf;
    if (p.f === 'finished' && (from === 'tbr' || from === 'reading')) b.shelf = 'read';
    if (p.f === 'started' && from === 'tbr') b.shelf = 'reading';
    if (b.shelf !== from) (sheet.moved ||= {})[p.f] = { from, to: b.shelf };
    commit();
  }
  refreshSheet();
}

// True when the tap that is being handled has just had a date turned down. The sheet then stays open to show why.
function justTurnedDown() {
  settleDate(true);
  return !!S.sheet?.problem && Date.now() - S.sheet.problemAt < 600;
}

// Clearing a date undoes the move that the date caused.
function clearDate(f) {
  const sheet = S.sheet, { book: b, moved } = sheet;
  b[f] = null;
  sheet.pending = null;
  sheet.problem = '';
  if (moved?.[f]?.to === b.shelf) b.shelf = moved[f].from;
  if (moved) delete moved[f];
  commit();
  refreshSheet();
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
        ${CFG.feedbackUrl ? '<button class="item" data-act="feedback">Send feedback</button>' : ''}
        ${S.demo ? '' : '<button class="item" data-act="signout">Sign out</button>'}
      </div></div>`;
    return;
  }
  if (S.sheet.feedback) {
    el.innerHTML = `<div class="scrim" data-act="close"><div class="panel">
        <div class="grab"></div>
        <textarea id="note" aria-label="Feedback" placeholder="Feedback" maxlength="5000">${esc(S.note)}</textarea>
        ${S.user.email ? `<p class="from">From ${esc(S.user.email)}</p>` : ''}
        <p class="status" role="status"></p>
        <div class="actions"><button class="link" data-act="close-btn">Cancel</button><button class="btn gold" data-act="sendfeedback">Send</button></div>
      </div></div>`;
    $('#note').focus();
    return;
  }
  const { book: b, isNew } = S.sheet;
  const manual = isNew && b.source === 'manual';
  const dateField = (name, label) => `<div class="field"><label for="f-${name}">${label}</label><div class="v">
      <input id="f-${name}" type="date" data-f="${name}" value="${b[name] || ''}" class="${b[name] ? '' : 'unset'}" max="${today()}">
      <button class="x" data-act="cleardate" data-f="${name}" aria-label="Clear ${label.toLowerCase()} date" ${b[name] ? '' : 'hidden'}>×</button>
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
      <p class="date-err" role="status"></p>
      <div class="rate">${stars(b.rating, 'input')}<div class="val">${b.rating ? b.rating.toFixed(1) : ''}</div></div>
      <div class="actions">${isNew
        ? '<button class="link" data-act="close-btn">Cancel</button><button class="btn gold" data-act="add">Add</button>'
        : '<button class="link danger" data-act="remove">Remove</button><button class="btn line" data-act="close-btn">Done</button>'}</div>
    </div></div>`;
  showCovers(el);
}

// Updates the open sheet in place, so the entry animation does not replay and a date picker in use stays open.
function refreshSheet() {
  const b = S.sheet.book;
  document.querySelectorAll('#sheet .seg button').forEach(el => el.classList.toggle('on', el.dataset.s === b.shelf));
  document.querySelectorAll('#sheet input[type=date]').forEach(el => {
    const v = b[el.dataset.f] || '';
    if (el.value !== v) el.value = v;
    el.classList.toggle('unset', !v);
    el.nextElementSibling.hidden = !v;
  });
  $('#sheet .date-err').textContent = S.sheet.problem || '';
}

// An open sheet has its own history entry, so Back closes the sheet instead of leaving the app.
let stepping = false;
function openSheet(sheet) {
  S.sheet = sheet;
  renderSheet();
  if (!stepping && !history.state?.sheet) history.pushState({ sheet: true }, '');
}
function dropSheet() {
  settleDate(true);
  S.sheet = null;
  renderSheet();
  if (!stepping && history.state?.sheet) { stepping = true; history.back(); }
}
function closeSheet() { dropSheet(); renderMain(); }
addEventListener('popstate', () => {
  if (stepping) {
    stepping = false;
    if (S.sheet) history.pushState({ sheet: true }, '');
  } else if (S.sheet && !history.state?.sheet) closeSheet();
});

/* ---------- Feedback ---------- */

async function sendFeedback(button) {
  const message = S.note.trim(), sheet = S.sheet;
  if (!message) { $('#note').focus(); return; }
  const say = text => { if (S.sheet === sheet) $('#sheet .status').textContent = text; };
  button.disabled = true;
  say('Sending');
  try {
    const res = await fetch(CFG.feedbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ...(S.user.email && { email: S.user.email }), message, subject: 'Books feedback' })
    });
    if (!res.ok) throw new Error(res.status);
    if (S.note.trim() === message) S.note = '';
    say('Sent');
    setTimeout(() => { if (S.sheet === sheet) closeSheet(); }, 900);
  } catch {
    say('Not sent. Try again.');
    button.disabled = false;
  }
}

/* ---------- Light and dark ---------- */

// Choosing the system's own setting clears the stored choice, so the app follows the system again.
function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  const system = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  if (next === system) localStorage.removeItem('books.theme'); else store.set('books.theme', next);
  window.applyTheme();
}

/* ---------- On-screen keyboard ---------- */

// The visible area shrinks when the keyboard opens. Showing the bar again waits for the keyboard to finish closing.
let keyboardTimer = 0;
const fullHeight = {};
function checkKeyboard() {
  const vv = window.visualViewport; if (!vv) return;
  const width = Math.round(vv.width * vv.scale), height = vv.height * vv.scale;
  fullHeight[width] = Math.max(fullHeight[width] || 0, height, innerHeight);
  const typing = document.activeElement?.matches('input:not([type=date]), textarea');
  const open = typing && fullHeight[width] - height > 150;
  clearTimeout(keyboardTimer);
  if (open) document.body.classList.add('keyboard');
  else keyboardTimer = setTimeout(() => document.body.classList.remove('keyboard'), 250);
}
window.visualViewport?.addEventListener('resize', checkKeyboard);
document.addEventListener('focusin', checkKeyboard);
document.addEventListener('focusout', () => setTimeout(checkKeyboard, 0));
checkKeyboard();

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
document.addEventListener('pointerdown', e => { if (e.target.closest('#results .row')) pressing = touched = true; });
['pointerup', 'pointercancel'].forEach(type => document.addEventListener(type, () => {
  if (!pressing) return;
  // The click that follows is handled first.
  setTimeout(() => { pressing = false; if (redraw) { redraw = false; renderResults(); } }, 60);
}));
document.addEventListener('pointerdown', e => {
  const el = e.target.closest('.stars.input'); if (!el || !S.sheet?.book) return;
  rating = { el, start: S.sheet.book.rating, x: e.clientX, y: e.clientY, moved: false, v: ratingAt(el, e.clientX) };
  el.setPointerCapture?.(e.pointerId);
  paintRating(el, rating.v);
});
document.addEventListener('pointermove', e => {
  if (!rating) return;
  const dx = Math.abs(e.clientX - rating.x), dy = Math.abs(e.clientY - rating.y);
  if (!rating.moved && dy > 8 && dy > dx) { cancelRating(); return; }
  if (dx > 6) rating.moved = true;
  rating.v = ratingAt(rating.el, e.clientX);
  paintRating(rating.el, rating.v);
});
// A swipe up or down is scrolling, not rating.
const cancelRating = () => {
  if (rating) paintRating(rating.el, rating.start);
  rating = null;
};
const endRating = () => {
  if (!rating || !S.sheet?.book) { rating = null; return; }
  // A tap on the current rating clears it.
  S.sheet.book.rating = !rating.moved && rating.v === rating.start ? null : rating.v;
  paintRating(rating.el, S.sheet.book.rating);
  rating = null;
  commit();
};
document.addEventListener('pointerup', endRating);
document.addEventListener('pointercancel', cancelRating);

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
      signIn().catch(err => { S.authError = err.message; renderGate(); });
      break;
    case 'signout': await signOut(); break;
    case 'menu': openSheet({ menu: true }); break;
    case 'theme': toggleTheme(); break;
    case 'feedback': openSheet({ feedback: true }); break;
    case 'sendfeedback': sendFeedback(t); break;
    case 'export': exportCsv(); break;
    case 'view': S.view = t.dataset.v; saveUi(); if (S.view !== 'add') $('#main').innerHTML = ''; renderMain(); window.scrollTo(0, 0); break;
    case 'shelf': S.shelf = t.dataset.s; saveUi(); renderMain(); break;
    case 'sort': S[sortKey()] = t.dataset.s; saveUi(); renderMain(); break;
    case 'year': S.year = Number(t.dataset.y); renderMain(); break;
    case 'month': $('#m' + t.dataset.m)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
    case 'open': { const b = byId(t.dataset.id); if (b) { openSheet({ book: { ...b }, isNew: false }); } break; }
    case 'pick': openSheet({ book: draft(S.results[Number(t.dataset.i)]), isNew: true }); break;
    case 'manual': openSheet({ book: draft(manualFields(S.q.trim())), isNew: true }); break;
    case 'setshelf': settleDate(true); S.sheet.problem = ''; setShelf(S.sheet.book, t.dataset.s); commit(); refreshSheet(); break;
    case 'cleardate': clearDate(t.dataset.f); break;
    case 'add': {
      if (justTurnedDown()) break;
      const b = S.sheet.book;
      b.title = b.title.trim(); b.author = b.author.trim();
      if (!b.title) { $('#sheet [data-f="title"]')?.focus(); break; }
      put(b);
      S.shelf = b.shelf; S.view = 'library'; S.q = ''; S.results = []; saveUi();
      dropSheet(); $('#main').innerHTML = ''; renderMain(); window.scrollTo(0, 0);
      break;
    }
    case 'remove':
      if (confirm('Remove this book?')) { S.sheet.pending = null; S.sheet.book.deleted = true; commit(); closeSheet(); }
      break;
    case 'close-btn': if (S.sheet?.isNew || !justTurnedDown()) closeSheet(); break;
  }
});

document.addEventListener('input', e => {
  if (e.target.id === 'q') { onSearchInput(e.target.value); return; }
  if (e.target.id === 'note') { S.note = e.target.value; return; }
  const f = e.target.dataset?.f;
  if (f && e.target.type !== 'date' && S.sheet?.book) S.sheet.book[f] = e.target.value;
});
document.addEventListener('change', e => {
  const f = e.target.dataset?.f;
  if (!f || e.target.type !== 'date' || !S.sheet?.book) return;
  if (!e.target.value) { clearDate(f); return; }
  S.sheet.pending = { f, v: e.target.value };
  // A phone picker reports a date as soon as it opens and at each turn of the wheel, so there the date waits until it closes.
  if (matchMedia('(pointer: fine)').matches) settleDate(false);
});
document.addEventListener('focusout', e => { if (e.target.type === 'date') settleDate(true); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && S.sheet) closeSheet();
  if (e.key === 'Enter' && e.target.id === 'q') e.target.blur();
});
addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (document.hidden) settleDate(true); if (!document.hidden && S.user && !S.demo) sync(); });

/* ---------- Sign-in ---------- */

// At the address registered with Google, sign-in goes straight there and back, so Google shows this site's name.
// Anywhere else it goes through Supabase.
const here = () => location.origin + location.pathname.replace(/index\.html$/, '');
const randomHex = () => [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function signIn() {
  if (!CFG.googleClientId || here() !== CFG.googleRedirect) {
    const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: here(), queryParams: { prompt: 'select_account' } } });
    if (error) throw error;
    return;
  }
  const state = randomHex(), nonce = randomHex();
  // Google gets only the hash of the nonce. Supabase compares it with the original.
  localStorage.setItem('books.signin', JSON.stringify({ state, nonce, at: Date.now() }));
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: CFG.googleClientId, redirect_uri: CFG.googleRedirect, response_type: 'id_token',
    scope: 'openid email profile', state, nonce: await sha256(nonce),
    prompt: 'select_account'
  }));
}

// Reads Google's reply from the address and removes it. Returns null on an ordinary visit.
function googleReply() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (!p.has('state') || !(p.has('id_token') || p.has('error'))) return null;
  history.replaceState(null, '', location.pathname);
  const sent = store.get('books.signin', null);
  localStorage.removeItem('books.signin');
  if (p.get('error') === 'access_denied') return {};
  if (p.has('error')) return { error: p.get('error') };
  if (!sent || sent.state !== p.get('state') || Date.now() - sent.at > 15 * 60000) return { error: 'Sign-in expired. Try again.' };
  return { token: p.get('id_token'), nonce: sent.nonce };
}

/* ---------- Start ---------- */

// The session that supabase-js keeps on this device. It names the owner of the library even after the sign-in has
// expired, and it is gone after signing out or when the server has ended the sign-in.
const sessionKey = () => `sb-${new URL(CFG.supabaseUrl).hostname.split('.')[0]}-auth-token`;
const storedUser = () => store.get(sessionKey(), null)?.user || null;

async function showLibrary(u) {
  S.user = { id: u.id, email: u.email };
  loadLocal();
  await firstCovers();
  if (S.user?.id === u.id) renderApp();
}

function showGate() {
  if (S.sheet) dropSheet();
  clearTimeout(coverTimer);
  S.user = null; S.books = []; S.outbox = {}; S.note = ''; S.q = ''; S.results = [];
  images.clear();
  renderGate();
}

async function onSession(session) {
  const u = session?.user;
  if (!u) {
    // No answer from the server is not a sign-out. The library stays open while the stored session is there.
    if (!S.user || !storedUser()) showGate();
    return;
  }
  if (S.user?.id !== u.id) {
    if (S.sheet) dropSheet();
    await showLibrary(u);
  }
  if (S.synced !== u.id) { S.synced = u.id; sync(); } else flush();
}

// Signing out removes the library from this device, after sending what is still waiting.
async function signOut() {
  const id = S.user.id;
  for (let i = 0; flushing && i < 30; i++) await new Promise(ok => setTimeout(ok, 100));
  await Promise.race([flush(), new Promise(ok => setTimeout(ok, 5000))]);
  if (S.user?.id !== id) return;
  if (Object.keys(S.outbox).length && !confirm('Some changes are not saved online yet. Sign out and lose them?')) return;
  await Promise.race([sb.auth.signOut().catch(() => {}), new Promise(ok => setTimeout(ok, 4000))]);
  [sessionKey(), `books.data.${id}`, `books.outbox.${id}`].forEach(k => localStorage.removeItem(k));
  // Copies left by accounts used here earlier go too, unless they hold unsent changes.
  Object.keys(localStorage).filter(k => k.startsWith('books.data.')).forEach(k => {
    if (!Object.keys(store.get(k.replace('.data.', '.outbox.'), {})).length) localStorage.removeItem(k);
  });
  S.synced = null;
  showGate();
  window.caches?.delete(COVER_CACHE).catch(() => {});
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
  history.scrollRestoration = 'manual';
  if (history.state?.sheet) history.replaceState(null, '');
  const ui = store.get('books.ui', {});
  if (ui.shelf) S.shelf = ui.shelf;
  if (ui.sort) S.sort = ui.sort;
  if (ui.readSort) S.readSort = ui.readSort;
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

  const reply = googleReply();
  if (reply?.error) S.authError = reply.error;

  // Shown before the sign-in is checked, so a slow or missing connection does not hold up the library.
  const saved = !reply?.token && !params.has('code') && storedUser();
  if (saved) showLibrary(saved);

  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { flowType: 'pkce' } });
  sb.auth.onAuthStateChange((_event, session) => setTimeout(() => onSession(session), 0));
  if (reply?.token) {
    const { error } = await sb.auth.signInWithIdToken({ provider: 'google', token: reply.token, nonce: reply.nonce });
    if (error) S.authError = error.message;
  }
  const { data } = await sb.auth.getSession();
  if (!data.session && !S.user) renderGate();
  else if (!data.session) onSession(null);
  if (location.search && (params.has('code') || params.has('error'))) history.replaceState(null, '', location.pathname);
}

start();
})();
