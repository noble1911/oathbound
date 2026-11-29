// Planning UX: box select, Shift-click, group drag, group formation (R), undo (Ctrl+Z) of moves, formations and deploys,
// mirror, sync by speed, the deploy grid (every drop lands on whole tiles; G hides the lines), the march preview (T) and the Lord's aura ring, offline on
// ?dev=planning (no server), on an army made free to move (locks and Muster: e2e/ux/relocation.mjs). Checks idle planning still draws 0 fps with the overlays up.
// Screenshots: e2e/shots/plan-ux-<W>-*.png.
//   npx vite --port 5193 &   BASE=http://127.0.0.1:5193/ W=1920 H=1080 node e2e/ux/plan-ux.mjs
import { launch, sleep, waitFor } from '../qa/lib.mjs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:5193/';
const W = +(process.env.W || 1920), H = +(process.env.H || 1080);
const LORD = process.env.LORD || 'marshal';
// Deploys are weighted by cost now (100 gold = half a point), so the bots' round-3 armies are thinner than the
// four squads this needs; by round 5 the Marshal's bot has fielded enough.
const ROUND = +(process.env.ROUND || 5);
const browser = await launch();
const errors = [];
let fails = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} [${W}] ${what}`); if (!ok) fails++; };
const ctx = await browser.createBrowserContext();
const p = await ctx.newPage();
await p.setViewport({ width: W, height: H });
p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push('console: ' + m.text()));
const shot = (name) => p.screenshot({ path: path.join('e2e/shots', `plan-ux-${W}-${name}.png`) });
const frames = async (ms) => {
  const a = await p.evaluate(() => window.__ob.app.scene.framesDrawn);
  await sleep(ms);
  const b = await p.evaluate(() => window.__ob.app.scene.framesDrawn);
  return +(((b - a) * 1000) / ms).toFixed(1);
};
// my squads (as the server has them) and where they are on screen
const army = () => p.evaluate(() => {
  const { app } = window.__ob;
  return app.room.view.you.squads.map((s) => ({ id: s.id, type: s.type, pos: [...s.pos], formation: window.__ob.sim.formationOf(s), scr: app.scene.toScreen(s.pos, 0) }));
});
const scr = (pos, h = 0) => p.evaluate((pos, h) => window.__ob.app.scene.toScreen(pos, h), pos, h);
const sel = () => p.evaluate(() => [...window.__ob.app.screen.sel]);
const gold = () => p.evaluate(() => window.__ob.app.room.view.you.gold);
async function drag(a, b, { button = 'left', steps = 12, mid = null } = {}) {
  await p.mouse.move(a.x, a.y);
  await p.mouse.down({ button });
  for (let i = 1; i <= steps; i++) {
    await p.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
    await sleep(16);
  }
  if (mid) await mid();
  await p.mouse.up({ button });
  await sleep(250);
}

try {
  await p.goto(`${BASE}?dev=planning&lord=${LORD}&round=${ROUND}&timer=0`, { waitUntil: 'domcontentloaded' });
  await waitFor(p, () => !!document.querySelector('.planning') && !!window.__ob?.app.scene && !!window.__ob.app.room?.view?.you, null, 60000);
  await sleep(4000);
  // the draft / loot modals open on their own, one after the other (the recruit draft can follow the loot a
  // second or two later): close them until none has shown for a while
  for (let i = 0, quiet = 0; i < 12 && quiet < 3; i++) {
    if (await p.$('.modal')) { await p.keyboard.press('Escape'); quiet = 0; } else quiet++;
    await sleep(700);
  }
  await p.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  // the formation tools are checked on an army that may move: the pre-rolled squads count as deployed this round
  // (squads from earlier rounds are locked in place; e2e/ux/relocation.mjs checks that rule and Muster)
  await p.evaluate(() => { const l = window.__ob.app.local; for (const q of l.s.players[0].squads) q.deployedRound = l.s.round; l.emit(); });
  await sleep(1500);
  const a0 = await army();
  check(a0.length >= 4, `round ${ROUND} army on the field (${a0.length} squads)`);
  // the actions rail: with nothing selected, undo, routes, all, next and camera, each with its key
  await p.keyboard.press('Escape');
  await sleep(300);
  const rail0 = await p.$$eval('.ptools button', (bs) => bs.map((b) => [b.dataset.act, b.querySelector('kbd')?.textContent ?? '']));
  check(['undo', 'routes', 'all', 'view', 'camera'].every((a) => rail0.some(([x]) => x === a)), `actions rail, nothing selected: ${rail0.map(([a, k]) => `${a}[${k}]`).join(' ')}`);
  check(rail0.every(([, k]) => k), 'every action shows its key');
  check(!(await p.$('.ptools .pt-mirror')) && !(await p.$('.ptools .pt-snap')), 'no Mirror or Grid buttons');

  // ---- timing tags are there, idle planning still draws nothing
  check((await frames(2500)) === 0, 'idle planning (tags up) draws 0 fps');

  // ---- box select: from empty ground at the front left of my zone to the back right
  const c0 = await scr([250, 3950]);
  const c1 = await scr([7750, 450]);
  const free = await p.evaluate((x, y) => window.__ob.app.scene.squadAt(x, y), c0.x + 4, c0.y + 4);
  check(!free, 'box starts on empty ground');
  await drag({ x: c0.x + 4, y: Math.max(c0.y + 4, 80) }, { x: Math.min(c1.x - 4, W - 30), y: Math.min(c1.y - 4, H - 200) }, {
    mid: async () => {
      check(!!(await p.$('.selbox')), 'the selection box is drawn while dragging');
      await shot('boxselect');
    },
  });
  let s = await sel();
  check(s.length >= 3, `box selected ${s.length} squads`);
  check(await p.evaluate(() => document.querySelectorAll('.sqpanel .sp-glist li').length) === s.length, 'the panel lists the selection');
  check(!(await p.$('.sqpanel .lvl')) && !(await p.$('.sqpanel .sell')), 'no level-up or sell buttons for a group');
  await sleep(400);
  await shot('multiselect');

  // ---- Shift-click takes one out and puts it back
  const first = (await army()).find((q) => q.id === s[0]);
  await p.keyboard.down('Shift');
  await p.mouse.click(first.scr.x, first.scr.y - 4);
  await p.keyboard.up('Shift');
  await sleep(200);
  check((await sel()).length === s.length - 1, 'Shift-click removes a squad from the selection');
  await p.keyboard.down('Shift');
  await p.mouse.click(first.scr.x, first.scr.y - 4);
  await p.keyboard.up('Shift');
  await sleep(200);
  s = await sel();
  check(s.includes(first.id), 'Shift-click adds it back');

  // ---- group drag keeps the shape (or clamps it into the zone), and undo puts it back
  const before = await army();
  const grabbed = before.find((q) => q.id === s[1]);
  const target = await scr([grabbed.pos[0] + 600, grabbed.pos[1] - 700]);
  await drag({ x: grabbed.scr.x, y: grabbed.scr.y - 4 }, target, {
    steps: 16,
    mid: async () => {
      await sleep(250);
      await shot('groupdrag');
    },
  });
  await sleep(500);
  const after = await army();
  const moved = after.filter((q) => s.includes(q.id) && before.find((b) => b.id === q.id).pos.join() !== q.pos.join());
  check(moved.length >= s.length - 1, `group drag moved ${moved.length}/${s.length} selected squads`);
  const deltas = after.filter((q) => s.includes(q.id)).map((q) => { const b = before.find((x) => x.id === q.id); return [q.pos[0] - b.pos[0], q.pos[1] - b.pos[1]]; });
  const same = deltas.filter((d) => Math.abs(d[0] - deltas[0][0]) <= 120 && Math.abs(d[1] - deltas[0][1]) <= 120).length;
  check(same >= deltas.length - 1, `relative positions kept (${same}/${deltas.length} share the offset ${deltas[0]})`);
  check(after.filter((q) => !s.includes(q.id)).every((q) => before.find((b) => b.id === q.id).pos.join() === q.pos.join()), 'squads outside the selection stay put');
  await p.keyboard.down('Control');
  await p.keyboard.press('z');
  await p.keyboard.up('Control');
  await sleep(600);
  const undone = await army();
  check(undone.every((q) => before.find((b) => b.id === q.id).pos.join() === q.pos.join()), 'Ctrl+Z puts the group back');

  // ---- group formation (R): the whole selection goes deep, in place, then undo
  const able = await p.evaluate((ids) => window.__ob.app.room.view.you.squads.filter((q) => ids.includes(q.id) && window.__ob.sim.hasFormation(q.type)).map((q) => q.id), s);
  check(!(await p.$('.sqpanel .g-turn')), 'no Turn button on the group panel');
  if (able.length) {
    check(!!(await p.$('.sqpanel .seg.formation')), 'the group panel has the Wide / Deep control');
    const f0 = await army();
    // any in the default formation: all take the other; else all go back to the default
    const D = await p.evaluate(() => window.__ob.sim.DEFAULT_FORMATION);
    const want = f0.some((q) => able.includes(q.id) && q.formation === D) ? (D === 'wide' ? 'deep' : 'wide') : D;
    await p.keyboard.press('r');
    await sleep(600);
    const f1 = await army();
    check(f1.filter((q) => able.includes(q.id)).every((q) => q.formation === want), `R sets the selection ${want} (${able.length} squads)`);
    // a squad re-forms around its centre; one whose new tiles are taken steps to the nearest ground that fits
    const stepped = f1.filter((q) => f0.find((b) => b.id === q.id).pos.join() !== q.pos.join());
    check(stepped.every((q) => able.includes(q.id)), `and moves nothing else (${stepped.length} stepped aside for room)`);
    check(await p.evaluate(() => { const sim = window.__ob.app.room.view.you.squads; return sim.every((q) => window.__ob.sim.onDeployGrid(window.__ob.app.room.view.you.seat, q.type, q.formation, q.pos)); }), 'every squad on whole tiles');
    await p.click('.ptools .pt-undo');
    await sleep(600);
    const f2 = await army();
    check(f2.every((q) => f0.find((b) => b.id === q.id).formation === q.formation), 'one undo puts every formation back');
    check(f2.every((q) => f0.find((b) => b.id === q.id).pos.join() === q.pos.join()), 'and every squad that stepped aside back on its spot');
  }

  // ---- routes (T) and sync by speed
  await p.keyboard.press('t');
  await sleep(700);
  await shot('timing');
  check((await frames(2000)) === 0, 'idle planning with every route drawn: 0 fps');
  // sync is a selection action: select everything, then it is on the rail
  await p.keyboard.down('Control');
  await p.keyboard.press('a');
  await p.keyboard.up('Control');
  await sleep(400);
  const rail1 = await p.$$eval('.ptools button', (bs) => bs.map((b) => b.dataset.act));
  check(['form', 'sync', 'deselect', 'undo'].every((a) => rail1.includes(a)), `actions rail, a selection: ${rail1.join(' ')}`);
  // one squad: its level-up and sell too, and the rail still clears the Deploys badge
  await p.keyboard.press('Tab');
  await p.keyboard.press('Tab');
  await sleep(400);
  const rail3 = await p.$$eval('.ptools button', (bs) => bs.map((b) => b.dataset.act));
  const clear = await p.evaluate(() => { const r = document.querySelector('.ptools').getBoundingClientRect(), d = document.querySelector('.deploy-badge').getBoundingClientRect(); return r.bottom <= d.top || r.right <= d.left; });
  check(rail3.includes('level') && rail3.includes('sell'), `actions rail, one squad: ${rail3.join(' ')}`);
  check(clear, 'the rail clears the Deploys badge');
  await p.keyboard.down('Control');
  await p.keyboard.press('a');
  await p.keyboard.up('Control');
  await sleep(400);
  await p.click('.ptools .pt-sync');
  await sleep(900);
  await shot('sync');
  const synced = await p.evaluate(() => {
    const scr = window.__ob.app.screen;
    const me = window.__ob.app.room.view.you;
    // a squad parked on the back edge is too fast to hold back any further: it is left out of the spread. Its centre
    // stands its footprint (capped at 6 m, timing.ts syncBySpeed) inside the zone's back edge (y 400)
    return me.squads.filter((q) => q.type !== 'lord').map((q) => { const m = scr.march(q); return m.ranged || q.pos[1] <= 1000 ? null : m.river?.sec; }).filter((x) => x != null);
  });
  check(synced.length < 2 || Math.max(...synced) - Math.min(...synced) < 1, `sync: melee river times ${synced.map((x) => x.toFixed(1)).join(', ')}`);
  await p.keyboard.down('Control');
  await p.keyboard.press('z');
  await p.keyboard.up('Control');
  await sleep(600);
  check((await army()).every((q) => before.find((b) => b.id === q.id).pos.join() === q.pos.join()), 'sync undone');
  await p.keyboard.press('t');
  await sleep(300);

  // ---- placing from the shop: the rail shows the formation flip and cancel
  await p.keyboard.press('Escape');
  await p.keyboard.press('1');
  await sleep(300);
  const rail2 = await p.$$eval('.ptools button', (bs) => bs.map((b) => b.dataset.act));
  check(rail2.includes('cancel'), `actions rail while placing: ${rail2.join(' ')}`);
  await p.click('.ptools .pt-cancel');
  await sleep(300);
  check(!(await p.evaluate(() => !!window.__ob.app.screen.drag)), 'Cancel on the rail stops placing');

  // ---- the Lord: aura ring
  await p.keyboard.press('Escape');
  await p.keyboard.press('Tab'); // the Lord first
  await sleep(500);
  const lordSel = await p.evaluate(() => { const s = window.__ob.app.screen; const id = s.selected; return window.__ob.app.room.view.you.squads.find((q) => q.id === id)?.type; });
  check(lordSel === 'lord', 'Tab selects the Lord');
  check(await p.evaluate(() => window.__ob.app.scene.overlay?.aura.visible === true), 'the Lord shows its aura ring');
  await shot('aura');

  // ---- the deploy grid and a single squad drag (the grid is always on; G only hides its lines)
  await p.keyboard.press('Escape');
  await sleep(200);
  // the most isolated squad away from the zone's edges, so the drop 3-4 m off is free ground
  const all = await army();
  const room = (q) => Math.min(...all.filter((o) => o.id !== q.id).map((o) => Math.hypot(o.pos[0] - q.pos[0], o.pos[1] - q.pos[1])), q.pos[1] - 400, q.pos[0] - 400, 7600 - q.pos[0]);
  const one = all.filter((q) => q.type !== 'lord').sort((a, b) => room(b) - room(a))[0];
  const to = await scr([one.pos[0] - 333, one.pos[1] - 271]);
  await drag({ x: one.scr.x, y: one.scr.y - 4 }, to, { steps: 10, mid: async () => { await sleep(200); await shot('drag-route'); } });
  await sleep(500);
  const snapped = (await army()).find((q) => q.id === one.id);
  check(await p.evaluate((q) => window.__ob.sim.onDeployGrid(window.__ob.app.room.view.you.seat, q.type, q.formation, q.pos), snapped), `grid: dropped on whole 2 m tiles (${snapped.pos})`);
  check(snapped.pos[0] !== one.pos[0] || snapped.pos[1] !== one.pos[1], 'grid: the squad moved');

  // ---- deploy, then undo (a same-round sell)
  const g0 = await gold();
  const n0 = (await army()).length;
  const canDeploy = await p.evaluate(() => { const me = window.__ob.app.room.view.you; return me.deploysUsed < me.deployLimit; });
  if (canDeploy) {
    await p.keyboard.press('1');
    // open ground the cursor can reach (at 4:3 the stash panel covers the zone's near left corner)
    let spot = null;
    for (const at of [[1500, 1200], [4000, 1200], [6000, 1400], [2600, 3000], [5600, 3000], [4000, 3400]]) {
      const c = await scr(at);
      const free = await p.evaluate((x, y) => document.elementFromPoint(x, y) === window.__ob.app.scene.canvas && !window.__ob.app.scene.squadAt(x, y), c.x, c.y);
      if (free) { spot = c; break; }
    }
    spot ??= await scr([1500, 1200]);
    await p.mouse.move(spot.x, spot.y);
    await sleep(200);
    await p.mouse.click(spot.x, spot.y);
    await sleep(600);
    const n1 = (await army()).length;
    check(n1 === n0 + 1, 'deployed a squad');
    await p.keyboard.down('Control');
    await p.keyboard.press('z');
    await p.keyboard.up('Control');
    await sleep(600);
    check((await army()).length === n0 && (await gold()) > g0 - 200, `undo deploy sells it again (gold ${g0} → ${await gold()})`);
  }

  await p.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  await sleep(2500);
  check((await frames(2500)) === 0, 'idle planning afterwards: 0 fps');
} catch (e) {
  check(false, 'exception: ' + (e?.stack ?? e));
} finally {
  check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'all ok');
  process.exit(fails ? 1 : 0);
}
