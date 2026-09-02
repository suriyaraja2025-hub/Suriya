import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import os from 'node:os';
import { fileURLToPath } from 'node:url';

// End-to-end regression suite. Needs Playwright and a Chromium build:
//   npm i -D playwright && npx playwright install chromium
//   node tools/e2e-test.mjs
// CHROME=/path/to/chrome overrides the browser Playwright would pick.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8099);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlog-test-'));

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json',
  '.json': 'application/json', '.jpg': 'image/jpeg',
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
});
await new Promise(r => server.listen(PORT, r));

/* --- build a big test photo (> 300 KB so the compression path runs) --- */
function bigPng(w, h) {
  const CRC = (() => { const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = b => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(body));
    return Buffer.concat([l, body, c]); };
  const stride = w * 4, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) { const o = y * (stride + 1); raw[o] = 0;
    for (let x = 0; x < w; x++) { const i = o + 1 + x * 4;
      raw[i] = (x * 7 + y * 3) % 256; raw[i+1] = (x ^ y) % 256; raw[i+2] = ((x * y) >> 3) % 256; raw[i+3] = 255; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
const PHOTO = path.join(TMP, 'evidence.png');
fs.writeFileSync(PHOTO, bigPng(2400, 1600));
console.log('test photo:', (fs.statSync(PHOTO).size / 1024 / 1024).toFixed(1), 'MB');

/* --- run --- */
const browser = await chromium.launch(
  process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true, hasTouch: true, deviceScaleFactor: 3,
  acceptDownloads: true,
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

const ok = [];
const check = (name, cond, extra = '') => {
  ok.push([cond ? 'PASS' : 'FAIL', name, extra]);
  if (!cond) console.log('  !! FAIL', name, extra);
};

await page.goto(`http://localhost:${PORT}/`);
await page.waitForSelector('#tabs button.on');

/* 1. add students */
await page.click('#tabs button[data-tab="setup"]');
for (const name of ['Zara Ahmed', 'Arun Kumar', 'Meera Nair']) {
  await page.click('[data-act="add-student"]');
  await page.fill('#st-name', name);
  await page.click('.sheetacts .btn.primary');
  await page.waitForSelector('.sheetwrap', { state: 'detached' });
}
const rows = await page.locator('.slist .srow').count();
check('3 students added', rows === 3, `got ${rows}`);
// sorted alphabetically
const firstName = await page.locator('.slist .srow span').first().textContent();
check('students sorted by name', firstName.trim() === 'Arun Kumar', firstName);

/* 2. cycle a checkpoint through the full loop */
await page.click('#tabs button[data-tab="today"]');
await page.click('.student:first-child .studenthead');
const wake = page.locator('.student:first-child .status[data-cp="wake"]');
check('starts unmarked', (await wake.textContent()).trim() === '—');
const seen = [];
for (let i = 0; i < 5; i++) {
  await wake.click();
  await page.waitForFunction(() => !document.querySelector('.status.pending'));
  seen.push((await wake.textContent()).trim());
}
check('cycle On Time -> Late -> Absent -> Excused -> clear',
  JSON.stringify(seen) === JSON.stringify(['ON TIME', 'LATE', 'ABSENT', 'EXCUSED', '—']), seen.join(','));

/* 3. every revision was kept */
const revCount = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => {
    const tx = db.transaction('events', 'readonly');
    const out = [];
    tx.objectStore('events').openCursor().onsuccess = e => {
      const c = e.target.result;
      if (c) { if (c.value.type === 'entry' && c.value.cp === 'wake') out.push(c.value); c.continue(); }
      else r(out.map(x => ({ rev: x.rev, status: x.status, at: x.at })).sort((a,b)=>a.rev-b.rev));
    };
  });
});
check('5 revisions retained (nothing overwritten)', revCount.length === 5, JSON.stringify(revCount.map(r=>r.status)));
check('revisions carry timestamps', revCount.every(r => !!r.at));

