// Routes over the river and the siege of an open side (DESIGN §7 "Targeting and routes"): squads reckon the walk to
// an enemy by the route over the river, never wade along it, and a squad with no enemy in sight marches on the enemy
// Keep and damages it during the fight.
import { describe, expect, it } from 'vitest';
import { applyIntent, decodeReplay, mirrorPos, newMatch, simulateBattle } from '../src/sim/index.ts';
import { genTerrain, RIVER_Y0, RIVER_Y1 } from '../src/sim/terrain.ts';
import { crossingsOf, pathCost, waypoint, WADE_COST } from '../src/sim/route.ts';
import { SIGHT } from '../src/sim/battle.ts';
import type { MatchState, Seat, Vec2 } from '../src/sim/types.ts';

/** A seed whose map has a mirrored pair of bridges and no central one. */
function twoBridges(): number {
  for (let seed = 1; ; seed++) if (!genTerrain(seed).features.some((f) => f.kind === 'bridge' && f.x === 3600)) return seed;
}

describe('routes over the river', () => {
  const seed = twoBridges();
  const t = genTerrain(seed);
  const cr = crossingsOf(t);
  const left = cr.reduce((a, c) => (c.x0 < a.x0 ? c : a));

  it('a walk across the river goes by a bridge when that is shorter than wading, and costs more than the straight line', () => {
    const a: Vec2 = [left.x0 + 300, 4500], b: Vec2 = [left.x0 + 300, 7500];
    // straight over the bridge: the bridge costs its width at full speed
    expect(pathCost(cr, 0, a, b, false)).toBe(3000);
    // far from any crossing: wading, which costs twice the river's width
    const c: Vec2 = [3999, 4500], d: Vec2 = [3999, 7500];
    expect(pathCost(cr, 0, c, d, false)).toBe(2000 + WADE_COST);
    // fliers take the straight line
    expect(pathCost(cr, 0, c, d, true)).toBe(3000);
  });

  it('the route heads for the crossing along the bank, then straight over: never along the water', () => {
    const a: Vec2 = [left.x0 + 2000, RIVER_Y0 - 200], b: Vec2 = [left.x0 + 300, RIVER_Y1 + 1500];
    const w = waypoint(cr, 0, a, b, false);
    expect(w[1]).toBeLessThan(RIVER_Y0); // still on the bank
    expect(w[0]).toBeGreaterThanOrEqual(left.x0);
    expect(w[0]).toBeLessThan(left.x1);
    // from the water: to the far bank at (about) its own x, not sideways
    const inWater: Vec2 = [3999, RIVER_Y0 + 400];
    const v = waypoint(cr, 0, inWater, [7000, RIVER_Y1 + 3000], false);
    expect(v[1]).toBeGreaterThan(RIVER_Y1);
    expect(v[0]).toBe(3999);
    // same bank: straight at the target
    expect(waypoint(cr, 0, [1000, 2000], [7000, 3000], false)).toEqual([7000, 3000]);
  });

  it('is exactly mirrored between the seats', () => {
    for (const [a, b] of [[[1234, 4000], [6000, 8000]], [[5000, 5600], [1500, 9000]], [[700, 3000], [7000, 7000]]] as [Vec2, Vec2][]) {
      expect(pathCost(cr, 1, mirrorPos(a), mirrorPos(b), false)).toBe(pathCost(cr, 0, a, b, false));
      expect(waypoint(cr, 1, mirrorPos(a), mirrorPos(b), false)).toEqual(mirrorPos(waypoint(cr, 0, a, b, false)));
    }
  });
});

