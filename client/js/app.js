// Daybook — screens and navigation.

import * as store from './store.js';
import * as sync from './sync.js';
import { APP_VERSION, h, autosize, debounce, longDate, shortDate, clock, addDays, isoLocal } from './util.js';

const $view = () => document.getElementById('view');
let cleanup = null;        // flushes the current screen's unsaved typing before we leave it
const flushers = new Set();

/** Appends children, skipping null/false placeholders. */
function add(parent, ...kids) {
  parent.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
}

// ------------------------------------------------------------------ shell

async function boot() {
  await store.loadSettings();
  requestPersistence();
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAll();
    else syncSoon(0); // back in the foreground
  });
  window.addEventListener('pagehide', flushAll);
  window.addEventListener('online', () => { refreshStatus(); syncSoon(0); });
  window.addEventListener('offline', refreshStatus);
  window.addEventListener('daybook:changed', () => { refreshStatus(); syncSoon(3000); });
  window.addEventListener('daybook:synced', onSynced);
  sync.onStatus(refreshStatus);
  document.getElementById('status').addEventListener('click', () => {
    if (!sync.configured()) go('#/settings'); else sync.syncNow();
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  await route();
  syncSoon(0);
  // While open: every 20 s if something is waiting, otherwise every 2 minutes to pick up other devices' changes.
  setInterval(async () => {
    if (document.visibilityState !== 'visible' || !navigator.onLine || !sync.configured()) return;
    const last = Date.parse(sync.status().lastSync || 0) || 0;
    if ((await store.pendingCount()) > 0 || Date.now() - last > 120000) sync.syncNow();
  }, 20000);
}

let syncTimer;
function syncSoon(ms) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { if (navigator.onLine && sync.configured()) sync.syncNow(); }, ms);
}

/** Shows what another device changed, without disturbing anything being typed. */
function onSynced() {
  refreshStatus();
  const screen = document.body.dataset.screen;
  const typing = document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName);
  if (typing || screen === 'close' || screen === 'min' || screen === 'note' || screen === 'settings') return;
  route();
}

function flushAll() {
  flushers.forEach((f) => { try { f(); } catch { /* keep going */ } });
}

async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch { /* not supported */ }
}

export async function refreshStatus() {
  const n = await store.pendingCount();
  const el = document.getElementById('status');
  if (!el) return;
  const st = sync.status();
  const offline = !navigator.onLine;
  let text, cls = '';
  if (st.syncing) text = 'Syncing…';
  else if (!sync.configured()) { text = n ? `${n} unsynced` : 'Not connected'; cls = n ? 'warn' : ''; }
  else if (n) { text = `${n} unsynced`; cls = 'warn'; }
  else text = 'All synced';
  if (offline) text += ' · offline';
  else if (st.lastError && !st.syncing && sync.configured()) { text += ' · ⚠'; cls = 'warn'; }
  el.textContent = text;
  el.className = 'pill' + (cls ? ' ' + cls : '');
  el.title = st.lastError || (n ? 'Saved on this device, waiting to reach your sheet. Tap to sync now.' : 'Everything on this device is in your sheet. Tap to sync now.');
}

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2200);
}

function go(hash) {
  if (location.hash === hash) route(); else location.hash = hash;
}

async function route() {
  if (cleanup) { try { await cleanup(); } catch { /* ignore */ } cleanup = null; }
  flushers.clear();
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  const [name, a, b] = parts;
  const view = $view();
  view.replaceChildren();
  window.scrollTo(0, 0);
  document.body.dataset.screen = name || 'home';
  setTab(name);
  try {
    if (!name) await renderHome(view);
    else if (name === 'note') await renderNote(view, a, b);
    else if (name === 'close') await renderClose(view, a || store.today(), Number(b) || 0);
    else if (name === 'min') await renderMin(view, a || store.today());
    else if (name === 'days') await renderDays(view);
    else if (name === 'day') await renderDay(view, a);
    else if (name === 'settings') await renderSettings(view);
    else if (name === 'merge') await renderMerge(view);
    else await renderHome(view);
  } catch (err) {
    add(view, h('p', { class: 'error' }, 'Something went wrong: ' + (err && err.message || err)));
  }
  refreshStatus();
}

