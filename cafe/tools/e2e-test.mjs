// Browser check for Cafe Duty. Run from the repo root:
//   node cafe/tools/e2e-test.mjs
// Serves the repo on a local port and drives Chromium at phone size.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = process.env.SHOTS || '';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  try { res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' }); res.end(await readFile(join(ROOT, p))); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const base = `http://localhost:${server.address().port}/cafe/`;

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) fails++; };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const shot = async name => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, name + '.png'), fullPage: false }); } };

await page.goto(base);
await page.waitForSelector('text=Group on duty');

// Add 22 students to Group A and 3 to Group B.
await page.click('#tabs button[data-tab=students]');
await page.click('text=Add students');
const names = Array.from({ length: 22 }, (_, i) => `Student A${String(i + 1).padStart(2, '0')}`);
await page.fill('#addnames', names.join('\n') + '\n\n' + names[0]);
await page.click('.sheetacts >> text=Add');
await page.waitForSelector('.toast.show');
ok((await page.textContent('.toast')).includes('Added 22'), 'adds 22 names, skips blank line and duplicate');
await page.click('text=Add students');
await page.selectOption('#addgroup', 'B');
await page.fill('#addnames', '1. Bella\n2) Bob\nBianca');
await page.click('.sheetacts >> text=Add');
await page.waitForTimeout(200);
ok(await page.locator('.listrow', { hasText: 'Bella' }).count() === 1, 'strips list numbering like "1." and "2)"');

// Today: choose group, fill breakfast.
await page.click('#tabs button[data-tab=today]');
await page.click('.chip:has-text("Group A")');
await page.click('.mealtab[data-m=breakfast]');
ok((await page.textContent('.statusline')).includes('0 of 17'), 'breakfast needs 17 by default');
const slots = page.locator('button.slot');
ok(await slots.count() === 17, '17 slots shown');
for (let i = 0; i < 17; i++) {
  await slots.nth(i).click();
  await page.locator('.pickrow').first().click();
}
await page.waitForTimeout(150);
ok((await page.textContent('.statusline')).includes('17 of 17'), 'all 17 filled');
ok((await page.textContent('.statusline')).includes('5 of 22 students free'), 'free count is right');
await shot('1-assign');

// Move: pick someone already placed for slot 0 -> they leave their old slot.
const second = (await slots.nth(1).locator('.who').textContent()).trim();
await slots.nth(0).click();
await page.locator('.pickrow', { hasText: second }).click();
await page.waitForTimeout(150);
ok((await slots.nth(1).locator('.who').textContent()).includes('Tap to assign'), 'moving a student clears their old place in the same meal');
ok((await slots.nth(0).locator('.who').textContent()).includes(second), 'moved student now in new place');

// Roster text
await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
await page.click('text=Copy roster to send');
const txt = await page.evaluate(() => navigator.clipboard.readText());
ok(txt.includes('*Breakfast*') && txt.includes('Group tables: T1') && txt.includes('(+bain marie)'), 'roster text has meals, tables, bain marie');

// Check mode
await page.click('text=2. Check after meal');
const rows = page.locator('.slot.check:not(.emptyslot)');
ok(await rows.count() === 16, '16 assigned rows to check');
await rows.nth(0).locator('.att-A').click();
await rows.nth(0).locator('text=Who covered?').click();
await page.locator('.pickrow', { hasText: 'Bella' }).click();
await page.waitForTimeout(150);
await rows.nth(0).locator('.work-R').click();
await rows.nth(1).locator('.att-L').click();
await rows.nth(1).locator('.work-G').click();
await rows.nth(2).locator('.att-E').click();
await page.click('text=/Mark the other \\d+ as present/');
await page.waitForTimeout(150);
ok((await page.textContent('.statusline')).includes('16 of 16 checked'), 'all checked after "mark the rest"');
ok((await page.textContent('.statusline')).includes('13 present'), '13 present');
await shot('2-check');

// Persists after reload
await page.reload();
await page.waitForSelector('.mealtab');
await page.click('.mealtab[data-m=breakfast]');
await page.click('text=2. Check after meal');
ok((await page.textContent('.statusline')).includes('1 absent'), 'attendance survives reload');

// Report
await page.click('#tabs button[data-tab=report]');
await page.waitForSelector('table.rep');
const statText = await page.textContent('.stats');
ok(/1\s*absence/.test(statText), 'report: 1 absence');
ok(/1\s*redo job/.test(statText), 'report: 1 redo (credited to cover)');
const bellaRow = page.locator('tr', { hasText: 'Bella' });
ok((await bellaRow.locator('td').nth(5).textContent()).trim() === '1', 'Bella has 1 cover');
ok((await bellaRow.locator('td').nth(6).textContent()).trim() === '1', 'redo goes to Bella, who did the job');
await shot('3-report');
await bellaRow.click();
ok((await page.textContent('.sheet')).includes('Covered for someone'), 'student detail lists the cover');
await page.click('.sheetx');
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('text=Save as spreadsheet (CSV)')]);
const csvPath = await dl.path();
const csv = await readFile(csvPath, 'utf8');
ok(csv.includes('Shifts scheduled') && csv.includes('Absent'), 'CSV downloads with header and detail');

// Next day: copy from last time
await page.click('#tabs button[data-tab=today]');
await page.click('[data-act=nextday]');
await page.click('.chip:has-text("Group A")');
ok(await page.locator('text=Copy that roster').waitFor({ timeout: 3000 }).then(() => true, () => false), 'offers to copy last Group A roster');
await page.click('text=Copy that roster');
await page.click('.mealtab[data-m=breakfast]');
await page.click('text=1. Assign names');
ok((await page.textContent('.statusline')).includes('16 of 17'), 'copy brings names but not attendance');

// Setup: change teabreak counts
await page.click('#tabs button[data-tab=setup]');
await page.fill('#cnt-tea-dish', '1');
await page.click('text=Save numbers');
await page.waitForTimeout(200);
ok((await page.locator('.counts .total td').nth(3).textContent()).trim() === '15', 'tea total updates to 15');

// Backup round trip into a fresh browser context
const [bk] = await Promise.all([page.waitForEvent('download'), page.click('text=Save backup file')]);
const bkPath = await bk.path();
const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
const p2 = await ctx2.newPage();
await p2.goto(base);
await p2.waitForSelector('text=Group on duty');
await p2.click('#tabs button[data-tab=setup]');
await p2.setInputFiles('#importfile', bkPath);
await p2.waitForSelector('.toast.show');
ok((await p2.textContent('.toast')).includes('25 students'), 'restore brings back 25 students');
await p2.click('#tabs button[data-tab=report]');
await p2.waitForSelector('table.rep');
ok(/1\s*absence/.test(await p2.textContent('.stats')), 'restored report matches');

// Dark mode and narrow screen: no sideways scroll
await page.emulateMedia({ colorScheme: 'dark' });
await page.setViewportSize({ width: 360, height: 740 });
for (const t of ['today', 'report', 'students', 'setup']) {
  await page.click(`#tabs button[data-tab=${t}]`);
  await page.waitForTimeout(150);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  ok(!wide, `no sideways scroll on ${t} at 360px`);
}
await page.click('#tabs button[data-tab=today]');
await page.click('text=2. Check after meal');
await shot('4-dark');

ok(errors.length === 0, `no console errors ${errors.join(' | ')}`);
await browser.close();
server.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