/* 4. two-state and uniform checkpoints */
const yoga = page.locator('.student:first-child .status[data-cp="yoga"]');
const yseen = [];
for (let i = 0; i < 4; i++) { await yoga.click(); await page.waitForFunction(() => !document.querySelector('.status.pending')); yseen.push((await yoga.textContent()).trim()); }
check('yoga cycles Present -> Absent -> Excused -> clear',
  JSON.stringify(yseen) === JSON.stringify(['PRESENT', 'ABSENT', 'EXCUSED', '—']), yseen.join(','));
const uni = page.locator('.student:first-child .status[data-cp="uniform"]');
const useen = [];
for (let i = 0; i < 3; i++) { await uni.click(); await page.waitForFunction(() => !document.querySelector('.status.pending')); useen.push((await uni.textContent()).trim()); }
check('uniform cycles OK -> VIOLATION -> clear',
  JSON.stringify(useen) === JSON.stringify(['OK', 'VIOLATION', '—']), useen.join(','));

/* 4b. Uniform Violation exposes "what was wrong" chips */
await uni.click();   // back to OK
await page.waitForFunction(() => !document.querySelector('.status.pending'));
check('no uniform detail chips while compliant',
  (await page.locator('.student:first-child .cpgroup[data-cpg="uniform"] .chip').count()) === 0);
await uni.click();   // -> VIOLATION
await page.waitForFunction(() => !document.querySelector('.status.pending'));
const chipLabels = await page.$$eval('.student:first-child .cpgroup[data-cpg="uniform"] .chip',
  els => els.map(e => e.textContent.trim()));
check('violation reveals the uniform detail options',
  JSON.stringify(chipLabels) === JSON.stringify(['Name tag','Shoes','Slacks','Wrong colour','Other']),
  JSON.stringify(chipLabels));

const chip = n => page.locator(`.student:first-child .cpgroup[data-cpg="uniform"] .chip`).nth(n);
await chip(1).click();   // Shoes
await page.waitForFunction(() => !document.querySelector('.subrow.pending'));
await chip(0).click();   // Name tag
await page.waitForFunction(() => !document.querySelector('.subrow.pending'));
const onChips = await page.$$eval('.student:first-child .cpgroup[data-cpg="uniform"] .chip.on',
  els => els.map(e => e.textContent.trim()));
check('multiple uniform problems can be selected at once',
  JSON.stringify(onChips) === JSON.stringify(['Name tag','Shoes']), JSON.stringify(onChips));

await chip(1).click();   // un-tick Shoes
await page.waitForFunction(() => !document.querySelector('.subrow.pending'));
const afterOff = await page.$$eval('.student:first-child .cpgroup[data-cpg="uniform"] .chip.on',
  els => els.map(e => e.textContent.trim()));
check('a uniform problem can be un-ticked',
  JSON.stringify(afterOff) === JSON.stringify(['Name tag']), JSON.stringify(afterOff));

const uniRevs = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => { const out = [];
    db.transaction('events','readonly').objectStore('events').openCursor().onsuccess = e => {
      const c = e.target.result;
      if (c) { if (c.value.cp === 'uniform') out.push(c.value); c.continue(); }
      else r(out.sort((a,b)=>a.rev-b.rev).map(x => ({ s: x.status, i: x.items || null }))); }; });
});
check('every uniform-detail change is its own revision',
  uniRevs.length === 8, JSON.stringify(uniRevs));
check('uniform items recorded on the violation revisions',
  JSON.stringify(uniRevs.at(-1)) === JSON.stringify({ s: 'violation', i: ['Name tag'] }),
  JSON.stringify(uniRevs.at(-1)));
check('items are not carried onto a non-violation status',
  uniRevs.filter(r => r.s !== 'violation').every(r => r.i === null),
  JSON.stringify(uniRevs));

/* 4c. Excused needs a staff name and says so until it has one */
const green = page.locator('.student:first-child .status[data-cp="green"]');
await green.click(); await green.click(); await green.click();   // Present -> Absent -> Excused
await page.waitForFunction(() => !document.querySelector('.status.pending'));
check('green hour reaches Excused', (await green.textContent()).trim() === 'EXCUSED');
check('an excused entry with no staff name is flagged for follow-up',
  (await page.locator('.student:first-child .cpgroup[data-cpg="green"] .detail.nudge').count()) === 1);