function setTab(name) {
  const map = { '': 'home', undefined: 'home', days: 'days', day: 'days', settings: 'settings' };
  document.querySelectorAll('nav.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === map[name]));
}

// ------------------------------------------------------------------ location pin

/** Starts a GPS fix. Works without internet, though a first fix may take a minute. */
function startPin(onStatus) {
  const state = { pos: null, done: false, listeners: [] };
  if (!navigator.geolocation) { onStatus('📍 not available'); state.done = true; return state; }
  onStatus('📍 locating…');
  navigator.geolocation.getCurrentPosition((p) => {
    state.pos = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), accuracy_m: Math.round(p.coords.accuracy) };
    state.done = true;
    onStatus(`📍 ±${state.pos.accuracy_m} m`);
    state.listeners.forEach((f) => f(state.pos));
  }, (err) => {
    state.done = true;
    onStatus(err.code === 1 ? '📍 permission denied' : '📍 no fix');
  }, { enableHighAccuracy: true, timeout: 90000, maximumAge: 60000 });
  return state;
}

/** Attaches a pin to a saved note now, or when the fix arrives. */
function attachPin(pin, noteId) {
  if (!pin) return;
  if (pin.pos) store.updateNote(noteId, pin.pos).then(refreshStatus);
  else if (!pin.done) pin.listeners.push((pos) => store.updateNote(noteId, pos).then(refreshStatus));
}

function pinButton(initialOn, statusEl) {
  let pin = null;
  const btn = h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false' }, '📍 here');
  const set = (on) => {
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) pin = startPin((s) => { statusEl.textContent = s; });
    else { pin = null; statusEl.textContent = ''; }
  };
  btn.addEventListener('click', () => set(btn.getAttribute('aria-pressed') !== 'true'));
  if (initialOn) set(true);
  return { btn, get pin() { return pin; }, reset: () => set(!!initialOn) };
}

// ------------------------------------------------------------------ home

