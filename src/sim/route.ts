// Routes across the river (DESIGN §7 "Targeting and routes"): how far a ground squad really has to walk to an enemy,
// and where to head for next. Shared by the battle (target choice and movement) and the planning march preview.
//
// The river (RIVER_Y0..RIVER_Y1) can be waded anywhere at half speed, or crossed on a ford (80%) or a bridge (full
// speed). A route to a point across it goes straight to the best crossing point, over, and straight on: each crossing
// is tried at the x where the straight line would cross, clamped onto the crossing. Everything is computed in the
// mover's own frame (seat 1 through mirrorPos, which is exact on cells, and the terrain is its own mirror image), so the
// two seats get mirror-identical answers. Integer maths only.
import { mirrorPos } from './constants.ts';
import { isqrt } from './fixed.ts';
import { RIVER_Y0, RIVER_Y1 } from './terrain.ts';
import type { Seat, Terrain, Vec2 } from './types.ts';

/** One way over the river: the x range (cm, half-open) and what crossing it costs, in cm of open-ground walking. */
export interface Crossing {
  x0: number;
  x1: number;
  cost: number;
}

const WIDTH = RIVER_Y1 + 1 - RIVER_Y0;
/** Wading: the river's width at half speed. */
export const WADE_COST = 2 * WIDTH;
const MID = (RIVER_Y0 + RIVER_Y1 + 1) >> 1;
/** How far onto the bank a route aims past the water's edge (cm), so a squad is clear of it before turning. */
const BANK = 150;

const crossCache = new WeakMap<Terrain, Crossing[]>();
/** The terrain's bridges and fords (wading is always possible on top of these). */
export function crossingsOf(t: Terrain): Crossing[] {
  let c = crossCache.get(t);
  if (!c) {
    c = t.features
      .filter((f) => f.kind === 'bridge' || f.kind === 'ford')
      .map((f) => ({ x0: f.x, x1: f.x + f.w, cost: f.kind === 'bridge' ? WIDTH : Math.trunc((WIDTH * 100) / 80) }));
    crossCache.set(t, c);
  }
  return c;
}

/** -1 on the near bank (seat 0's side), 0 in the river, 1 on the far bank. */
function zone(y: number): number {
  return y < RIVER_Y0 ? -1 : y > RIVER_Y1 ? 1 : 0;
}
function dist(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  return isqrt(dx * dx + dy * dy);
}
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * The cheapest way from a (on one bank, or in the water) to the far bank b: the crossing point x and the cost. Ties go
 * to wading, then to the first crossing in the terrain's list (the same for both seats: the list is mirror-closed and
 * the frame is mirrored with it, so a tie between a crossing and its mirror twin cannot arise off the centre line).
 */
function bestCrossing(cr: readonly Crossing[], ax: number, ay: number, bx: number, by: number): { x: number; cost: number } {
  const za = zone(ay), zb = zone(by);
  const yA = za < 0 ? RIVER_Y0 : za > 0 ? RIVER_Y1 + 1 : ay;
  const yB = zb < 0 ? RIVER_Y0 - 1 : RIVER_Y1 + 1;
  // where the straight line meets the middle of the river (or, from the water, straight across)
  const xl = za === 0 ? ax : by === ay ? ax : ax + Math.trunc(((bx - ax) * (MID - ay)) / (by - ay));
  // the part of the river still to cross, as a share of its width
  const left = za === 0 ? Math.abs(yB - ay) : WIDTH;
  const cost = (x: number, per: number): number => {
    if (za === 0) return Math.abs(x - ax) * 2 + Math.trunc((per * left) / WIDTH) + dist(x, yB, bx, by);
    return dist(ax, ay, x, yA) + per + dist(x, yB, bx, by);
  };
  let bestX = clamp(xl, 0, 7999), best = cost(bestX, WADE_COST);
  for (const c of cr) {
    const x = clamp(xl, c.x0 + 100, c.x1 - 101);
    const k = cost(x, c.cost);
    if (k < best) { best = k; bestX = x; }
  }
  return { x: bestX, cost: best };
}

/** Path cost (cm of open-ground walking) for a ground mover from a to b, both in the mover's own frame. */
export function costOwn(cr: readonly Crossing[], ax: number, ay: number, bx: number, by: number): number {
  const za = zone(ay), zb = zone(by);
  if (za === zb || zb === 0) return dist(ax, ay, bx, by);
  return bestCrossing(cr, ax, ay, bx, by).cost;
}

/**
 * Where a ground mover at p heads next on its way to q (own frame), or null when it goes straight at q (same bank, or q
 * in the water). Otherwise along its bank to the best crossing point, into the water there, and over to the far bank:
 * never along the river (from the water it makes for the bank on q's side).
 */
export function waypointOwn(cr: readonly Crossing[], px: number, py: number, qx: number, qy: number): Vec2 | null {
  const za = zone(py), zb = zone(qy);
  if (za === zb || zb === 0) return null;
  const x = bestCrossing(cr, px, py, qx, qy).x;
  if (za === 0) return [x, zb < 0 ? RIVER_Y0 - BANK : RIVER_Y1 + BANK];
  // walking straight at a point in the water from far along the bank would wade most of the way: stay on the bank
  const edge = za < 0 ? RIVER_Y0 : RIVER_Y1 + 1;
  return Math.abs(px - x) > 2 * BANK ? [x, edge + za * BANK] : [x, edge - za * BANK];
}

/** How far `side`'s ground mover at `a` really has to go to reach `b` (fliers: the straight line). World coordinates. */
export function pathCost(cr: readonly Crossing[], side: Seat, a: Vec2, b: Vec2, flier: boolean): number {
  if (flier) return dist(a[0], a[1], b[0], b[1]);
  const p = side === 0 ? a : mirrorPos(a), q = side === 0 ? b : mirrorPos(b);
  return costOwn(cr, p[0], p[1], q[0], q[1]);
}

/** Where `side`'s mover at `a` heads next on its way to `b` (`b` itself when it goes straight). World coordinates. */
export function waypoint(cr: readonly Crossing[], side: Seat, a: Vec2, b: Vec2, flier: boolean): Vec2 {
  if (flier) return b;
  const p = side === 0 ? a : mirrorPos(a), q = side === 0 ? b : mirrorPos(b);
  const w = waypointOwn(cr, p[0], p[1], q[0], q[1]);
  return !w ? b : side === 0 ? w : mirrorPos(w);
}
