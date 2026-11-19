// Cafe Duty: storage.
//
// One IndexedDB object store of key/value records:
//   'settings'        group names, station counts, last backup time
//   'students'        array of { id, name, group, archived }
//   'day:YYYY-MM-DD'  one record per day: group on duty, layout, every slot
//
// Every write resolves only after the transaction has committed, so the UI
// never shows something as saved that is not on the device.
// The database name is different from Watch Log's, so the two apps can live
// on the same site without touching each other's data.

const DB_NAME = 'cafeduty';
const DB_VERSION = 1;
let dbp = null;

export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'k' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Cafe Duty is open in another tab. Close it and reload.'));
  });
  return dbp;
}

function tx(mode, fn) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const t = db.transaction('kv', mode);
    const store = t.objectStore('kv');
    let result;
    Promise.resolve(fn(store, r => (result = r))).catch(reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Save was cancelled by the browser.'));
  }));
}

export function get(k) {
  return tx('readonly', (store, done) => {
    const r = store.get(k);
    r.onsuccess = () => done(r.result ? r.result.v : undefined);
  });
}

export function put(k, v) {
  return tx('readwrite', store => { store.put({ k, v }); });
}

export function putMany(entries) {
  return tx('readwrite', store => { for (const [k, v] of entries) store.put({ k, v }); });
}

// Every value whose key is between lo and hi (inclusive), in key order.
export function range(lo, hi) {
  return tx('readonly', (store, done) => {
    const r = store.getAll(IDBKeyRange.bound(lo, hi));
    r.onsuccess = () => done(r.result.map(x => x.v));
  });
}

export function allEntries() {
  return tx('readonly', (store, done) => {
    const r = store.getAll();
    r.onsuccess = () => done(r.result);
  });
}

export const getDay = date => get(`day:${date}`);
export const putDay = day => put(`day:${day.date}`, day);
export const daysBetween = (from, to) => range(`day:${from}`, `day:${to}`);

export async function storageInfo() {
  const info = { persisted: null, usage: null, quota: null };
  try {
    if (navigator.storage?.persisted) info.persisted = await navigator.storage.persisted();
    if (navigator.storage?.estimate) Object.assign(info, await navigator.storage.estimate());
  } catch {}
  return info;
}

export async function askPersist() {
  try { if (navigator.storage?.persist) return await navigator.storage.persist(); } catch {}
  return false;
}
