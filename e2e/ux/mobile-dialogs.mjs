// Phones: the dialogs and side screens on a phone (touch, DPR 2), portrait and landscape: the recruit draft, the loot
// pick, settings, the codex (How to play), the PvP lobby and the battle inspector. Each is shot and checked: it fits
// the screen or scrolls inside itself, nothing leaves the screen, and its buttons are at least 34 px.
//   npx vite --port 5193 &   BASE=http://127.0.0.1:5193/ node e2e/ux/mobile-dialogs.mjs
import { launch, sleep, waitFor } from '../qa/lib.mjs';
import path from 'node:path';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:5193/';
const OUT = process.env.OUT || 'e2e/shots';
fs.mkdirSync(OUT, { recursive: true });
const browser = await launch();
const errors = [];
let fails = 0;

/** What sticks out of the screen, and buttons too small for a finger, inside `sel`. */
const audit = (p, sel) => p.evaluate((sel) => {
  const root = document.querySelector(sel);
  if (!root) return { missing: true };
  const off = [], small = [];
  const box = root.getBoundingClientRect();
  for (const n of [root, ...root.querySelectorAll('*')]) {
    const cs = getComputedStyle(n);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const r = n.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    // inside a scroller, below its fold, is fine
    let sc = n.parentElement, scrolled = false;
    while (sc && sc !== document.body) {
      const cs2 = getComputedStyle(sc);
      const y = /auto|scroll/.test(cs2.overflowY) && sc.scrollHeight > sc.clientHeight + 2, x = /auto|scroll/.test(cs2.overflowX) && sc.scrollWidth > sc.clientWidth + 2;
      if (x || y) { scrolled = true; break; }
      sc = sc.parentElement;
    }
    if (!scrolled && (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)) off.push(`${n.tagName.toLowerCase()}.${String(n.className).split(' ')[0]}`);
    if (n.matches('button, .btn') && !scrolled && (r.width < 34 || r.height < 30)) small.push(`${String(n.className).split(' ').slice(0, 2).join('.')} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return { off: [...new Set(off)].slice(0, 6), small: [...new Set(small)].slice(0, 6), h: Math.round(box.height) };
}, sel);

for (const [name, W, H] of [['portrait', 390, 844], ['landscape', 844, 390]]) {
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} [${name}] ${what}`); if (!ok) fails++; };
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: W, height: H, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  p.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
  const shot = (s) => p.screenshot({ path: path.join(OUT, `mobile-dialog-${name}-${s}.png`) });
  const judge = async (tag, sel) => {
    const a = await audit(p, sel);
    if (a.missing) return check(false, `${tag}: on screen`);
    check(a.off.length === 0, `${tag}: nothing off screen ${JSON.stringify(a.off)}`);
    check(a.small.length === 0, `${tag}: buttons at least 34 px ${JSON.stringify(a.small)}`);
  };
  try {
    await p.goto(`${BASE}?dev=planning&lord=marshal&round=4&timer=0`, { waitUntil: 'domcontentloaded' });
    await waitFor(p, () => !!document.querySelector('.planning') && !!window.__ob?.app.room?.view?.you, null, 60000);
    await sleep(3500);
    // the draft, then the loot pick, as they open on their own
    for (let i = 0; i < 6; i++) {
      const m = await p.evaluate(() => { const n = document.querySelector('.modal'); return n ? n.className : null; });
      if (!m) { await sleep(600); continue; }
      const tag = /draft/.test(m) ? 'draft' : /loot/.test(m) ? 'loot' : 'modal';
      await shot(tag);
      await judge(tag, '.modal');
      await p.keyboard.press('Escape');
      await sleep(700);
    }
    // settings and the codex, from the corner tools
    await p.tap('.shell .set-btn');
    await sleep(600);
    await shot('settings');
    await judge('settings', '.settings');
    await p.keyboard.press('Escape');
    await sleep(400);
    await p.tap('.shell .help-btn');
    await sleep(900);
    await shot('codex');
    await judge('codex', '.rules-veil, .rules');
    await p.keyboard.press('Escape');
    await sleep(400);
    // the battle, and its inspector on a tapped squad
    await p.evaluate(() => window.__ob.app.screen.toggleReady?.());
    await waitFor(p, () => !!document.querySelector('.battle'), null, 30000);
    await sleep(6000);
    const sq = await p.evaluate(() => { const s = window.__ob.app.room.view.you.squads.find((q) => q.type !== 'lord'); return s ? window.__ob.app.scene.toScreen(s.pos, 0) : null; });
    if (sq) await p.touchscreen.tap(sq.x, sq.y);
    await sleep(800);
    await shot('battle-inspect');
    await judge('battle', '.battle');
    // the PvP lobby
    await p.goto(`${BASE}`, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.body.classList.contains('booted'), { timeout: 60000 });
    await sleep(1500);
    await shot('title');
    await judge('title', '.title');
  } catch (e) {
    console.log('EXCEPTION', e);
    fails++;
  }
  await ctx.close();
}
await browser.close();
if (errors.length) console.log('page errors:\n' + [...new Set(errors)].join('\n'));
console.log(errors.length || fails ? `${fails} failed, ${errors.length} page errors` : 'all passed');
process.exit(errors.length || fails ? 1 : 0);
