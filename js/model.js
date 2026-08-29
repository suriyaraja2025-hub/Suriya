// Watch Log — domain model, constants and pure helpers.
// No storage, no DOM. Safe to unit-test / reason about in isolation.

export const APP_NAME = 'Watch Log';
export const BACKUP_FORMAT = 1;

/* ------------------------------------------------------------------ *
 * Daily checkpoints
 * ------------------------------------------------------------------ */

export const CHECKPOINTS = [
  { id: 'wake',      name: 'Wake-Up Call',    due: '5:45 AM', kind: 'punct'   },
  { id: 'yoga',      name: 'Yoga',            due: '',        kind: 'attend'  },
  { id: 'assembly',  name: 'Assembly',        due: '8:30 AM', kind: 'punct'   },
  { id: 'uniform',   name: 'Uniform Check',   due: '',        kind: 'uniform',
    hint: 'name tag · shoes · slacks' },
  { id: 'morning',   name: 'Morning Class',   due: '9:00 AM', kind: 'punct',
    hint: 'also covers before-lunch attendance' },
  { id: 'afternoon', name: 'Afternoon Class', due: '1:30 PM', kind: 'punct'   },
  { id: 'green',     name: 'Green Hour',      due: '',        kind: 'attend'  },
  { id: 'prayer',    name: 'Prayer Hall',     due: '7:00 PM', kind: 'punct'   },
];

export const CHECKPOINT_BY_ID = Object.fromEntries(CHECKPOINTS.map(c => [c.id, c]));

// Tap order. Tapping past the last entry clears back to unmarked (null).
export const CYCLES = {
  punct:  ['ontime', 'late', 'absent'],
  attend: ['present', 'absent'],
  uniform:['compliant', 'violation'],
};

// The status a "mark everything fine" bulk action applies.
export const GOOD_STATUS = { punct: 'ontime', attend: 'present', uniform: 'compliant' };

export const STATUS_LABEL = {
  ontime: 'On Time', late: 'Late', absent: 'Absent',
  present: 'Present', compliant: 'Compliant', violation: 'Violation',
};

export const STATUS_SHORT = {
  ontime: 'ON TIME', late: 'LATE', absent: 'ABSENT',
  present: 'PRESENT', compliant: 'OK', violation: 'VIOLATION',
};

// The at-a-glance strip on a collapsed student row: a tick when the checkpoint
// was fine, a letter when it was not, so problems stand out without reading.
export const STATUS_DOT = {
  ontime: '✓', present: '✓', compliant: '✓',
  late: 'L', absent: 'A', violation: 'V',
};

export const STATUS_TONE = {
  ontime: 'good', present: 'good', compliant: 'good',
  late: 'warn',
  absent: 'bad', violation: 'bad',
};

export function nextStatus(kind, current) {
  const cycle = CYCLES[kind];
  if (!current) return cycle[0];
  const i = cycle.indexOf(current);
  if (i === -1) return cycle[0];       // unknown value -> restart the cycle
  return i === cycle.length - 1 ? null : cycle[i + 1];
}

/* ------------------------------------------------------------------ *
 * Incidents
 * ------------------------------------------------------------------ */

export const CATEGORIES = ['Disrespect', 'Bad Language', 'Smoking', 'Physical Assault', 'Other'];
export const SEVERITIES = ['Minor', 'Major'];

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export const DEFAULT_SETTINGS = {
  flagThreshold: 3,
  wLate: 1,
  wAbsent: 2,
  wViolation: 1,
  wMinor: 2,
  wMajor: 4,
  photoMaxDim: 1600,
  photoQuality: 0.72,
  photoKeepOriginalUnderKB: 300,
};

export function withDefaults(s) {
  return { ...DEFAULT_SETTINGS, ...(s || {}) };
}

/* ------------------------------------------------------------------ *
 * Dates. Everything is a local-time "YYYY-MM-DD" day key so that a day
 * never shifts under the supervisor because of a timezone conversion.
 * ------------------------------------------------------------------ */

const pad = n => String(n).padStart(2, '0');

export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseDayKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(key, n) {
  const d = parseDayKey(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

/** The `count` day keys ending at (and including) `endKey`, oldest first. */
export function lastNDays(endKey, count) {
  const out = [];
  for (let i = count - 1; i >= 0; i--) out.push(addDays(endKey, -i));
  return out;
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function prettyDay(key) {
  const d = parseDayKey(key);
  return `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]} ${d.getFullYear()}`;
}

export function shortDay(key) {
  const d = parseDayKey(key);
  return `${d.getDate()} ${MO[d.getMonth()]}`;
}

export function prettyStamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  let h = d.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${shortDay(dayKey(d))} ${d.getFullYear()}, ${h}:${pad(d.getMinutes())} ${ampm}`;
}

/* ------------------------------------------------------------------ *
 * Scoring
 * ------------------------------------------------------------------ */

/**
 * Count a student's lates / absences / uniform violations / incidents over a
 * set of days, and turn that into a single score.
 *
 * @param entryState Map of "sid|day|cp" -> current entry event (see db.js)
 * @param incidents  array of live incident records already limited to the window
 */
export function tally(entryState, incidents, sid, days, settings) {
  const s = withDefaults(settings);
  let late = 0, absent = 0, violation = 0, marked = 0;
  const slots = days.length * CHECKPOINTS.length;

  for (const day of days) {
    for (const cp of CHECKPOINTS) {
      const e = entryState.get(`${sid}|${day}|${cp.id}`);
      if (!e || !e.status) continue;
      marked++;
      if (e.status === 'late') late++;
      else if (e.status === 'absent') absent++;
      else if (e.status === 'violation') violation++;
    }
  }

  let minor = 0, major = 0;
  for (const i of incidents) {
    if (i.sid !== sid) continue;
    if (i.severity === 'Major') major++; else minor++;
  }

  const score =
    late * s.wLate +
    absent * s.wAbsent +
    violation * s.wViolation +
    minor * s.wMinor +
    major * s.wMajor;

  return {
    sid, late, absent, violation, minor, major,
    incidents: minor + major,
    marked, slots, unmarked: slots - marked,
    score,
    flagged: score >= s.flagThreshold,
  };
}

/* ------------------------------------------------------------------ *
 * Ids
 * ------------------------------------------------------------------ */

export function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  (globalThis.crypto || { getRandomValues: a => a.forEach((_, i) => (a[i] = (Math.random() * 256) | 0)) })
    .getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
