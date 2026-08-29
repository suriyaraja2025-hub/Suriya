// Watch Log — persistence.
//
// Storage is IndexedDB, and the log of what happened is APPEND-ONLY. Nothing
// the supervisor records is ever updated in place or deleted:
//
//   * marking a checkpoint appends an `entry` event
//   * correcting it appends ANOTHER `entry` event for the same
//     (student, day, checkpoint) with a higher `rev`
//   * the "current" value is simply the event with the highest `rev`
//   * every earlier revision stays in the database with its own timestamp
//
// The same applies to incidents (`iid` groups the revisions of one incident)
// and to students (`sid` groups them). Removing a student appends an
// `archived` state, it does not erase them — their logged history has to stay
// attributable to be usable as evidence.
//
// `rev` comes from a single persistent counter rather than the clock, so
// ordering survives a phone whose time is wrong or that changes timezone.

import { newId, withDefaults, DEFAULT_SETTINGS } from './model.js';

const DB_NAME = 'watchlog';
const DB_VERSION = 1;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('events')) {
        const s = db.createObjectStore('events', { keyPath: 'id' });
        s.createIndex('type_dkey', ['type', 'dkey']);
        s.createIndex('sid', 'sid');
        s.createIndex('rev', 'rev');
      }
      if (!db.objectStoreNames.contains('photos')) {
        db.createObjectStore('photos', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'k' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Database is blocked by another open tab of Watch Log. Close the other tab and reload.'));
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Write failed'));
    tx.onabort = () => reject(tx.error || new Error('Write aborted — the browser may be out of storage.'));
  });
}

function collect(request) {
  return new Promise((resolve, reject) => {
    const out = [];
    request.onsuccess = () => {
      const cur = request.result;
      if (cur) { out.push(cur.value); cur.continue(); } else resolve(out);
    };
    request.onerror = () => reject(request.error);
  });
}

/* ------------------------------------------------------------------ *
 * Appending events
 * ------------------------------------------------------------------ */

/**
 * Append one or more events atomically, stamping each with the next `rev`
 * from the persistent counter. Resolves only once the transaction has
 * actually committed, so callers can trust "saved" to mean saved.
 */
export async function append(events) {
  const list = Array.isArray(events) ? events : [events];
  if (!list.length) return list;
  const db = await openDB();
  const tx = db.transaction(['events', 'meta'], 'readwrite');
  const meta = tx.objectStore('meta');
  const store = tx.objectStore('events');

  const got = meta.get('rev');
  got.onsuccess = () => {
    let rev = got.result?.v || 0;
    for (const e of list) {
      if (!e.id) e.id = newId();
      if (!e.at) e.at = new Date().toISOString();
      if (e.dkey === undefined) e.dkey = '';
      rev += 1;
      e.rev = rev;
      store.put(e);
    }
    meta.put({ k: 'rev', v: rev });
  };

  await done(tx);
  return list;
}

/**
 * Import path: write events that already carry their own ids and revs,
 * skipping any id already present (import is additive and idempotent), then
 * lift the local counter above anything imported.
 */
export async function mergeEvents(events) {
  if (!events.length) return { added: 0, skipped: 0 };
  const db = await openDB();
  const tx = db.transaction(['events', 'meta'], 'readwrite');
  const store = tx.objectStore('events');
  const meta = tx.objectStore('meta');
  let added = 0, skipped = 0, maxRev = 0;

  for (const e of events) {
    if (typeof e.rev === 'number' && e.rev > maxRev) maxRev = e.rev;
    const get = store.get(e.id);
    get.onsuccess = () => {
      if (get.result) { skipped++; return; }
      store.put(e);
      added++;
    };
  }

  const got = meta.get('rev');
  got.onsuccess = () => {
    const cur = got.result?.v || 0;
    if (maxRev > cur) meta.put({ k: 'rev', v: maxRev });
  };

  await done(tx);
  return { added, skipped };
}

/* ------------------------------------------------------------------ *
 * Reading events
 * ------------------------------------------------------------------ */

const HIGH = '￿';

/** All events of a type whose day key falls in [from, to] (inclusive). */
export async function eventsInRange(type, from, to) {
  const db = await openDB();
  const tx = db.transaction('events', 'readonly');
  const idx = tx.objectStore('events').index('type_dkey');
  const range = IDBKeyRange.bound([type, from], [type, to + HIGH]);
  return collect(idx.openCursor(range));
}

export async function eventsOfType(type) {
  return eventsInRange(type, '', HIGH);
}

export async function allEvents() {
  const db = await openDB();
  const tx = db.transaction('events', 'readonly');
  return collect(tx.objectStore('events').openCursor());
}

