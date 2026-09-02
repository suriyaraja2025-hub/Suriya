// Watch Log — UI.

import {
  CHECKPOINTS, CHECKPOINT_BY_ID, GOOD_STATUS, NO_FAULT, UNIFORM_ITEMS,
  STATUS_LABEL, STATUS_SHORT, STATUS_DOT, STATUS_TONE,
  CATEGORIES, SEVERITIES,
  nextStatus, dayKey, addDays, lastNDays, prettyDay, shortDay, prettyStamp,
  tally, newId, withDefaults,
} from './model.js';
import * as db from './db.js';
import { ingest, humanBytes } from './photos.js';
import { exportBackup, importBackup, downloadBlob } from './backup.js';

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */

const S = {
  tab: 'today',
  date: dayKey(),
  settings: withDefaults(null),
  students: [],                 // [{sid, name, status, rev, at}] sorted by name
  incidents: [],                // live (non-voided) incidents, newest first
  incidentEvents: [],           // every incident revision
  dayEvents: [],                // every entry revision for S.date
  dayState: new Map(),          // "sid|day|cp" -> current entry event
  pending: new Map(),           // "sid|cp" -> {status, seq} being written right now
  pendingItems: new Map(),      // "sid|cp" -> {items, seq} for uniform detail chips
  expanded: new Set(),
  period: null,                 // cached week/month computation
  lastBackupAt: null,
  ready: false,
};

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const view = () => $('#view');

/* ------------------------------------------------------------------ *
 * Toast / banner
 * ------------------------------------------------------------------ */

let toastTimer = null;
function toast(msg, tone = 'info', ms = 3200) {
  const el = $('#toast');
  el.className = `toast show ${tone}`;
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, ms);
}

function fail(err, what) {
  console.error(what, err);
  toast(`${what}: ${err?.message || err}`, 'bad', 8000);
}

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

async function boot() {
  try {
    await db.openDB();
  } catch (err) {
    view().innerHTML = `<div class="card pad">
      <h2>Storage unavailable</h2>
      <p>Watch Log could not open its database: ${esc(err.message)}</p>
      <p>This usually means the browser is in private/incognito mode, or site data is blocked.
      Open Watch Log in a normal browser window — private windows throw away data when they close.</p>
    </div>`;
    return;
  }

  await db.requestPersistence();

  S.settings = await db.loadSettings();
  S.lastBackupAt = await db.getMeta('lastBackupAt', null);
  await reloadStudents();
  await reloadIncidents();
  await reloadDay();

  S.ready = true;
  wire();
  render();
}

