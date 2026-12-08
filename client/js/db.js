// Daybook — IndexedDB. Everything is written here first; the sheet is updated later by sync.

const DB_NAME = 'daybook';
const DB_VERSION = 1;

let dbPromise;

export function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('entries', { keyPath: 'date' });
      const notes = d.createObjectStore('notes', { keyPath: 'id' });
      notes.createIndex('entry_date', 'entry_date');
      d.createObjectStore('prompts', { keyPath: 'id' });
      d.createObjectStore('profile', { keyPath: 'field' });
      d.createObjectStore('conflicts', { keyPath: 'id' });
      d.createObjectStore('context', { keyPath: 'date' });  // { date, rows: [...] }
      d.createObjectStore('pending', { keyPath: 'pk' });    // unsynced changes: { pk, table, key, fields: [...] }
      d.createObjectStore('server', { keyPath: 'pk' });     // last version seen from the server (conflict base)
      d.createObjectStore('kv', { keyPath: 'k' });          // settings, sync cursor
    };
    r.onsuccess = () => {
      const d = r.result;
      d.onversionchange = () => { d.close(); location.reload(); };
      resolve(d);
    };
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('Daybook is open in another tab that must be closed first.'));
  });
  return dbPromise;
}

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/**
 * Runs fn inside one transaction. Everything fn writes commits together or not
 * at all. Only await the api's own calls inside fn.
 */
export async function tx(stores, mode, fn) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let result;
    const api = {
      get: (s, k) => req(t.objectStore(s).get(k)),
      all: (s) => req(t.objectStore(s).getAll()),
      put: (s, v) => req(t.objectStore(s).put(v)),
      del: (s, k) => req(t.objectStore(s).delete(k)),
      byIndex: (s, i, v) => req(t.objectStore(s).index(i).getAll(v)),
      countIndex: (s, i, v) => req(t.objectStore(s).index(i).count(v)),
      count: (s) => req(t.objectStore(s).count()),
      clear: (s) => req(t.objectStore(s).clear()),
    };
    Promise.resolve()
      .then(() => fn(api))
      .then((r) => { result = r; }, (e) => { try { t.abort(); } catch { /* already done */ } reject(e); });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Save was cancelled'));
  });
}

export const get = (s, k) => tx([s], 'readonly', (a) => a.get(s, k));
export const all = (s) => tx([s], 'readonly', (a) => a.all(s));
export const put = (s, v) => tx([s], 'readwrite', (a) => a.put(s, v));
export const count = (s) => tx([s], 'readonly', (a) => a.count(s));
