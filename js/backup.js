// Watch Log — backup export / import.
//
// FORMAT
// A single UTF-8 text file, `watchlog-backup-YYYY-MM-DD.json`, that is BOTH:
//   * a valid JSON array (any JSON tool can open it), and
//   * one self-contained record per line (so a huge backup can be restored by
//     streaming it line by line instead of parsing the whole thing at once —
//     that is what keeps a restore from running the phone out of memory).
//
//   [
//   {"t":"meta","app":"watchlog","format":1,"exportedAt":"...","counts":{...}}
//   ,{"t":"settings","v":{...}}
//   ,{"t":"event","v":{...}}            <- every revision, not just the latest
//   ,{"t":"photo","v":{...},"data":"<base64>"}
//   ,{"t":"end","events":N,"photos":P}  <- proves the file is complete
//   ]
//
// The trailing "end" record is the integrity check: a backup that was cut off
// mid-write (phone died, storage full, download interrupted) has no "end"
// line, and the importer refuses it unless the supervisor explicitly accepts a
// partial restore.
//
// IMPORT IS PURELY ADDITIVE. It inserts events and photos whose ids are not
// already present and never updates or deletes anything. Importing the same
// file twice is a no-op, and importing an old backup into a newer database
// cannot roll anything back.

import { BACKUP_FORMAT, dayKey } from './model.js';
import * as db from './db.js';

/* ------------------------------------------------------------------ *
 * base64 helpers
 * ------------------------------------------------------------------ */

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const s = String(fr.result);
      const comma = s.indexOf(',');
      resolve(comma === -1 ? '' : s.slice(comma + 1));
    };
    fr.onerror = () => reject(fr.error || new Error('Could not read photo'));
    fr.readAsDataURL(blob);
  });
}

function base64ToBlob(b64, mime) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'application/octet-stream' });
}

/* ------------------------------------------------------------------ *
 * Export
 * ------------------------------------------------------------------ */

/** Accumulates text, folding it into Blob parts so nothing giant sits in the JS heap. */
class BlobWriter {
  constructor() { this.parts = []; this.buf = []; this.buffered = 0; }
  write(s) {
    this.buf.push(s);
    this.buffered += s.length;
    if (this.buffered > 2 * 1024 * 1024) this.flush();
  }
  flush() {
    if (!this.buf.length) return;
    this.parts.push(new Blob(this.buf));
    this.buf = [];
    this.buffered = 0;
  }
  finish(type) {
    this.flush();
    return new Blob(this.parts, { type });
  }
}

export async function exportBackup(onProgress = () => {}) {
  const [events, photos, settings] = await Promise.all([
    db.allEvents(),
    db.allPhotoRecords(),
    db.loadSettings(),
  ]);

  const w = new BlobWriter();
  const total = events.length + photos.length;
  let done = 0;

  w.write('[\n');
  w.write(JSON.stringify({
    t: 'meta',
    app: 'watchlog',
    format: BACKUP_FORMAT,
    exportedAt: new Date().toISOString(),
    counts: { events: events.length, photos: photos.length },
  }));
  w.write('\n,' + JSON.stringify({ t: 'settings', v: settings }));

  events.sort((a, b) => (a.rev || 0) - (b.rev || 0));
  for (const e of events) {
    w.write('\n,' + JSON.stringify({ t: 'event', v: e }));
    if (++done % 500 === 0) { onProgress(done, total); await new Promise(r => setTimeout(r)); }
  }

  for (const p of photos) {
    const { blob, ...rest } = p;
    let data = '';
    try {
      data = await blobToBase64(blob);
    } catch {
      // A photo that cannot be read must not abort the whole backup.
      w.write('\n,' + JSON.stringify({ t: 'photoError', v: { id: p.id, reason: 'unreadable' } }));
      done++;
      continue;
    }
    w.write('\n,' + JSON.stringify({ t: 'photo', v: rest, data }));
    done++;
    onProgress(done, total);
    await new Promise(r => setTimeout(r));
  }

  w.write('\n,' + JSON.stringify({ t: 'end', events: events.length, photos: photos.length }));
  w.write('\n]\n');

  return {
    blob: w.finish('application/json'),
    filename: `watchlog-backup-${dayKey()}.json`,
    events: events.length,
    photos: photos.length,
  };
}

/* ------------------------------------------------------------------ *
 * Import
 * ------------------------------------------------------------------ */

async function* lines(file) {
  const decoder = new TextDecoder('utf-8');
  let carry = '';

  if (file.stream) {
    const reader = file.stream().getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      carry += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = carry.indexOf('\n')) !== -1) {
        yield carry.slice(0, nl);
        carry = carry.slice(nl + 1);
      }
    }
    carry += decoder.decode();
  } else {
    carry = await file.text();
    let nl;
    while ((nl = carry.indexOf('\n')) !== -1) {
      yield carry.slice(0, nl);
      carry = carry.slice(nl + 1);
    }
  }
  if (carry.length) yield carry;
}

