// Daybook — the journal's records on this device.
//
// Every save writes the record and an entry in `pending` in ONE transaction, so
// a change is never stored without also being queued for sync. `pending` holds
// the names of the fields that changed; sync (Phase 4) sends their current
// values together with the last server version as the conflict base.

import * as db from './db.js';
import { APP_VERSION, uuid, isoLocal, timeZone, entryDateFor, daysBetween, hash, wordCount } from './util.js';

export const TEXT_FIELDS = ['day', 'material', 'senses', 'people', 'inner', 'prompt_answer'];
export const PROMPT_REPEAT_DAYS = 120;

// ------------------------------------------------------------------ settings

const DEFAULT_SETTINGS = {
  syncUrl: '',
  token: '',
  device: /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : 'computer',
  dayStartHour: 4,
  pinsDefault: false,
};

let settings = { ...DEFAULT_SETTINGS };

export async function loadSettings() {
  const row = await db.get('kv', 'settings');
  settings = { ...DEFAULT_SETTINGS, ...(row ? row.value : {}) };
  return settings;
}

export function getSettings() {
  return settings;
}

export async function saveSettings(patch) {
  settings = { ...settings, ...patch };
  await db.put('kv', { k: 'settings', value: settings });
  return settings;
}

export function today() {
  return entryDateFor(new Date(), Number(settings.dayStartHour) || 0);
}

// ------------------------------------------------------------------ pending queue

/**
 * Queues fields of a record for sync. The conflict base of each field is the
 * server's value at the moment the field FIRST became unsynced, so a pull that
 * arrives later can never make a stale edit look current.
 * `v` changes on every write, so sync can tell an edit made while a push was
 * in flight from the one it sent.
 */
async function markPending(a, table, key, fields) {
  const pk = table + '|' + key;
  const cur = await a.get('pending', pk);
  const server = await a.get('server', pk);
  const set = new Set(cur ? cur.fields : []);
  const base = { ...(cur ? cur.base : {}) };
  fields.forEach((f) => {
    set.add(f);
    if (!(f in base)) base[f] = server && server[f] !== undefined ? server[f] : '';
  });
  await a.put('pending', {
    pk, table, key, fields: [...set], base,
    at: cur ? cur.at : Date.now(), v: uuid(),
  });
}

/** Tells the app something was saved locally (updates the counter, schedules a sync). */
function notifyChanged() {
  window.dispatchEvent(new Event('daybook:changed'));
}

export const pendingCount = () => db.count('pending');

// Stores a save may touch, including `server` (read for conflict bases).
const W_ENTRY = ['entries', 'pending', 'prompts', 'server'];
const W_NOTE = ['notes', 'pending', 'server'];

// ------------------------------------------------------------------ entries

function blankEntry(date) {
  const now = isoLocal();
  return {
    date, day: '', material: '', senses: '', people: '', inner: '',
    prompt_id: '', prompt_text: '', prompt_answer: '',
    entry_type: 'full', privacy: 'family', seal_until: '', mentions_living_others: false,
    word_count: 0, tz: timeZone(), created_at: now, updated_at: now,
    device: settings.device, app_version: APP_VERSION, has_conflict: false,
  };
}

export const getEntry = (date) => db.get('entries', date);

export function entryWords(e) {
  return e ? TEXT_FIELDS.reduce((n, f) => n + wordCount(e[f]), 0) : 0;
}

/** Applies `patch` to the day's entry (creating it if needed) and queues it. */
export async function saveEntry(date, patch) {
  const out = await db.tx(W_ENTRY, 'readwrite', async (a) => {
    const existing = await a.get('entries', date);
    if (!existing && Object.values(patch).every((v) => v === '')) return null; // nothing to create
    const e = existing ? { ...existing } : blankEntry(date);
    const changed = Object.keys(patch).filter((k) => e[k] !== patch[k]);
    if (existing && !changed.length) return e;
    Object.assign(e, patch, {
      updated_at: isoLocal(), tz: timeZone(), device: settings.device, app_version: APP_VERSION,
    });
    e.word_count = entryWords(e);
    await a.put('entries', e);
    const meta = ['updated_at', 'tz', 'device', 'app_version'];
    const fields = existing ? [...changed, ...meta]
      : Object.keys(e).filter((k) => k !== 'date' && k !== 'word_count' && (e[k] !== '' || k in patch));
    await markPending(a, 'Entries', date, fields);

    // A bank prompt counts as "used" once it has an answer (for the 120-day rule).
    if ('prompt_answer' in patch && e.prompt_answer && e.prompt_id && !e.prompt_id.startsWith('seed-')) {
      const p = await a.get('prompts', e.prompt_id);
      if (p && String(p.last_used || '') < date) {
        await a.put('prompts', { ...p, last_used: date });
        await markPending(a, 'Prompts', p.id, ['last_used']);
      }
    }
    return e;
  });
  notifyChanged();
  return out;
}

