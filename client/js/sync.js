// Daybook — sync with the sheet.
//
// One round: send the unsynced changes (each field with the server value it
// was based on), receive everything that changed on the server since our
// cursor, and file both into IndexedDB in one transaction. Rounds repeat
// while there is more to send or receive.
//
// Nothing here ever discards local text: a pending local edit always wins
// over a pulled server value on this device until it has been sent, and the
// sheet keeps both versions whenever two devices changed the same text.

import * as db from './db.js';
import { getSettings } from './store.js';
import { APP_VERSION, isoLocal } from './util.js';

const STORE_OF = { Entries: 'entries', FieldNotes: 'notes', Prompts: 'prompts', Profile: 'profile', Conflicts: 'conflicts' };
const KEY_OF = { entries: 'date', notes: 'id', prompts: 'id', profile: 'field', conflicts: 'id' };
const BATCH = 150;
const TIMEOUT_MS = 45000;

let running = null;
const state = { syncing: false, lastSync: '', lastError: '', lastErrors: [] };
const listeners = new Set();

export function onStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function status() { return { ...state }; }
function set(patch) { Object.assign(state, patch); listeners.forEach((f) => { try { f(status()); } catch { /* ignore */ } }); }

export function configured() {
  const s = getSettings();
  return !!(s.syncUrl && s.token);
}

/** Runs one sync (or joins the one already running). */
export function syncNow() {
  if (!running) running = run().finally(() => { running = null; });
  return running;
}

/** Asks the sheet to pull a day's context right now, then syncs. */
export async function pullContextNow(date) {
  const res = await post({ action: 'pull_context', date, cursor: await cursor(), changes: [] });
  await applyResponse(res, []);
  return res.pulled;
}

/** Checks the URL and token without sending anything. */
export async function ping() {
  return post({ action: 'ping' });
}

async function cursor() {
  const row = await db.get('kv', 'cursor');
  return row ? Number(row.value) || 0 : 0;
}

async function run() {
  if (!configured()) { set({ lastError: 'Not connected yet. Add the sync URL and token in Settings.' }); return status(); }
  if (!navigator.onLine) return status();
  set({ syncing: true });
  try {
    for (let round = 0; round < 40; round++) {
      const pend = (await db.all('pending')).sort((x, y) => (x.at || 0) - (y.at || 0)).slice(0, BATCH);
      const { changes, sent } = await buildChanges(pend);
      const res = await post({ action: 'sync', cursor: await cursor(), changes });
      await applyResponse(res, sent);
      set({ lastErrors: res.errors || [] });
      const fullBatch = pend.length === BATCH && (res.applied || []).length > 0;
      if (!res.more && !fullBatch) break;
    }
    const errs = state.lastErrors;
    set({ syncing: false, lastSync: isoLocal(),
      lastError: errs.length ? `${errs.length} change${errs.length === 1 ? '' : 's'} refused by the sheet: ${errs[0].error}` : '' });
  } catch (err) {
    set({ syncing: false, lastError: err.message || String(err) });
  }
  return status();
}

async function buildChanges(pend) {
  const changes = [], sent = [];
  await db.tx(['entries', 'notes', 'prompts', 'profile', 'conflicts', 'pending'], 'readwrite', async (a) => {
    for (const p of pend) {
      const rec = await a.get(STORE_OF[p.table], p.key);
      if (!rec) { await a.del('pending', p.pk); continue; } // nothing left to send
      const fields = {};
      p.fields.forEach((f) => { fields[f] = rec[f] === undefined ? '' : rec[f]; });
      changes.push({ table: p.table, key: p.key, fields, base: p.base || {} });
      sent.push({ pk: p.pk, v: p.v, fields });
    }
  });
  return { changes, sent };
}

async function post(body) {
  const s = getSettings();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let resp;
  try {
    resp = await fetch(s.syncUrl, {
      method: 'POST',
      // text/plain keeps this a "simple" request: Apps Script cannot answer CORS preflights.
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, token: s.token, device: s.device, app_version: APP_VERSION }),
      redirect: 'follow',
      signal: ctl.signal,
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'The sheet took too long to answer. Will retry.' : 'Could not reach the sheet. Will retry when online.');
  } finally {
    clearTimeout(timer);
  }
  if (!resp.ok) throw new Error(`The sheet answered with an error (HTTP ${resp.status}).`);
  let res;
  try { res = JSON.parse(await resp.text()); } catch {
    throw new Error('The sync URL did not answer like Daybook. Check it ends in /exec and the deployment allows “Anyone”.');
  }
  if (!res.ok) {
    if (res.error === 'unauthorized') throw new Error('The sheet refused the token. Copy it again from Daybook > Show app connection.');
    throw new Error('The sheet reported a problem: ' + (res.message || res.error));
  }
  return res;
}

/** Files a server reply into IndexedDB, all in one transaction. */
async function applyResponse(res, sent) {
  await db.tx(['pending', 'server', 'entries', 'notes', 'prompts', 'profile', 'conflicts', 'context', 'kv'], 'readwrite', async (a) => {
    // 1. Drop what the sheet accepted, unless it was edited again while in flight.
    const applied = new Map((res.applied || []).map((x) => [x.table + '|' + x.key, x]));
    for (const s of sent) {
      const app = applied.get(s.pk);
      if (!app) continue; // refused: stays queued
      const cur = await a.get('pending', s.pk);
      if (!cur) continue;
      if (cur.v === s.v) { await a.del('pending', s.pk); continue; }
      // Edited again meanwhile: what we sent is now the sheet's value, the new base.
      const base = { ...cur.base };
      if (!app.conflict) Object.keys(s.fields).forEach((f) => { base[f] = s.fields[f]; });
      await a.put('pending', { ...cur, base });
    }

    // 2. Take in what changed on the server, keeping any local unsynced fields.
    for (const [table, list] of Object.entries(res.records || {})) {
      const store = STORE_OF[table];
      if (!store) continue;
      const keyField = KEY_OF[store];
      for (const rec of list) {
        const key = String(rec[keyField]);
        const pk = table + '|' + key;
        await a.put('server', { ...rec, pk });
        const pend = await a.get('pending', pk);
        if (!pend) { await a.put(store, rec); continue; }
        const local = await a.get(store, key);
        const merged = { ...rec };
        if (local) pend.fields.forEach((f) => { if (f in local) merged[f] = local[f]; });
        await a.put(store, merged);
      }
    }

    // 3. Context arrives as whole days.
    for (const [date, rows] of Object.entries(res.context || {})) await a.put('context', { date, rows });

    if (res.cursor !== undefined) await a.put('kv', { k: 'cursor', value: res.cursor });
  });
  window.dispatchEvent(new Event('daybook:synced'));
}
