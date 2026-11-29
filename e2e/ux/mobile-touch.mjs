// Phones: planning with a finger on the 2D board (src/ui/board-scene.ts), offline on ?dev=planning, in portrait and
// landscape. Checked: phones open on the board; nothing leaves the screen; a tap on a shop card puts a ghost on the
// field and the rail's Place deploys it (letting go never deploys); a long press on a card shows its tooltip and places
// nothing; a squad dragged with a finger moves (riding above it); one finger on empty ground pans the board; the rail
// switches to 3D and back; idle planning draws 0 fps. Shots: e2e/shots/mobile-touch-<orientation>-*.png.
//   npx vite --port 5193 &   BASE=http://127.0.0.1:5193/ node e2e/ux/mobile-touch.mjs
import { launch, sleep, waitFor } from '../qa/lib.mjs';
import path from 'node:path';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:5193/';
const OUT = process.env.OUT || 'e2e/shots';
fs.mkdirSync(OUT, { recursive: true });
const browser = await launch();
const errors = [];
let fails = 0;

for (const [name, W, H] of [['portrait', 390, 844], ['landscape', 844, 390]]) {
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} [${name}] ${what}`); if (!ok) fails++; };
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.setViewport({ width: W, height: H, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  p.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(`[${name}] console: ${m.text()}`));
  const shot = (s) => p.screenshot({ path: path.join(OUT, `mobile-touch-${name}-${s}.png`) });
  const army = () => p.evaluate(() => window.__ob.app.room.view.you.squads.map((q) => ({ id: q.id, type: q.type, pos: [...q.pos] })));
  const frames = async (ms) => { const a = await p.evaluate(() => window.__ob.app.scene.framesDrawn); await sleep(ms); return (await p.evaluate(() => window.__ob.app.scene.framesDrawn)) - a; };
  const drag = async (a, b, steps = 10) => {
    await p.touchscreen.touchStart(a.x, a.y);
    for (let i = 1; i <= steps; i++) { await p.touchscreen.touchMove(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps); await sleep(16); }
    await p.touchscreen.touchEnd();
    await sleep(300);
  };
  try {
    await p.goto(`${BASE}?dev=planning&lord=marshal&round=4&timer=0`, { waitUntil: 'domcontentloaded' });
    await waitFor(p, () => !!document.querySelector('.planning') && !!window.__ob?.app.room?.view?.you, null, 60000);
    await sleep(3000);
    for (let i = 0; i < 10; i++) { if (await p.$('.modal')) await p.keyboard.press('Escape'); await sleep(400); }
    await sleep(800);
    check(await p.evaluate(() => document.body.classList.contains('compact')), 'a phone gets the compact layout');
    check(await p.evaluate(() => window.__ob.app.scene.board2d?.active === true), 'a phone plans on the 2D board');
    const off = await p.evaluate(() => {
      const out = [];
      for (const n of document.querySelectorAll('.planning *, .shell .corner *')) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = n.getBoundingClientRect();
        if (!r.width || !r.height || n.closest('.shop, .sqpanel, .stash-fly, .tip-layer')) continue;
        if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out.push(`${n.tagName.toLowerCase()}.${String(n.className).split(' ')[0]}`);
      }
      return out;
    });
    check(off.length === 0, `nothing off screen ${JSON.stringify(off.slice(0, 5))}`);
    const small = await p.evaluate(() => [...document.querySelectorAll('.ptools button, .ucard, .ready-btn, .corner button, .notice')].filter((n) => { const r = n.getBoundingClientRect(); return r.width && (r.width < 34 || r.height < 34); }).map((n) => n.className));
    check(small.length === 0, `every control at least 34 px ${JSON.stringify(small.slice(0, 4))}`);
    check((await frames(1500)) === 0, 'idle planning draws 0 fps');
    await shot('board');

    // ---- a long press on a shop card: its tooltip, and nothing placed
    const card = await p.$eval('.shop .ucard:not(.off)', (n) => { const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await p.touchscreen.touchStart(card.x, card.y);
    await sleep(700);
    check(await p.evaluate(() => document.querySelector('.tip-layer')?.classList.contains('on') === true), 'a long press on a shop card shows its tooltip');
    await p.touchscreen.touchEnd();
    await sleep(300);
    check(await p.evaluate(() => !window.__ob.app.screen.drag), 'and places nothing');
    await shot('longpress');

    // ---- a tap on a card: a ghost on the field; letting go of a drag of the ghost does not deploy; Place does
    const n0 = (await army()).length;
    await p.touchscreen.tap(card.x, card.y);
    await sleep(500);
    check(await p.evaluate(() => window.__ob.app.screen.drag?.kind === 'place' && !!window.__ob.app.screen.drag.pos), 'a tap on a card puts its ghost on the field');
    check(!!(await p.$('.ptools .pt-confirm')), 'the rail offers Place');
    const ghost = await p.evaluate(() => window.__ob.app.scene.toScreen(window.__ob.app.screen.drag.pos, 0));
    await drag({ x: ghost.x, y: ghost.y + 56 }, { x: ghost.x + 40, y: ghost.y + 30 });
    check((await army()).length === n0 && (await p.evaluate(() => window.__ob.app.screen.drag?.kind === 'place')), 'dragging the ghost with a finger deploys nothing');
    await shot('placing');
    const can = await p.$eval('.ptools .pt-confirm', (b) => !b.disabled);
    if (can) {
      await p.tap('.ptools .pt-confirm');
      await sleep(800);
      check((await army()).length === n0 + 1, `Place deploys it (${n0} -> ${(await army()).length})`);
    } else check(false, 'Place is enabled on free ground');

    // ---- drag one of my squads with a finger (the one just placed: the older ones are locked in place)
    const before = await army();
    const sq = before[before.length - 1];
    const at = await p.evaluate((pos) => window.__ob.app.scene.toScreen(pos, 0), sq.pos);
    // (the squad rides 56 px above the finger: a finger that ends 40 px below where the squad stood puts it 16 px up)
    await drag(at, { x: at.x + 30, y: at.y + 40 });
    await sleep(500);
    const moved = (await army()).find((q) => q.id === sq.id);
    check(moved && moved.pos.join() !== sq.pos.join(), `a finger drags a squad (${sq.pos} -> ${moved?.pos})`);

    // ---- one finger on empty ground pans the board (nothing selected: the squad panel would cover the river)
    await p.keyboard.press('Escape');
    await sleep(300);
    const f0 = await p.evaluate(() => window.__ob.app.scene.cameraFocus().pos);
    // open ground between your zone and the river, that the board itself has under the finger
    const empty = await p.evaluate(() => { const q = window.__ob.app.scene.toScreen([1500, 4700], 0); return { ...q, board: document.elementFromPoint(q.x, q.y)?.className }; });
    check(empty.board === 'board', `the ground between your zone and the river is the board's (${empty.board})`);
    await drag(empty, { x: empty.x + 40, y: empty.y + 30 });
    const f1 = await p.evaluate(() => window.__ob.app.scene.cameraFocus().pos);
    check(f0.join() !== f1.join() && !(await p.$('.selbox')), `one finger on empty ground pans (${f0} -> ${f1})`);

    // ---- an item from the stash dragged onto a squad with a finger (it used to stick to the finger: the stash scrolled)
    await p.evaluate(() => window.__ob.app.screen.intent({ t: 'pickLoot', index: 0 }));
    await sleep(500);
    // (fresh loot opens the stash by itself)
    if (!(await p.$('.stash.open'))) await p.tap('.stash-tab');
    await sleep(500);
    const item = await p.evaluate(() => { const n = document.querySelector('.stash-grid [data-item]'); if (!n) return null; const r = n.getBoundingClientRect(); return { id: Number(n.dataset.item), slot: n.dataset.slot, x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    check(!!item, 'a looted item is in the stash');
    if (item) {
      // the squad to wear it: any of mine with that slot open and free, whose class can use it
      const target = await p.evaluate((it) => {
        const me = window.__ob.app.room.view.you;
        const scr = window.__ob.app.screen;
        const thing = me.stash.find((i) => i.id === it.id);
        for (const q of me.squads) {
          if (q.items[it.slot]) continue;
          if (q.type !== 'lord' && it.slot === 'relic' && q.level < 2) continue;
          if (scr.refusal(thing, q)) continue;
          const sp = window.__ob.app.scene.toScreen(q.pos, 0);
          if (document.elementFromPoint(sp.x, sp.y) === window.__ob.app.scene.canvas) return { id: q.id, ...sp };
        }
        return null;
      }, item);
      if (target) {
        await drag({ x: item.x, y: item.y }, { x: target.x, y: target.y }, 14);
        await sleep(600);
        const r = await p.evaluate((it) => ({ inStash: window.__ob.app.room.view.you.stash.some((i) => i.id === it.id), avatar: !!document.querySelector('.drag-avatar'), dragging: !!window.__ob.app.screen.itemDrag }), item);
        check(!r.avatar && !r.dragging, 'the dragged item does not stay stuck to the finger');
        check(!r.inStash, 'a finger drags a stash item onto a squad and it is equipped');
      } else console.log('note: no squad on screen could take the item; the drag was not tried');
    }
    await p.keyboard.press('Escape');
    await sleep(300);

    // ---- the rail switches to the 3D field and back
    await p.keyboard.press('Escape');
    await sleep(300);
    if (await p.$('.ptools .pt-view')) {
      await p.tap('.ptools .pt-view');
      await sleep(1200);
      check(await p.evaluate(() => window.__ob.app.scene.board2d?.active === false), 'the rail switches to the 3D field');
      await shot('3d');
      await p.tap('.ptools .pt-view');
      await sleep(600);
      check(await p.evaluate(() => window.__ob.app.scene.board2d?.active === true), 'and back to the board');
    } else check(false, 'the rail has the 2D / 3D switch');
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