await page.click('.student:first-child .detail[data-cp="green"]');
await page.waitForSelector('#d-by', { state: 'attached' });
await page.fill('#d-by', 'Mr Rajan (warden)');
await page.click('.sheetacts .btn.primary');
await page.waitForSelector('.sheetwrap', { state: 'detached' });
check('permitting staff member shown under the checkpoint',
  (await page.locator('.student:first-child .cpgroup[data-cpg="green"] .subnote').textContent())
    .includes('Mr Rajan (warden)'));
check('follow-up marker clears once a name is recorded',
  (await page.locator('.student:first-child .cpgroup[data-cpg="green"] .detail.nudge').count()) === 0);

/* 5. photo picker must not force the camera */
await page.click('.student:first-child .detail[data-cp="wake"]');
await page.waitForSelector('#d-file', { state: 'attached' });
const capture = await page.getAttribute('#d-file', 'capture');
const accept = await page.getAttribute('#d-file', 'accept');
const multiple = await page.getAttribute('#d-file', 'multiple');
check('file input has no capture attribute (gallery picker)', capture === null, String(capture));
check('file input accepts images', accept === 'image/*', accept);
check('file input allows multiple', multiple !== null);

/* 6. attach a big photo and a note */
await page.setInputFiles('#d-file', PHOTO);
await page.waitForSelector('.thumb img', { timeout: 20000 });
await page.fill('#d-note', 'Third late this week. Warned in person.');
await page.click('.sheetacts .btn.primary');
await page.waitForSelector('.sheetwrap', { state: 'detached' });

const photoInfo = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => {
    const out = [];
    db.transaction('photos', 'readonly').objectStore('photos').openCursor().onsuccess = e => {
      const c = e.target.result;
      if (c) { const v = c.value; out.push({ bytes: v.bytes, w: v.width, h: v.height, mime: v.mime, original: v.original, src: v.sourceBytes }); c.continue(); }
      else r(out);
    };
  });
});
check('photo stored', photoInfo.length === 1, JSON.stringify(photoInfo));
check('large photo was compressed', photoInfo[0] && photoInfo[0].bytes < photoInfo[0].src, JSON.stringify(photoInfo[0]));
check('photo downscaled to the 1600px long edge', photoInfo[0] && Math.max(photoInfo[0].w, photoInfo[0].h) === 1600, JSON.stringify(photoInfo[0]));

/* 7. mark-all-fine bulk action */
await page.click('.student:nth-child(2) .studenthead');
await page.click('.student:nth-child(2) [data-act="allok"]');
await page.waitForFunction(() => !document.querySelector('.status.pending'));
const badge2 = await page.locator('.student:nth-child(2) .badge').textContent();
check('mark all fine fills every checkpoint', badge2.trim() === '8/8', badge2);

/* 8. retroactive logging on a previous date */
await page.click('[data-act="day"][data-d="-1"]');
await page.waitForSelector('.banner.info');
await page.click('.student:first-child .studenthead');
const past = page.locator('.student:first-child .status[data-cp="assembly"]');
await past.click(); await past.click();  // -> LATE
await page.waitForFunction(() => !document.querySelector('.status.pending'));
check('retroactive entry saved', (await past.textContent()).trim() === 'LATE');
const retro = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => { const out = [];
    db.transaction('events','readonly').objectStore('events').openCursor().onsuccess = e => {
      const c = e.target.result;
      if (c) { if (c.value.cp === 'assembly') out.push(c.value); c.continue(); } else r(out); }; });
});
const yesterday = new Date(Date.now() - 86400000);
const ykey = `${yesterday.getFullYear()}-${String(yesterday.getMonth()+1).padStart(2,'0')}-${String(yesterday.getDate()).padStart(2,'0')}`;
const retroEv = retro.filter(e => e.dkey === ykey);
check('retroactive entry is filed under the past date', retroEv.length === 2, JSON.stringify(retro.map(e=>e.dkey)));
check('retroactive entry records when it was actually typed (today, not the logged day)',
  retroEv.every(e => e.at.slice(0, 10) === new Date().toISOString().slice(0, 10)),
  JSON.stringify(retroEv.map(e => e.at)));
