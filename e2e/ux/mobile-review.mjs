// Mobile review: every screen on a phone (touch, DPR 3), portrait and landscape. Shots only, for the mobile plan.
//   BASE=http://127.0.0.1:5193/ OUT=<dir> node e2e/ux/mobile-review.mjs
import { launch, sleep, waitFor } from '../qa/lib.mjs';
import path from 'node:path';
import fs from 'node:fs';
const BASE = process.env.BASE || 'http://127.0.0.1:5193/';
const OUT = process.env.OUT || 'e2e/shots/mobile';
fs.mkdirSync(OUT, { recursive: true });
const browser = await launch();
for (const [name, w, h] of [['portrait', 390, 844], ['landscape', 844, 390]]) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const shot = (s) => p.screenshot({ path: path.join(OUT, `${name}-${s}.png`) });
  const info = async (s) => console.log(name, s, JSON.stringify(await p.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight, fps: window.__ob?.app?.scene?.view?.stats?.fps, tier: window.__ob?.app?.scene?.view?.stats?.tier }))));
  await p.goto(BASE, { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => document.body.classList.contains('booted'), { timeout: 60000 });
  await sleep(3000); await shot('1-title'); await info('title');
  await p.goto(BASE + '?dev=match', { waitUntil: 'domcontentloaded' });
  await waitFor(p, () => !!document.querySelector('.lordpick .lcard'), null, 30000); await sleep(1500); await shot('2-lordpick');
  await p.goto(BASE + '?dev=planning&lord=marshal&round=4&timer=0', { waitUntil: 'domcontentloaded' });
  await waitFor(p, () => !!document.querySelector('.planning') && !!window.__ob?.app.room?.view?.you, null, 60000); await sleep(4000);
  await shot('3-planning-modals');
  for (let i = 0; i < 8; i++) { if (await p.$('.modal')) await p.keyboard.press('Escape'); await sleep(500); }
  await sleep(1500); await shot('4-planning'); await info('planning');
  // select a squad by tapping its screen point
  const pt = await p.evaluate(() => { const s = window.__ob.app.room.view.you.squads.find((q) => q.type !== 'lord'); return s ? window.__ob.app.scene.toScreen(s.pos, 0) : null; });
  if (pt) { await p.touchscreen.tap(pt.x, pt.y); await sleep(800); await shot('5-planning-selected'); }
  await p.evaluate(() => window.__ob.app.screen.toggleReady?.());
  await sleep(9000); await shot('6-battle'); await info('battle');
  await sleep(60000); await shot('7-after');
  await ctx.close();
}
await browser.close();