async function reloadStudents() {
  const events = await db.eventsOfType('student');
  const map = db.reduceStudents(events);
  S.students = [...map.values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

async function reloadIncidents() {
  S.incidentEvents = await db.eventsOfType('incident');
  const map = db.reduceIncidents(S.incidentEvents);
  S.incidents = [...map.values()]
    .filter(i => !i.voided)
    .sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
}

async function reloadDay() {
  S.dayEvents = await db.eventsInRange('entry', S.date, S.date);
  S.dayState = db.reduceEntries(S.dayEvents);
  S.pending.clear();
  S.pendingItems.clear();
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

const activeStudents = () => S.students.filter(s => s.status !== 'archived');

/**
 * A student removed from the active list still has logged history, and that
 * history has to stay visible on the days it covers — otherwise removing
 * someone would quietly hide evidence. So archived students appear alongside
 * the active ones wherever they actually have records in view.
 */
function studentsForDay() {
  const archived = S.students.filter(s =>
    s.status === 'archived' &&
    CHECKPOINTS.some(cp => S.dayState.has(`${s.sid}|${S.date}|${cp.id}`)));
  return [...activeStudents(), ...archived].sort(byName);
}

function studentsForPeriod(P) {
  const archived = S.students.filter(s =>
    s.status === 'archived' && (
      P.incidents.some(i => i.sid === s.sid) ||
      P.days.some(d => CHECKPOINTS.some(cp => P.entryState.has(`${s.sid}|${d}|${cp.id}`)))));
  return [...activeStudents(), ...archived].sort(byName);
}

/* ------------------------------------------------------------------ *
 * Writes (serialised so rapid tapping cannot interleave)
 * ------------------------------------------------------------------ */

let queue = Promise.resolve();
function enqueue(fn) {
  queue = queue.then(fn, fn);
  return queue;
}

let savingCount = 0;
function saving(delta) {
  savingCount += delta;
  $('#saving').hidden = savingCount <= 0;
}

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */

function render() {
  if (!S.ready) return;
  document.querySelectorAll('#tabs button').forEach(b =>
    b.classList.toggle('on', b.dataset.tab === S.tab));

  if (S.tab === 'today') renderToday();
  else if (S.tab === 'week') renderPeriod(7);
  else if (S.tab === 'month') renderPeriod(30);
  else if (S.tab === 'log') renderIncidents();
  else if (S.tab === 'setup') renderSetup();
}

/* ---------------- Today ---------------- */

function currentStatus(sid, cp) {
  const p = S.pending.get(`${sid}|${cp}`);
  if (p) return p.status;
  return S.dayState.get(`${sid}|${S.date}|${cp}`)?.status ?? null;
}

function currentEntry(sid, cp) {
  return S.dayState.get(`${sid}|${S.date}|${cp}`) || null;
}

function currentItems(sid, cp) {
  const p = S.pendingItems.get(`${sid}|${cp}`);
  if (p) return p.items;
  return S.dayState.get(`${sid}|${S.date}|${cp}`)?.items || [];
}

function backupBanner() {
  if (!S.lastBackupAt) {
    return S.dayEvents.length || S.incidents.length
      ? `<div class="banner warn">You have never exported a backup. <button class="link" data-act="go-backup">Back up now</button></div>`
      : '';
  }
  const days = Math.floor((Date.now() - new Date(S.lastBackupAt).getTime()) / 86400000);
  if (days >= 7) {
    return `<div class="banner warn">Last backup was ${days} day${days === 1 ? '' : 's'} ago. <button class="link" data-act="go-backup">Back up now</button></div>`;
  }
  return '';
}

function renderToday() {
  const students = studentsForDay();
  const isToday = S.date === dayKey();
  const slots = students.length * CHECKPOINTS.length;
  let marked = 0, issues = 0;
  for (const s of students) {
    for (const cp of CHECKPOINTS) {
      const st = currentStatus(s.sid, cp.id);
      if (st) {
        marked++;
        if (!NO_FAULT.has(st)) issues++;
      }
    }
  }

  const cards = students.length
    ? students.map(s => studentCard(s)).join('')
    : `<div class="card pad empty">
         <p>No students yet.</p>
         <button class="btn primary" data-act="go-students">Add your students</button>
       </div>`;

  view().innerHTML = `
    ${backupBanner()}
    <div class="datebar">
      <button class="daynav" data-act="day" data-d="-1" aria-label="Previous day">‹</button>
      <div class="daylabel">
        <input type="date" id="datepick" value="${esc(S.date)}" max="${esc(dayKey())}" />
        <span>${esc(prettyDay(S.date))}${isToday ? ' · Today' : ''}</span>
      </div>
      <button class="daynav" data-act="day" data-d="1" aria-label="Next day" ${isToday ? 'disabled' : ''}>›</button>
    </div>
    ${isToday ? '' : `<div class="banner info">Logging retroactively for ${esc(prettyDay(S.date))}. Each entry records the time you actually made it.</div>`}
    <div class="daystat">
      <span><b>${marked}</b>/${slots} marked</span>
      <span class="${issues ? 'bad' : ''}"><b>${issues}</b> issue${issues === 1 ? '' : 's'}</span>
      <button class="link" data-act="expand-all">${S.expanded.size ? 'Collapse all' : 'Expand all'}</button>
    </div>
    <div id="students">${cards}</div>
  `;
  $('#datepick')?.addEventListener('change', e => {
    const v = e.target.value;
    if (v) { S.date = v; S.expanded.clear(); reloadDay().then(render).catch(e2 => fail(e2, 'Could not load that day')); }
  });
}

function studentCard(s) {
  const open = S.expanded.has(s.sid);
  let issues = 0, marked = 0;
  const dots = CHECKPOINTS.map(cp => {
    const st = currentStatus(s.sid, cp.id);
    if (st) {
      marked++;
      if (!NO_FAULT.has(st)) issues++;
    }
    const tone = st ? STATUS_TONE[st] : 'none';
    return `<i class="dot ${tone}" title="${esc(cp.name)}">${st ? esc(STATUS_DOT[st]) : ''}</i>`;
  }).join('');

  const rows = open ? CHECKPOINTS.map(cp => checkpointRow(s, cp)).join('') : '';

  return `
    <section class="card student ${open ? 'open' : ''}" data-sid="${esc(s.sid)}">
      <button class="studenthead" data-act="toggle" data-sid="${esc(s.sid)}" aria-expanded="${open}">
        <span class="chev">${open ? '▾' : '▸'}</span>
        <span class="sname">${esc(s.name)}${s.status === 'archived' ? '<span class="tagoff">removed</span>' : ''}</span>
        <span class="dots">${dots}</span>
        <span class="badge ${issues ? 'bad' : marked === CHECKPOINTS.length ? 'good' : ''}">${marked}/8</span>
      </button>
      ${open ? `<div class="cps">
          <div class="cprow allok">
            <button class="btn ghost wide" data-act="allok" data-sid="${esc(s.sid)}">Mark all remaining as fine</button>
          </div>
          ${rows}
        </div>` : ''}
    </section>`;
}

// A checkpoint is a group: the row itself, plus a slot underneath for detail
// that only some statuses carry (who permitted an absence, what was wrong with
// a uniform). The row's buttons are built once and thereafter updated in place
// — replacing them mid-tap would drop the second tap of a fast double-tap,
// because a detached button no longer reaches the delegated click handler.
function checkpointRow(s, cp) {
  const detailBits = detailButtonState(s.sid, cp.id);
  return `
    <div class="cpgroup" data-cpg="${esc(cp.id)}">
      <div class="cprow">
        <div class="cpmeta">
          <span class="cpname">${esc(cp.name)}</span>
          <span class="cphint">${cp.due ? `due ${esc(cp.due)}` : ''}${cp.due && cp.hint ? ' · ' : ''}${cp.hint ? esc(cp.hint) : ''}</span>
        </div>
        <button class="${statusClass(s.sid, cp.id)}"
                data-act="cycle" data-sid="${esc(s.sid)}" data-cp="${esc(cp.id)}">${statusText(s.sid, cp.id)}</button>
        <button class="${detailBits.cls}"
                data-act="detail" data-sid="${esc(s.sid)}" data-cp="${esc(cp.id)}"
                aria-label="Note, photos and history for ${esc(cp.name)}">${detailBits.html}</button>
      </div>
      <div class="cpsub" data-for="${esc(currentStatus(s.sid, cp.id) || '')}">${checkpointSub(s.sid, cp.id)}</div>
    </div>`;
}

const statusText = (sid, cpId) => {
  const st = currentStatus(sid, cpId);
  return st ? STATUS_SHORT[st] : '—';
};

const statusClass = (sid, cpId) => {
  const st = currentStatus(sid, cpId);
  return `status ${st ? STATUS_TONE[st] : 'none'}${S.pending.has(`${sid}|${cpId}`) ? ' pending' : ''}`;
};

function detailButtonState(sid, cpId) {
  const st = currentStatus(sid, cpId);
  const entry = currentEntry(sid, cpId);
  const revs = db.revisionsFor(S.dayEvents, sid, S.date, cpId).length;
  const note = !!entry?.note;
  const photos = entry?.photos?.length || 0;
  const excusedBy = entry?.excusedBy || '';
  // An excused entry with nobody named is the gap that undermines it later, so
  // the row asks for the name instead of looking finished.
  const needsWho = st === 'excused' && !excusedBy;
  return {
    cls: `detail${note || photos || excusedBy ? ' has' : ''}${needsWho ? ' nudge' : ''}`,
    html: `${needsWho ? '?' : ''}${note ? '📝' : ''}${photos ? `📷${photos}` : ''}` +
      `${!needsWho && !note && !photos ? '＋' : ''}` +
      `${revs > 1 ? `<i class="revdot" title="${revs} revisions"></i>` : ''}`,
  };
}

/** Detail that hangs below a checkpoint, if its current status carries any. */
function checkpointSub(sid, cpId) {
  const st = currentStatus(sid, cpId);
  if (st === 'excused') {
    const by = currentEntry(sid, cpId)?.excusedBy || '';
    return by
      ? `<div class="subrow"><span class="subnote">Permitted by ${esc(by)}</span></div>`
      : `<div class="subrow"><span class="subnote">Tap ? to record which staff member gave permission</span></div>`;
  }
  if (st === 'violation') {
    const chosen = currentItems(sid, cpId);
    const chips = UNIFORM_ITEMS.map(item => `
      <button class="chip${chosen.includes(item) ? ' on' : ''}"
              data-act="uitem" data-sid="${esc(sid)}" data-cp="${esc(cpId)}" data-item="${esc(item)}"
              aria-pressed="${chosen.includes(item)}">${esc(item)}</button>`).join('');
    return `<div class="subrow items${S.pendingItems.has(`${sid}|${cpId}`) ? ' pending' : ''}">
        <span class="subnote">What was wrong${chosen.length ? '' : ' — tap all that apply'}</span>
        <div class="chips">${chips}</div>
      </div>`;
  }
  return '';
}

/* ---------------- Cycling ---------------- */

let tapSeq = 0;

/**
 * Build the next revision of a checkpoint entry.
 *
 * Notes and photos always carry forward — they are evidence and stay attached
 * whatever the status becomes. The status-specific fields only carry forward
 * while they still mean something, so a Violation that gets corrected to
 * Compliant does not silently keep "Shoes" hanging off it, and the earlier
 * revision still holds the original detail.
 */
function entryEvent(sid, cpId, status, cur, extra = {}) {
  const ev = {
    type: 'entry',
    sid,
    dkey: S.date,
    cp: cpId,
    status,
    note: cur?.note || '',
    photos: cur?.photos ? [...cur.photos] : [],
    supersedes: cur?.id || null,
    ...extra,
  };
  if (ev.status === 'excused') ev.excusedBy = extra.excusedBy ?? (cur?.excusedBy || '');
  if (ev.status === 'violation') ev.items = extra.items ?? (cur?.items ? [...cur.items] : []);
  return ev;
}

function cycleCheckpoint(sid, cpId) {
  const cp = CHECKPOINT_BY_ID[cpId];
  if (!cp) return;
  const shown = currentStatus(sid, cpId);
  const next = nextStatus(cp.kind, shown);

  const key = `${sid}|${cpId}`;
  // Tapping faster than IndexedDB commits queues several writes for the same
  // cell. Each carries a token, and only the newest one is allowed to clear the
  // optimistic paint — otherwise an early write finishing would briefly show a
  // status the supervisor has already tapped past.
  const seq = ++tapSeq;
  S.pending.set(key, { status: next, seq });
  paintCell(sid, cpId);
  saving(1);

  enqueue(async () => {
    // Read the current entry inside the queue so a burst of taps chains its
    // notes, photos and supersedes pointer off the revision just written.
    const cur = currentEntry(sid, cpId);
    try {
      const ev = entryEvent(sid, cpId, next, cur);
      const [saved] = await db.append([ev]);
      S.dayEvents.push(saved);
      S.dayState.set(`${sid}|${S.date}|${cpId}`, saved);
      if (S.pending.get(key)?.seq === seq) S.pending.delete(key);
      S.period = null;
      paintCell(sid, cpId);
      paintStudentHead(sid);
    } catch (err) {
      if (S.pending.get(key)?.seq === seq) S.pending.delete(key);
      paintCell(sid, cpId);
      fail(err, 'Not saved');
    } finally {
      saving(-1);
    }
  });
}

/**
 * Repaint one checkpoint without disturbing its buttons.
 *
 * The status button in particular is updated in place: it is the thing being
 * tapped, and swapping the element out from under a finger mid-burst detaches
 * it from the delegated click handler, so the next tap of a fast double-tap is
 * silently lost. Only the detail slot underneath is rebuilt, and even the chips
 * in it are toggled in place while the status has not changed.
 */
function paintCell(sid, cpId) {
  const card = view().querySelector(`.student[data-sid="${CSS.escape(sid)}"]`);
  const group = card?.querySelector(`.cpgroup[data-cpg="${CSS.escape(cpId)}"]`);
  if (!group) return;

  const btn = group.querySelector('.status');
  if (btn) {
    btn.className = statusClass(sid, cpId);
    btn.textContent = statusText(sid, cpId);
  }

  const detailBtn = group.querySelector('.detail');
  if (detailBtn) {
    const bits = detailButtonState(sid, cpId);
    detailBtn.className = bits.cls;
    detailBtn.innerHTML = bits.html;
  }

  const sub = group.querySelector('.cpsub');
  if (!sub) return;
  const st = currentStatus(sid, cpId) || '';
  if (sub.dataset.for === st && st === 'violation') {
    // Same status, so keep the chip elements and just re-mark them.
    const chosen = currentItems(sid, cpId);
    sub.querySelector('.subrow')?.classList.toggle('pending', S.pendingItems.has(`${sid}|${cpId}`));
    for (const chip of sub.querySelectorAll('.chip')) {
      const on = chosen.includes(chip.dataset.item);
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', String(on));
    }
    const note = sub.querySelector('.subnote');
    if (note) note.textContent = `What was wrong${chosen.length ? '' : ' — tap all that apply'}`;
    return;
  }
  sub.dataset.for = st;
  sub.innerHTML = checkpointSub(sid, cpId);
}

/** Toggle one "what was wrong" chip under a Uniform Violation. */
function toggleUniformItem(sid, cpId, item) {
  const key = `${sid}|${cpId}`;
  const cur = currentItems(sid, cpId);
  const next = cur.includes(item) ? cur.filter(i => i !== item) : [...cur, item];
  // Keep the canonical order so two entries listing the same problems read the
  // same way, whatever order they were tapped in.
  next.sort((a, b) => UNIFORM_ITEMS.indexOf(a) - UNIFORM_ITEMS.indexOf(b));

  const seq = ++tapSeq;
  S.pendingItems.set(key, { items: next, seq });
  paintCell(sid, cpId);
  saving(1);

  enqueue(async () => {
    const entry = currentEntry(sid, cpId);
    try {
      const [saved] = await db.append([
        entryEvent(sid, cpId, 'violation', entry, { items: next }),
      ]);
      S.dayEvents.push(saved);
      S.dayState.set(`${sid}|${S.date}|${cpId}`, saved);
      if (S.pendingItems.get(key)?.seq === seq) S.pendingItems.delete(key);
      S.period = null;
      paintCell(sid, cpId);
    } catch (err) {
      if (S.pendingItems.get(key)?.seq === seq) S.pendingItems.delete(key);
      paintCell(sid, cpId);
      fail(err, 'Not saved');
    } finally {
      saving(-1);
    }
  });
}

function paintStudentHead(sid) {
  const card = view().querySelector(`.student[data-sid="${CSS.escape(sid)}"]`);
  if (!card) return;
  const s = S.students.find(x => x.sid === sid);
  if (!s) return;
  const head = card.querySelector('.studenthead');
  const open = S.expanded.has(sid);
  const tmp = document.createElement('div');
  tmp.innerHTML = studentCard(s);
  const freshHead = tmp.querySelector('.studenthead');
  head.querySelector('.dots').innerHTML = freshHead.querySelector('.dots').innerHTML;
  const badge = head.querySelector('.badge');
  const freshBadge = freshHead.querySelector('.badge');
  badge.className = freshBadge.className;
  badge.textContent = freshBadge.textContent;
  head.setAttribute('aria-expanded', String(open));
  updateDayStat();
}

function updateDayStat() {
  const bar = view().querySelector('.daystat');
  if (!bar) return;
  const students = studentsForDay();
  let marked = 0, issues = 0;
  for (const s of students) {
    for (const cp of CHECKPOINTS) {
      const st = currentStatus(s.sid, cp.id);
      if (st) { marked++; if (!NO_FAULT.has(st)) issues++; }
    }
  }
  const slots = students.length * CHECKPOINTS.length;
  bar.children[0].innerHTML = `<b>${marked}</b>/${slots} marked`;
  bar.children[1].innerHTML = `<b>${issues}</b> issue${issues === 1 ? '' : 's'}`;
  bar.children[1].className = issues ? 'bad' : '';
}

function markAllFine(sid) {
  const pendingCps = CHECKPOINTS.filter(cp => !currentStatus(sid, cp.id));
  if (!pendingCps.length) { toast('Everything is already marked for this student.'); return; }
  saving(1);
  const seq = ++tapSeq;
  for (const cp of pendingCps) S.pending.set(`${sid}|${cp.id}`, { status: GOOD_STATUS[cp.kind], seq });
  render();

  enqueue(async () => {
    try {
      const events = pendingCps.map(cp => ({
        type: 'entry', sid, dkey: S.date, cp: cp.id,
        status: GOOD_STATUS[cp.kind], note: '', photos: [], supersedes: null,
      }));
      const saved = await db.append(events);
      for (const ev of saved) {
        S.dayEvents.push(ev);
        S.dayState.set(`${ev.sid}|${ev.dkey}|${ev.cp}`, ev);
        const k = `${ev.sid}|${ev.cp}`;
        if (S.pending.get(k)?.seq === seq) S.pending.delete(k);
      }
      S.period = null;
      render();
    } catch (err) {
      for (const cp of pendingCps) {
        const k = `${sid}|${cp.id}`;
        if (S.pending.get(k)?.seq === seq) S.pending.delete(k);
      }
      render();
      fail(err, 'Not saved');
    } finally {
      saving(-1);
    }
  });
}

/* ---------------- Checkpoint detail sheet ---------------- */

async function openDetail(sid, cpId) {
  const cp = CHECKPOINT_BY_ID[cpId];
  const student = S.students.find(s => s.sid === sid);
  const entry = currentEntry(sid, cpId);
  const revisions = db.revisionsFor(S.dayEvents, sid, S.date, cpId);

  const status = currentStatus(sid, cpId);
  const draft = {
    note: entry?.note || '',
    photos: entry?.photos ? [...entry.photos] : [],
  };

  const body = document.createElement('div');
  body.innerHTML = `
    <p class="sheetsub">${esc(student?.name || '')} · ${esc(prettyDay(S.date))}${cp.due ? ` · due ${esc(cp.due)}` : ''}${status ? ` · ${esc(STATUS_LABEL[status])}` : ''}</p>
    ${status === 'excused' ? `
    <label class="fld">
      <span>Permitted by *</span>
      <input type="text" id="d-by" value="${esc(entry?.excusedBy || '')}"
             placeholder="Which staff member gave permission" autocomplete="off" />
      <p class="hint">An excused entry scores nothing, so record who authorised it. Without a name it is hard to defend later.</p>
    </label>` : ''}
    <label class="fld">
      <span>Note</span>
      <textarea id="d-note" rows="3" placeholder="What happened (optional)">${esc(draft.note)}</textarea>
    </label>
    <div class="fld">
      <span>Photos</span>
      <div class="thumbs" id="d-thumbs"></div>
      <label class="btn ghost wide filebtn">
        Add photos from gallery
        <input type="file" id="d-file" accept="image/*" multiple hidden />
      </label>
      <p class="hint">Opens your photo library. Large photos are shrunk to save space; small ones are stored exactly as your timestamp camera saved them.</p>
    </div>
    <div class="fld">
      <span>History (${revisions.length} record${revisions.length === 1 ? '' : 's'})</span>
      <div class="hist">${revisions.length ? revisions.slice().reverse().map(revLine).join('') : '<p class="hint">Nothing logged yet.</p>'}</div>
    </div>`;

  const sheet = openSheet(cp.name, body, [
    { label: 'Cancel', cls: 'ghost', act: () => closeSheet() },
    { label: 'Save', cls: 'primary', act: save },
  ]);

  const thumbs = body.querySelector('#d-thumbs');
  const repaint = () => paintThumbs(thumbs, draft.photos, onRemove);
  const onRemove = id => { draft.photos = draft.photos.filter(p => p !== id); repaint(); };
  repaint();

  body.querySelector('#d-file').addEventListener('change', async e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    sheet.busy(true);
    try {
      for (const f of files) {
        const rec = await ingest(f, S.settings);
        await db.putPhoto(rec);
        draft.photos.push(rec.id);
      }
      repaint();
    } catch (err) {
      fail(err, 'Could not add photo');
    } finally {
      sheet.busy(false);
    }
  });

  async function save() {
    const note = body.querySelector('#d-note').value.trim();
    const by = body.querySelector('#d-by')?.value.trim() ?? null;
    const samePhotos =
      draft.photos.length === (entry?.photos?.length || 0) &&
      draft.photos.every((p, i) => p === entry.photos[i]);
    const sameBy = by === null || by === (entry?.excusedBy || '');
    if (note === (entry?.note || '') && samePhotos && sameBy) { closeSheet(); return; }
    sheet.busy(true);
    try {
      const ev = entryEvent(sid, cpId, entry?.status ?? null, entry, {
        note,
        photos: draft.photos,
        ...(by === null ? {} : { excusedBy: by }),
      });
      const [saved] = await db.append([ev]);
      S.dayEvents.push(saved);
      S.dayState.set(`${sid}|${S.date}|${cpId}`, saved);
      closeSheet();
      render();
      toast('Saved');
    } catch (err) {
      sheet.busy(false);
      fail(err, 'Not saved');
    }
  }
}

function revLine(e) {
  const retro = dayKey(new Date(e.at)) !== e.dkey;
  return `<div class="histrow">
    <span class="pill ${e.status ? STATUS_TONE[e.status] : 'none'}">${e.status ? esc(STATUS_LABEL[e.status]) : 'Cleared'}</span>
    <span class="histmeta">${esc(prettyStamp(e.at))}${retro ? ' · logged later' : ''}</span>
    ${e.status === 'excused'
      ? `<span class="histnote">${e.excusedBy ? `Permitted by ${esc(e.excusedBy)}` : 'No staff member recorded'}</span>` : ''}
    ${e.status === 'violation' && e.items?.length
      ? `<span class="histnote">${e.items.map(esc).join(' · ')}</span>` : ''}
    ${e.note ? `<span class="histnote">${esc(e.note)}</span>` : ''}
    ${e.photos?.length ? `<span class="histnote">📷 ${e.photos.length} photo${e.photos.length === 1 ? '' : 's'}</span>` : ''}
  </div>`;
}

/* ---------------- Photo thumbnails ---------------- */

const urlCache = new Map();
function urlFor(rec) {
  if (!urlCache.has(rec.id)) urlCache.set(rec.id, URL.createObjectURL(rec.blob));
  return urlCache.get(rec.id);
}
function releaseUrls() {
  for (const u of urlCache.values()) URL.revokeObjectURL(u);
  urlCache.clear();
}

async function paintThumbs(container, ids, onRemove) {
  container.innerHTML = ids.length ? '' : '<p class="hint">No photos attached.</p>';
  for (const id of ids) {
    const rec = await db.getPhoto(id);
    const wrap = document.createElement('div');
    wrap.className = 'thumb';
    if (!rec) {
      wrap.innerHTML = `<div class="missing">Photo missing</div>`;
    } else {
      wrap.innerHTML = `<img src="${urlFor(rec)}" alt="" /><span class="tsize">${humanBytes(rec.bytes)}</span>`;
      wrap.querySelector('img').addEventListener('click', () => lightbox(rec));
    }
    if (onRemove) {
      const x = document.createElement('button');
      x.className = 'tremove';
      x.textContent = '×';
      x.setAttribute('aria-label', 'Remove photo');
      x.addEventListener('click', () => onRemove(id));
      wrap.appendChild(x);
    }
    container.appendChild(wrap);
  }
}

function lightbox(rec) {
  // Its own object URL, not the thumbnail cache: closing the sheet underneath
  // revokes those, which would blank a full-size photo still on screen.
  const url = URL.createObjectURL(rec.blob);
  const el = document.createElement('div');
  el.className = 'lightbox';
  el.innerHTML = `<img src="${url}" alt="" />
    <div class="lbmeta">${esc(rec.name || '')} · ${humanBytes(rec.bytes)}${rec.width ? ` · ${rec.width}×${rec.height}` : ''}${rec.original ? ' · original file, not re-encoded' : ''}<br>Tap to close</div>`;
  el.addEventListener('click', () => { el.remove(); URL.revokeObjectURL(url); });
  document.body.appendChild(el);
}

/* ---------------- Week / Month ---------------- */

async function loadPeriod(n) {
  const days = lastNDays(S.date, n);
  const from = days[0], to = days[days.length - 1];
  const entryEvents = await db.eventsInRange('entry', from, to);
  const entryState = db.reduceEntries(entryEvents);
  const incidents = S.incidents.filter(i => {
    const d = i.dkey;
    return d >= from && d <= to;
  });
  S.period = { n, from, to, days, entryState, incidents, anchor: S.date };
  return S.period;
}

function renderPeriod(n) {
  if (!S.period || S.period.n !== n || S.period.anchor !== S.date) {
    view().innerHTML = '<div class="card pad">Loading…</div>';
    loadPeriod(n).then(() => renderPeriod(n)).catch(e => fail(e, 'Could not load'));
    return;
  }
  const P = S.period;
  const rows = studentsForPeriod(P)
    .map(s => ({ s, t: tally(P.entryState, P.incidents, s.sid, P.days, S.settings) }))
    .sort((a, b) => b.t.score - a.t.score || a.s.name.localeCompare(b.s.name));

  const flagged = rows.filter(r => r.t.flagged).length;

  view().innerHTML = `
    <div class="periodhead card pad">
      <div class="ptitle">Last ${n} days</div>
      <div class="prange">${esc(shortDay(P.from))} – ${esc(shortDay(P.to))}</div>
      <label class="thr">
        Flag at score
        <input type="number" id="thr" min="1" step="1" value="${S.settings.flagThreshold}" />
      </label>
      <div class="hint">${flagged} of ${rows.length} student${rows.length === 1 ? '' : 's'} at or above the threshold. Sorted worst first.</div>
    </div>
    <div class="legend">L = lates · A = absences · U = uniform violations · I = incidents · E = excused (never scored)</div>
    ${rows.length ? rows.map(r => periodRow(r.s, r.t)).join('') : '<div class="card pad empty">No students yet.</div>'}
    <div class="card pad scoring">
      <b>How the score is built</b>
      <div class="hint">late ×${S.settings.wLate} · absent ×${S.settings.wAbsent} · uniform violation ×${S.settings.wViolation} · minor incident ×${S.settings.wMinor} · major incident ×${S.settings.wMajor}. Change these under Setup.</div>
      <div class="hint">Excused entries are recorded and counted separately but add nothing to the score, so a student with staff permission is never flagged for it.</div>
    </div>`;

  $('#thr').addEventListener('change', async e => {
    const v = Math.max(1, parseInt(e.target.value, 10) || 1);
    S.settings.flagThreshold = v;
    try { await db.saveSettings(S.settings); } catch (err) { fail(err, 'Could not save threshold'); }
    renderPeriod(n);
  });
}

function periodRow(s, t) {
  return `
    <section class="card prow ${t.flagged ? 'flagged' : ''}">
      <div class="pname">${esc(s.name)}${s.status === 'archived' ? '<span class="tagoff">removed</span>' : ''}${t.flagged ? '<span class="flag">FLAGGED</span>' : ''}</div>
      <div class="pscore ${t.flagged ? 'bad' : t.score ? 'warn' : 'good'}">${t.score}</div>
      <div class="pcounts">
        <span class="${t.late ? 'warn' : ''}">L <b>${t.late}</b></span>
        <span class="${t.absent ? 'bad' : ''}">A <b>${t.absent}</b></span>
        <span class="${t.violation ? 'bad' : ''}">U <b>${t.violation}</b></span>
        <span class="${t.incidents ? 'bad' : ''}">I <b>${t.incidents}</b></span>
        <span class="${t.excused ? 'info' : ''}">E <b>${t.excused}</b></span>
      </div>
      ${t.uniformItems.length
        ? `<div class="pitems">${t.uniformItems.map(([item, n]) =>
             `<span class="chip static">${esc(item)}${n > 1 ? ` ×${n}` : ''}</span>`).join('')}</div>`
        : ''}
      <div class="pcov hint">${t.marked}/${t.slots} checkpoints logged${t.unmarked ? ` · ${t.unmarked} not marked` : ''}</div>
    </section>`;
}

/* ---------------- Incidents ---------------- */

function renderIncidents() {
  const list = S.incidents;
  view().innerHTML = `
    <div class="card pad">
      <button class="btn primary wide" data-act="new-incident">Log an incident</button>
      <p class="hint">Incidents are separate from the daily checkpoints and can be logged at any time.</p>
    </div>
    ${list.length ? list.map(incidentCard).join('') : '<div class="card pad empty">No incidents logged.</div>'}`;
}

function incidentCard(i) {
  const s = S.students.find(x => x.sid === i.sid);
  const revs = S.incidentEvents.filter(e => e.iid === i.iid).length;
  return `
    <section class="card incident">
      <div class="ihead">
        <span class="sev ${i.severity === 'Major' ? 'bad' : 'warn'}">${esc(i.severity)}</span>
        <span class="icat">${esc(i.category)}</span>
        <span class="iname">${esc(s?.name || 'Unknown student')}</span>
      </div>
      <div class="idesc">${esc(i.description)}</div>
      <div class="imeta hint">${esc(prettyStamp(i.occurredAt))}${revs > 1 ? ` · ${revs} revisions` : ''}${i.photos?.length ? ` · 📷 ${i.photos.length}` : ''}</div>
      <div class="iacts">
        <button class="btn ghost" data-act="edit-incident" data-iid="${esc(i.iid)}">Edit</button>
        <button class="btn ghost" data-act="view-incident" data-iid="${esc(i.iid)}">Details</button>
      </div>
    </section>`;
}

function localInputStamp(iso) {
  const d = iso ? new Date(iso) : new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function openIncidentForm(existing) {
  const students = activeStudents();
  if (!students.length && !existing) {
    toast('Add a student first.', 'warn');
    return;
  }
  const draft = {
    sid: existing?.sid || students[0]?.sid || '',
    category: existing?.category || CATEGORIES[0],
    severity: existing?.severity || 'Minor',
    description: existing?.description || '',
    occurredAt: existing?.occurredAt || new Date().toISOString(),
    photos: existing?.photos ? [...existing.photos] : [],
  };

  const body = document.createElement('div');
  body.innerHTML = `
    <label class="fld"><span>Student *</span>
      <select id="i-sid">${S.students.map(s =>
        `<option value="${esc(s.sid)}" ${s.sid === draft.sid ? 'selected' : ''}>${esc(s.name)}${s.status === 'archived' ? ' (archived)' : ''}</option>`).join('')}</select>
    </label>
    <label class="fld"><span>Category *</span>
      <select id="i-cat">${CATEGORIES.map(c =>
        `<option ${c === draft.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    </label>
    <div class="fld"><span>Severity *</span>
      <div class="seg" id="i-sev">${SEVERITIES.map(v =>
        `<button type="button" class="segbtn ${v === draft.severity ? 'on' : ''}" data-v="${esc(v)}">${esc(v)}</button>`).join('')}</div>
    </div>
    <label class="fld"><span>Description *</span>
      <textarea id="i-desc" rows="4" placeholder="What happened, where, who else was involved">${esc(draft.description)}</textarea>
    </label>
    <label class="fld"><span>When it happened</span>
      <input type="datetime-local" id="i-when" value="${localInputStamp(draft.occurredAt)}" />
    </label>
    <div class="fld"><span>Photos</span>
      <div class="thumbs" id="i-thumbs"></div>
      <label class="btn ghost wide filebtn">Add photos from gallery
        <input type="file" id="i-file" accept="image/*" multiple hidden /></label>
    </div>
    ${existing ? '<p class="hint">Saving adds a new revision. The version you are editing is kept.</p>' : ''}`;

  const actions = [
    { label: 'Cancel', cls: 'ghost', act: () => closeSheet() },
    { label: existing ? 'Save revision' : 'Log incident', cls: 'primary', act: save },
  ];
  if (existing) {
    actions.unshift({ label: 'Void', cls: 'danger', act: voidIt });
  }
  const sheet = openSheet(existing ? 'Edit incident' : 'New incident', body, actions);

  const thumbs = body.querySelector('#i-thumbs');
  const repaint = () => paintThumbs(thumbs, draft.photos, id => {
    draft.photos = draft.photos.filter(p => p !== id);
    repaint();
  });
  repaint();

  body.querySelector('#i-sev').addEventListener('click', e => {
    const b = e.target.closest('.segbtn');
    if (!b) return;
    draft.severity = b.dataset.v;
    body.querySelectorAll('#i-sev .segbtn').forEach(x => x.classList.toggle('on', x === b));
  });

  body.querySelector('#i-file').addEventListener('change', async e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    sheet.busy(true);
    try {
      for (const f of files) {
        const rec = await ingest(f, S.settings);
        await db.putPhoto(rec);
        draft.photos.push(rec.id);
      }
      repaint();
    } catch (err) { fail(err, 'Could not add photo'); }
    finally { sheet.busy(false); }
  });

  async function save() {
    const sid = body.querySelector('#i-sid').value;
    const category = body.querySelector('#i-cat').value;
    const description = body.querySelector('#i-desc').value.trim();
    const whenRaw = body.querySelector('#i-when').value;
    if (!sid) { toast('Pick a student.', 'warn'); return; }
    if (!description) { toast('A description is required.', 'warn'); return; }
    const when = whenRaw ? new Date(whenRaw) : new Date();
    if (isNaN(when)) { toast('That date is not valid.', 'warn'); return; }

    sheet.busy(true);
    try {
      await db.append([{
        type: 'incident',
        iid: existing?.iid || newId(),
        sid,
        dkey: dayKey(when),
        category,
        severity: draft.severity,
        description,
        occurredAt: when.toISOString(),
        photos: draft.photos,
        voided: false,
        supersedes: existing?.id || null,
      }]);
      await reloadIncidents();
      S.period = null;
      closeSheet();
      render();
      toast(existing ? 'Revision saved' : 'Incident logged');
    } catch (err) {
      sheet.busy(false);
      fail(err, 'Not saved');
    }
  }

  async function voidIt() {
    if (!confirm('Void this incident?\n\nIt stops counting towards scores, but the record and all its revisions stay in the log and in your backups.')) return;
    sheet.busy(true);
    try {
      await db.append([{ ...existing, id: undefined, rev: undefined, at: undefined, voided: true, supersedes: existing.id }]);
      await reloadIncidents();
      S.period = null;
      closeSheet();
      render();
      toast('Incident voided');
    } catch (err) {
      sheet.busy(false);
      fail(err, 'Not saved');
    }
  }
}

async function openIncidentDetail(iid) {
  const revs = S.incidentEvents.filter(e => e.iid === iid).sort((a, b) => a.rev - b.rev);
  const cur = revs[revs.length - 1];
  const s = S.students.find(x => x.sid === cur.sid);
  const body = document.createElement('div');
  body.innerHTML = `
    <p class="sheetsub">${esc(s?.name || 'Unknown')} · ${esc(cur.category)} · ${esc(cur.severity)}${cur.voided ? ' · VOIDED' : ''}</p>
    <div class="fld"><span>Photos</span><div class="thumbs" id="v-thumbs"></div></div>
    <div class="fld"><span>Full history (${revs.length})</span>
      <div class="hist">${revs.slice().reverse().map(r => `
        <div class="histrow">
          <span class="pill ${r.voided ? 'bad' : r.severity === 'Major' ? 'bad' : 'warn'}">${r.voided ? 'Voided' : esc(r.severity)}</span>
          <span class="histmeta">${esc(prettyStamp(r.at))} · occurred ${esc(prettyStamp(r.occurredAt))}</span>
          <span class="histnote">${esc(r.category)} — ${esc(r.description)}</span>
        </div>`).join('')}</div>
    </div>`;
  openSheet('Incident record', body, [{ label: 'Close', cls: 'ghost', act: () => closeSheet() }]);
  await paintThumbs(body.querySelector('#v-thumbs'), cur.photos || [], null);
}

/* ---------------- Setup: students, settings, backup ---------------- */

function renderSetup() {
  const active = activeStudents();
  const archived = S.students.filter(s => s.status === 'archived');
  const st = S.settings;

  view().innerHTML = `
    <section class="card pad">
      <h2>Students</h2>
      <div class="hint">${active.length} active${archived.length ? ` · ${archived.length} archived` : ''}</div>
      <button class="btn primary wide" data-act="add-student">Add student</button>
      <div class="slist">
        ${active.map(s => `
          <div class="srow">
            <span>${esc(s.name)}</span>
            <button class="btn ghost sm" data-act="edit-student" data-sid="${esc(s.sid)}">Rename</button>
            <button class="btn ghost sm" data-act="archive-student" data-sid="${esc(s.sid)}">Remove</button>
          </div>`).join('') || '<p class="hint">No students yet.</p>'}
      </div>
      ${archived.length ? `<details class="arch"><summary>Archived students (${archived.length})</summary>
        ${archived.map(s => `<div class="srow">
            <span class="muted">${esc(s.name)}</span>
            <button class="btn ghost sm" data-act="restore-student" data-sid="${esc(s.sid)}">Restore</button>
          </div>`).join('')}
        <p class="hint">Removing a student archives them. Their logged history stays in the database and in your backups, so past records remain usable as evidence.</p>
      </details>` : ''}
    </section>

    <section class="card pad" id="backup">
      <h2>Backup</h2>
      <div class="hint">Last export: ${S.lastBackupAt ? esc(prettyStamp(S.lastBackupAt)) : 'never'}</div>
      <button class="btn primary wide" data-act="export">Export everything to a file</button>
      <label class="btn ghost wide filebtn">Import a backup file
        <input type="file" id="importfile" accept=".json,application/json,text/plain" hidden /></label>
      <p class="hint">The export is one file containing every checkpoint revision, every incident, every note and every photo. Import only adds what is missing — it never overwrites or deletes what is already here, so importing the same file twice is harmless.</p>
      <div id="backupprogress" class="progress" hidden></div>
    </section>

    <section class="card pad">
      <h2>Scoring</h2>
      <label class="fld row"><span>Flag at score</span><input type="number" min="1" step="1" id="s-thr" value="${st.flagThreshold}" /></label>
      <label class="fld row"><span>Late</span><input type="number" min="0" step="1" id="s-late" value="${st.wLate}" /></label>
      <label class="fld row"><span>Absent</span><input type="number" min="0" step="1" id="s-abs" value="${st.wAbsent}" /></label>
      <label class="fld row"><span>Uniform violation</span><input type="number" min="0" step="1" id="s-vio" value="${st.wViolation}" /></label>
      <label class="fld row"><span>Minor incident</span><input type="number" min="0" step="1" id="s-min" value="${st.wMinor}" /></label>
      <label class="fld row"><span>Major incident</span><input type="number" min="0" step="1" id="s-maj" value="${st.wMajor}" /></label>
      <button class="btn ghost wide" data-act="save-settings">Save scoring</button>
    </section>

    <section class="card pad">
      <h2>Photos</h2>
      <label class="fld row"><span>Shrink to (long edge)</span>
        <select id="s-dim">
          ${[1280, 1600, 2048, 2560].map(v => `<option value="${v}" ${v === st.photoMaxDim ? 'selected' : ''}>${v} px</option>`).join('')}
        </select></label>
      <label class="fld row"><span>Keep originals under</span>
        <select id="s-keep">
          ${[150, 300, 600, 1000].map(v => `<option value="${v}" ${v === st.photoKeepOriginalUnderKB ? 'selected' : ''}>${v} KB</option>`).join('')}
        </select></label>
      <button class="btn ghost wide" data-act="save-photo-settings">Save photo settings</button>
      <p class="hint">Photos smaller than the threshold are stored byte-for-byte as your camera app wrote them. Bigger ones are downscaled only if they exceed the long edge, which keeps a burned-in timestamp readable.</p>
    </section>

    <section class="card pad">
      <h2>Storage</h2>
      <div id="storageinfo" class="hint">Checking…</div>
      <button class="btn ghost wide" data-act="purge-orphans">Remove photos no record points to</button>
    </section>

    <section class="card pad">
      <h2>About</h2>
      <p class="hint">Watch Log keeps an append-only record. Correcting an entry writes a new revision beside the old one — nothing you have logged is ever overwritten or deleted. Tap the ＋ / 📷 button on any checkpoint to see its full history.</p>
      <p class="hint">Everything is stored on this device only. There is no account, no server and no sync, so the export file is your only copy if the phone is lost.</p>
    </section>`;

  $('#importfile').addEventListener('change', onImportFile);
  showStorage();
}

async function showStorage() {
  const el = $('#storageinfo');
  if (!el) return;
  const [info, events, photoIds] = await Promise.all([
    db.storageInfo(), db.countEvents(), db.allPhotoIds(),
  ]);
  el.innerHTML = `
    ${events} logged record${events === 1 ? '' : 's'} · ${photoIds.length} photo${photoIds.length === 1 ? '' : 's'}<br>
    Using ${humanBytes(info.usage)}${info.quota ? ` of about ${humanBytes(info.quota)} available` : ''}<br>
    Eviction protection: ${info.persisted === true ? 'on' : info.persisted === false ? 'off (the browser may clear data if the phone runs out of space — back up regularly)' : 'unknown'}`;
}

function openStudentForm(existing) {
  const body = document.createElement('div');
  body.innerHTML = `<label class="fld"><span>Name</span>
    <input type="text" id="st-name" value="${esc(existing?.name || '')}" placeholder="Full name" autocomplete="off" /></label>
    ${existing ? '<p class="hint">Renaming keeps all of this student\'s logged history attached to them.</p>' : ''}`;
  const sheet = openSheet(existing ? 'Rename student' : 'Add student', body, [
    { label: 'Cancel', cls: 'ghost', act: () => closeSheet() },
    { label: 'Save', cls: 'primary', act: save },
  ]);
  setTimeout(() => body.querySelector('#st-name').focus(), 50);

  async function save() {
    const name = body.querySelector('#st-name').value.trim();
    if (!name) { toast('A name is required.', 'warn'); return; }
    if (!existing && activeStudents().length >= 25) {
      toast('Watch Log is set up for up to 25 students.', 'warn');
      return;
    }
    sheet.busy(true);
    try {
      await db.append([{
        type: 'student',
        sid: existing?.sid || newId(),
        dkey: '',
        name,
        status: existing?.status || 'active',
        supersedes: existing?.id || null,
      }]);
      await reloadStudents();
      closeSheet();
      render();
      toast('Saved');
    } catch (err) {
      sheet.busy(false);
      fail(err, 'Not saved');
    }
  }
}

async function setStudentStatus(sid, status) {
  const s = S.students.find(x => x.sid === sid);
  if (!s) return;
  if (status === 'archived' && !confirm(
    `Remove ${s.name} from the active list?\n\nTheir logged history is kept and stays in your backups. You can restore them later.`)) return;
  try {
    await db.append([{ type: 'student', sid, dkey: '', name: s.name, status, supersedes: s.id }]);
    await reloadStudents();
    S.period = null;
    render();
    toast(status === 'archived' ? 'Student removed from the active list' : 'Student restored');
  } catch (err) {
    fail(err, 'Not saved');
  }
}

/* ---------------- Backup actions ---------------- */

async function doExport() {
  const p = $('#backupprogress');
  p.hidden = false;
  p.textContent = 'Preparing backup…';
  try {
    const { blob, filename, events, photos } = await exportBackup((done, total) => {
      p.textContent = `Packing ${done} of ${total}…`;
    });
    downloadBlob(blob, filename);
    S.lastBackupAt = new Date().toISOString();
    await db.setMeta('lastBackupAt', S.lastBackupAt);
    p.textContent = `Saved ${filename} — ${events} records, ${photos} photos, ${humanBytes(blob.size)}. Move it somewhere off this phone.`;
    toast('Backup exported', 'good', 5000);
  } catch (err) {
    p.textContent = '';
    p.hidden = true;
    fail(err, 'Export failed');
  }
}

async function onImportFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!confirm(`Import ${file.name}?\n\nThis only adds records that are missing. Nothing already on this phone is changed or deleted.`)) return;

  const p = $('#backupprogress');
  p.hidden = false;
  p.textContent = 'Reading backup…';
  try {
    const r = await importBackup(file, {
      onProgress: (n, phase) => { p.textContent = `${phase === 'restoring' ? 'Restoring' : 'Reading'} ${n} records…`; },
    });
    await reloadStudents();
    await reloadIncidents();
    await reloadDay();
    S.settings = await db.loadSettings();
    S.period = null;

    const lines = [
      `Added ${r.eventsAdded} records and ${r.photosAdded} photos.`,
      r.eventsSkipped || r.photosSkipped
        ? `${r.eventsSkipped + r.photosSkipped} were already here and were left alone.` : '',
      r.settingsApplied ? 'Settings restored from the backup.' : '',
      r.badLines ? `${r.badLines} damaged line${r.badLines === 1 ? '' : 's'} could not be read.` : '',
    ].filter(Boolean);

    if (!r.complete) {
      lines.unshift('WARNING: this file has no end marker, so it was cut off before it finished being written or copied. Everything readable was restored, but the backup itself is incomplete — use an earlier one if you have it.');
      toast('Restored from an incomplete file — read the note below', 'warn', 9000);
    } else {
      toast('Restore complete', 'good', 5000);
    }

    // Re-render first, then write the summary into the fresh element — the
    // supervisor has to be able to read what actually came back, especially
    // the warning about an incomplete file.
    render();
    const after = $('#backupprogress');
    if (after) {
      after.hidden = false;
      after.textContent = lines.join(' ');
      after.classList.toggle('warnbox', !r.complete);
      after.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  } catch (err) {
    p.hidden = true;
    fail(err, 'Import failed');
  }
}

async function purgeOrphans() {
  try {
    const [events, ids] = await Promise.all([db.allEvents(), db.allPhotoIds()]);
    const referenced = new Set();
    for (const e of events) for (const pid of e.photos || []) referenced.add(pid);
    const orphans = ids.filter(id => !referenced.has(id));
    if (!orphans.length) { toast('No unreferenced photos found.'); return; }
    if (!confirm(`Delete ${orphans.length} photo${orphans.length === 1 ? '' : 's'} that no checkpoint or incident refers to?\n\nPhotos attached to any revision, including superseded ones, are not touched.`)) return;
    await db.deletePhotos(orphans);
    toast(`Removed ${orphans.length} unreferenced photo${orphans.length === 1 ? '' : 's'}`, 'good');
    showStorage();
  } catch (err) {
    fail(err, 'Could not clean up');
  }
}

/* ------------------------------------------------------------------ *
 * Sheets
 * ------------------------------------------------------------------ */

function openSheet(title, bodyEl, actions) {
  closeSheet();
  const root = $('#sheet-root');
  const wrap = document.createElement('div');
  wrap.className = 'sheetwrap';
  wrap.innerHTML = `
    <div class="scrim"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheethead"><h3>${esc(title)}</h3><button class="sheetx" aria-label="Close">×</button></div>
      <div class="sheetbody"></div>
      <div class="sheetacts"></div>
    </div>`;
  wrap.querySelector('.sheetbody').appendChild(bodyEl);
  const acts = wrap.querySelector('.sheetacts');
  const buttons = actions.map(a => {
    const b = document.createElement('button');
    b.className = `btn ${a.cls || ''}`;
    b.textContent = a.label;
    b.addEventListener('click', () => a.act());
    acts.appendChild(b);
    return b;
  });
  wrap.querySelector('.scrim').addEventListener('click', closeSheet);
  wrap.querySelector('.sheetx').addEventListener('click', closeSheet);
  root.appendChild(wrap);
  document.body.classList.add('sheetopen');

  return {
    el: wrap,
    busy(on) {
      wrap.classList.toggle('busy', !!on);
      buttons.forEach(b => (b.disabled = !!on));
    },
  };
}

function closeSheet() {
  const root = $('#sheet-root');
  root.innerHTML = '';
  document.body.classList.remove('sheetopen');
  releaseUrls();
}

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */

function wire() {
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    S.tab = b.dataset.tab;
    render();
    window.scrollTo(0, 0);
  });

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el || !view().contains(el)) return;
    const { act, sid, cp, d, iid } = el.dataset;

    switch (act) {
      case 'toggle':
        if (S.expanded.has(sid)) S.expanded.delete(sid); else S.expanded.add(sid);
        render();
        break;
      case 'expand-all':
        if (S.expanded.size) S.expanded.clear();
        else studentsForDay().forEach(s => S.expanded.add(s.sid));
        render();
        break;
      case 'cycle':
        cycleCheckpoint(sid, cp);
        break;
      case 'uitem':
        toggleUniformItem(sid, cp, el.dataset.item);
        break;
      case 'detail':
        openDetail(sid, cp).catch(err => fail(err, 'Could not open'));
        break;
      case 'allok':
        markAllFine(sid);
        break;
      case 'day': {
        const nd = addDays(S.date, Number(d));
        if (nd > dayKey()) return;
        S.date = nd;
        S.expanded.clear();
        reloadDay().then(render).catch(err => fail(err, 'Could not load that day'));
        break;
      }
      case 'go-students':
      case 'go-backup':
        S.tab = 'setup';
        render();
        if (act === 'go-backup') $('#backup')?.scrollIntoView({ behavior: 'smooth' });
        break;
      case 'new-incident': openIncidentForm(null); break;
      case 'edit-incident': openIncidentForm(S.incidents.find(i => i.iid === iid)); break;
      case 'view-incident': openIncidentDetail(iid); break;
      case 'add-student': openStudentForm(null); break;
      case 'edit-student': openStudentForm(S.students.find(s => s.sid === sid)); break;
      case 'archive-student': setStudentStatus(sid, 'archived'); break;
      case 'restore-student': setStudentStatus(sid, 'active'); break;
      case 'export': doExport(); break;
      case 'purge-orphans': purgeOrphans(); break;
      case 'save-settings': saveScoring(); break;
      case 'save-photo-settings': savePhotoSettings(); break;
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeSheet();
  });

  // A day boundary crossed while the app sat open should not leave the
  // supervisor logging into yesterday without noticing.
  setInterval(() => {
    if (S.tab === 'today' && S.date !== dayKey() && S.date === dayKey(new Date(Date.now() - 60000))) {
      toast('The date has rolled over. Tap › to move to today.', 'warn', 6000);
    }
  }, 60000);
}

async function saveScoring() {
  const num = (id, min = 0) => Math.max(min, parseInt($(id).value, 10) || 0);
  S.settings = withDefaults({
    ...S.settings,
    flagThreshold: num('#s-thr', 1),
    wLate: num('#s-late'), wAbsent: num('#s-abs'), wViolation: num('#s-vio'),
    wMinor: num('#s-min'), wMajor: num('#s-maj'),
  });
  try {
    await db.saveSettings(S.settings);
    S.period = null;
    toast('Scoring saved', 'good');
  } catch (err) { fail(err, 'Not saved'); }
}

async function savePhotoSettings() {
  S.settings = withDefaults({
    ...S.settings,
    photoMaxDim: parseInt($('#s-dim').value, 10),
    photoKeepOriginalUnderKB: parseInt($('#s-keep').value, 10),
  });
  try {
    await db.saveSettings(S.settings);
    toast('Photo settings saved', 'good');
  } catch (err) { fail(err, 'Not saved'); }
}

/* ------------------------------------------------------------------ *
 * Service worker
 * ------------------------------------------------------------------ */

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(err =>
      console.warn('Offline mode unavailable:', err));
  });
}

boot().catch(err => fail(err, 'Could not start'));