// ------------------------------------------------------------------ field notes

export async function addNote({ text, entry_date, privacy }) {
  const now = new Date();
  const n = {
    id: uuid(), timestamp: isoLocal(now),
    entry_date: entry_date || entryDateFor(now, Number(settings.dayStartHour) || 0),
    text, lat: '', lng: '', accuracy_m: '', place_name: '',
    privacy: privacy || 'family', seal_until: '', mentions_living_others: false,
    created_at: isoLocal(now), updated_at: isoLocal(now), device: settings.device,
    deleted: false, has_conflict: false,
  };
  await db.tx(W_NOTE, 'readwrite', async (a) => {
    await a.put('notes', n);
    await markPending(a, 'FieldNotes', n.id,
      Object.keys(n).filter((k) => k !== 'id' && k !== 'place_name' && n[k] !== ''));
  });
  notifyChanged();
  return n;
}

export async function updateNote(id, patch) {
  const out = await db.tx(W_NOTE, 'readwrite', async (a) => {
    const n = await a.get('notes', id);
    if (!n) return null;
    const changed = Object.keys(patch).filter((k) => n[k] !== patch[k]);
    if (!changed.length) return n;
    const out = { ...n, ...patch, updated_at: isoLocal(), device: settings.device };
    await a.put('notes', out);
    await markPending(a, 'FieldNotes', id, [...changed, 'updated_at', 'device']);
    return out;
  });
  notifyChanged();
  return out;
}

export const deleteNote = (id) => updateNote(id, { deleted: true });

export async function notesFor(date) {
  const list = await db.tx(['notes'], 'readonly', (a) => a.byIndex('notes', 'entry_date', date));
  return list.filter((n) => !n.deleted).sort((x, y) => String(x.timestamp).localeCompare(String(y.timestamp)));
}

export const getNote = (id) => db.get('notes', id);

// ------------------------------------------------------------------ days overview

/** Status of each date in `dates`: entry type, words, note count, conflict flag. */
export async function dayStatuses(dates) {
  return db.tx(['entries', 'notes'], 'readonly', async (a) => {
    const out = {};
    for (const d of dates) {
      const e = await a.get('entries', d);
      const notes = (await a.byIndex('notes', 'entry_date', d)).filter((n) => !n.deleted).length;
      out[d] = { entry: e || null, words: entryWords(e), notes };
    }
    return out;
  });
}

export const getContext = (date) => db.get('context', date);

// ------------------------------------------------------------------ prompts

// Used until the full prompt bank arrives from the sheet (Phase 5).
export const SEED_PROMPTS = [
  { id: 'seed-1', theme: 'home and objects', text: 'Give a room-by-room tour of your home to someone in 2126.' },
  { id: 'seed-2', theme: 'money and the cost of living', text: "What did this week's groceries cost? List items and prices." },
  { id: 'seed-3', theme: 'technology and media habits', text: 'How did you learn something today? Who told you, and through what?' },
  { id: 'seed-4', theme: 'things disappearing and appearing', text: 'What does everyone do now that will seem strange in 50 years?' },
  { id: 'seed-5', theme: 'food and cooking', text: 'Write down a family recipe the way you actually make it.' },
];

function isActive(p) {
  return !(p.active === false || p.active === 'FALSE' || p.active === 'false');
}

/**
 * Picks the day's question: active, not used within 120 days of `date`
 * (either side, so back-filling respects it too), stable for a given date,
 * skipping any ids in `exclude`.
 */
export async function choosePrompt(date, exclude = []) {
  const bank = (await db.all('prompts')).filter(isActive);
  const pool = bank.length ? bank : SEED_PROMPTS;
  let eligible = pool.filter((p) => !exclude.includes(p.id) &&
    (!p.last_used || Math.abs(daysBetween(String(p.last_used).slice(0, 10), date)) >= PROMPT_REPEAT_DAYS));
  if (!eligible.length) eligible = pool.filter((p) => !exclude.includes(p.id));
  if (!eligible.length) eligible = pool;
  eligible.sort((x, y) => String(x.id).localeCompare(String(y.id)));
  return eligible[hash(date + '|' + exclude.length) % eligible.length];
}

