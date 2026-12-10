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
  await store.purgeRetired().catch(() => {});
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
  if (typing || screen === 'note' || screen === 'settings') return;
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

const CLOUD = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="M7 19a5 5 0 0 1-.6-9.96A6.5 6.5 0 0 1 19 9.5a4.75 4.75 0 0 1-.25 9.5z"/></svg>';

/** Sync status as a colored cloud: green synced, gray syncing, amber waiting (with count), red offline or error. */
export async function refreshStatus() {
  const n = await store.pendingCount();
  const el = document.getElementById('status');
  if (!el) return;
  const st = sync.status();
  let state, label;
  if (!navigator.onLine) { state = 'bad'; label = 'Offline' + (n ? `, ${n} waiting` : ''); }
  else if (st.syncing) { state = 'busy'; label = 'Syncing'; }
  else if (!sync.configured()) { state = 'bad'; label = 'Not connected. Tap to set up.'; }
  else if (st.lastError) { state = 'bad'; label = st.lastError; }
  else if (n) { state = 'wait'; label = `${n} waiting to sync. Tap to sync now.`; }
  else { state = 'ok'; label = 'All synced. Tap to sync now.'; }
  if (!el.firstElementChild) el.innerHTML = CLOUD + '<span class="count"></span>';
  el.lastElementChild.textContent = n && state !== 'busy' ? (n > 99 ? '99+' : String(n)) : '';
  el.className = 'cloud ' + state;
  el.title = label;
  el.setAttribute('aria-label', label);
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
    else if (name === 'days') await renderDays(view);
    else if (name === 'day') await renderDay(view, a);
    else if (name === 'settings') await renderSettings(view);
    else if (name === 'merge') await renderMerge(view);
    else if (name === 'connect') { await store.saveSettings({ syncUrl: decodeURIComponent(parts.slice(1).join('/')) }); toast('Sync URL filled in. Now paste the token.'); go('#/settings'); return; }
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

// ------------------------------------------------------------------ home

async function renderHome(view) {
  const date = store.today();
  const [notes, conflicts] = await Promise.all([store.notesFor(date), store.openConflicts()]);
  if (conflicts.length) {
    add(view, h('a', { class: 'banner', href: '#/merge' },
      `${conflicts.length} piece${conflicts.length === 1 ? '' : 's'} of text ${conflicts.length === 1 ? 'was' : 'were'} changed on two devices. Both versions are kept. Tap to merge.`));
  }

  const status = h('span', { class: 'muted small' });
  const ta = autosize(h('textarea', { class: 'note-input', rows: 3, placeholder: 'Write a note…', 'aria-label': 'Field note' }));
  const save = h('button', { class: 'send', type: 'button', disabled: true, 'aria-label': 'Save note', title: 'Save note' }, '↑');
  ta.addEventListener('input', () => { save.disabled = !ta.value.trim(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save.click(); });
  save.addEventListener('click', async () => {
    const text = ta.value.trim();
    if (!text) return;
    // Clear the box before saving so anything typed meanwhile is kept for the next note.
    ta.value = ''; ta.dispatchEvent(new Event('input'));
    let n;
    try {
      n = await store.addNote({ text });
    } catch (err) {
      ta.value = text + (ta.value ? '\n' + ta.value : ''); ta.dispatchEvent(new Event('input'));
      alert('Could not save the note: ' + err.message);
      return;
    }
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


  const list = h('ul', { class: 'notes' });
  renderNotesList(list, notes);
  const notesHead = h('h2', { class: 'section-head' }, notes.length ? `Today’s notes (${notes.length})` : 'Today’s notes');

  add(view, 
    h('h1', {}, longDate(date)),
    h('section', { class: 'card composer' }, ta, h('div', { class: 'row' }, status, h('span', { class: 'grow' }), save)),
    notesHead,
    list,
    installHint());
}

function renderNotesList(ul, notes) {
  ul.replaceChildren(...(notes.length ? notes.map((n) =>
    h('li', {}, h('a', { href: `#/note/${n.id}` },
      h('span', { class: 'time' }, clock(n.timestamp)),
      h('span', { class: 'text' }, n.text))))
    : [h('li', { class: 'muted empty' }, 'No notes yet.')]));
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
  const privacy = privacySelect(n ? n.privacy : 'public');
  const status = null;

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
    h('section', { class: 'card' }, ta),
    h('label', { class: 'field' }, 'Belongs to day', dateIn),
    h('label', { class: 'field' }, 'Privacy', privacy),
    h('div', { class: 'row gap' }, del, h('span', { class: 'grow' }),
      h('button', { type: 'button', onclick: () => history.back() }, 'Cancel'), save));
}

function privacySelect(value) {
  return h('select', {},
    ...[['public', 'Historians (public)'], ['family', 'Family only']].map(([v, label]) =>
      h('option', { value: v, selected: v === value }, label)));
}

// ------------------------------------------------------------------ days

async function renderDays(view, span = 60) {
  const today = store.today();
  const dates = Array.from({ length: span }, (_, i) => addDays(today, -i));
  const counts = await store.noteCounts(dates);
  const jump = h('input', { type: 'date', max: today, 'aria-label': 'Go to date' });
  jump.addEventListener('change', () => { if (jump.value) go(`#/day/${jump.value}`); });

  const list = h('ul', { class: 'days' }, ...dates.map((d) => {
    const n = counts[d] || 0;
    return h('li', {}, h('a', { href: `#/day/${d}` },
      h('span', { class: 'grow' }, d === today ? 'Today' : shortDate(d)),
      h('span', { class: n ? 'badge' : 'badge empty' }, n ? `${n} note${n === 1 ? '' : 's'}` : '—')));
  }));
  const more = h('button', { type: 'button', class: 'wide', onclick: () => { view.replaceChildren(); renderDays(view, span + 60); } }, 'Show earlier days');
  add(view, h('h1', {}, 'Days'), h('label', { class: 'field' }, 'Go to a date', jump), list, more);
}

async function renderDay(view, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) { go('#/days'); return; }
  const notes = await store.notesFor(date);
  add(view, h('h1', {}, longDate(date)));

  const ul = h('ul', { class: 'notes' });
  renderNotesList(ul, notes);
  add(view, ul, h('a', { class: 'button', href: `#/note/new/${date}` }, '+ Add a note to this day'));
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
  const label = c.table === 'FieldNotes' ? 'Field note' : `Profile · ${c.record_key}`;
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

  const saveAll = () => store.saveSettings({ syncUrl: url.value.trim(), token: token.value.trim(),
    device: device.value.trim() || 'device', dayStartHour: Number(startHour.value) });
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
      h('label', { class: 'field' }, 'A new journal day starts at', startHour)),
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