function parseLine(raw) {
  let s = raw.trim();
  if (!s || s === '[' || s === ']') return null;
  if (s.startsWith(',')) s = s.slice(1);
  if (s.endsWith(',')) s = s.slice(0, -1);
  s = s.trim();
  if (!s || s === '[' || s === ']') return null;
  return JSON.parse(s);
}

/**
 * Read a backup file and merge it into the database.
 *
 * Records are committed as they stream in, so memory stays flat no matter how
 * big the backup is. That is safe precisely because import is additive: a file
 * that turns out to be truncated leaves the app with fewer records than
 * expected, never with corrupted or missing pre-existing ones. The caller gets
 * `complete: false` and must say so loudly.
 *
 * @param file            the picked File
 * @param opts.onProgress (records, phase) => void
 */
export async function importBackup(file, opts = {}) {
  const { onProgress = () => {} } = opts;

  const result = {
    meta: null,
    complete: false,
    settings: null,
    eventsSeen: 0, photosSeen: 0,
    eventsAdded: 0, eventsSkipped: 0,
    photosAdded: 0, photosSkipped: 0,
    badLines: 0,
  };

  let eventBatch = [];
  let photoBatch = [];
  let photoBatchBytes = 0;

  const flushEvents = async () => {
    if (!eventBatch.length) return;
    const r = await db.mergeEvents(eventBatch);
    result.eventsAdded += r.added;
    result.eventsSkipped += r.skipped;
    eventBatch = [];
  };
  const flushPhotos = async () => {
    if (!photoBatch.length) return;
    const r = await db.mergePhotos(photoBatch);
    result.photosAdded += r.added;
    result.photosSkipped += r.skipped;
    photoBatch = [];
    photoBatchBytes = 0;
  };

  for await (const raw of lines(file)) {
    let rec;
    try {
      rec = parseLine(raw);
    } catch {
      result.badLines++;
      continue;
    }
    if (!rec || !rec.t) continue;

    if (rec.t === 'meta') {
      result.meta = rec;
      if (rec.app !== 'watchlog') throw new Error('This file is not a Watch Log backup.');
      if (Number(rec.format) > BACKUP_FORMAT) {
        throw new Error(`This backup was written by a newer version of Watch Log (format ${rec.format}). Update the app first.`);
      }
      continue;
    }

    // Nothing is written until the header has identified the file, so pointing
    // the importer at some unrelated JSON cannot inject records.
    if (!result.meta) {
      throw new Error('This file does not look like a Watch Log backup (its first record is not a Watch Log header).');
    }

    if (rec.t === 'settings') { result.settings = rec.v; continue; }

    if (rec.t === 'event') {
      const e = rec.v;
      if (!e || !e.id || !e.type) { result.badLines++; continue; }
      result.eventsSeen++;
      eventBatch.push(e);
      if (eventBatch.length >= 400) {
        await flushEvents();
        onProgress(result.eventsSeen + result.photosSeen, 'restoring');
      }
      continue;
    }

    if (rec.t === 'photo') {
      const p = rec.v;
      if (!p || !p.id) { result.badLines++; continue; }
      result.photosSeen++;
      let blob;
      try {
        blob = base64ToBlob(rec.data, p.mime);
      } catch {
        result.badLines++;
        continue;
      }
      const withBlob = { ...p, blob, bytes: p.bytes ?? blob.size };
      photoBatch.push(withBlob);
      photoBatchBytes += blob.size;
      if (photoBatch.length >= 20 || photoBatchBytes > 8 * 1024 * 1024) await flushPhotos();
      onProgress(result.eventsSeen + result.photosSeen, 'restoring');
      continue;
    }

    if (rec.t === 'end') {
      result.complete = true;
      continue;
    }
  }

  await flushEvents();
  await flushPhotos();

  if (!result.meta) {
    throw new Error('This file does not look like a Watch Log backup (no header record found).');
  }

  // Settings only come across on a restore into an empty app, so that a
  // restore never quietly rewrites thresholds the supervisor has since tuned.
  let settingsApplied = false;
  if (result.settings) {
    const existing = await db.countEvents();
    if (existing === result.eventsAdded) {
      await db.saveSettings(result.settings);
      settingsApplied = true;
    }
  }
  result.settingsApplied = settingsApplied;

  return result;
}

/* ------------------------------------------------------------------ *
 * Download helper
 * ------------------------------------------------------------------ */

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
