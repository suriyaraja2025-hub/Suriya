// Cafe Duty: user interface.

import * as M from './model.js';
import * as DB from './db.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = () => $('#view');

const S = {
  tab: 'today',
  date: M.dkey(),
  meal: guessMeal(),
  mode: 'plan',
  day: null,
  settings: M.withDefaults(null),
  students: [],
  byId: new Map(),
  monthDays: [],       // days of the month S.date is in (for fairness counts)
  copySource: null,    // last earlier day the same group was on duty
  repMonth: M.monthOf(M.dkey()),
  repGroup: 'all',
  stuGroup: 'all',
  showArchived: false,
  pending: 0,
};

function guessMeal() {
  const h = new Date().getHours();
  if (h < 10) return 'breakfast';
  if (h < 14) return 'lunch';
  if (h < 17) return 'tea';
  return 'dinner';
}

/* ------------------------------------------------------------------ *
 * Loading and saving
 * ------------------------------------------------------------------ */

async function boot() {
  wire();
  try {
    await DB.openDB();
  } catch (e) {
    view().innerHTML = `<div class="card pad"><h2 class="bad">Cannot open storage</h2>
      <p>${esc(e.message || e)}</p>
      <p class="hint">Private or incognito windows cannot keep data. Open the app from its home screen icon in a normal window.</p></div>`;
    return;
  }
  S.settings = M.withDefaults(await DB.get('settings'));
  setStudents((await DB.get('students')) || []);
  await loadDay();
  render();
  DB.askPersist();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

function setStudents(list) {
  S.students = list;
  S.byId = new Map(list.map(s => [s.id, s]));
}

async function loadDay() {
  const saved = await DB.getDay(S.date);
  S.day = saved || M.newDay(S.date, S.settings);
  const mk = M.monthOf(S.date);
  S.monthDays = await DB.daysBetween(`${mk}-01`, `${mk}-31`);
  await findCopySource();
}

async function findCopySource() {
  S.copySource = null;
  if (!S.day.group || M.hasAssignments(S.day)) return;
  const earlier = await DB.daysBetween(M.addDays(S.date, -60), M.addDays(S.date, -1));
  for (let i = earlier.length - 1; i >= 0; i--) {
    const d = earlier[i];
    if (d.group === S.day.group && M.hasAssignments(d)) { S.copySource = d; return; }
  }
}

function busy(delta) {
  S.pending += delta;
  $('#saving').hidden = S.pending <= 0;
}

async function saveDay() {
  S.day.updated = Date.now();
  const snapshot = structuredClone(S.day);
  busy(1);
  try {
    await DB.putDay(snapshot);
    const i = S.monthDays.findIndex(d => d.date === snapshot.date);
    if (i >= 0) S.monthDays[i] = snapshot; else S.monthDays.push(snapshot);
  } catch (e) {
    toast(`Not saved: ${e.message || e}. Your last change was undone.`, 'bad');
    await loadDay();
    render();
  } finally {
    busy(-1);
  }
}

async function saveStudents(list) {
  busy(1);
  try {
    await DB.put('students', list);
    setStudents(list);
    return true;
  } catch (e) {
    toast(`Not saved: ${e.message || e}`, 'bad');
    return false;
  } finally { busy(-1); }
}

async function saveSettings(next) {
  busy(1);
  try {
    await DB.put('settings', next);
    S.settings = next;
    return true;
  } catch (e) {
    toast(`Not saved: ${e.message || e}`, 'bad');
    return false;
  } finally { busy(-1); }
}

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */

function render() {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  const fn = { today: renderToday, report: renderReport, students: renderStudents, setup: renderSetup }[S.tab];
  fn();
}

function groupName(id) {
  return S.settings.groups.find(g => g.id === id)?.name || (id ? `Group ${id}` : '');
}

function nameOf(sid) {
  const s = S.byId.get(sid);
  if (!s) return 'Unknown student';
  return s.archived ? `${s.name} (removed)` : s.name;
}

function activeIn(group) {
  return S.students.filter(s => !s.archived && (group === 'all' || s.group === group))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ---------- Today ---------- */

function renderToday() {
  const day = S.day;
  const isToday = S.date === M.dkey();
  const groupChips = S.settings.groups.map(g => {
    const n = activeIn(g.id).length;
    return `<button class="chip ${day.group === g.id ? 'on' : ''}" data-act="group" data-g="${esc(g.id)}">${esc(g.name)} <small>${n}</small></button>`;
  }).join('');

  let html = `
    <div class="daybar">
      <button class="iconbtn" data-act="prevday" aria-label="Previous day">‹</button>
      <label class="daylabel">
        <span>${esc(M.prettyDay(S.date))}</span>
        <input type="date" id="datepick" value="${S.date}" aria-label="Pick a date" />
      </label>
      <button class="iconbtn" data-act="nextday" aria-label="Next day">›</button>
    </div>
    ${isToday ? '' : `<button class="linkbtn" data-act="today">Back to today</button>`}
    ${backupNag()}
    <div class="card pad">
      <div class="rowhead"><h2>Group on duty</h2></div>
      <div class="chips">${groupChips}</div>
      ${S.students.length ? '' : `<p class="hint">No students yet. Add them in the <button class="linkbtn inline" data-act="tab" data-tab="students">Students</button> tab first.</p>`}
    </div>`;

  if (!day.group) {
    html += `<div class="card pad empty">Pick the group on duty to start this day's roster.</div>`;
    view().innerHTML = html;
    return;
  }

  if (S.copySource && !M.hasAssignments(day)) {
    html += `<div class="card pad copybox">
      <p>Start from the stations ${esc(groupName(day.group))} had on <b>${esc(M.prettyDay(S.copySource.date))}</b>? You can change any name after.</p>
      <button class="btn" data-act="copy">Copy that roster</button>
      <p class="hint">Copying every time keeps the same students on the same stations. Use the counts in the name picker to rotate fairly.</p>
    </div>`;
  }

  // Meal tabs
  html += `<div class="mealtabs" role="tablist">${M.MEALS.map(m => {
    const need = M.needed(day.layout, m.id);
    const slots = M.slotsFor(day.layout, m.id).map(x => day.slots[x.key]);
    const filled = slots.filter(s => s?.s).length;
    const checked = slots.filter(s => s?.s && s.att).length;
    const absent = slots.filter(s => s?.att === 'A').length;
    const sub = S.mode === 'plan'
      ? `${filled}/${need}`
      : `${checked}/${filled}${absent ? ` · ${absent}✗` : ''}`;
    const full = S.mode === 'plan' ? filled === need && need > 0 : filled > 0 && checked === filled;
    return `<button role="tab" class="mealtab ${S.meal === m.id ? 'on' : ''} ${full ? 'full' : ''}" data-act="meal" data-m="${m.id}">
      <span>${esc(m.short)}</span><small>${sub}</small></button>`;
  }).join('')}</div>`;

  html += `<div class="seg" role="group" aria-label="Mode">
      <button class="${S.mode === 'plan' ? 'on' : ''}" data-act="mode" data-mode="plan">1. Assign names</button>
      <button class="${S.mode === 'check' ? 'on' : ''}" data-act="mode" data-mode="check">2. Check after meal</button>
    </div>`;

  html += S.mode === 'plan' ? planMeal() : checkMeal();
  view().innerHTML = html;
}

function backupNag() {
  if (!S.students.length) return '';
  const last = S.settings.lastExport;
  const days = last ? Math.floor((Date.now() - last) / 86400000) : null;
  if (days !== null && days < 7) return '';
  return `<div class="card pad nag">
    <b>${last ? `No backup for ${days} days.` : 'You have never made a backup.'}</b>
    Everything lives only on this phone. <button class="linkbtn inline" data-act="tab" data-tab="setup">Make a backup</button>
  </div>`;
}

function stationBlocks(rowFn) {
  const day = S.day;
  let out = '';
  for (const st of M.STATIONS) {
    const n = day.layout.counts?.[S.meal]?.[st.id] ?? 0;
    if (!n) continue;
    let rows = '';
    for (let i = 0; i < n; i++) rows += rowFn(M.slotKey(S.meal, st.id, i), st.id, i);
    const extra = st.id === 'serve' && day.layout.bainmarie
      ? ` <span class="tag">${Math.min(day.layout.bainmarie, n)} also clean bain marie</span>` : '';
    out += `<div class="card station"><div class="sthead"><h3>${esc(st.name)}</h3><span class="muted">${n}</span>${extra}</div>${rows}</div>`;
  }
  return out || `<div class="card pad empty">No stations set for ${esc(M.MEAL_BY_ID[S.meal].name)}. Change the numbers in Setup.</div>`;
}

function planMeal() {
  const day = S.day;
  const need = M.needed(day.layout, S.meal);
  const placed = M.placedInMeal(day, S.meal);
  const pool = activeIn(day.group);
  const free = pool.filter(s => !placed.has(s.id));
  const filled = M.slotsFor(day.layout, S.meal).filter(x => day.slots[x.key]?.s).length;

  let warn = '';
  if (pool.length < need) {
    warn = `<p class="hint bad">${esc(groupName(day.group))} has ${pool.length} active students but this meal needs ${need}. Pick from other groups with "Show all groups" in the name picker.</p>`;
  }

  let html = `<div class="statusline">${filled} of ${need} places filled · ${free.length} of ${pool.length} students free</div>${warn}`;

  html += stationBlocks((key, station, i) => {
    const sl = day.slots[key];
    const lbl = M.slotLabel(day.layout, station, i);
    const other = sl?.s && S.byId.get(sl.s)?.group !== day.group;
    return `<button class="slot ${sl?.s ? '' : 'emptyslot'}" data-act="pick" data-key="${key}">
      <span class="lbl">${esc(lbl)}</span>
      <span class="who">${sl?.s ? esc(nameOf(sl.s)) + (other ? ` <span class="tag">${esc(groupName(S.byId.get(sl.s)?.group))}</span>` : '') : 'Tap to assign'}</span>
    </button>`;
  });

  if (pool.length) {
    html += `<div class="card pad"><h2>Free this meal (${free.length})</h2>
      <p class="freelist">${free.length ? free.map(s => esc(s.name)).join(', ') : 'Everyone in the group has a station.'}</p></div>`;
  }

  html += `<div class="actions">
    <button class="btn" data-act="sharetext">Copy roster to send</button>
    ${filled ? `<button class="btn ghost" data-act="clearmeal" data-armed="0">Clear ${esc(M.MEAL_BY_ID[S.meal].name)}</button>` : ''}
  </div>`;
  return html;
}

function checkMeal() {
  const day = S.day;
  const slots = M.slotsFor(day.layout, S.meal);
  const filled = slots.filter(x => day.slots[x.key]?.s);
  if (!filled.length) {
    return `<div class="card pad empty">Nobody is assigned to ${esc(M.MEAL_BY_ID[S.meal].name)} yet. Switch to "Assign names" first.</div>`;
  }
  const c = { P: 0, L: 0, A: 0, E: 0 };
  let unchecked = 0, uncovered = 0;
  for (const x of filled) {
    const sl = day.slots[x.key];
    if (sl.att) c[sl.att]++; else unchecked++;
    if ((sl.att === 'A' || sl.att === 'E') && !sl.cover) uncovered++;
  }
  let html = `<div class="statusline">${filled.length - unchecked} of ${filled.length} checked · ${c.P} present · ${c.L} late · ${c.A} absent · ${c.E} excused</div>`;
  if (uncovered) html += `<p class="hint warn">${uncovered} station place${uncovered > 1 ? 's have' : ' has'} nobody doing the job. Tap "Who covered?" if someone stepped in.</p>`;

  html += stationBlocks((key, station, i) => {
    const sl = day.slots[key];
    const lbl = M.slotLabel(day.layout, station, i);
    if (!sl?.s) return `<div class="slot check emptyslot"><span class="lbl">${esc(lbl)}</span><span class="who muted">Nobody assigned</span></div>`;
    const attBtns = Object.entries(M.ATT).map(([k, label]) =>
      `<button class="att att-${k} ${sl.att === k ? 'on' : ''}" data-act="att" data-key="${key}" data-v="${k}" aria-pressed="${sl.att === k}">${label}</button>`).join('');
    const who = M.doer(sl);
    let second = '';
    if (who) {
      const coverTxt = sl.cover && who === sl.cover ? `<span class="muted">${esc(nameOf(sl.cover))}'s work:</span>` : `<span class="muted">Work:</span>`;
      second = `<div class="workrow">${coverTxt}
        <button class="work work-G ${sl.work === 'G' ? 'on' : ''}" data-act="work" data-key="${key}" data-v="G">Clean</button>
        <button class="work work-R ${sl.work === 'R' ? 'on' : ''}" data-act="work" data-key="${key}" data-v="R">Redo</button></div>`;
    }
    if (sl.att === 'A' || sl.att === 'E') {
      second = `<div class="workrow"><button class="linkbtn" data-act="cover" data-key="${key}">${sl.cover ? `Covered by <b>${esc(nameOf(sl.cover))}</b> (change)` : 'Who covered?'}</button></div>` + (sl.cover ? second : '');
    }
    return `<div class="slot check ${sl.att ? 'done-' + sl.att : ''}">
      <div class="checkhead"><span class="lbl">${esc(lbl)}</span>
        <button class="notebtn ${sl.note ? 'has' : ''}" data-act="note" data-key="${key}">${sl.note ? 'Note ✎' : '+ Note'}</button></div>
      <span class="who">${esc(nameOf(sl.s))}</span>
      ${sl.note ? `<p class="note">${esc(sl.note)}</p>` : ''}
      <div class="attrow">${attBtns}</div>
      ${second}
    </div>`;
  });

  if (unchecked) {
    html += `<div class="actions"><button class="btn" data-act="restpresent">Mark the other ${unchecked} as present</button></div>`;
  }
  return html;
}

/* ---------- name picker ---------- */

function openPicker(key, { cover = false } = {}) {
  const day = S.day;
  const { meal, station, i } = M.parseSlotKey(key);
  const sl = day.slots[key] || {};
  const placed = M.placedInMeal(day, meal);
  const others = S.monthDays.filter(d => d.date !== day.date);
  const tally = M.stationTally([...others, day]);
  const stName = M.STATION_BY_ID[station].name.toLowerCase();
  let showAll = cover; // covering is often someone from another group

  const body = document.createElement('div');
  body.innerHTML = `
    <input type="search" id="pickq" class="input" placeholder="Search name" autocomplete="off" />
    <label class="toggle"><input type="checkbox" id="pickall" ${showAll ? 'checked' : ''} /> Show all groups</label>
    <div class="picklist" id="picklist"></div>`;

  const draw = () => {
    const q = $('#pickq', body).value.trim().toLowerCase();
    const list = S.students
      .filter(s => !s.archived && (showAll || s.group === day.group))
      .filter(s => !q || s.name.toLowerCase().includes(q))
      .filter(s => !(cover && s.id === sl.s))
      .map(s => {
        const at = placed.get(s.id);
        const busyHere = at && at !== key;
        return { s, at, busyHere, today: M.mealsToday(day, s.id), here: tally.get(s.id)?.[station] || 0 };
      })
      .sort((a, b) => (a.busyHere - b.busyHere) || (a.today - b.today) || (a.here - b.here) || a.s.name.localeCompare(b.s.name));
    $('#picklist', body).innerHTML = list.length ? list.map(x => {
      const current = (cover ? sl.cover : sl.s) === x.s.id;
      const bits = [];
      if (x.s.group !== day.group) bits.push(esc(groupName(x.s.group)));
      bits.push(`${x.today} meal${x.today === 1 ? '' : 's'} today`);
      bits.push(`${stName} ${x.here}× this month`);
      if (x.busyHere) {
        const p = M.parseSlotKey(x.at);
        const where = esc(M.slotLabel(day.layout, p.station, p.i));
        bits.unshift(`<span class="warn">${cover ? `also at ${where} this meal` : `at ${where}, tap to move here`}</span>`);
      }
      return `<button class="pickrow ${current ? 'on' : ''} ${x.busyHere ? 'busy' : ''}" data-sid="${x.s.id}">
        <span class="pname">${esc(x.s.name)}</span><span class="psub">${bits.join(' · ')}</span></button>`;
    }).join('') : `<p class="empty pad">No matching students.</p>`;
  };

  const title = cover ? `Who covered ${M.slotLabel(day.layout, station, i)}?` : `${M.MEAL_BY_ID[meal].name}: ${M.slotLabel(day.layout, station, i)}`;
  const current = cover ? sl.cover : sl.s;
  const actions = current ? [{ label: cover ? 'Nobody covered' : 'Leave empty', cls: 'ghost', act: () => choose(null) }] : [];
  openSheet(title, body, actions);
  $('#pickq', body).addEventListener('input', draw);
  $('#pickall', body).addEventListener('change', e => { showAll = e.target.checked; draw(); });
  $('#picklist', body).addEventListener('click', e => {
    const b = e.target.closest('.pickrow');
    if (b) choose(b.dataset.sid);
  });
  draw();

  async function choose(sid) {
    if (cover) {
      const target = day.slots[key];
      // A student who covers keeps their own station too: in real life
      // someone often does two jobs in one meal.
      if (sid) target.cover = sid;
      else delete target.cover;
      if (!M.doer(target)) delete target.work;
    } else {
      if (sid) removeFromMeal(sid, meal, key);
      if (!sid) delete day.slots[key];
      else if (sl.s !== sid) day.slots[key] = { s: sid }; // a new person starts unchecked
    }
    closeSheet();
    render();
    await saveDay();
  }
}

// A student can only be in one place per meal. Moving them clears the old place.
function removeFromMeal(sid, meal, exceptKey) {
  for (const { key } of M.slotsFor(S.day.layout, meal)) {
    if (key === exceptKey) continue;
    const sl = S.day.slots[key];
    if (!sl) continue;
    if (sl.s === sid) delete S.day.slots[key];
    else if (sl.cover === sid) { delete sl.cover; if (!M.doer(sl)) delete sl.work; }
  }
}

function openNote(key) {
  const sl = S.day.slots[key];
  if (!sl) return;
  const { station, i } = M.parseSlotKey(key);
  const body = document.createElement('div');
  body.innerHTML = `<p class="sheetsub">${esc(nameOf(sl.s))} · ${esc(M.slotLabel(S.day.layout, station, i))}</p>
    <textarea id="notetext" class="input" rows="4" placeholder="For example: left early, sink still greasy, sick note seen">${esc(sl.note || '')}</textarea>`;
  openSheet('Note', body, [
    { label: 'Save note', act: async () => {
      const v = $('#notetext', body).value.trim();
      if (v) sl.note = v; else delete sl.note;
      closeSheet(); render(); await saveDay();
    } },
  ]);
  setTimeout(() => $('#notetext', body).focus(), 50);
}

/* ---------- roster text ---------- */

function rosterText() {
  const day = S.day;
  const lines = [`*Cafe duty: ${M.prettyDay(day.date)}*`, `${groupName(day.group)}`, ''];
  for (const m of M.MEALS) {
    if (!M.needed(day.layout, m.id)) continue;
    lines.push(`*${m.name}*`);
    for (const st of M.STATIONS) {
      const n = day.layout.counts?.[m.id]?.[st.id] ?? 0;
      if (!n) continue;
      const names = [];
      for (let i = 0; i < n; i++) {
        const sl = day.slots[M.slotKey(m.id, st.id, i)];
        let nm = sl?.s ? S.byId.get(sl.s)?.name || '?' : '(empty)';
        if (st.id === 'table') nm = `T${i + 1} ${nm}`;
        if (st.id === 'serve' && i < (day.layout.bainmarie ?? 0) && sl?.s) nm += ' (+bain marie)';
        names.push(nm);
      }
      lines.push(`${st.name}: ${names.join(', ')}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

/* ---------- Report ---------- */

async function renderReport() {
  view().innerHTML = `<div class="card pad">Loading report…</div>`;
  const mk = S.repMonth;
  const days = await DB.daysBetween(`${mk}-01`, `${mk}-31`);
  if (S.tab !== 'report' || S.repMonth !== mk) return;
  const { rows, totals } = M.monthReport(days);

  const groupChips = [{ id: 'all', name: 'All' }, ...S.settings.groups].map(g =>
    `<button class="chip ${S.repGroup === g.id ? 'on' : ''}" data-act="repgroup" data-g="${esc(g.id)}">${esc(g.name)}</button>`).join('');

  // Include active students with zero shifts, so "never scheduled" is visible too.
  const list = new Map(rows);
  for (const s of S.students) if (!s.archived && !list.has(s.id)) list.set(s.id, M.blankRow(s.id));
  const shown = [...list.values()]
    .filter(r => S.repGroup === 'all' || S.byId.get(r.sid)?.group === S.repGroup)
    .sort((a, b) => (b.A - a.A) || (b.redo - a.redo) || (b.L - a.L) || nameOf(a.sid).localeCompare(nameOf(b.sid)));
  S.lastReport = { mk, rows: shown };

  const rate = totals.P + totals.L + totals.A ? Math.round(100 * (totals.P + totals.L) / (totals.P + totals.L + totals.A)) : null;
  const pct = r => { const v = M.showUpRate(r); return v === null ? '–' : `${Math.round(v * 100)}%`; };

  let html = `
    <div class="daybar">
      <button class="iconbtn" data-act="prevmonth" aria-label="Previous month">‹</button>
      <div class="daylabel"><span>${esc(M.prettyMonth(mk))}</span></div>
      <button class="iconbtn" data-act="nextmonth" aria-label="Next month">›</button>
    </div>
    <div class="stats">
      <div class="stat"><b>${totals.days}</b><span>duty day${totals.days === 1 ? '' : 's'}</span></div>
      <div class="stat"><b>${rate === null ? '–' : rate + '%'}</b><span>showed up</span></div>
      <div class="stat"><b class="${totals.A ? 'bad' : ''}">${totals.A}</b><span>absence${totals.A === 1 ? '' : 's'}</span></div>
      <div class="stat"><b class="${totals.redo ? 'warn' : ''}">${totals.redo}</b><span>redo job${totals.redo === 1 ? '' : 's'}</span></div>
      <div class="stat"><b>${totals.filled}/${totals.needed}</b><span>places filled</span></div>
      <div class="stat"><b class="${totals.unchecked ? 'warn' : ''}">${totals.unchecked}</b><span>not checked</span></div>
    </div>`;
  if (totals.unchecked) html += `<p class="hint warn">${totals.unchecked} assigned places were never checked. They are left out of the show-up rate, not counted as present.</p>`;
  if (totals.uncovered) html += `<p class="hint">${totals.uncovered} place${totals.uncovered === 1 ? '' : 's'} had nobody doing the job (absent or excused, no cover recorded).</p>`;

  html += `<div class="chips">${groupChips}</div>`;

  if (!shown.length) {
    html += `<div class="card pad empty">No students to show for this month.</div>`;
  } else {
    html += `<div class="card tablewrap"><table class="rep">
      <thead><tr><th class="l">Name</th><th>Shifts</th><th>Late</th><th>Abs</th><th>Exc</th><th>Cover</th><th>Redo</th><th>Not chk</th><th>Show-up</th></tr></thead>
      <tbody>${shown.map(r => `<tr data-act="repstudent" data-sid="${r.sid}">
        <td class="l">${esc(nameOf(r.sid))}<small>${esc(groupName(S.byId.get(r.sid)?.group))}</small></td>
        <td>${r.scheduled}</td>
        <td class="${r.L ? 'warn' : ''}">${r.L}</td>
        <td class="${r.A ? 'bad' : ''}">${r.A}</td>
        <td>${r.E}</td>
        <td class="${r.covered ? 'good' : ''}">${r.covered}</td>
        <td class="${r.redo ? 'warn' : ''}">${r.redo}</td>
        <td class="muted">${r.unchecked}</td>
        <td>${pct(r)}</td></tr>`).join('')}</tbody></table></div>
      <p class="hint">Tap a name for the dates, meals and stations. Sorted by most absences first.</p>`;
  }

  html += `<div class="actions">
    <button class="btn" data-act="csv">Save as spreadsheet (CSV)</button>
    <button class="btn ghost" data-act="copyreport">Copy summary text</button>
  </div>`;
  view().innerHTML = html;
}

function openStudentReport(sid) {
  const r = S.lastReport?.rows.find(x => x.sid === sid);
  if (!r) return;
  const body = document.createElement('div');
  const st = M.STATIONS.map(s => `<div class="kv"><span>${esc(s.name)}</span><b>${r.stations[s.id] || 0}</b></div>`).join('');
  const what = { L: ['Late', 'warn'], A: ['Absent', 'bad'], E: ['Excused', ''], R: ['Redo', 'warn'], C: ['Covered for someone', 'good'] };
  const ev = r.events.length ? r.events.map(e => `<li><span class="${what[e.what][1]}">${what[e.what][0]}</span> · ${esc(M.prettyDay(e.date))} · ${esc(M.MEAL_BY_ID[e.meal].name)} · ${esc(M.STATION_BY_ID[e.station].name)}${e.note ? `<br><small class="muted">${esc(e.note)}</small>` : ''}</li>`).join('') : '<li class="muted">Nothing to report.</li>';
  body.innerHTML = `<p class="sheetsub">${esc(groupName(S.byId.get(sid)?.group))} · ${esc(M.prettyMonth(S.lastReport.mk))}</p>
    <p>${r.scheduled} shifts scheduled · ${r.P} present · ${r.L} late · ${r.A} absent · ${r.E} excused · ${r.unchecked} not checked · covered ${r.covered} · ${r.good} clean · ${r.redo} redo</p>
    <h3>Stations actually worked</h3><div class="kvs">${st}</div>
    <h3>Late, absent, redo and covers</h3><ul class="events">${ev}</ul>`;
  openSheet(nameOf(sid), body, []);
}

function reportCSV() {
  const rep = S.lastReport;
  if (!rep) return;
  const head = ['Name', 'Group', 'Shifts scheduled', 'Present', 'Late', 'Absent', 'Excused', 'Not checked', 'Covered for others', 'Clean', 'Redo', 'Show-up %', ...M.STATIONS.map(s => s.name)];
  const lines = [head.map(M.csvCell).join(',')];
  for (const r of rep.rows) {
    const v = M.showUpRate(r);
    lines.push([nameOf(r.sid), groupName(S.byId.get(r.sid)?.group), r.scheduled, r.P, r.L, r.A, r.E, r.unchecked, r.covered, r.good, r.redo, v === null ? '' : Math.round(v * 100), ...M.STATIONS.map(s => r.stations[s.id] || 0)].map(M.csvCell).join(','));
  }
  lines.push('');
  lines.push(M.csvCell('Detail'));
  lines.push(['Name', 'Date', 'Meal', 'Station', 'What', 'Note'].join(','));
  const what = { L: 'Late', A: 'Absent', E: 'Excused', R: 'Redo', C: 'Covered for someone' };
  for (const r of rep.rows) for (const e of r.events) {
    lines.push([nameOf(r.sid), e.date, M.MEAL_BY_ID[e.meal].name, M.STATION_BY_ID[e.station].name, what[e.what], e.note].map(M.csvCell).join(','));
  }
  return '﻿' + lines.join('\r\n');
}

function reportText() {
  const rep = S.lastReport;
  if (!rep) return '';
  const lines = [`Cafe duty report: ${M.prettyMonth(rep.mk)}${S.repGroup !== 'all' ? ` (${groupName(S.repGroup)})` : ''}`, ''];
  for (const r of rep.rows) {
    if (!r.scheduled && !r.covered) continue;
    const v = M.showUpRate(r);
    lines.push(`${nameOf(r.sid)}: ${r.scheduled} shifts, ${r.A} absent, ${r.L} late, ${r.E} excused, ${r.redo} redo, covered ${r.covered}${v === null ? '' : `, ${Math.round(v * 100)}% showed up`}`);
  }
  return lines.join('\n');
}

/* ---------- Students ---------- */

function renderStudents() {
  const chips = [{ id: 'all', name: 'All' }, ...S.settings.groups].map(g => {
    const n = g.id === 'all' ? S.students.filter(s => !s.archived).length : activeIn(g.id).length;
    return `<button class="chip ${S.stuGroup === g.id ? 'on' : ''}" data-act="stugroup" data-g="${esc(g.id)}">${esc(g.name)} <small>${n}</small></button>`;
  }).join('');
  const list = S.students
    .filter(s => (S.showArchived ? s.archived : !s.archived) && (S.stuGroup === 'all' || s.group === S.stuGroup))
    .sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  const archivedCount = S.students.filter(s => s.archived).length;

  view().innerHTML = `
    <div class="actions top"><button class="btn" data-act="addstudents">Add students</button></div>
    <div class="chips">${chips}</div>
    <div class="card">
      ${list.length ? list.map(s => `<button class="listrow" data-act="editstudent" data-sid="${s.id}">
        <span>${esc(s.name)}</span><small class="muted">${esc(groupName(s.group))}</small></button>`).join('')
        : `<p class="pad empty">${S.showArchived ? 'No removed students.' : 'No students here yet. Tap "Add students" and paste the names, one per line.'}</p>`}
    </div>
    ${archivedCount || S.showArchived ? `<button class="linkbtn" data-act="togglearchived">${S.showArchived ? 'Back to current students' : `Show removed students (${archivedCount})`}</button>` : ''}`;
}

function openAddStudents() {
  const body = document.createElement('div');
  const def = S.stuGroup !== 'all' ? S.stuGroup : S.settings.groups[0].id;
  body.innerHTML = `
    <label class="field">Group
      <select id="addgroup" class="input">${S.settings.groups.map(g => `<option value="${esc(g.id)}" ${g.id === def ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
    </label>
    <label class="field">Names, one per line
      <textarea id="addnames" class="input" rows="10" placeholder="Aisha Rahman&#10;Ben Lim&#10;Chloe Tan"></textarea>
    </label>
    <p class="hint">Tip: copy the class list from a spreadsheet or WhatsApp and paste it here. Blank lines are skipped. Names already in this group are skipped.</p>`;
  openSheet('Add students', body, [{ label: 'Add', act: async () => {
    const group = $('#addgroup', body).value;
    const existing = new Set(S.students.filter(s => s.group === group && !s.archived).map(s => s.name.toLowerCase()));
    const names = $('#addnames', body).value.split(/\r?\n/).map(x => x.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean);
    const fresh = [];
    for (const n of names) {
      if (existing.has(n.toLowerCase())) continue;
      existing.add(n.toLowerCase());
      fresh.push({ id: M.newId(), name: n, group, archived: false });
    }
    if (!fresh.length) { toast('Nothing new to add.'); return; }
    if (await saveStudents([...S.students, ...fresh])) {
      closeSheet();
      toast(`Added ${fresh.length} to ${groupName(group)}${names.length > fresh.length ? ` (${names.length - fresh.length} already there)` : ''}.`);
      render();
    }
  } }]);
}

function openEditStudent(sid) {
  const s = S.byId.get(sid);
  if (!s) return;
  const body = document.createElement('div');
  body.innerHTML = `
    <label class="field">Name <input id="ename" class="input" value="${esc(s.name)}" /></label>
    <label class="field">Group
      <select id="egroup" class="input">${S.settings.groups.map(g => `<option value="${esc(g.id)}" ${g.id === s.group ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
    </label>
    <p class="hint">${s.archived
      ? 'This student is removed. Restoring puts them back in the name picker.'
      : 'Removing hides the student from the name picker. Their past duty records stay in the reports.'}</p>`;
  openSheet(s.archived ? 'Removed student' : 'Edit student', body, [
    { label: s.archived ? 'Restore' : 'Remove', cls: s.archived ? 'ghost' : 'ghost danger', act: async () => {
      const next = S.students.map(x => x.id === sid ? { ...x, archived: !x.archived } : x);
      if (await saveStudents(next)) { closeSheet(); render(); }
    } },
    { label: 'Save', act: async () => {
      const name = $('#ename', body).value.trim();
      if (!name) { toast('Name cannot be empty.', 'bad'); return; }
      const next = S.students.map(x => x.id === sid ? { ...x, name, group: $('#egroup', body).value } : x);
      if (await saveStudents(next)) { closeSheet(); render(); }
    } },
  ]);
}

/* ---------- Setup ---------- */

async function renderSetup() {
  const c = S.settings.counts;
  const totalFor = m => M.STATIONS.reduce((t, st) => t + c[m][st.id], 0);
  const info = await DB.storageInfo();
  if (S.tab !== 'setup') return;
  const last = S.settings.lastExport ? new Date(S.settings.lastExport).toLocaleString() : 'never';

  view().innerHTML = `
    <div class="card pad">
      <h2>Backup</h2>
      <p>Last backup: <b>${esc(last)}</b></p>
      <p class="hint">Your data lives only on this phone. If the phone is lost, reset or the browser clears its storage, it is gone. Make a backup every week and send it off the phone (email it to yourself or save it to Google Drive).</p>
      <div class="actions">
        <button class="btn" data-act="export">Save backup file</button>
        ${navigator.canShare ? `<button class="btn ghost" data-act="exportshare">Send backup to…</button>` : ''}
        <label class="btn ghost filebtn">Restore from backup<input type="file" id="importfile" accept=".json,application/json" /></label>
      </div>
      <p class="hint">Restoring only adds what is missing. When the same day is in both, the newer one wins. It never deletes anything.</p>
      <p class="hint">Protected from automatic clearing: ${info.persisted === true ? '<span class="good">yes</span>' : info.persisted === false ? '<span class="warn">no</span>, so back up often. Adding the app to your home screen usually turns this on.' : 'unknown'}</p>
    </div>

    <div class="card pad">
      <h2>Group names</h2>
      <div class="grid2">${S.settings.groups.map((g, i) => `<label class="field">${esc(g.id)}<input class="input" id="gname${i}" data-act-input="gname" data-i="${i}" value="${esc(g.name)}" /></label>`).join('')}</div>
      <button class="btn ghost" data-act="savegroups">Save group names</button>
    </div>

    <div class="card pad">
      <h2>Students needed per station</h2>
      <p class="hint">Changes apply to days you start from now on. Days already started keep their own numbers, so old reports stay correct.</p>
      <div class="tablewrap"><table class="counts">
        <thead><tr><th class="l">Station</th>${M.MEALS.map(m => `<th>${esc(m.short)}</th>`).join('')}</tr></thead>
        <tbody>${M.STATIONS.map(st => `<tr><td class="l">${esc(st.name)}</td>${M.MEALS.map(m =>
          `<td><input type="number" inputmode="numeric" min="0" max="20" class="num" id="cnt-${m.id}-${st.id}" data-m="${m.id}" data-st="${st.id}" value="${c[m.id][st.id]}" /></td>`).join('')}</tr>`).join('')}
        <tr class="total"><td class="l">Total</td>${M.MEALS.map(m => `<td>${totalFor(m.id)}</td>`).join('')}</tr></tbody>
      </table></div>
      <label class="field inline">Servers who also clean the bain marie
        <input type="number" inputmode="numeric" min="0" max="20" class="num" id="bainmarie" value="${S.settings.bainmarie}" /></label>
      <button class="btn ghost" data-act="savecounts">Save numbers</button>
      ${M.hasAssignments(S.day) ? '' : `<p class="hint">The day on the Today screen has no names yet, so it will switch to the new numbers.</p>`}
    </div>

    <div class="card pad">
      <h2>How to use it</h2>
      <ol class="howto">
        <li>Before the first meal, pick the group on duty and assign names. If this group worked before, copy their last roster and adjust it.</li>
        <li>Tap "Copy roster to send" and paste it into the students' chat.</li>
        <li>After each meal, switch to "Check after meal". Mark who came and whether the job was done properly. If someone was absent and another student stepped in, record who covered.</li>
        <li>At the end of the month, open Report and save it as a spreadsheet.</li>
      </ol>
    </div>`;
}

/* ------------------------------------------------------------------ *
 * Backup
 * ------------------------------------------------------------------ */

async function buildBackup() {
  const entries = await DB.allEntries();
  const json = JSON.stringify({ app: 'cafe-duty', version: 1, exported: new Date().toISOString(), entries });
  return new File([json], `cafe-duty-backup-${M.dkey()}.json`, { type: 'application/json' });
}

async function markExported() {
  await saveSettings({ ...S.settings, lastExport: Date.now() });
}

async function exportBackup(share) {
  try {
    const file = await buildBackup();
    if (share) {
      if (!navigator.canShare?.({ files: [file] })) { toast('This phone cannot send files from here. Use "Save backup file".', 'bad'); return; }
      await navigator.share({ files: [file], title: file.name });
    } else {
      download(file);
    }
    await markExported();
    toast('Backup made. Keep a copy off this phone.');
    render();
  } catch (e) {
    if (e?.name === 'AbortError') return;
    toast(`Backup failed: ${e.message || e}`, 'bad');
  }
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data?.app !== 'cafe-duty' || !Array.isArray(data.entries)) throw new Error('This is not a Cafe Duty backup file.');
    const incoming = new Map(data.entries.map(e => [e.k, e.v]));
    const writes = [];
    let addedDays = 0, newerDays = 0, addedStudents = 0;

    // Students: add anyone missing by id. Existing records are kept as they are.
    const inStudents = Array.isArray(incoming.get('students')) ? incoming.get('students') : [];
    const merged = [...S.students];
    for (const s of inStudents) {
      if (s?.id && !S.byId.has(s.id)) { merged.push(s); addedStudents++; }
    }
    if (addedStudents) writes.push(['students', merged]);

    // Settings: only taken when this phone has never saved any.
    if (incoming.has('settings') && (await DB.get('settings')) === undefined) {
      writes.push(['settings', M.withDefaults(incoming.get('settings'))]);
    }

    // Days: add missing ones; when both exist keep the one edited last.
    for (const [k, v] of incoming) {
      if (!k.startsWith('day:') || !v?.date) continue;
      const mine = await DB.get(k);
      if (!mine) { writes.push([k, v]); addedDays++; }
      else if ((v.updated || 0) > (mine.updated || 0)) { writes.push([k, v]); newerDays++; }
    }

    if (!writes.length) { toast('Nothing new in that backup. Everything is already here.'); return; }
    await DB.putMany(writes);
    S.settings = M.withDefaults(await DB.get('settings'));
    setStudents((await DB.get('students')) || []);
    await loadDay();
    toast(`Restored: ${addedStudents} students, ${addedDays} new days, ${newerDays} newer days.`);
    render();
  } catch (e) {
    toast(`Restore failed: ${e.message || e}`, 'bad');
  }
}

function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    const body = document.createElement('div');
    body.innerHTML = `<p class="hint">Copying is blocked here. Press and hold the text, then Select all and Copy.</p><textarea class="input" rows="12" readonly>${esc(text)}</textarea>`;
    openSheet('Copy this', body, []);
    const ta = $('textarea', body);
    ta.focus(); ta.select();
  }
}

/* ------------------------------------------------------------------ *
 * Sheets and toasts
 * ------------------------------------------------------------------ */

function openSheet(title, bodyEl, actions) {
  closeSheet();
  const wrap = document.createElement('div');
  wrap.className = 'sheetwrap';
  wrap.innerHTML = `<div class="scrim"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheethead"><h3>${esc(title)}</h3><button class="sheetx" aria-label="Close">×</button></div>
      <div class="sheetbody"></div>
      <div class="sheetacts"></div>
    </div>`;
  $('.sheetbody', wrap).appendChild(bodyEl);
  const acts = $('.sheetacts', wrap);
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = `btn ${a.cls || ''}`;
    b.textContent = a.label;
    b.addEventListener('click', a.act);
    acts.appendChild(b);
  }
  if (!actions.length) acts.hidden = true;
  $('.scrim', wrap).addEventListener('click', closeSheet);
  $('.sheetx', wrap).addEventListener('click', closeSheet);
  $('#sheet-root').appendChild(wrap);
  document.body.classList.add('sheetopen');
}

function closeSheet() {
  $('#sheet-root').innerHTML = '';
  document.body.classList.remove('sheetopen');
}

let toastTimer = null;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = 'toast'), kind === 'bad' ? 6000 : 3000);
}

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */

async function goDate(date) {
  S.date = date;
  await loadDay();
  render();
}

function wire() {
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    S.tab = b.dataset.tab;
    render();
    window.scrollTo(0, 0);
  });

  view().addEventListener('change', async e => {
    if (e.target.id === 'datepick' && e.target.value) goDate(e.target.value);
    if (e.target.id === 'importfile' && e.target.files[0]) {
      await importBackup(e.target.files[0]);
      e.target.value = '';
    }
  });

  view().addEventListener('click', async e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const d = el.dataset;
    const day = S.day;
    switch (d.act) {
      case 'tab': S.tab = d.tab; render(); window.scrollTo(0, 0); break;
      case 'prevday': goDate(M.addDays(S.date, -1)); break;
      case 'nextday': goDate(M.addDays(S.date, 1)); break;
      case 'today': goDate(M.dkey()); break;
      case 'group':
        day.group = d.g;
        await findCopySource();
        render();
        await saveDay();
        break;
      case 'copy': {
        if (!S.copySource || M.hasAssignments(day)) break;
        const copied = M.copyAssignments(S.copySource, day);
        // Drop anyone removed or moved to another group since then.
        for (const [k, sl] of Object.entries(copied.slots)) {
          const st = S.byId.get(sl.s);
          if (!st || st.archived || st.group !== day.group) delete copied.slots[k];
        }
        S.day = copied;
        S.copySource = null;
        render();
        await saveDay();
        toast('Copied. Change any name by tapping it.');
        break;
      }
      case 'meal': S.meal = d.m; render(); break;
      case 'mode': S.mode = d.mode; render(); break;
      case 'pick': openPicker(d.key); break;
      case 'cover': openPicker(d.key, { cover: true }); break;
      case 'note': openNote(d.key); break;
      case 'att': {
        const sl = day.slots[d.key];
        if (!sl) break;
        sl.att = sl.att === d.v ? undefined : d.v;
        if (!sl.att) delete sl.att;
        if (sl.att !== 'A' && sl.att !== 'E') delete sl.cover;
        if (!M.doer(sl)) delete sl.work;
        render();
        await saveDay();
        break;
      }
      case 'work': {
        const sl = day.slots[d.key];
        if (!sl) break;
        if (sl.work === d.v) delete sl.work; else sl.work = d.v;
        render();
        await saveDay();
        break;
      }
      case 'restpresent': {
        for (const { key } of M.slotsFor(day.layout, S.meal)) {
          const sl = day.slots[key];
          if (sl?.s && !sl.att) sl.att = 'P';
        }
        render();
        await saveDay();
        break;
      }
      case 'clearmeal': {
        if (d.armed !== '1') {
          el.dataset.armed = '1';
          el.textContent = 'Tap again to clear all names';
          el.classList.add('danger');
          setTimeout(() => { if (el.isConnected) { el.dataset.armed = '0'; el.textContent = `Clear ${M.MEAL_BY_ID[S.meal].name}`; el.classList.remove('danger'); } }, 4000);
          break;
        }
        for (const { key } of M.slotsFor(day.layout, S.meal)) delete day.slots[key];
        render();
        await saveDay();
        break;
      }
      case 'sharetext': copyText(rosterText(), 'Roster copied. Paste it into the group chat.'); break;
      case 'prevmonth': S.repMonth = M.addMonths(S.repMonth, -1); render(); break;
      case 'nextmonth': S.repMonth = M.addMonths(S.repMonth, 1); render(); break;
      case 'repgroup': S.repGroup = d.g; render(); break;
      case 'repstudent': openStudentReport(d.sid); break;
      case 'csv': {
        const csv = reportCSV();
        if (csv) download(new File([csv], `cafe-duty-${S.repMonth}${S.repGroup !== 'all' ? '-' + S.repGroup : ''}.csv`, { type: 'text/csv' }));
        break;
      }
      case 'copyreport': copyText(reportText(), 'Report copied.'); break;
      case 'stugroup': S.stuGroup = d.g; render(); break;
      case 'togglearchived': S.showArchived = !S.showArchived; render(); break;
      case 'addstudents': openAddStudents(); break;
      case 'editstudent': openEditStudent(d.sid); break;
      case 'export': exportBackup(false); break;
      case 'exportshare': exportBackup(true); break;
      case 'savegroups': {
        const groups = S.settings.groups.map((g, i) => ({ ...g, name: $(`#gname${i}`).value.trim() || `Group ${g.id}` }));
        if (await saveSettings({ ...S.settings, groups })) { toast('Group names saved.'); render(); }
        break;
      }
      case 'savecounts': {
        const counts = structuredClone(S.settings.counts);
        for (const inp of view().querySelectorAll('input.num[data-m]')) {
          const v = Math.max(0, Math.min(20, parseInt(inp.value, 10) || 0));
          counts[inp.dataset.m][inp.dataset.st] = v;
        }
        const bainmarie = Math.max(0, Math.min(20, parseInt($('#bainmarie').value, 10) || 0));
        if (await saveSettings({ ...S.settings, counts, bainmarie })) {
          // A day with no names yet takes the new numbers straight away.
          if (!M.hasAssignments(S.day)) {
            S.day.layout = { counts: structuredClone(counts), bainmarie };
            if (S.day.group) await saveDay();
          }
          toast('Numbers saved.');
          render();
        }
        break;
      }
    }
  });
}

boot();