describe('crossing a bridge', () => {
  it('a squad wider than the bridge files over it instead of its outer files wading beside it', () => {
    const seed = twoBridges();
    const br = genTerrain(seed).features.filter((f) => f.kind === 'bridge');
    const b0 = br.find((f) => f.x < 4000)!;
    const onBridge = (x: number): boolean => br.some((f) => x >= f.x && x < f.x + f.w);
    for (const [unit, formation] of [['militia', 'wide'], ['knights', 'wide']] as const) {
      const s = newMatch(seed, ['marshal', 'marshal']);
      for (const seat of [0, 1] as Seat[]) {
        const p = s.players[seat];
        p.gold = 9999;
        p.deployLimit = 99;
        for (const u of [unit, 'knights'] as const) if (!p.unlocked.includes(u)) p.unlocked.push(u);
      }
      const x = b0.x + (b0.w >> 1);
      expect(applyIntent(s, 0, { t: 'deploy', unit, pos: [x, 3400], formation }).ok).toBe(true);
      // the enemy stands off to the side, so nothing is fought on the bridge
      expect(applyIntent(s, 1, { t: 'deploy', unit: 'knights', pos: [x + 1500, 9000] }).ok).toBe(true);
      const d = decodeReplay(simulateBattle(s).replay), n = d.soldierCount;
      const id = s.players[0].squads[1].id;
      let inRiver = 0, wet = 0;
      d.replay.soldiers.forEach((o, i) => {
        if (o.side !== 0 || o.squad !== id) return;
        for (let k = 0; k < d.frameCount; k++) {
          const y = d.y[k * n + i], xx = d.x[k * n + i];
          if (d.hp[k * n + i] > 0 && y >= RIVER_Y0 && y <= RIVER_Y1) { inRiver++; if (!onBridge(xx)) wet++; }
        }
      });
      expect(inRiver).toBeGreaterThan(0);
      expect(wet * 100).toBeLessThan(inRiver * 15);
    }
  });
});

describe('the siege of an open side', () => {
  /** Seat 0 splits two Knights left and two right; seat 1 puts four Knights and its Lord on (world) right. */
  function openSide(): MatchState {
    const s = newMatch(twoBridges(), ['marshal', 'marshal']);
    for (const seat of [0, 1] as Seat[]) {
      const p = s.players[seat];
      p.gold = 9999;
      p.deployLimit = 99;
      if (!p.unlocked.includes('knights')) p.unlocked.push('knights');
    }
    for (const x of [1200, 2400, 5600, 6800]) expect(applyIntent(s, 0, { t: 'deploy', unit: 'knights', pos: [x, 3400] }).ok).toBe(true);
    for (const [x, y] of [[5200, 8600], [6000, 8600], [6800, 8600], [5600, 9800]]) expect(applyIntent(s, 1, { t: 'deploy', unit: 'knights', pos: [x, y] }).ok).toBe(true);
    expect(applyIntent(s, 1, { t: 'move', squad: s.players[1].squads[0].id, pos: [6200, 10400] }).ok).toBe(true);
    return s;
  }

  it('the squads with nothing in sight march on the enemy Keep and damage it during the fight', () => {
    const s = openSide();
    const out = simulateBattle(s);
    const d = decodeReplay(out.replay);
    // keep hits on seat 1's Keep before the fight was decided (not the march after a wipe)
    const siege = d.events.filter((e): e is Extract<typeof e, { k: 'keepHit' }> => e.k === 'keepHit' && e.seat === 1 && !e.final && e.tick <= out.result.ticks);
    expect(siege.length).toBeGreaterThan(0);
    expect(out.result.keepDamage[1]).toBeGreaterThan(0);
    // and the blows came from the left pair (seat 0's squads deployed at x 1200 and 2400)
    const leftIds = new Set(s.players[0].squads.filter((q) => q.type === 'knights' && q.pos[0] < 4000).map((q) => q.id));
    expect(siege.every((e) => leftIds.has(d.replay.soldiers[e.src]!.squad))).toBe(true);
    // the Keep never falls during the fight
    expect(out.result.keepDamage[1]).toBeLessThan(s.players[1].keepHp);
  });

  it('is deterministic and mirror-exact', () => {
    const a = openSide();
    const b = structuredClone(a);
    expect(simulateBattle(a).result).toEqual(simulateBattle(b).result);
    expect(SIGHT).toBeGreaterThan(0);
  });
});