await page.click('[data-act="day"][data-d="1"]');
await page.waitForSelector('.banner.info', { state: 'detached' });

/* 9. incidents */
await page.click('#tabs button[data-tab="log"]');
await page.click('[data-act="new-incident"]');
await page.selectOption('#i-sid', { label: 'Arun Kumar' });
await page.selectOption('#i-cat', 'Smoking');
await page.click('#i-sev .segbtn[data-v="Major"]');
await page.fill('#i-desc', 'Caught behind the dining hall at 21:40.');
await page.setInputFiles('#i-file', PHOTO);
await page.waitForSelector('#i-thumbs .thumb img', { timeout: 20000 });
await page.click('.sheetacts .btn.primary');
await page.waitForSelector('.sheetwrap', { state: 'detached' });
check('incident logged', (await page.locator('.incident').count()) === 1);

// required-field guard
await page.click('[data-act="new-incident"]');
await page.click('.sheetacts .btn.primary');
check('empty description is rejected', await page.locator('.sheetwrap').count() === 1);
await page.click('.sheetx');
await page.waitForSelector('.sheetwrap', { state: 'detached' });

// editing keeps the old version
await page.click('[data-act="edit-incident"]');
await page.fill('#i-desc', 'Caught behind the dining hall at 21:40. Admitted it.');
await page.click('.sheetacts .btn.primary');
await page.waitForSelector('.sheetwrap', { state: 'detached' });
await page.click('[data-act="view-incident"]');
await page.waitForSelector('.hist');
const histRows = await page.locator('.hist .histrow').count();
check('incident edit keeps both versions', histRows === 2, `got ${histRows}`);
await page.click('.sheetx');
await page.waitForSelector('.sheetwrap', { state: 'detached' });

/* 10. week view scoring + sorting */
await page.click('#tabs button[data-tab="week"]');
await page.waitForSelector('.prow');
const week = await page.$$eval('.prow', els => els.map(e => ({
  name: e.querySelector('.pname').textContent.replace('FLAGGED','').trim(),
  score: Number(e.querySelector('.pscore').textContent.trim()),
  flagged: e.classList.contains('flagged'),
  counts: e.querySelector('.pcounts').textContent.replace(/\s+/g,' ').trim(),
})));
check('week view sorted worst first', week.every((r, i) => i === 0 || week[i-1].score >= r.score), JSON.stringify(week));
// Arun: retroactive late (1) + uniform violation (1) + major incident (4) = 6
const arun = week.find(r => r.name === 'Arun Kumar');
check('score = late(1) + uniform(1) + major incident(4)', arun && arun.score === 6, JSON.stringify(arun));
check('an excused entry is counted but adds nothing to the score',
  arun && arun.counts.includes('E 1'), JSON.stringify(arun));
check('flag threshold 3 flags Arun', arun && arun.flagged, JSON.stringify(arun));
check('retroactive late counted in the week window', arun && arun.counts.includes('L 1'), JSON.stringify(arun));
const arunItems = await page.$$eval('.prow .pitems', els => els.map(e => e.textContent.trim()));
check('week report names which uniform item was wrong',
  arunItems.some(t => t.includes('Name tag')), JSON.stringify(arunItems));
// Meera was marked all-fine, so she must score zero
const meera = week.find(r => r.name === 'Meera Nair');
check('an all-fine day scores zero', meera && meera.score === 0 && !meera.flagged, JSON.stringify(meera));

// custom threshold
await page.fill('#thr', '9');
await page.dispatchEvent('#thr', 'change');
await page.waitForTimeout(300);
check('raising the threshold clears the flag', (await page.locator('.prow.flagged').count()) === 0);
await page.fill('#thr', '3');
await page.dispatchEvent('#thr', 'change');
await page.waitForTimeout(300);

/* 11. month view */
await page.click('#tabs button[data-tab="month"]');
await page.waitForSelector('.prow');
check('month view renders', (await page.locator('.prow').count()) === 3);
check('month view spans 30 days', (await page.locator('.ptitle').textContent()).includes('30'));

