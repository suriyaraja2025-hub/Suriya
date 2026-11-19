// Cafe Duty: the rules. Pure functions only, no DOM and no storage, so the
// report maths can be tested on its own.

export const MEALS = [
  { id: 'breakfast', name: 'Breakfast', short: 'Bfast' },
  { id: 'lunch', name: 'Lunch', short: 'Lunch' },
  { id: 'tea', name: 'Tea break', short: 'Tea' },
  { id: 'dinner', name: 'Dinner', short: 'Dinner' },
];

export const STATIONS = [
  { id: 'dish', name: 'Dishwashing', def: 3 },
  { id: 'serve', name: 'Serving', def: 3 },
  { id: 'sink', name: 'White sink', def: 3 },
  { id: 'sweep', name: 'Sweep / mop hall', def: 2 },
  { id: 'table', name: 'Group tables', def: 4 },
  { id: 'compost', name: 'Compost', def: 2 },
];

export const STATION_BY_ID = Object.fromEntries(STATIONS.map(s => [s.id, s]));
export const MEAL_BY_ID = Object.fromEntries(MEALS.map(m => [m.id, m]));

// Attendance: P present, L late, A absent, E excused (away with permission).
export const ATT = {
  P: 'Present',
  L: 'Late',
  A: 'Absent',
  E: 'Excused',
};

// Work check: G done properly, R had to redo / not done properly.
export const WORK = { G: 'Clean', R: 'Redo' };

export function defaultCounts() {
  const counts = {};
  for (const m of MEALS) {
    counts[m.id] = {};
    for (const s of STATIONS) counts[m.id][s.id] = s.def;
  }
  return counts;
}

export const DEFAULT_SETTINGS = {
  groups: [
    { id: 'A', name: 'Group A' },
    { id: 'B', name: 'Group B' },
    { id: 'C', name: 'Group C' },
    { id: 'D', name: 'Group D' },
  ],
  counts: defaultCounts(),
  // How many of the servers also clean the bain marie. They are the first N
  // serving slots of each meal.
  bainmarie: 2,
  lastExport: null,
};

export function withDefaults(s) {
  const out = structuredClone(DEFAULT_SETTINGS);
  if (!s) return out;
  if (Array.isArray(s.groups) && s.groups.length) out.groups = s.groups;
  if (s.counts) {
    for (const m of MEALS) for (const st of STATIONS) {
      const v = s.counts?.[m.id]?.[st.id];
      if (Number.isInteger(v) && v >= 0) out.counts[m.id][st.id] = v;
    }
  }
  if (Number.isInteger(s.bainmarie) && s.bainmarie >= 0) out.bainmarie = s.bainmarie;
  if (s.lastExport) out.lastExport = s.lastExport;
  return out;
}

/* ---------- dates (always local time, never UTC) ---------- */

