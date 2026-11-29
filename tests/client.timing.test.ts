// The planning formation helpers (src/ui/timing.ts): the march preview reads the sim's speeds and
// terrain, the move order is always legal on the server, mirror / group placement stay in the zone,
// and "sync by speed" makes melee squads reach the river together.
import { describe, expect, it } from 'vitest';
import { applyIntent, inDeployZone, newMatch, overlappingSquad, onDeployGrid, squadTiles, squadHalf, DEPLOY_GRID } from '../src/sim/match.ts';
import { genTerrain } from '../src/sim/terrain.ts';
import { UNITS } from '../src/sim/data/units.ts';
import { TICK_HZ, mirrorPos } from '../src/sim/constants.ts';
import { frontLine, groupPlace, marchOf, mirrorPlace, planMoves, snapPos, syncBySpeed, type Placed } from '../src/ui/timing.ts';
import type { MatchState, Seat, Squad, UnitType, Vec2 } from '../src/sim/types.ts';

const items = { weapon: null, armor: null, relic: null };
const terrain = genTerrain(7);

function sq(id: number, type: UnitType, pos: Vec2, owner: Seat = 0): Squad {
  return { id, owner, type, level: 1, pos, items: { ...items }, deployedRound: 1, spent: UNITS[type].cost };
}

/** A planning match whose seat-0 army is `army` (ids kept). */
function match(army: Squad[], seat: Seat = 0): MatchState {
  const s = newMatch(5, ['marshal', 'warden']);
  s.phase = 'planning';
  s.players[seat].squads = army.map((q) => ({ ...q, owner: seat }));
  return s;
}

describe('march preview', () => {
  it('walks at the unit speed of the sim and reaches the river later from further back', () => {
    for (const type of ['knights', 'cavaliers', 'militia'] as UnitType[]) {
      const near = marchOf({ type, level: 1, items, pos: [3999, 3800] }, null, 0, terrain, [], frontLine(0, []));
      const far = marchOf({ type, level: 1, items, pos: [3999, 1500] }, null, 0, terrain, [], frontLine(0, []));
      expect(near.speed).toBeCloseTo((UNITS[type].speed * TICK_HZ) / 100);
      expect(near.river).not.toBeNull();
      expect(far.river!.sec).toBeGreaterThan(near.river!.sec);
      expect(near.pts.length).toBeGreaterThan(2);
    }
  });

  it('is mirror-exact between the seats', () => {
    const a = marchOf({ type: 'knights', level: 1, items, pos: [2500, 3000] }, null, 0, terrain, [], frontLine(0, []));
    const b = marchOf({ type: 'knights', level: 1, items, pos: [7999 - 2500, 11999 - 3000] }, null, 1, terrain, [], frontLine(1, []));
    expect(b.river!.sec).toBeCloseTo(a.river!.sec, 1);
  });
});

describe('placement helpers', () => {
  // squads stand on the deploy grid (the server puts them there)
  const army = [sq(1, 'knights', [1000, 3000]), sq(2, 'militia', [2000, 3000]), sq(3, 'cavaliers', [3000, 3000]), sq(4, 'pikemen', [6999, 3000])].map((q) => ({ ...q, pos: snapPos(q.pos, q, 0) }));

  it('orders moves so the server accepts every one (a mirror swaps squads)', () => {
    const s = match(army);
    const targets = mirrorPlace(army, 0);
    for (const i of planMoves(army, targets, 0)) expect(applyIntent(s, 0, i)).toEqual({ ok: true });
    for (const q of s.players[0].squads) expect(q.pos).toEqual(targets.get(q.id)!.pos);
  });

  it('moves a group inside the zone with no overlaps', () => {
    const group = army.slice(0, 3);
    const out = groupPlace(group, [army[3]!], 0, [-5000, 4000])!;
    expect(out.size).toBe(3);
    const placed = [...out].map(([id, p]) => ({ ...army.find((q) => q.id === id)!, pos: p.pos }));
    for (const q of placed) {
      expect(inDeployZone(0, q.pos)).toBe(true);
      expect(overlappingSquad([...placed, army[3]!], q.type, q.pos, q.id)).toBeNull();
      expect(onDeployGrid(0, q.type, q.formation, q.pos)).toBe(true);
    }
    const s = match(army);
    for (const i of planMoves(army, out, 0)) expect(applyIntent(s, 0, i).ok).toBe(true);
  });

  it('snaps to the deploy grid: whole 2 m tiles, inside the grid, mirrored for seat 1', () => {
    // a 1x1 Lord centres on a tile, a 2-wide squad on a tile line
    expect(snapPos([1234, 1251], { type: 'lord' }, 0)).toEqual([1300, 1300]);
    expect(squadTiles('golem').w).toBe(2);
    expect(snapPos([1234, 1251], { type: 'golem' }, 0)).toEqual([1200, 1200]);
    // never past the grid's edge: the rectangle stays inside
    const [hw, hh] = squadHalf('golem');
    expect(snapPos([0, 99999], { type: 'golem' }, 0)).toEqual([DEPLOY_GRID.x0 + hw, DEPLOY_GRID.y1 - hh]);
    expect(snapPos(mirrorPos([1234, 1251]), { type: 'lord' }, 1)).toEqual(mirrorPos([1300, 1300]));
    for (const p of [[1234, 1251], [7777, 3999], [200, 400]] as Vec2[]) expect(onDeployGrid(0, 'militia', 'wide', snapPos(p, { type: 'militia', formation: 'wide' }, 0))).toBe(true);
  });

  it('syncs melee squads so they reach the river together, the slowest in front', () => {
    // militia in a wide line: two tiles deep like the knights, so both may stand on the front row
    const group = [sq(1, 'knights', [2000, 2000]), sq(2, 'cavaliers', [2600, 2000]), { ...sq(3, 'militia', [3400, 2000]), formation: 'wide' as const }];
    const r = syncBySpeed(group, [], 0, 'marshal', terrain, [])!;
    expect(r).not.toBeNull();
    const at = (id: number) => r.spots.get(id)!.pos;
    // the slow foot (knights 2.4 m/s, militia in a line) stand forward, cavaliers (4.2 m/s) held furthest back
    expect(at(2)[1]).toBeLessThan(Math.min(at(1)[1], at(3)[1]));
    expect(Math.max(at(1)[1], at(3)[1])).toBe(3800); // the slowest on the front row
    const secs = group.map((q) => marchOf({ ...q, pos: at(q.id) }, 'marshal', 0, terrain, [], frontLine(0, [])).river!.sec);
    // within a tile's march of each other (squads stand on whole 2 m tiles)
    expect(Math.max(...secs) - Math.min(...secs)).toBeLessThan(1);
    const s = match(group);
    for (const i of planMoves(group, r.spots as Map<number, Placed>, 0)) expect(applyIntent(s, 0, i).ok).toBe(true);
  });
});