export async function countEvents() {
  const db = await openDB();
  const tx = db.transaction('events', 'readonly');
  return new Promise((resolve, reject) => {
    const r = tx.objectStore('events').count();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/* ------------------------------------------------------------------ *
 * Reducing an append-only log to "what is true now"
 * ------------------------------------------------------------------ */

/** Latest revision per (student, day, checkpoint). */
export function reduceEntries(events) {
  const m = new Map();
  for (const e of events) {
    const k = `${e.sid}|${e.dkey}|${e.cp}`;
    const prev = m.get(k);
    if (!prev || e.rev > prev.rev) m.set(k, e);
  }
  return m;
}

/** Every revision for one cell, oldest first. */
export function revisionsFor(events, sid, dkey, cp) {
  return events
    .filter(e => e.sid === sid && e.dkey === dkey && e.cp === cp)
    .sort((a, b) => a.rev - b.rev);
}

/** Latest revision per student, as a Map sid -> record. */
export function reduceStudents(events) {
  const m = new Map();
  for (const e of events) {
    const prev = m.get(e.sid);
    if (!prev || e.rev > prev.rev) m.set(e.sid, e);
  }
  return m;
}

/** Latest revision per incident. Voided incidents are kept but flagged. */
export function reduceIncidents(events) {
  const m = new Map();
  for (const e of events) {
    const prev = m.get(e.iid);
    if (!prev || e.rev > prev.rev) m.set(e.iid, e);
  }
  return m;
}

/* ------------------------------------------------------------------ *
 * Photos
 * ------------------------------------------------------------------ */

export async function putPhoto(rec) {
  const db = await openDB();
  const tx = db.transaction('photos', 'readwrite');
  tx.objectStore('photos').put(rec);
  await done(tx);
  return rec;
}

/** Additive: never replaces an existing photo id. */
export async function mergePhotos(recs) {
  if (!recs.length) return { added: 0, skipped: 0 };
  const db = await openDB();
  const tx = db.transaction('photos', 'readwrite');
  const store = tx.objectStore('photos');
  let added = 0, skipped = 0;
  for (const r of recs) {
    const get = store.get(r.id);
    get.onsuccess = () => {
      if (get.result) { skipped++; return; }
      store.put(r);
      added++;
    };
  }
  await done(tx);
  return { added, skipped };
}

export async function getPhoto(id) {
  const db = await openDB();
  const tx = db.transaction('photos', 'readonly');
  return new Promise((resolve, reject) => {
    const r = tx.objectStore('photos').get(id);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => reject(r.error);
  });
}

export async function getPhotos(ids) {
  const out = [];
  for (const id of ids) {
    const p = await getPhoto(id);
    if (p) out.push(p);
  }
  return out;
}

export async function allPhotoRecords() {
  const db = await openDB();
  const tx = db.transaction('photos', 'readonly');
  return collect(tx.objectStore('photos').openCursor());
}

export async function allPhotoIds() {
  const db = await openDB();
  const tx = db.transaction('photos', 'readonly');
  return new Promise((resolve, reject) => {
    const r = tx.objectStore('photos').getAllKeys();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function deletePhotos(ids) {
  if (!ids.length) return 0;
  const db = await openDB();
  const tx = db.transaction('photos', 'readwrite');
  const store = tx.objectStore('photos');
  for (const id of ids) store.delete(id);
  await done(tx);
  return ids.length;
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export async function getMeta(key, fallback = null) {
  const db = await openDB();
  const tx = db.transaction('meta', 'readonly');
  return new Promise((resolve, reject) => {
    const r = tx.objectStore('meta').get(key);
    r.onsuccess = () => resolve(r.result ? r.result.v : fallback);
    r.onerror = () => reject(r.error);
  });
}

export async function setMeta(key, value) {
  const db = await openDB();
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ k: key, v: value });
  await done(tx);
  return value;
}

export async function loadSettings() {
  return withDefaults(await getMeta('settings', DEFAULT_SETTINGS));
}

export async function saveSettings(s) {
  return setMeta('settings', withDefaults(s));
}

/* ------------------------------------------------------------------ *
 * Storage health
 * ------------------------------------------------------------------ */

export async function storageInfo() {
  const info = { usage: null, quota: null, persisted: null };
  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      info.usage = est.usage ?? null;
      info.quota = est.quota ?? null;
    }
    if (navigator.storage?.persisted) info.persisted = await navigator.storage.persisted();
  } catch { /* best effort only */ }
  return info;
}

/** Ask the browser not to evict this database when the phone is low on space. */
export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch { /* ignore */ }
  return false;
}