export function dkey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseKey(k) {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(k, n) {
  const d = parseKey(k);
  d.setDate(d.getDate() + n);
  return dkey(d);
}

export function monthOf(k) { return k.slice(0, 7); }

export function addMonths(mk, n) {
  const [y, m] = mk.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function prettyDay(k) {
  return parseKey(k).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

export function prettyMonth(mk) {
  const [y, m] = mk.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/* ---------- a day's roster ---------- */

// A day keeps its own copy of the station counts from the moment it was
// started, so changing the counts in Setup never rewrites past days.
export function newDay(date, settings) {
  return {
    date,
    group: null,
    layout: { counts: structuredClone(settings.counts), bainmarie: settings.bainmarie },
    slots: {},
    updated: Date.now(),
  };
}

export function slotKey(meal, station, i) { return `${meal}|${station}|${i}`; }

export function parseSlotKey(k) {
  const [meal, station, i] = k.split('|');
  return { meal, station, i: Number(i) };
}

export function slotLabel(layout, station, i) {
  if (station === 'table') return `Table ${i + 1}`;
  if (station === 'serve' && i < (layout.bainmarie ?? 0)) return `Serving ${i + 1} + bain marie`;
  return `${STATION_BY_ID[station]?.name || station} ${i + 1}`;
}

// Every slot the day's layout asks for, in display order.
export function slotsFor(layout, meal) {
  const out = [];
  for (const st of STATIONS) {
    const n = layout.counts?.[meal]?.[st.id] ?? 0;
    for (let i = 0; i < n; i++) out.push({ key: slotKey(meal, st.id, i), station: st.id, i });
  }
  return out;
}

export function needed(layout, meal) {
  return STATIONS.reduce((t, st) => t + (layout.counts?.[meal]?.[st.id] ?? 0), 0);
}

// Who actually did the job in a slot, if anyone: the scheduled student when
// they turned up, otherwise whoever covered for them.
export function doer(slot) {
  if (!slot) return null;
  if (slot.att === 'P' || slot.att === 'L') return slot.s || null;
  if ((slot.att === 'A' || slot.att === 'E') && slot.cover) return slot.cover;
  return null;
}

// Student ids already placed in this meal (scheduled or covering) -> slot key.
export function placedInMeal(day, meal) {
  const map = new Map();
  for (const { key } of slotsFor(day.layout, meal)) {
    const sl = day.slots[key];
    if (sl?.s) map.set(sl.s, key);
    if (sl?.cover) map.set(sl.cover, key);
  }
  return map;
}

export function mealsToday(day, sid) {
  let n = 0;
  for (const m of MEALS) if (placedInMeal(day, m.id).has(sid)) n++;
  return n;
}

export function hasAssignments(day) {
  return !!day && Object.values(day.slots).some(sl => sl?.s);
}

// Copy who-goes-where from an earlier day. Attendance, work checks, covers
// and notes are NOT copied: they belong to the day they happened. Slots that
// do not exist in today's layout are dropped.
export function copyAssignments(from, to) {
  const out = structuredClone(to);
  for (const m of MEALS) {
    for (const { key } of slotsFor(out.layout, m.id)) {
      const src = from.slots[key];
      if (src?.s) out.slots[key] = { s: src.s };
    }
  }
  return out;
}

/* ---------- monthly report ---------- */

export function blankRow(sid) {
  return {
    sid,
    scheduled: 0, P: 0, L: 0, A: 0, E: 0, unchecked: 0,
    covered: 0, good: 0, redo: 0,
    stations: {},      // station id -> times actually worked
    events: [],        // { date, meal, station, i, what }
  };
}

export function monthReport(days) {
  const rows = new Map();
  const row = sid => {
    if (!rows.has(sid)) rows.set(sid, blankRow(sid));
    return rows.get(sid);
  };
  const totals = {
    days: 0, needed: 0, filled: 0,
    P: 0, L: 0, A: 0, E: 0, unchecked: 0, covered: 0, uncovered: 0, good: 0, redo: 0,
  };

  for (const day of days) {
    if (!hasAssignments(day)) continue;
    totals.days++;
    for (const m of MEALS) {
      for (const { key, station, i } of slotsFor(day.layout, m.id)) {
        totals.needed++;
        const sl = day.slots[key];
        if (!sl?.s) continue;
        totals.filled++;
        const r = row(sl.s);
        r.scheduled++;
        const where = { date: day.date, meal: m.id, station, i };
        if (sl.att) {
          r[sl.att]++;
          totals[sl.att]++;
          if (sl.att !== 'P') r.events.push({ ...where, what: sl.att, note: sl.note || '' });
        } else {
          r.unchecked++;
          totals.unchecked++;
        }
        if ((sl.att === 'A' || sl.att === 'E') && !sl.cover) totals.uncovered++;
        if (sl.cover && (sl.att === 'A' || sl.att === 'E')) {
          const c = row(sl.cover);
          c.covered++;
          totals.covered++;
          c.events.push({ ...where, what: 'C', note: '' });
        }
        const who = doer(sl);
        if (who) {
          const w = row(who);
          w.stations[station] = (w.stations[station] || 0) + 1;
          if (sl.work === 'G') { w.good++; totals.good++; }
          if (sl.work === 'R') {
            w.redo++; totals.redo++;
            w.events.push({ ...where, what: 'R', note: sl.note || '' });
          }
        }
      }
    }
  }
  for (const r of rows.values()) r.events.sort((a, b) => a.date.localeCompare(b.date) || MEALS.findIndex(m => m.id === a.meal) - MEALS.findIndex(m => m.id === b.meal));
  return { rows, totals };
}

// Show-up rate counts only slots that were checked and not excused, so an
// unchecked slot never looks like a pass and an excused one never a fail.
export function showUpRate(r) {
  const base = r.P + r.L + r.A;
  return base ? (r.P + r.L) / base : null;
}

// Times each student actually worked each station in a set of days.
export function stationTally(days) {
  const t = new Map();
  for (const day of days) {
    for (const [key, sl] of Object.entries(day.slots || {})) {
      const who = doer(sl) || sl?.s;
      if (!who) continue;
      const { station } = parseSlotKey(key);
      if (!t.has(who)) t.set(who, {});
      const o = t.get(who);
      o[station] = (o[station] || 0) + 1;
    }
  }
  return t;
}

export function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
