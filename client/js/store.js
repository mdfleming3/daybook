// Daybook — the journal's records on this device.
//
// Every save writes the record and an entry in `pending` in ONE transaction, so
// a change is never stored without also being queued for sync. `pending` holds
// the names of the fields that changed; sync (Phase 4) sends their current
// values together with the last server version as the conflict base.

import * as db from './db.js';
import { APP_VERSION, uuid, isoLocal, timeZone, entryDateFor, wordCount } from './util.js';


// ------------------------------------------------------------------ settings

const DEFAULT_SETTINGS = {
  syncUrl: '',
  token: '',
  device: /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : 'computer',
  dayStartHour: 4,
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
const W_NOTE = ['notes', 'pending', 'server'];

// ------------------------------------------------------------------ field notes

export async function addNote({ text, entry_date, privacy }) {
  const now = new Date();
  const n = {
    id: uuid(), timestamp: isoLocal(now),
    entry_date: entry_date || entryDateFor(now, Number(settings.dayStartHour) || 0),
    text,
    privacy: privacy || 'public',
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

/** Number of (not deleted) notes on each date in `dates`. */
export async function noteCounts(dates) {
  return db.tx(['notes'], 'readonly', async (a) => {
    const out = {};
    for (const d of dates) out[d] = (await a.byIndex('notes', 'entry_date', d)).filter((n) => !n.deleted).length;
    return out;
  });
}

// ------------------------------------------------------------------ backup

const BACKUP_STORES = ['notes', 'profile', 'conflicts', 'pending', 'server'];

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
  await db.tx(['notes', 'profile', 'pending', 'server'], 'readwrite', async (a) => {
    for (const n of d.notes || []) {
      const cur = await a.get('notes', n.id);
      if (!cur || String(n.updated_at) > String(cur.updated_at)) {
        await a.put('notes', n);
        await markPending(a, 'FieldNotes', n.id, Object.keys(n).filter((k) => k !== 'id' && k !== 'rev' && k !== 'place_name'));
        taken++;
      }
    }
    for (const p of d.profile || []) if (!(await a.get('profile', p.field))) await a.put('profile', p);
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
  if (c.table === 'FieldNotes') await updateNote(c.record_key, { [c.field]: text });
  else if (c.table === 'Profile') await saveProfile(c.record_key, text);
  await db.tx(['conflicts', 'pending', 'server', 'notes'], 'readwrite', async (a) => {
    await a.put('conflicts', { ...c, resolved: true });
    await markPending(a, 'Conflicts', c.id, ['resolved']);
    const others = (await a.all('conflicts')).filter((x) =>
      x.id !== c.id && x.table === c.table && x.record_key === c.record_key && !isTrue(x.resolved));
    const store = c.table === 'FieldNotes' ? 'notes' : null;
    if (store && !others.length) {
      const rec = await a.get(store, c.record_key);
      if (rec) await a.put(store, { ...rec, has_conflict: false }); // the sheet clears its own flag
    }
  });
  notifyChanged();
}

// ------------------------------------------------------------------ retired data

const RETIRED = ['lat', 'lng', 'accuracy_m', 'place_name', 'seal_until', 'mentions_living_others'];

/** One time per device: deletes removed features' data (entries, context, prompts, pins, seals). */
export async function purgeRetired() {
  if (localStorage.getItem('purged-v4')) return;
  await db.tx(['entries', 'context', 'prompts', 'notes', 'pending', 'server', 'conflicts'], 'readwrite', async (a) => {
    for (const s of ['entries', 'context', 'prompts']) for (const r of await a.all(s)) await a.del(s, r[s === 'entries' || s === 'context' ? 'date' : 'id']);
    for (const r of await a.all('conflicts')) if (r.table === 'Entries') await a.del('conflicts', r.id);
    for (const s of ['pending', 'server']) {
      for (const r of await a.all(s)) {
        if (/^(Entries|Prompts)\|/.test(r.pk)) { await a.del(s, r.pk); continue; }
        if (s === 'pending') {
          const fields = r.fields.filter((f) => !RETIRED.includes(f));
          if (!fields.length) await a.del(s, r.pk);
          else if (fields.length !== r.fields.length) await a.put(s, { ...r, fields });
        }
      }
    }
    for (const n of await a.all('notes')) {
      if (!RETIRED.some((f) => f in n) && n.privacy !== 'sealed') continue;
      const c = { ...n };
      RETIRED.forEach((f) => delete c[f]);
      if (c.privacy === 'sealed') c.privacy = 'family';
      await a.put('notes', c);
    }
  });
  for (const k of Object.keys(localStorage)) if (/^(draft-min-|timer-|purged-v)/.test(k)) localStorage.removeItem(k);
  for (const k of Object.keys(sessionStorage)) if (k.startsWith('timer-')) sessionStorage.removeItem(k);
  localStorage.setItem('purged-v4', '1');
}