/* 12. persistence across a full reload */
const beforeReload = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => { const c = db.transaction('events','readonly').objectStore('events').count(); c.onsuccess = () => r(c.result); });
});
await page.reload();
await page.waitForSelector('.student');
const afterReload = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => { const c = db.transaction('events','readonly').objectStore('events').count(); c.onsuccess = () => r(c.result); });
});
check('data survives a reload', beforeReload === afterReload && afterReload > 0, `${beforeReload} -> ${afterReload}`);

/* 13. export */
await page.click('#tabs button[data-tab="setup"]');
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 60000 }),
  page.click('[data-act="export"]'),
]);
const backupPath = path.join(TMP, 'backup.json');
await download.saveAs(backupPath);
const raw = fs.readFileSync(backupPath, 'utf8');
check('backup filename is dated', /^watchlog-backup-\d{4}-\d{2}-\d{2}\.json$/.test(download.suggestedFilename()), download.suggestedFilename());
check('backup is valid JSON as a whole', (() => { try { JSON.parse(raw); return true; } catch { return false; } })());
const parsed = JSON.parse(raw);
check('backup starts with a Watch Log header', parsed[0].t === 'meta' && parsed[0].app === 'watchlog');
check('backup ends with an integrity marker', parsed[parsed.length-1].t === 'end');
check('backup carries every revision', parsed.filter(r => r.t === 'event').length === afterReload, `${parsed.filter(r=>r.t==='event').length} vs ${afterReload}`);
check('backup embeds photos', parsed.filter(r => r.t === 'photo').length === 2);
check('backup is also line-delimited', raw.split('\n').filter(Boolean).length >= parsed.length);
console.log('  backup size:', (raw.length/1024).toFixed(0), 'KB');

/* 14. wipe and restore, simulating a new phone */
await page.evaluate(async () => {
  const dbs = await indexedDB.databases?.() || [{ name: 'watchlog' }];
  for (const d of dbs) await new Promise(r => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; });
});
await page.reload();
await page.waitForSelector('#tabs button.on');
await page.click('#tabs button[data-tab="setup"]');
const emptyStudents = await page.locator('.slist .srow').count();
check('database really was wiped', emptyStudents === 0, `got ${emptyStudents}`);

page.once('dialog', d => d.accept());
await page.setInputFiles('#importfile', backupPath);
try {
  await page.waitForFunction(() => document.querySelector('#backupprogress')?.textContent.includes('Added'), null, { timeout: 60000 });
} catch (e) {
  console.log('  import stalled. progress=', await page.locator('#backupprogress').textContent().catch(()=>'?'));
  console.log('  toast=', await page.locator('#toast').textContent().catch(()=>'?'));
  throw e;
}
const importMsg = await page.locator('#backupprogress').textContent();
console.log('  import says:', importMsg.trim());
const restored = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  const count = s => new Promise(r => { const c = db.transaction(s,'readonly').objectStore(s).count(); c.onsuccess = () => r(c.result); });
  return { events: await count('events'), photos: await count('photos') };
});
check('all records restored', restored.events === afterReload, `${restored.events} vs ${afterReload}`);
check('all photos restored', restored.photos === 2, String(restored.photos));

await page.reload();
await page.waitForSelector('#tabs button.on');
await page.click('#tabs button[data-tab="setup"]');
check('students back after restore', (await page.locator('.slist .srow').count()) === 3);
await page.click('#tabs button[data-tab="week"]');
await page.waitForSelector('.prow');
const week2 = await page.$$eval('.prow', els => els.map(e => ({
  name: e.querySelector('.pname').textContent.replace('FLAGGED','').trim(),
  score: Number(e.querySelector('.pscore').textContent.trim()),
})));
check('scores identical after restore', JSON.stringify(week2) === JSON.stringify(week.map(w => ({name: w.name, score: w.score}))),
  JSON.stringify(week2) + ' vs ' + JSON.stringify(week.map(w=>({name:w.name,score:w.score}))));