async function renderHome(view) {
  const date = store.today();
  const [entry, notes, conflicts] = await Promise.all([store.getEntry(date), store.notesFor(date), store.openConflicts()]);
  if (conflicts.length) {
    add(view, h('a', { class: 'banner', href: '#/merge' },
      `${conflicts.length} piece${conflicts.length === 1 ? '' : 's'} of text ${conflicts.length === 1 ? 'was' : 'were'} changed on two devices. Both versions are kept. Tap to merge.`));
  }

  const status = h('span', { class: 'muted small' });
  const ta = autosize(h('textarea', { class: 'note-input', rows: 3, placeholder: 'Field note… (tap the mic on the keyboard to dictate)', 'aria-label': 'Field note' }));
  const pinCtl = pinButton(!!store.getSettings().pinsDefault, status);
  const save = h('button', { class: 'primary', type: 'button', disabled: true }, 'Save note');
  ta.addEventListener('input', () => { save.disabled = !ta.value.trim(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save.click(); });
  save.addEventListener('click', async () => {
    const text = ta.value.trim();
    if (!text) return;
    const pin = pinCtl.pin;
    // Clear the box before saving so anything typed meanwhile is kept for the next note.
    ta.value = ''; ta.dispatchEvent(new Event('input'));
    pinCtl.reset();
    let n;
    try {
      n = await store.addNote({ text });
    } catch (err) {
      ta.value = text + (ta.value ? '\n' + ta.value : ''); ta.dispatchEvent(new Event('input'));
      alert('Could not save the note: ' + err.message);
      return;
    }
    attachPin(pin, n.id);
    toast('Note saved');
    const fresh = await store.notesFor(date);
    renderNotesList(list, fresh);
    notesHead.textContent = `Today’s notes (${fresh.length})`;
    refreshStatus();
  });
  // Keep a half-typed note if the app is closed or you switch away.
  const draftKey = 'draft-note';
  ta.value = localStorage.getItem(draftKey) || '';
  save.disabled = !ta.value.trim();
  ta.addEventListener('input', () => localStorage.setItem(draftKey, ta.value));
  save.addEventListener('click', () => localStorage.removeItem(draftKey));

  const words = store.entryWords(entry);
  let closeText = 'Not started · about 10 minutes';
  if (entry && entry.day) closeText = (entry.entry_type === 'short' ? 'Short entry' : 'Written') + ` · ${words} words`;
  else if (words) closeText = `In progress · ${words} words`;

  const list = h('ul', { class: 'notes' });
  renderNotesList(list, notes);
  const notesHead = h('h2', { class: 'section-head' }, notes.length ? `Today’s notes (${notes.length})` : 'Today’s notes');

  add(view, 
    h('h1', {}, longDate(date)),
    h('section', { class: 'card' }, ta, h('div', { class: 'row' }, pinCtl.btn, status, h('span', { class: 'grow' }), save)),
    h('section', { class: 'card' },
      h('div', { class: 'row' }, h('div', { class: 'grow' }, h('h2', {}, 'Close the day'), h('p', { class: 'muted small' }, closeText))),
      h('div', { class: 'row gap' },
        h('a', { class: 'button primary grow', href: `#/close/${date}/0` }, entry && words ? 'Continue' : 'Close the day'),
        h('a', { class: 'button grow', href: `#/min/${date}` }, '3-minute entry'))),
    notesHead,
    list,
    installHint());
}

function renderNotesList(ul, notes) {
  ul.replaceChildren(...(notes.length ? notes.map((n) =>
    h('li', {}, h('a', { href: `#/note/${n.id}` },
      h('span', { class: 'time' }, clock(n.timestamp)),
      h('span', { class: 'text' }, n.text),
      n.lat !== '' ? h('span', { class: 'muted small' }, '📍 ' + (n.place_name || 'pinned')) : null)))
    : [h('li', { class: 'muted empty' }, 'Nothing yet. Notes you take during the day are added to the entry automatically.')]));
}

function installHint() {
  const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (standalone || !/iPhone|iPad/.test(navigator.userAgent)) return null;
  return h('p', { class: 'hint' }, 'To install: tap Share, then “Add to Home Screen”. Always open Daybook from that icon. It keeps its own storage, separate from Safari.');
}

// ------------------------------------------------------------------ note editor

async function renderNote(view, id, presetDate) {
  const isNew = id === 'new';
  const n = isNew ? null : await store.getNote(id);
  if (!isNew && !n) { add(view, h('p', {}, 'That note was not found.')); return; }
  const entryDate = isNew ? (presetDate || store.today()) : n.entry_date;

  const ta = autosize(h('textarea', { rows: 5, value: n ? n.text : '', placeholder: 'Field note…' }));
  const dateIn = h('input', { type: 'date', value: entryDate });
  const privacy = privacySelect(n ? n.privacy : 'family');
  const status = h('span', { class: 'muted small' }, n && n.lat !== '' ? `📍 ${n.place_name || `${n.lat}, ${n.lng}`}` : '');
  const pinCtl = pinButton(false, status);

  const save = h('button', { class: 'primary', type: 'button' }, 'Save');
  save.addEventListener('click', async () => {
    const text = ta.value.trim();
    if (!text) { ta.focus(); return; }
    let noteId = id;
    if (isNew) {
      const created = await store.addNote({ text, entry_date: dateIn.value, privacy: privacy.value });
      noteId = created.id;
    } else {
      await store.updateNote(id, { text, entry_date: dateIn.value, privacy: privacy.value });
    }
    attachPin(pinCtl.pin, noteId);
    toast('Saved');
    history.back();
  });
  const del = isNew ? null : h('button', { class: 'danger', type: 'button', onclick: async () => {
    if (!confirm('Delete this note? It is removed from every device at the next sync.')) return;
    await store.deleteNote(id);
    toast('Deleted');
    history.back();
  } }, 'Delete');

  add(view, 
    h('h1', {}, isNew ? 'New field note' : 'Field note'),
    n ? h('p', { class: 'muted small' }, `Taken ${new Date(n.timestamp).toLocaleString()}`) : null,
    h('section', { class: 'card' }, ta,
      h('div', { class: 'row' }, pinCtl.btn, status)),
    h('label', { class: 'field' }, 'Belongs to day', dateIn),
    h('label', { class: 'field' }, 'Privacy', privacy),
    h('div', { class: 'row gap' }, del, h('span', { class: 'grow' }),
      h('button', { type: 'button', onclick: () => history.back() }, 'Cancel'), save));
}

function privacySelect(value) {
  return h('select', {},
    ...[['family', 'Family'], ['public', 'Public (historians)'], ['sealed', 'Sealed']].map(([v, label]) =>
      h('option', { value: v, selected: v === value }, label)));
}

// ------------------------------------------------------------------ close the day

const NUDGES = [
  'Be specific: names, numbers, prices, exact words.',
  'Write how it felt, not the news itself.',
  'Explain what a future reader wouldn’t know.',
];

const STEPS = [
  { kind: 'context', letter: 'A', title: 'Context' },
  { kind: 'text', field: 'day', letter: 'B', title: 'The day', hint: '3–6 sentences on what happened, in order. This is the only required part.', placeholder: 'Where did the day start? What happened next?' },
  { kind: 'text', field: 'material', letter: 'C', title: 'Material life', hint: 'What you ate, bought and paid (actual prices), wore, used, and how you got around.', placeholder: 'Breakfast… Bought… for $… Drove / walked / took…' },
  { kind: 'text', field: 'senses', letter: 'D', title: 'Senses and surroundings', hint: 'One vivid concrete detail: a sound, smell, scene, or the light.', placeholder: 'One thing you noticed…' },
  { kind: 'text', field: 'people', letter: 'E', title: 'People and talk', hint: 'Who you were with. Phrases said word for word, slang, jokes. What people around you were worried about or excited by.', placeholder: 'Who, and what they actually said…' },
  { kind: 'text', field: 'inner', letter: 'F', title: 'Inner life', hint: 'What you felt, thought or decided, and why. One opinion or belief you hold today.', placeholder: 'I felt… I decided… I believe…' },
  { kind: 'prompt', field: 'prompt_answer', letter: 'G', title: 'Deep question' },
  { kind: 'review', letter: '✓', title: 'File it' },
];

function timerEl(date) {
  const key = 'timer-' + date;
  let start = Number(sessionStorage.getItem(key));
  if (!start) { start = Date.now(); sessionStorage.setItem(key, String(start)); }
  const el = h('span', { class: 'timer', title: 'Time spent this session' });
  const tick = () => {
    const s = Math.floor((Date.now() - start) / 1000);
    el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  tick();
  const id = setInterval(tick, 1000);
  return { el, stop: () => clearInterval(id) };
}

async function renderClose(view, date, stepIndex) {
  stepIndex = Math.max(0, Math.min(STEPS.length - 1, stepIndex));
  const step = STEPS[stepIndex];
  let entry = (await store.getEntry(date)) || null;
  const timer = timerEl(date);

  const saved = h('span', { class: 'muted small saved' });
  const saveField = debounce(async (field, value) => {
    entry = await store.saveEntry(date, { [field]: value });
    saved.textContent = 'Saved on this device';
    refreshStatus();
  }, 400);

  const top = h('div', { class: 'flow-top' },
    h('a', { href: '#/', class: 'muted small' }, '✕ Close'),
    h('span', { class: 'small' }, shortDate(date)),
    timer.el);

  const dots = h('div', { class: 'dots' }, ...STEPS.map((s, i) =>
    h('a', { href: `#/close/${date}/${i}`, class: 'dot' + (i === stepIndex ? ' on' : ''), title: s.title }, s.letter)));

  const body = h('div', { class: 'flow-body' });
  let pendingText = null; // { field, ta }

  if (step.kind === 'context') {
    body.append(h('h1', {}, 'A · Context'), h('p', { class: 'muted' }, 'Filled in automatically from your tasks, calendar, sent mail and pins.'));
    body.append(await contextBlock(date));
  } else if (step.kind === 'text') {
    const ta = autosize(h('textarea', { rows: 6, value: entry ? entry[step.field] : '', placeholder: step.placeholder }));
    ta.addEventListener('input', () => { saved.textContent = ''; saveField(step.field, ta.value); });
    pendingText = { field: step.field, ta };
    body.append(
      h('h1', {}, `${step.letter} · ${step.title}`),
      h('p', { class: 'hint-line' }, step.hint),
      ta,
      h('p', { class: 'nudge' }, NUDGES[stepIndex % NUDGES.length]));
    if (step.field === 'day') body.append(await notesDetails(date));
  } else if (step.kind === 'prompt') {
    entry = await ensurePrompt(date, entry);
    const ta = autosize(h('textarea', { rows: 8, value: entry.prompt_answer || '', placeholder: 'Take your time. Write it for a stranger in 2126.' }));
    ta.addEventListener('input', () => { saved.textContent = ''; saveField('prompt_answer', ta.value); });
    pendingText = { field: 'prompt_answer', ta };
    const another = h('button', { type: 'button', class: 'chip', onclick: async () => {
      if (ta.value.trim()) { toast('Clear your answer first to switch questions.'); return; }
      const key = 'skipped-' + date;
      const skipped = JSON.parse(sessionStorage.getItem(key) || '[]');
      skipped.push(entry.prompt_id);
      sessionStorage.setItem(key, JSON.stringify(skipped));
      const p = await store.choosePrompt(date, skipped);
      await store.saveEntry(date, { prompt_id: p.id, prompt_text: p.text });
      route();
    } }, 'Another question');
    body.append(
      h('h1', {}, 'G · Deep question'),
      h('blockquote', { class: 'prompt' }, entry.prompt_text),
      ta,
      h('div', { class: 'row' }, another, h('span', { class: 'grow' }),
        h('a', { href: `#/close/${date}/${stepIndex + 1}`, class: 'muted small' }, 'Skip tonight')));
  } else {
    body.append(...(await reviewBlock(date, entry)));
  }

  const back = stepIndex > 0 ? h('a', { class: 'button', href: `#/close/${date}/${stepIndex - 1}` }, 'Back') : h('span');
  const next = stepIndex < STEPS.length - 1
    ? h('a', { class: 'button primary', href: `#/close/${date}/${stepIndex + 1}` }, 'Next')
    : h('span');
  const bottom = h('div', { class: 'flow-bottom' }, back, saved, next);

  add(view, top, dots, body, bottom);

  const flush = () => { if (pendingText) saveField.flush(pendingText.field, pendingText.ta.value); };
  flushers.add(flush);
  cleanup = async () => { timer.stop(); await flush(); }; // saveEntry ignores unchanged text
}

async function ensurePrompt(date, entry) {
  if (entry && entry.prompt_id) return entry;
  const p = await store.choosePrompt(date);
  return store.saveEntry(date, { prompt_id: p.id, prompt_text: p.text });
}

async function contextBlock(date) {
  const ctx = await store.getContext(date);
  const notes = await store.notesFor(date);
  const wrap = h('div', {});
  if (sync.configured()) {
    const fetchBtn = h('button', { type: 'button', class: 'chip', onclick: async () => {
      if (!navigator.onLine) { toast('Offline. Context will attach on sync.'); return; }
      fetchBtn.disabled = true; fetchBtn.textContent = 'Fetching…';
      try { await sync.pullContextNow(date); route(); } catch (err) { toast(err.message); fetchBtn.disabled = false; fetchBtn.textContent = 'Fetch context now'; }
    } }, 'Fetch context now');
    wrap.append(h('div', { class: 'row' }, fetchBtn));
  }
  if (!ctx || !ctx.rows || !ctx.rows.length) {
    wrap.append(h('p', { class: 'card muted' }, 'Context will attach on sync.'));
  } else {
    const labels = { tasks: 'Tasks done', calendar: 'Calendar', gmail: 'Mail sent', granola: 'Meetings', location: 'Places' };
    for (const src of ['calendar', 'tasks', 'gmail', 'granola', 'location']) {
      const rows = ctx.rows.filter((r) => r.source === src);
      if (!rows.length) continue;
      wrap.append(h('h2', { class: 'section-head' }, labels[src]),
        h('ul', { class: 'ctx' }, ...rows.map((r) => h('li', {},
          h('span', { class: 'time' }, r.time === 'all day' ? 'all day' : clock(r.time)),
          h('span', {}, h('strong', {}, r.title), r.detail ? h('span', { class: 'muted small block' }, r.detail) : null)))));
    }
  }
  wrap.append(h('p', { class: 'muted small' }, `${notes.length} field note${notes.length === 1 ? '' : 's'} will be added to this day (section H).`));
  return wrap;
}

async function notesDetails(date) {
  const notes = await store.notesFor(date);
  if (!notes.length) return h('span');
  return h('details', { class: 'notes-peek' },
    h('summary', {}, `Your ${notes.length} field note${notes.length === 1 ? '' : 's'} from this day`),
    h('ul', { class: 'notes' }, ...notes.map((n) => h('li', {}, h('span', { class: 'time' }, clock(n.timestamp)), h('span', { class: 'text' }, n.text)))));
}

async function reviewBlock(date, entry) {
  entry = entry || (await store.getEntry(date)) || {};
  const out = [h('h1', {}, 'File this day')];
  const rows = STEPS.filter((s) => s.field).map((s) => {
    const words = (entry[s.field] || '').trim() ? entry[s.field].trim().split(/\s+/).length : 0;
    return h('li', {}, h('span', { class: words ? 'ok' : 'muted' }, words ? '✓' : '·'), ` ${s.letter} ${s.title}`,
      h('span', { class: 'muted small' }, words ? ` ${words} words` : ''));
  });
  out.push(h('ul', { class: 'review' }, ...rows));

  const privacy = privacySelect(entry.privacy || 'family');
  const seal = h('input', { type: 'date', value: entry.seal_until || '', min: addDays(date, 1) });
  const sealRow = h('label', { class: 'field' }, 'Sealed until', seal);
  const syncSeal = () => { sealRow.hidden = privacy.value !== 'sealed'; };
  privacy.addEventListener('change', syncSeal);
  syncSeal();
  const mentions = h('input', { type: 'checkbox', checked: entry.mentions_living_others === true || entry.mentions_living_others === 'TRUE' });

  const file = h('button', { class: 'primary wide', type: 'button' }, 'File this day');
  file.addEventListener('click', async () => {
    const e = await store.getEntry(date);
    if (!e || !String(e.day || '').trim()) { toast('Write “The day” (B) first. It’s the only required part.'); go(`#/close/${date}/1`); return; }
    if (privacy.value === 'sealed' && !seal.value) { toast('Choose a date to unseal it.'); seal.focus(); return; }
    await store.saveEntry(date, {
      privacy: privacy.value, seal_until: privacy.value === 'sealed' ? seal.value : '',
      mentions_living_others: mentions.checked, entry_type: 'full',
    });
    sessionStorage.removeItem('timer-' + date);
    toast('Filed. It will reach your sheet at the next sync.');
    go(date === store.today() ? '#/' : `#/day/${date}`);
  });

  out.push(
    h('label', { class: 'field' }, 'Who may read this day', privacy),
    sealRow,
    h('label', { class: 'check' }, mentions, ' Mentions other living people (redact them if this is ever made public)'),
    await notesDetails(date),
    file);
  return out;
}

// ------------------------------------------------------------------ minimum entry

async function renderMin(view, date) {
  const entry = await store.getEntry(date);
  const day = autosize(h('textarea', { rows: 5, value: entry ? entry.day : '', placeholder: 'What happened, in order. 3–6 sentences.' }));
  const detail = h('textarea', { rows: 2, value: entry ? entry.senses : '', placeholder: 'One concrete detail: a price, a sound, a phrase someone said…' });
  const save = h('button', { class: 'primary wide', type: 'button' }, 'Save short entry');
  save.addEventListener('click', async () => {
    if (!day.value.trim()) { day.focus(); toast('Write a few sentences about the day.'); return; }
    const hasMore = entry && ['material', 'people', 'inner', 'prompt_answer'].some((f) => String(entry[f] || '').trim());
    await store.saveEntry(date, { day: day.value, senses: detail.value, entry_type: hasMore ? entry.entry_type : 'short' });
    localStorage.removeItem('draft-min-' + date);
    toast('Saved. Short days count too.');
    go(date === store.today() ? '#/' : `#/day/${date}`);
  });
  const draftKey = 'draft-min-' + date;
  const draft = JSON.parse(localStorage.getItem(draftKey) || 'null');
  if (draft && !(entry && entry.day)) { day.value = draft.day || ''; detail.value = draft.detail || ''; }
  const keep = () => localStorage.setItem(draftKey, JSON.stringify({ day: day.value, detail: detail.value }));
  day.addEventListener('input', keep);
  detail.addEventListener('input', keep);

  add(view, 
    h('div', { class: 'flow-top' }, h('a', { href: '#/', class: 'muted small' }, '✕ Close'), h('span', { class: 'small' }, shortDate(date)), h('span')),
    h('h1', {}, '3-minute entry'),
    h('label', { class: 'field' }, 'B · The day', day),
    h('label', { class: 'field' }, 'One detail', detail),
    save,
    h('p', { class: 'muted small' }, 'You can finish the rest of this day later from Days.'));
}

// ------------------------------------------------------------------ days

async function renderDays(view, span = 60) {
  const today = store.today();
  const dates = Array.from({ length: span }, (_, i) => addDays(today, -i));
  const st = await store.dayStatuses(dates);
  const jump = h('input', { type: 'date', max: today, 'aria-label': 'Go to date' });
  jump.addEventListener('change', () => { if (jump.value) go(`#/day/${jump.value}`); });

  const list = h('ul', { class: 'days' }, ...dates.map((d) => {
    const s = st[d];
    const e = s.entry;
    const badge = !e || !String(e.day || '').trim() ? h('span', { class: 'badge empty' }, s.words ? 'started' : '—')
      : h('span', { class: 'badge' + (e.entry_type === 'short' ? ' short' : '') }, e.entry_type === 'short' ? 'short' : 'full');
    return h('li', {}, h('a', { href: `#/day/${d}` },
      h('span', { class: 'grow' }, d === today ? 'Today' : shortDate(d)),
      s.notes ? h('span', { class: 'muted small' }, `${s.notes} note${s.notes === 1 ? '' : 's'}`) : null,
      e && (e.has_conflict === true || e.has_conflict === 'TRUE') ? h('span', { class: 'badge warn' }, 'merge') : null,
      badge));
  }));
  const more = h('button', { type: 'button', class: 'wide', onclick: () => { view.replaceChildren(); renderDays(view, span + 60); } }, 'Show earlier days');
  add(view, h('h1', {}, 'Days'), h('label', { class: 'field' }, 'Go to a date', jump), list, more);
}

async function renderDay(view, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) { go('#/days'); return; }
  const [e, notes] = await Promise.all([store.getEntry(date), store.notesFor(date)]);
  add(view, h('h1', {}, longDate(date)),
    h('div', { class: 'row gap' },
      h('a', { class: 'button primary grow', href: `#/close/${date}/0` }, e && e.day ? 'Edit this day' : 'Write this day'),
      h('a', { class: 'button grow', href: `#/min/${date}` }, '3-minute entry')));

  if (e) {
    const meta = [e.entry_type === 'short' ? 'Short entry' : 'Full entry', `${store.entryWords(e)} words`, `privacy: ${e.privacy}${e.privacy === 'sealed' && e.seal_until ? ' until ' + e.seal_until : ''}`];
    add(view, h('p', { class: 'muted small' }, meta.join(' · ')));
    for (const s of STEPS.filter((x) => x.field)) {
      if (!String(e[s.field] || '').trim()) continue;
      add(view, h('h2', { class: 'section-head' }, `${s.letter} · ${s.title}`),
        s.field === 'prompt_answer' ? h('p', { class: 'muted' }, e.prompt_text) : null,
        h('p', { class: 'prose' }, e[s.field]));
    }
  } else {
    add(view, h('p', { class: 'muted' }, 'No entry for this day yet.'));
  }
  add(view, h('h2', { class: 'section-head' }, 'H · Field notes'));
  const ul = h('ul', { class: 'notes' });
  renderNotesList(ul, notes);
  add(view, ul, h('a', { class: 'button', href: `#/note/new/${date}` }, '+ Add a note to this day'));
  add(view, h('h2', { class: 'section-head' }, 'A · Context'), await contextBlock(date));
}

// ------------------------------------------------------------------ settings

// ------------------------------------------------------------------ merge

async function renderMerge(view) {
  const list = await store.openConflicts();
  add(view, h('h1', {}, 'Merge'));
  if (!list.length) {
    add(view, h('p', { class: 'muted' }, 'Nothing to merge. Every version is settled.'));
    return;
  }
  add(view, h('p', { class: 'muted small' },
    'The same text was changed on two devices before they synced. Nothing was lost: both versions are below. ' +
    'Keep one, or edit the combined text, then save. The version you don’t keep stays on record in the sheet’s Conflicts tab.'));

  const c = list[0];
  const label = c.table === 'Entries'
    ? `${shortDate(c.record_key)} · ${(STEPS.find((s) => s.field === c.field) || { title: c.field }).title}`
    : c.table === 'FieldNotes' ? 'Field note' : `Profile · ${c.record_key}`;
  const merged = autosize(h('textarea', { rows: 8, value: `${c.version_a}\n\n${c.version_b}` }));
  const resolve = async (text) => {
    await store.resolveConflict(c, text);
    toast('Merged');
    route();
  };
  add(view,
    list.length > 1 ? h('p', { class: 'small' }, `1 of ${list.length}`) : null,
    h('h2', {}, label),
    h('section', { class: 'card' },
      h('p', { class: 'muted small' }, `In the sheet (from ${c.device_a || 'another device'})`),
      h('p', { class: 'prose' }, c.version_a),
      h('button', { type: 'button', onclick: () => resolve(c.version_a) }, 'Keep this version')),
    h('section', { class: 'card' },
      h('p', { class: 'muted small' }, `From ${c.device_b || 'another device'}`),
      h('p', { class: 'prose' }, c.version_b),
      h('button', { type: 'button', onclick: () => resolve(c.version_b) }, 'Keep this version')),
    h('label', { class: 'field' }, 'Or combine them', merged),
    h('button', { class: 'primary wide', type: 'button', onclick: () => resolve(merged.value) }, 'Save combined text'));
}

// ------------------------------------------------------------------ settings

async function renderSettings(view) {
  const s = store.getSettings();
  const url = h('input', { type: 'url', value: s.syncUrl, placeholder: 'https://script.google.com/macros/s/…/exec', autocomplete: 'off' });
  const token = h('input', { type: 'password', value: s.token, autocomplete: 'off', spellcheck: 'false' });
  const device = h('input', { type: 'text', value: s.device });
  const startHour = h('select', {}, ...[0, 1, 2, 3, 4, 5, 6].map((n) => h('option', { value: n, selected: Number(s.dayStartHour) === n }, `${n}:00`)));
  const pins = h('input', { type: 'checkbox', checked: !!s.pinsDefault });

  const saveAll = () => store.saveSettings({ syncUrl: url.value.trim(), token: token.value.trim(),
    device: device.value.trim() || 'device', dayStartHour: Number(startHour.value), pinsDefault: pins.checked });
  const save = h('button', { class: 'primary', type: 'button', onclick: async () => {
    await saveAll();
    toast('Settings saved');
    syncSoon(0);
  } }, 'Save settings');

  const syncLine = h('p', { class: 'small' });
  const showSync = () => {
    const st = sync.status();
    syncLine.replaceChildren(...[
      st.syncing ? 'Syncing now…' : st.lastSync ? `Last synced ${new Date(st.lastSync).toLocaleString()}` : 'Not synced yet on this device.',
      st.lastError ? h('span', { class: 'error block' }, st.lastError) : null].filter(Boolean));
  };
  showSync();
  const unsub = sync.onStatus(showSync);
  cleanup = async () => unsub();
  const testBtn = h('button', { type: 'button', onclick: async () => {
    await saveAll();
    if (!url.value.trim() || !token.value.trim()) { toast('Enter both the URL and the token.'); return; }
    if (!navigator.onLine) { toast('This device is offline.'); return; }
    try { await sync.ping(); toast('Connected to your sheet ✓'); syncSoon(0); } catch (err) { alert(err.message); }
  } }, 'Test connection');
  const syncBtn = h('button', { type: 'button', onclick: async () => { await saveAll(); await sync.syncNow(); } }, 'Sync now');

  let persisted = 'unknown';
  try { persisted = navigator.storage && navigator.storage.persisted ? ((await navigator.storage.persisted()) ? 'yes' : 'not yet') : 'not supported'; } catch { /* ignore */ }
  const pending = await store.pendingCount();

  const exportBtn = h('button', { type: 'button', class: 'wide', onclick: exportBackup }, 'Export local backup');
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files[0];
    if (!f) return;
    try {
      const taken = await store.importBackup(JSON.parse(await f.text()));
      toast(`Restored ${taken} record${taken === 1 ? '' : 's'}`);
      refreshStatus();
    } catch (err) { alert(err.message); }
    fileIn.value = '';
  });

  add(view, 
    h('h1', {}, 'Settings'),
    h('section', { class: 'card' },
      h('h2', {}, 'Sync'),
      h('p', { class: 'muted small' }, 'In your Daybook sheet, choose Daybook > Show app connection, then copy both values here.'),
      h('label', { class: 'field' }, 'Sync URL', url),
      h('label', { class: 'field' }, 'Token', token),
      h('label', { class: 'field' }, 'This device’s name', device),
      syncLine,
      h('div', { class: 'row gap' }, testBtn, syncBtn)),
    h('section', { class: 'card' },
      h('h2', {}, 'Writing'),
      h('label', { class: 'field' }, 'A new journal day starts at', startHour),
      h('label', { class: 'check' }, pins, ' Pin location on new notes by default')),
    save,
    h('section', { class: 'card' },
      h('h2', {}, 'This device'),
      h('p', {}, `Unsynced changes: ${pending}`),
      h('p', {}, `Protected from automatic clearing: ${persisted}`),
      h('p', { class: 'muted small' }, 'If this phone has been offline a long time, export a backup and AirDrop it or save it to Files. A backup can be restored on any device.'),
      exportBtn,
      h('button', { type: 'button', class: 'wide', onclick: () => fileIn.click() }, 'Restore from backup…'),
      fileIn),
    h('p', { class: 'muted small' }, `Daybook ${APP_VERSION}`));
}

async function exportBackup() {
  const data = await store.exportBackup();
  const name = `daybook-backup-${isoLocal().slice(0, 10)}-${store.getSettings().device.replace(/[^\w-]+/g, '_')}.json`;
  const file = new File([JSON.stringify(data, null, 1)], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = h('a', { href: URL.createObjectURL(file), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

boot();