// ------------------------------------------------------------------ backup

const BACKUP_STORES = ['entries', 'notes', 'prompts', 'profile', 'conflicts', 'context', 'pending', 'server'];

export async function exportBackup() {
  const data = await db.tx(BACKUP_STORES, 'readonly', async (a) => {
    const o = {};
    for (const s of BACKUP_STORES) o[s] = await a.all(s);
    return o;
  });
  return {
    format: 'daybook-backup', format_version: 1, app_version: APP_VERSION,
    exported_at: isoLocal(), device: settings.device, data,
  };
}

/**
 * Restores a backup file onto this device without losing anything already here:
 * a record is taken from the backup only if it is missing here or newer there,
 * and everything taken is queued for sync.
 */
export async function importBackup(json) {
  if (!json || json.format !== 'daybook-backup') throw new Error('This is not a Daybook backup file.');
  const d = json.data || {};
  let taken = 0;
  await db.tx(['entries', 'notes', 'prompts', 'profile', 'context', 'pending', 'server'], 'readwrite', async (a) => {
    for (const e of d.entries || []) {
      const cur = await a.get('entries', e.date);
      if (!cur || String(e.updated_at) > String(cur.updated_at)) {
        await a.put('entries', e);
        await markPending(a, 'Entries', e.date, Object.keys(e).filter((k) => k !== 'date' && k !== 'rev' && k !== 'word_count'));
        taken++;
      }
    }
    for (const n of d.notes || []) {
      const cur = await a.get('notes', n.id);
      if (!cur || String(n.updated_at) > String(cur.updated_at)) {
        await a.put('notes', n);
        await markPending(a, 'FieldNotes', n.id, Object.keys(n).filter((k) => k !== 'id' && k !== 'rev' && k !== 'place_name'));
        taken++;
      }
    }
    for (const p of d.prompts || []) if (!(await a.get('prompts', p.id))) await a.put('prompts', p);
    for (const p of d.profile || []) if (!(await a.get('profile', p.field))) await a.put('profile', p);
    for (const c of d.context || []) if (!(await a.get('context', c.date))) await a.put('context', c);
  });
  notifyChanged();
  return taken;
}

// ------------------------------------------------------------------ profile

export const allProfile = () => db.all('profile');

export async function saveProfile(field, value) {
  await db.tx(['profile', 'pending', 'server'], 'readwrite', async (a) => {
    const cur = await a.get('profile', field);
    if (cur && cur.value === value) return;
    await a.put('profile', { ...(cur || { field }), value, as_of: isoLocal().slice(0, 10) });
    await markPending(a, 'Profile', field, ['value', 'as_of']);
  });
  notifyChanged();
}

// ------------------------------------------------------------------ conflicts

const isTrue = (v) => v === true || v === 'TRUE' || v === 'true';

export async function openConflicts() {
  return (await db.all('conflicts')).filter((c) => !isTrue(c.resolved))
    .sort((x, y) => String(x.detected_at).localeCompare(String(y.detected_at)));
}

/**
 * Settles one conflict: writes the chosen or merged text into the record,
 * then marks the conflict resolved (queued after the text, so the sheet sees
 * them in that order). The other version stays in the Conflicts tab.
 */
export async function resolveConflict(c, text) {
  if (c.table === 'Entries') await saveEntry(c.record_key, { [c.field]: text });
  else if (c.table === 'FieldNotes') await updateNote(c.record_key, { [c.field]: text });
  else if (c.table === 'Profile') await saveProfile(c.record_key, text);
  await db.tx(['conflicts', 'pending', 'server', 'entries', 'notes'], 'readwrite', async (a) => {
    await a.put('conflicts', { ...c, resolved: true });
    await markPending(a, 'Conflicts', c.id, ['resolved']);
    const others = (await a.all('conflicts')).filter((x) =>
      x.id !== c.id && x.table === c.table && x.record_key === c.record_key && !isTrue(x.resolved));
    const store = c.table === 'Entries' ? 'entries' : c.table === 'FieldNotes' ? 'notes' : null;
    if (store && !others.length) {
      const rec = await a.get(store, c.record_key);
      if (rec) await a.put(store, { ...rec, has_conflict: false }); // the sheet clears its own flag
    }
  });
  notifyChanged();
}