// photo survived the round trip
await page.click('#tabs button[data-tab="today"]');
await page.click('.student:first-child .studenthead');
await page.click('.student:first-child .detail[data-cp="wake"]');
await page.waitForSelector('.thumb img');
const imgOk = await page.evaluate(() => { const i = document.querySelector('.thumb img'); return i.complete && i.naturalWidth > 0; });
check('restored photo actually decodes', imgOk);
const noteVal = await page.inputValue('#d-note');
check('restored note intact', noteVal === 'Third late this week. Warned in person.', noteVal);
await page.click('.sheetx');
await page.waitForSelector('.sheetwrap', { state: 'detached' });
check('excused staff name survived the backup round trip',
  (await page.locator('.student:first-child .cpgroup[data-cpg="green"] .subnote').textContent())
    .includes('Mr Rajan (warden)'));
check('uniform detail survived the backup round trip',
  (await page.$$eval('.student:first-child .cpgroup[data-cpg="uniform"] .chip.on',
     els => els.map(e => e.textContent.trim()))).join() === 'Name tag');
await page.click('.student:first-child .detail[data-cp="wake"]');
await page.waitForSelector('.hist');
const histAfter = await page.locator('.hist .histrow').count();
check('full revision history restored', histAfter === 6, `got ${histAfter}`);
await page.click('.sheetx');

/* 15. importing the same file twice is a no-op */
await page.click('#tabs button[data-tab="setup"]');
page.once('dialog', d => d.accept());
await page.setInputFiles('#importfile', backupPath);
await page.waitForFunction(() => document.querySelector('#backupprogress')?.textContent.includes('Added 0'), null, { timeout: 60000 });
const dupCount = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => { const c = db.transaction('events','readonly').objectStore('events').count(); c.onsuccess = () => r(c.result); });
});
check('re-importing adds nothing', dupCount === afterReload, `${dupCount} vs ${afterReload}`);

/* 16. truncated backup is flagged, not silently accepted */
const truncated = path.join(TMP, 'truncated.json');
const lines = raw.split('\n');
fs.writeFileSync(truncated, lines.slice(0, Math.floor(lines.length * 0.6)).join('\n'));
page.once('dialog', d => d.accept());
await page.setInputFiles('#importfile', truncated);
await page.waitForFunction(() => document.querySelector('#backupprogress')?.textContent.includes('WARNING'), null, { timeout: 60000 });
check('truncated backup is reported as incomplete', true);

/* 17. a non-backup file is rejected without writing anything */
const junk = path.join(TMP, 'junk.json');
fs.writeFileSync(junk, '{"hello":"world"}\n{"t":"event","v":{"id":"x","type":"entry"}}\n');
page.once('dialog', d => d.accept());
await page.setInputFiles('#importfile', junk);
await page.waitForTimeout(1500);
const junkCount = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => { const c = db.transaction('events','readonly').objectStore('events').count(); c.onsuccess = () => r(c.result); });
});
check('unrelated JSON file cannot inject records', junkCount === afterReload, `${junkCount} vs ${afterReload}`);

/* 18. offline */
await ctx.setOffline(true);
await page.reload();
await page.waitForSelector('#tabs button.on', { timeout: 15000 });
await page.click('#tabs button[data-tab="today"]');
await page.waitForSelector('.student');
await page.click('.student:first-child .studenthead');
const off = page.locator('.student:first-child .status[data-cp="afternoon"]');
await off.click();
await page.waitForFunction(() => !document.querySelector('.status.pending'));
check('app loads and logs while fully offline', (await off.textContent()).trim() === 'ON TIME');
await ctx.setOffline(false);

/* 19. removing a student keeps their history */
await page.click('#tabs button[data-tab="setup"]');
page.once('dialog', d => d.accept());
await page.click('.slist .srow [data-act="archive-student"]');
await page.waitForTimeout(500);
check('removed student leaves the active list', (await page.locator('.slist .srow').count()) === 2);
check('removed student is archived, not erased', (await page.locator('.arch').count()) === 1);
const stillThere = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => { const c = db.transaction('events','readonly').objectStore('events').count(); c.onsuccess = () => r(c.result); });
});
check('no records deleted when removing a student', stillThere > afterReload, `${stillThere} vs ${afterReload}`);

/* 20. a removed student's history stays visible where it exists */
await page.click('#tabs button[data-tab="today"]');
await page.waitForSelector('.student');
const todayNames = await page.$$eval('.student .sname', els => els.map(e => e.textContent.trim()));
check('removed student still shown on days they have records',
  todayNames.some(n => n.startsWith('Arun Kumar') && n.includes('removed')), JSON.stringify(todayNames));
await page.click('#tabs button[data-tab="week"]');
await page.waitForSelector('.prow');
const weekNames = await page.$$eval('.prow .pname', els => els.map(e => e.textContent.trim()));
check('removed student still counted in the week report',
  weekNames.some(n => n.includes('Arun Kumar') && n.includes('removed')), JSON.stringify(weekNames));

/* 21. tapping faster than the database commits */
await page.click('#tabs button[data-tab="today"]');
await page.waitForSelector('.student');
const meeraIdx = await page.$$eval('.student .sname', els => els.findIndex(e => e.textContent.includes('Meera')));
await page.click(`.student:nth-child(${meeraIdx + 1}) .studenthead`);
await page.evaluate(i => {
  const b = document.querySelectorAll('.student')[i].querySelector('.status[data-cp="prayer"]');
  b.click(); b.click(); b.click(); b.click();   // four taps in one frame, no awaiting
}, meeraIdx);
await page.waitForFunction(() => !document.querySelector('.status.pending'));
const prayerBtn = page.locator(`.student:nth-child(${meeraIdx + 1}) .status[data-cp="prayer"]`);
check('four taps in one frame land on the fourth status',
  (await prayerBtn.textContent()).trim() === '—', await prayerBtn.textContent());
const prayerRevs = await page.evaluate(async () => {
  const db = await new Promise(r => { const q = indexedDB.open('watchlog'); q.onsuccess = () => r(q.result); });
  return new Promise(r => { const out = [];
    db.transaction('events','readonly').objectStore('events').openCursor().onsuccess = e => {
      const c = e.target.result;
      if (c) { if (c.value.cp === 'prayer') out.push(c.value); c.continue(); }
      else r(out.sort((a,b) => a.rev - b.rev).map(x => x.status)); }; });
});
check('every rapid tap was recorded in order',
  JSON.stringify(prayerRevs) === JSON.stringify(['ontime','late','absent','excused',null]), JSON.stringify(prayerRevs));

/* 22. screenshots */
await page.click('#tabs button[data-tab="today"]');
await page.waitForSelector('.student');
await page.click('.student:first-child .studenthead');
await page.waitForTimeout(200);
await page.screenshot({ path: path.join(TMP, 'shot-today.png'), fullPage: false });
await page.click('#tabs button[data-tab="week"]');
await page.waitForSelector('.prow');
await page.screenshot({ path: path.join(TMP, 'shot-week.png') });
await page.click('#tabs button[data-tab="log"]');
await page.waitForTimeout(200);
await page.screenshot({ path: path.join(TMP, 'shot-incidents.png') });

// A shot of the new detail options in context.
await page.click('#tabs button[data-tab="today"]');
await page.waitForSelector('.student');
await page.click('.student:first-child .studenthead');
await page.waitForTimeout(200);
await page.evaluate(() => {
  document.querySelector('.cpgroup[data-cpg="uniform"]')?.scrollIntoView({ block: 'center' });
});
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(TMP, 'shot-detail.png') });

/* --- report --- */
console.log('\n================ RESULTS ================');
for (const [st, name, extra] of ok) console.log(`${st}  ${name}${extra ? '  [' + extra + ']' : ''}`);
const failed = ok.filter(o => o[0] === 'FAIL').length;
console.log(`\n${ok.length - failed}/${ok.length} passed`);
const unexpected = errors.filter(e => !e.includes('does not look like a Watch Log backup'));
if (unexpected.length) { console.log('\nUNEXPECTED PAGE ERRORS:'); unexpected.forEach(e => console.log('  ' + e)); }

console.log('\nScreenshots and the generated backup are in', TMP);
await browser.close();
server.close();
process.exit(failed || unexpected.length ? 1 : 0);
