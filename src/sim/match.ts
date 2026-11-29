// Match rules (DESIGN §1, §2, §4, §5): lords, economy, unlock drafts, deployment limits, level-ups, loot and items,
// intent validation, the hidden-information view, and applying battle results.
import { FIELD_H, FIELD_W, mirrorPos } from './constants.ts';
import { SLOT_UNLOCK_LEVEL } from './data/items.ts';
import { canEquip, classError, classesOf } from './data/skills.ts';
import { FACTIONS, FACTION_IDS } from './data/factions.ts';
import { LORDS, LORD_IDS, OSSUARY_KEEP_BONUS } from './data/lords.ts';
import { UNITS, formationGrid, hasFormation, squadSizeAt } from './data/units.ts';
import { modsOf, rollLoot } from './loot.ts';
import { genTerrain } from './terrain.ts';
import type {
  BattleEnd, BattleResult, Comeback, EnemyView, Intent, IntentResult, Item, LordId, MatchState, PlayerState, PlayerView, RoundOutcome, RoundSummary, Seat, Slot,
  FactionId, Formation, LordStance, Squad, SquadType, UnitClass, UnitType, Vec2,
} from './types.ts';

export const START_GOLD = 300;
export const KEEP_HP = 4000;
export const WARDEN_KEEP_BONUS = 800;
export const ARMY_CAP = 16;
/**
 * Deploy points (DESIGN §2): every round each player may deploy squads whose deploy weights (deployWeight: 1, 2
 * or 3) add up to DEPLOY_BUDGET (4 points). The Marshal and each 'of Command' relic add DEPLOY_BONUS (2 points).
 * Kept under its old name: it is the base limit. (The points were once shown halved; the values never changed.)
 */
export const BASE_DEPLOY_LIMIT = 4;
export const DEPLOY_BUDGET = BASE_DEPLOY_LIMIT;
export const DEPLOY_BONUS = 2;
/** Deploy weight of a unit in deploy points, by its cost: 100 gold = 1, 150-300 = 2, 400 and up = 3. */
export function deployWeight(type: UnitType): number {
  const c = UNITS[type].cost;
  return c <= 100 ? 1 : c < 400 ? 2 : 3;
}
/** Deploy points as the UI writes them: whole numbers, exactly the sim's values (3 -> "3"). */
export function deployPointsText(points: number): string {
  return String(points);
}
export const MAX_SQUAD_LEVEL = 5;
export const MAX_LORD_LEVEL = 10;
/**
 * There is no catch-up: both players always get the same income, deployments and loot offers, whoever is ahead.
 * These constants are all 0 and stay only so older UI code that reads them keeps compiling.
 * @deprecated
 */
export const CATCHUP_GOLD = 0;
/** @deprecated */
export const CATCHUP_PER_ROUND = 0;
/** @deprecated */
export const CATCHUP_PER_DEFICIT = 0;
/** @deprecated */
export const UNDERDOG_DEFICIT = 0;
/** Cumulative XP needed for Lord levels 1..10. */
export const LORD_XP_LEVELS = [0, 50, 120, 215, 335, 480, 655, 865, 1105, 1375];
/**
 * Not a game rule: a guard against an endless match in tests and bot runs. Matches end by a keep falling; the
 * keep-damage curve and sudden death make that happen by about round 12 at the latest. Should a match ever reach
 * this round, the higher keep wins.
 */
export const MAX_ROUNDS = 30;
/** Keep damage per cost tier (cost / 100) of a surviving Lv1 squad; see squadKeepDamage. */
export const KEEP_DMG_PER_TIER = 55;
export const KEEP_DMG_BASE_PER_ROUND = 70;
export const LORD_KEEP_DMG = 60;

/** Income at the start of `round` (round 1 is the 300 starting gold). */
export function income(round: number): number {
  return round <= 1 ? START_GOLD : Math.min(500, 200 + 25 * round);
}
/**
 * A level-up costs the same at every level: LEVEL_COST_PCT percent of the unit's cost. (It used to be unit cost x
 * level, which made a level 2-5x less gold-efficient than a new squad, so nobody levelled; see
 * docs/reviews/POSITIONING-AND-ECONOMY.md section 6.) A Lv5 squad costs 2.4x its base price in all.
 */
export const LEVEL_COST_PCT = 40;
/** What each squad level adds to every soldier (percent of the Lv1 value): life and damage. */
export const LEVEL_HP_PCT = 25;
export const LEVEL_DMG_PCT = 20;
export function levelUpCost(type: UnitType, _level: number): number {
  return Math.trunc((UNITS[type].cost * LEVEL_COST_PCT) / 100);
}
/**
 * Selling in the round of purchase is an undo: nothing has happened since, so everything spent on the squad (its
 * cost and any level-ups) comes back. A squad deployed in an earlier round refunds nothing.
 */
export function sellRefund(sq: Squad, round: number): number {
  return sq.deployedRound === round ? sq.spent : 0;
}

// ---------------------------------------------------------------- relocation and Muster (DESIGN §2)

/** How many squads from earlier rounds Muster lets a player relocate, in the round it is taken. */
export const MUSTER_MOVES = 3;
/** Each 'of the March' relic worn at the start of a round allows one relocation that round, Muster or not: at most this many. */
export const MARCH_CAP = 2;
/**
 * Is `sq` locked in place this round? Squads deployed in an earlier round are; the Lord and this round's squads are
 * not. A locked squad may still turn on the spot, and may be relocated only with a relocation (Muster).
 */
export function squadLocked(sq: Pick<Squad, 'type' | 'deployedRound'>, round: number): boolean {
  return sq.type !== 'lord' && sq.deployedRound < round;
}
/** Where a locked squad stood when the round began: its spot in the last battle. Null for squads that were not in it. */
export function squadHome(p: Pick<PlayerState, 'lastArmy'>, id: number): Vec2 | null {
  const h = p.lastArmy?.find((q) => q.id === id);
  return h ? [h.pos[0], h.pos[1]] : null;
}
/** Ids of the locked squads `p` has relocated this round (they stand somewhere other than their home). */
export function relocatedSquads(p: Pick<PlayerState, 'squads' | 'lastArmy'>, round: number): number[] {
  const out: number[] = [];
  for (const q of p.squads) {
    if (!squadLocked(q, round)) continue;
    const h = squadHome(p, q.id);
    if (h && (h[0] !== q.pos[0] || h[1] !== q.pos[1])) out.push(q.id);
  }
  return out;
}
/** Relocations `p` may still make this round (0 without Muster or an 'of the March' relic). */
export function relocationsLeft(p: Pick<PlayerState, 'squads' | 'lastArmy' | 'moveLimit'>, round: number): number {
  return Math.max(0, (p.moveLimit ?? 0) - relocatedSquads(p, round).length);
}
/** May `p` take Muster now? (The round's unlock is unspent and there is a locked squad to move.) */
export function canMuster(p: PlayerState, round: number): boolean {
  return !!p.musterOffer && !p.muster && !p.ready && p.squads.some((q) => squadLocked(q, round));
}
export const LOCKED_ERROR = 'that squad is locked in place: only squads deployed this round and the Lord move freely (take Muster instead of a unit unlock to relocate up to 3)';

export function lordLevelForXp(xp: number): number {
  let l = 1;
  while (l < MAX_LORD_LEVEL && xp >= LORD_XP_LEVELS[l]) l++;
  return l;
}

/** Deploy zone (inclusive, cm). Seat 1's is the mirror of seat 0's. */
export function deployZone(seat: Seat): { x0: number; x1: number; y0: number; y1: number } {
  return seat === 0 ? { x0: 200, x1: FIELD_W - 201, y0: 400, y1: 3999 } : { x0: 200, x1: FIELD_W - 201, y0: FIELD_H - 4000, y1: FIELD_H - 401 };
}
export function inDeployZone(seat: Seat, p: Vec2): boolean {
  const z = deployZone(seat);
  return Number.isInteger(p[0]) && Number.isInteger(p[1]) && p[0] >= z.x0 && p[0] <= z.x1 && p[1] >= z.y0 && p[1] <= z.y1;
}

/** Keep damage a surviving squad deals: tier x level factor (Lv1 = 1, +0.5 per level). */
export function squadKeepDamage(sq: Squad): number {
  if (sq.type === 'lord') return Math.trunc((LORD_KEEP_DMG * (9 + sq.level)) / 10);
  const tier = UNITS[sq.type].cost / 100;
  return Math.trunc((KEEP_DMG_PER_TIER * tier * (1 + sq.level)) / 2);
}
/** Sudden death: from round SUDDEN_DEATH_ROUND on, all keep damage grows by SUDDEN_DEATH_PCT percent per round. */
export const SUDDEN_DEATH_ROUND = 8;
export const SUDDEN_DEATH_PCT = 25;
export function suddenDeathPct(round: number): number {
  return round >= SUDDEN_DEATH_ROUND ? 100 + SUDDEN_DEATH_PCT * (round - SUDDEN_DEATH_ROUND + 1) : 100;
}
/**
 * The round bonus is paid in proportion to the winning margin (points, 0..100): a win by ROUND_BONUS_FULL_MARGIN points
 * or more earns all of it, a narrow win a share. A close round is decided by fine details nobody can plan for, so it
 * should not pay like a clear one (docs/reviews/POSITIONING-AND-ECONOMY.md section 7).
 */
export const ROUND_BONUS_FULL_MARGIN = 40;
export function roundBonus(round: number, margin: number): number {
  const m = Math.max(0, Math.min(ROUND_BONUS_FULL_MARGIN, Math.trunc(margin)));
  return Math.trunc((KEEP_DMG_BASE_PER_ROUND * round * m) / ROUND_BONUS_FULL_MARGIN);
}
/**
 * Total keep damage dealt by `seat`'s survivors (DESIGN §1). `won` (a wipe or a points win) adds the round bonus,
 * KEEP_DMG_BASE_PER_ROUND x round scaled by the winning `margin` (points; the default pays it in full);
 * `timeout` = a points draw, half the survivors' damage. Everything is scaled by the sudden-death multiplier of the
 * round. The rule is the same for both seats and does not look at who is ahead.
 */
export function keepDamageOf(squads: Squad[], survivorIds: number[], round: number, won: boolean, timeout: boolean, margin = ROUND_BONUS_FULL_MARGIN): number {
  let d = 0;
  for (const sq of squads) if (survivorIds.includes(sq.id)) d += squadKeepDamage(sq);
  const sd = suddenDeathPct(round);
  if (timeout) return Math.trunc((Math.trunc(d / 2) * sd) / 100);
  return won ? Math.trunc(((d + roundBonus(round, margin)) * sd) / 100) : 0;
}

/** Keep HP as an integer percentage of its maximum. */
export function keepPct(p: { keepHp: number; keepMax: number }): number {
  return Math.trunc((p.keepHp * 100) / Math.max(1, p.keepMax));
}

/**
 * There is no comeback bonus any more: this always returns zeros (see CATCHUP_GOLD). Kept, like
 * PlayerState.comeback, so existing callers keep working.
 * @deprecated
 */
export function comebackFor(_me?: PlayerState, _enemy?: PlayerState, _round?: number, _lost?: boolean): Comeback {
  return { gold: 0, deploys: 0, deficit: 0 };
}

function newPlayer(seat: Seat): PlayerState {
  return {
    seat, faction: null, lord: null, gold: 0, keepHp: KEEP_HP, keepMax: KEEP_HP, unlocked: [], draftOptions: [], draftPicks: 0, lootOffer: null,
    squads: [], stash: [], deploysUsed: 0, deployLimit: BASE_DEPLOY_LIMIT, lordXp: 0, ready: false, lostLast: false, lastArmy: null,
    comeback: { gold: 0, deploys: 0, deficit: 0 }, moveLimit: 0, musterOffer: false, muster: false, lastMoved: [],
  };
}

// ---------------------------------------------------------------- the deploy grid (DESIGN §2)

/**
 * Squads are placed on a grid of DEPLOY_TILE (2 m) tiles covering the deploy zone. Each squad takes a rectangle of
 * tiles (squadTiles: the ground its formation needs at its largest size, Lv5) and its centre is that rectangle's
 * centre, so two squads of a player never share a tile. The grid is laid out in a seat's own frame (seat 0's
 * coordinates; seat 1's are mirrorPos of them), which keeps the two sides exact mirror images.
 *
 * A type's wide and deep rectangles have the same odd/even size in each direction: a squad that changes formation
 * keeps its centre (a locked squad turns without moving), only its rectangle grows or shrinks around it.
 */
export const DEPLOY_TILE = 200;
/** The deploy grid in a seat's own frame (cm): 38 x 18 tiles. */
export const DEPLOY_GRID = { x0: 200, x1: 7800, y0: 400, y1: 4000 } as const;
export const GRID_COLS = (DEPLOY_GRID.x1 - DEPLOY_GRID.x0) / DEPLOY_TILE;
export const GRID_ROWS = (DEPLOY_GRID.y1 - DEPLOY_GRID.y0) / DEPLOY_TILE;

/** A squad's rectangle in tiles: `w` across the front (x), `h` deep (y). */
export interface Tiles { w: number; h: number }
const tileCache = new Map<string, Tiles>();
function rawTiles(type: SquadType, f: Formation): [number, number] {
  const n = type === 'lord' ? 1 : squadSizeAt(type, MAX_SQUAD_LEVEL);
  const radius = type === 'lord' ? 65 : UNITS[type].radius;
  const g = formationGrid(n, f);
  const spacing = radius * 2 + 50;
  const t = (k: number) => Math.max(1, Math.ceil(((k - 1) * spacing + 2 * radius) / DEPLOY_TILE));
  return [t(g.cols), t(g.rows)];
}
/** The tiles a squad of `type` takes in `formation` (deep when absent, and always for a squad without the choice). */
export function squadTiles(type: SquadType, formation?: Formation): Tiles {
  const f: Formation = formation === 'wide' && hasFormation(type) ? 'wide' : 'deep';
  const key = type + f;
  let t = tileCache.get(key);
  if (!t) {
    const wide = hasFormation(type) ? rawTiles(type, 'wide') : rawTiles(type, 'deep');
    const deep = rawTiles(type, 'deep');
    // Match odd/even sizes (the smaller grows by one), so a change of formation never moves the centre.
    for (const i of [0, 1]) if ((wide[i] - deep[i]) % 2) { if (wide[i] < deep[i]) wide[i]++; else deep[i]++; }
    tileCache.set(type + 'wide', { w: wide[0], h: wide[1] });
    tileCache.set(type + 'deep', { w: deep[0], h: deep[1] });
    t = tileCache.get(key)!;
  }
  return t;
}
/** Half the extent (cm) of a squad's rectangle across (x) and along (y) the field. */
export function squadHalf(type: SquadType, formation?: Formation): [number, number] {
  const t = squadTiles(type, formation);
  return [(t.w * DEPLOY_TILE) / 2, (t.h * DEPLOY_TILE) / 2];
}
/** A point in `seat`'s own frame (seat 0's coordinates). Its own inverse. */
export function ownFrame(seat: Seat, p: Vec2): Vec2 {
  return seat === 0 ? [p[0], p[1]] : mirrorPos(p);
}
/** Is `pos` a legal centre for a `type` squad of `seat` in `formation`: its rectangle on whole tiles, inside the grid? */
export function onDeployGrid(seat: Seat, type: SquadType, formation: Formation | undefined, pos: Vec2): boolean {
  if (!Array.isArray(pos) || !Number.isInteger(pos[0]) || !Number.isInteger(pos[1])) return false;
  const [x, y] = ownFrame(seat, pos);
  const [hw, hh] = squadHalf(type, formation);
  const g = DEPLOY_GRID;
  return x - hw >= g.x0 && x + hw <= g.x1 && y - hh >= g.y0 && y + hh <= g.y1 && (x - hw - g.x0) % DEPLOY_TILE === 0 && (y - hh - g.y0) % DEPLOY_TILE === 0;
}
/** Is a `type` squad's rectangle at `pos` (aligned or not) inside `seat`'s deploy grid? */
function insideGrid(seat: Seat, type: SquadType, formation: Formation | undefined, pos: Vec2): boolean {
  const [x, y] = ownFrame(seat, pos);
  const [hw, hh] = squadHalf(type, formation);
  const g = DEPLOY_GRID;
  return x - hw >= g.x0 && x + hw <= g.x1 && y - hh >= g.y0 && y + hh <= g.y1;
}
/** The legal centre nearest `p` for a `type` squad of `seat` (on the grid, inside it; overlap not checked). */
export function snapToGrid(seat: Seat, type: SquadType, formation: Formation | undefined, p: Vec2): Vec2 {
  const [x, y] = ownFrame(seat, p);
  const t = squadTiles(type, formation);
  const g = DEPLOY_GRID;
  const one = (v: number, lo: number, n: number, span: number) => {
    const k = Math.min(n - span, Math.max(0, Math.round((v - lo - (span * DEPLOY_TILE) / 2) / DEPLOY_TILE)));
    return lo + k * DEPLOY_TILE + (span * DEPLOY_TILE) / 2;
  };
  return ownFrame(seat, [one(x, g.x0, GRID_COLS, t.w), one(y, g.y0, GRID_ROWS, t.h)]);
}

/**
 * The larger half-extent (cm) of a squad's rectangle in either formation: a rough radius for the bots' layouts and
 * the client's spacing. Legality is the rectangles (overlappingSquad), not this.
 */
export function squadFootprint(type: SquadType): number {
  const a = squadHalf(type, 'wide'), b = squadHalf(type, 'deep');
  return Math.max(a[0], a[1], b[0], b[1]);
}

/**
 * The squad of `squads` (other than `ignoreId`) whose rectangle a `type` squad at `pos` in `formation` would overlap,
 * if any. Rectangles that only touch along an edge do not overlap.
 */
export function overlappingSquad(squads: readonly Squad[], type: SquadType, pos: Vec2, ignoreId = -1, formation?: Formation): Squad | null {
  const [hw, hh] = squadHalf(type, formation);
  for (const q of squads) {
    if (q.id === ignoreId) continue;
    const [qw, qh] = squadHalf(q.type, q.formation);
    if (Math.abs(q.pos[0] - pos[0]) < hw + qw && Math.abs(q.pos[1] - pos[1]) < hh + qh) return q;
  }
  return null;
}

/**
 * The legal spot nearest `want` for a `type` squad of `seat` in `formation` (on the deploy grid, overlapping nothing).
 * Null if no spot is left. Deterministic, and the same for both seats in their own frames.
 */
export function freeSpotNear(squads: readonly Squad[], seat: Seat, type: SquadType, want: Vec2, ignoreId = -1, formation?: Formation): Vec2 | null {
  const t = squadTiles(type, formation);
  const g = DEPLOY_GRID;
  const [wx, wy] = ownFrame(seat, want);
  let best: Vec2 | null = null;
  let bd = Infinity;
  for (let r = 0; r + t.h <= GRID_ROWS; r++) {
    const y = g.y0 + r * DEPLOY_TILE + (t.h * DEPLOY_TILE) / 2;
    for (let c = 0; c + t.w <= GRID_COLS; c++) {
      const x = g.x0 + c * DEPLOY_TILE + (t.w * DEPLOY_TILE) / 2;
      const d = (x - wx) * (x - wx) + (y - wy) * (y - wy);
      // nearest first; ties go to the lower row, then the lower column (own frame), so both seats agree
      if (d >= bd) continue;
      const p = ownFrame(seat, [x, y]);
      if (overlappingSquad(squads, type, p, ignoreId, formation)) continue;
      best = p;
      bd = d;
    }
  }
  return best;
}

export function newMatch(seed: number, lords: [LordId, LordId] | null): MatchState {
  const s: MatchState = {
    v: 2, seed: seed >>> 0, round: 0, phase: 'lordPick', players: [newPlayer(0), newPlayer(1)], terrain: genTerrain(seed >>> 0),
    winner: null, history: [], nextId: 1,
  };
  if (lords) {
    setLord(s, 0, lords[0]);
    setLord(s, 1, lords[1]);
    startMatch(s);
  }
  return s;
}

function setLord(s: MatchState, seat: Seat, lord: LordId): void {
  const p = s.players[seat];
  p.lord = lord;
  p.faction = LORDS[lord].faction;
  if (lord === 'warden' || lord === 'ossuary') { p.keepMax = KEEP_HP + (lord === 'warden' ? WARDEN_KEEP_BONUS : OSSUARY_KEEP_BONUS); p.keepHp = p.keepMax; }
  // on the grid: a Lord takes one tile, the one just left of the centre line in his own frame
  const pos: Vec2 = seat === 0 ? [3900, 1300] : mirrorPos([3900, 1300]);
  p.squads = [{ id: s.nextId++, owner: seat, type: 'lord', level: 1, pos, items: { weapon: null, armor: null, relic: null }, deployedRound: 0, spent: 0 }];
}

function startMatch(s: MatchState): void {
  s.round = 1;
  s.phase = 'planning';
  for (const p of s.players) {
    const L = LORDS[p.lord!];
    p.unlocked = [...L.signature];
    p.gold = START_GOLD;
    // No random draft: like every round, round 1 is a free choice of one unit, here from the faction's basic units.
    p.draftOptions = unlockOptions(p, 1);
    p.draftPicks = FIRST_UNLOCKS;
    p.deploysUsed = 0;
    p.deployLimit = deployLimitFor(p, 0);
  }
}

/** Unit types unlocked in round 1 (any one of the basic pool) on top of the Lord's two signature units; every later round unlocks one more. */
export const FIRST_UNLOCKS = 1;

/**
 * The units `p` may unlock in `round`: every locked unit of the player's FACTION whose time has come (round 1: the
 * faction's basic units; later: every unit whose minRound has come). The same rule for both players; the list
 * depends only on the faction and on what is already unlocked. (`faction` defaults to the Kingdom for old callers.)
 */
export function unlockOptions(p: Pick<PlayerState, 'unlocked'> & { faction?: FactionId | null }, round: number): UnitType[] {
  const F = FACTIONS[p.faction ?? 'kingdom'];
  const pool = round <= 1 ? F.basic : F.units;
  return pool.filter((u) => !p.unlocked.includes(u) && UNITS[u].minRound <= round);
}

function deployLimitFor(p: PlayerState, commandBonus: number): number {
  return DEPLOY_BUDGET + DEPLOY_BONUS * ((p.lord === 'marshal' ? 1 : 0) + commandBonus);
}

/** Each round a player may unlock any ONE locked unit whose minRound has come: a free choice, nothing is rolled. */
function rollDraft(s: MatchState, p: PlayerState): void {
  p.draftOptions = unlockOptions(p, s.round);
  p.draftPicks = p.draftOptions.length ? 1 : 0;
}

function resolveDraft(p: PlayerState): void {
  while (p.draftPicks > 0 && p.draftOptions.length) {
    p.unlocked.push(p.draftOptions.shift()!);
    p.draftPicks--;
  }
  p.draftOptions = [];
  p.draftPicks = 0;
}

const err = (error: string): IntentResult => ({ ok: false, error });
const OK: IntentResult = { ok: true };

function findItem(p: PlayerState, id: number): { item: Item; squad: Squad | null } | null {
  const st = p.stash.find((i) => i.id === id);
  if (st) return { item: st, squad: null };
  for (const sq of p.squads) {
    for (const slot of ['weapon', 'armor', 'relic'] as Slot[]) {
      const it = sq.items[slot];
      if (it && it.id === id) return { item: it, squad: sq };
    }
  }
  return null;
}

export function slotOpen(sq: Squad, slot: Slot): boolean {
  return sq.type === 'lord' || sq.level >= SLOT_UNLOCK_LEVEL[slot];
}

/**
 * Slots this player can fill right now: some squad (or the Lord) has the slot open and empty, more such
 * empty slots than stash items already waiting for them. (Informational: offers no longer depend on it.)
 */
export function usableSlots(p: PlayerState): Slot[] {
  const out: Slot[] = [];
  for (const slot of ['weapon', 'armor', 'relic'] as Slot[]) {
    let free = 0;
    for (const q of p.squads) if (slotOpen(q, slot) && !q.items[slot]) free++;
    for (const it of p.stash) if (it.slot === slot) free--;
    if (free > 0) out.push(slot);
  }
  return out;
}

/** The unit classes in a player's army (Lord included). (Informational: offers no longer depend on it.) */
export function armyClasses(p: PlayerState): UnitClass[] {
  const out: UnitClass[] = [];
  for (const q of p.squads) for (const c of classesOf(q.type, p.lord)) if (!out.includes(c)) out.push(c);
  return out;
}

/**
 * `seat` gives up: the match ends at once and the other seat wins (overReason 'concede'). Allowed in any phase
 * once both Lords are picked or not; refused only when the match is already over.
 */
export function concede(s: MatchState, seat: Seat): IntentResult {
  if (seat !== 0 && seat !== 1) return err('bad seat');
  if (s.phase === 'over') return err('match is over');
  s.phase = 'over';
  s.winner = (1 - seat) as Seat;
  s.overReason = 'concede';
  for (const p of s.players) { p.ready = false; p.lootOffer = null; }
  return OK;
}

const validFormation = (f: unknown): boolean => f === undefined || f === 'wide' || f === 'deep';
export const OVERLAP_ERROR = 'overlaps another squad: each squad needs its own tiles';

/** Validate and apply one intent for `seat`. Mutates `s` only when the result is ok. */
export function applyIntent(s: MatchState, seat: Seat, intent: Intent): IntentResult {
  if (seat !== 0 && seat !== 1) return err('bad seat');
  if (!intent || typeof intent !== 'object') return err('bad intent');
  const p = s.players[seat];
  if (s.phase === 'over') return err('match is over');
  if (intent.t === 'pickFaction') {
    if (s.phase !== 'lordPick') return err('not picking lords');
    if (!FACTION_IDS.includes(intent.faction)) return err('unknown faction');
    if (p.lord) return err('lord already picked');
    p.faction = intent.faction;
    return OK;
  }
  if (intent.t === 'pickLord') {
    if (s.phase !== 'lordPick') return err('not picking lords');
    if (!LORD_IDS.includes(intent.lord)) return err('unknown lord');
    if (p.lord) return err('lord already picked');
    if (p.faction && LORDS[intent.lord].faction !== p.faction) return err(`${LORDS[intent.lord].title} ${LORDS[intent.lord].name} does not lead ${FACTIONS[p.faction].name}`);
    setLord(s, seat, intent.lord);
    if (s.players.every((q) => q.lord)) startMatch(s);
    return OK;
  }
  if (s.phase !== 'planning') return err('not in planning');
  if (intent.t === 'unready') { p.ready = false; return OK; }
  if (p.ready) return err('already ready');
  switch (intent.t) {
    case 'ready':
      p.ready = true;
      return OK;
    case 'draft': {
      if (p.draftPicks <= 0) return err('no draft pick available');
      const i = p.draftOptions.indexOf(intent.unit);
      if (i < 0) return err('not a draft option');
      p.unlocked.push(intent.unit);
      p.draftOptions.splice(i, 1);
      p.draftPicks--;
      if (p.draftPicks === 0) p.draftOptions = [];
      // The round's unlock is spent: Muster was the other choice.
      p.musterOffer = false;
      return OK;
    }
    case 'muster': {
      if (p.muster) return err('Muster is already called this round');
      if (!p.musterOffer) return err(s.round <= 1 ? 'nothing to muster yet: no squad is locked in round 1' : "Muster is taken instead of the round's unit unlock, and that is already spent");
      if (!p.squads.some((q) => squadLocked(q, s.round))) return err('nothing to muster: no squad of yours is locked');
      p.muster = true;
      p.musterOffer = false;
      p.moveLimit = (p.moveLimit ?? 0) + MUSTER_MOVES;
      p.draftOptions = [];
      p.draftPicks = 0;
      return OK;
    }
    case 'deploy': {
      const def = UNITS[intent.unit];
      if (!def) return err('unknown unit');
      if (!p.unlocked.includes(intent.unit)) return err('unit not unlocked');
      if (p.faction && def.faction !== p.faction) return err('that unit belongs to another faction');
      if (!Array.isArray(intent.pos) || !inDeployZone(seat, intent.pos)) return err('outside deploy zone');
      if (!validFormation(intent.formation)) return err('unknown formation');
      // On the grid: the squad's tiles nearest the spot asked for (clients send grid spots; anything else is snapped).
      const at = snapToGrid(seat, intent.unit, intent.formation, intent.pos);
      if (p.deploysUsed + deployWeight(intent.unit) > p.deployLimit) return err(p.deploysUsed >= p.deployLimit ? 'deployment limit reached' : 'not enough deploy points left for that unit');
      if (p.squads.filter((q) => q.type !== 'lord').length >= ARMY_CAP) return err('army cap reached');
      if (p.gold < def.cost) return err('not enough gold');
      if (overlappingSquad(p.squads, intent.unit, at, -1, intent.formation)) return err(OVERLAP_ERROR);
      p.gold -= def.cost;
      p.deploysUsed += deployWeight(intent.unit);
      const sq: Squad = {
        id: s.nextId++, owner: seat, type: intent.unit, level: 1, pos: at,
        items: { weapon: null, armor: null, relic: null }, deployedRound: s.round, spent: def.cost,
      };
      if (intent.formation === 'wide' && hasFormation(intent.unit)) sq.formation = 'wide';
      p.squads.push(sq);
      return OK;
    }
    case 'formation': {
      const sq = p.squads.find((q) => q.id === intent.squad);
      if (!sq) return err('no such squad');
      if (intent.formation !== 'wide' && intent.formation !== 'deep') return err('unknown formation');
      if (!hasFormation(sq.type)) return err(sq.type === 'lord' ? 'the Lord has no formation' : 'a squad of one or two has no formation');
      // Free, also for a squad locked in place: the centre stays (squadTiles), only the ground it takes changes, and
      // that ground must be clear and inside the grid.
      if (!insideGrid(seat, sq.type, intent.formation, sq.pos)) return err('no room for that formation here: it would leave the deploy grid');
      if (overlappingSquad(p.squads, sq.type, sq.pos, sq.id, intent.formation)) return err('no room for that formation here: it would overlap another squad');
      if (intent.formation === 'wide') sq.formation = 'wide'; else delete sq.formation;
      return OK;
    }
    case 'move': {
      const sq = p.squads.find((q) => q.id === intent.squad);
      if (!sq) return err('no such squad');
      if (!Array.isArray(intent.pos) || !inDeployZone(seat, intent.pos)) return err('outside deploy zone');
      if (intent.formation !== undefined && (!validFormation(intent.formation) || !hasFormation(sq.type))) return err('unknown formation');
      const form = intent.formation ?? sq.formation;
      // A squad asked to stay where it stands stays (even off the grid); anything else goes to the grid spot nearest.
      const same = intent.pos[0] === sq.pos[0] && intent.pos[1] === sq.pos[1];
      const to: Vec2 = same ? [sq.pos[0], sq.pos[1]] : snapToGrid(seat, sq.type, form, intent.pos);
      const stays = to[0] === sq.pos[0] && to[1] === sq.pos[1];
      // Relocation: a squad from an earlier round stays where it is, unless a relocation is left (Muster). Going
      // back to where it stood, or moving a squad that is already relocated again, uses no further relocation.
      if (!stays && squadLocked(sq, s.round)) {
        const home = squadHome(p, sq.id);
        const back = !!home && home[0] === to[0] && home[1] === to[1];
        const away = !!home && (home[0] !== sq.pos[0] || home[1] !== sq.pos[1]);
        if (!back && !away && relocationsLeft(p, s.round) <= 0) return err((p.moveLimit ?? 0) > 0 ? `all ${p.moveLimit} relocations of this round are used: move a squad back to free one` : LOCKED_ERROR);
      }
      if (overlappingSquad(p.squads, sq.type, to, sq.id, form)) return err(OVERLAP_ERROR);
      sq.pos = to;
      if (intent.formation !== undefined) { if (intent.formation === 'wide') sq.formation = 'wide'; else delete sq.formation; }
      return OK;
    }
    case 'stance': {
      const lordSq = p.squads.find((q) => q.type === 'lord');
      if (!lordSq) return err('no Lord');
      if (intent.stance === 'advance') { delete lordSq.stance; return OK; }
      if (intent.stance === 'hold') { lordSq.stance = { t: 'hold' }; return OK; }
      if (intent.stance !== 'follow') return err('unknown stance');
      if (!Number.isInteger(intent.squad)) return err('follow needs a squad');
      const lead = p.squads.find((q) => q.id === intent.squad);
      if (!lead) return err('no such squad');
      if (lead.type === 'lord') return err('the Lord cannot follow himself');
      lordSq.stance = { t: 'follow', squad: lead.id };
      return OK;
    }
    case 'sell': {
      const i = p.squads.findIndex((q) => q.id === intent.squad);
      if (i < 0) return err('no such squad');
      const sq = p.squads[i];
      if (sq.type === 'lord') return err('cannot sell the Lord');
      // A Lord told to follow this squad goes back to advancing.
      for (const q of p.squads) if (q.stance?.t === 'follow' && q.stance.squad === sq.id) delete q.stance;
      p.gold += sellRefund(sq, s.round);
      if (sq.deployedRound === s.round) p.deploysUsed = Math.max(0, p.deploysUsed - deployWeight(sq.type));
      for (const slot of ['weapon', 'armor', 'relic'] as Slot[]) if (sq.items[slot]) p.stash.push(sq.items[slot]!);
      p.squads.splice(i, 1);
      return OK;
    }
    case 'levelUp': {
      const sq = p.squads.find((q) => q.id === intent.squad);
      if (!sq) return err('no such squad');
      if (sq.type === 'lord') return err('the Lord levels from XP');
      if (sq.level >= MAX_SQUAD_LEVEL) return err('max level');
      const cost = levelUpCost(sq.type, sq.level);
      if (p.gold < cost) return err('not enough gold');
      p.gold -= cost;
      sq.spent += cost;
      sq.level++;
      return OK;
    }
    case 'pickLoot': {
      if (!p.lootOffer) return err('no loot to pick');
      if (!Number.isInteger(intent.index) || intent.index < 0 || intent.index >= p.lootOffer.length) return err('bad loot index');
      p.stash.push(p.lootOffer[intent.index]);
      p.lootOffer = null;
      return OK;
    }
    case 'equip':
    case 'moveItem': {
      const found = findItem(p, intent.item);
      if (!found) return err('no such item');
      const sq = p.squads.find((q) => q.id === intent.squad);
      if (!sq) return err('no such squad');
      const slot = found.item.slot;
      if (!slotOpen(sq, slot)) return err(`${slot} slot opens at level ${SLOT_UNLOCK_LEVEL[slot]}`);
      if (found.squad === sq) return OK;
      // Skill items are class-locked: knights do not cast fireballs.
      if (!canEquip(found.item, sq.type, p.lord)) return err(classError(found.item));
      const prev = sq.items[slot];
      // Remove from source.
      if (found.squad) found.squad.items[slot] = null;
      else p.stash.splice(p.stash.indexOf(found.item), 1);
      sq.items[slot] = found.item;
      // Whatever was there goes back where the item came from.
      if (prev) {
        if (found.squad && slotOpen(found.squad, slot) && canEquip(prev, found.squad.type, p.lord)) found.squad.items[slot] = prev;
        else p.stash.push(prev);
      }
      return OK;
    }
    case 'unequip': {
      const found = findItem(p, intent.item);
      if (!found || !found.squad) return err('item is not equipped');
      found.squad.items[found.item.slot] = null;
      p.stash.push(found.item);
      return OK;
    }
  }
  return err('unknown intent');
}

export function allReady(s: MatchState): boolean {
  return s.phase === 'planning' && s.players[0].ready && s.players[1].ready;
}
/** Planning timer expired: lock both players in (pending drafts resolve to their first option). */
export function forceReady(s: MatchState): void {
  if (s.phase !== 'planning') return;
  for (const p of s.players) { resolveDraft(p); p.ready = true; }
}

const clone = <T>(x: T): T => structuredClone(x);

function enemyView(s: MatchState, seat: Seat): EnemyView {
  const e = s.players[seat];
  return {
    seat,
    faction: s.phase === 'lordPick' ? null : e.faction,
    lord: s.phase === 'lordPick' ? null : e.lord,
    keepHp: e.keepHp,
    keepMax: e.keepMax,
    ready: e.ready,
    lastArmy: e.lastArmy ? clone(e.lastArmy) : null,
    lastMoved: [...(e.lastMoved ?? [])],
  };
}

/** Hidden-information view for one seat (null = spectator). Never contains the enemy's current squads, gold, stash or offers. */
export function viewFor(s: MatchState, seat: Seat | null): PlayerView {
  const base: Omit<PlayerView, 'seat' | 'you' | 'enemy'> = { seed: s.seed, round: s.round, phase: s.phase, terrain: clone(s.terrain), winner: s.winner, history: clone(s.history) };
  if (s.overReason) base.overReason = s.overReason;
  if (seat === null) {
    const enemies: [EnemyView, EnemyView] = [enemyView(s, 0), enemyView(s, 1)];
    return { ...base, seat: null, you: null, enemy: enemies[1], enemies };
  }
  return { ...base, seat, you: clone(s.players[seat]), enemy: enemyView(s, (1 - seat) as Seat) };
}

/** Apply a battle result: keep damage, Lord XP, last-army snapshots, loot offers. Phase -> 'results' | 'over'. */
export function applyBattle(s: MatchState, r: BattleResult): void {
  if (s.phase !== 'planning') throw new Error('applyBattle outside planning');
  const before: [number, number] = [s.players[0].keepHp, s.players[1].keepHp];
  for (const seat of [0, 1] as Seat[]) {
    const p = s.players[seat];
    resolveDraft(p);
    p.keepHp = Math.max(0, p.keepHp - r.keepDamage[seat]);
    // The round winner is decided by the battle (on points for timeouts); a draw is nobody's loss.
    p.lostLast = r.winner !== null && r.winner !== seat;
    p.lordXp += r.lordXp[seat];
    const lord = p.squads.find((q) => q.type === 'lord');
    if (lord) lord.level = lordLevelForXp(p.lordXp);
    // Intel for the next planning phase: which squads stand somewhere else than in the battle before.
    const prev = p.lastArmy;
    p.lastMoved = prev ? p.squads.filter((q) => { const o = prev.find((x) => x.id === q.id); return !!o && (o.pos[0] !== q.pos[0] || o.pos[1] !== q.pos[1]); }).map((q) => q.id) : [];
    p.lastArmy = clone(p.squads);
    p.ready = false;
    // A loot offer that was never picked goes to the stash (first option).
    if (p.lootOffer) { p.stash.push(p.lootOffer[0]); p.lootOffer = null; }
  }
  for (const seat of [0, 1] as Seat[]) s.players[seat].comeback = comebackFor();
  s.history.push({
    // Clamped to the life the keep had: overkill is not damage taken.
    round: s.round, winner: r.winner, keepDamage: [Math.min(r.keepDamage[0], before[0]), Math.min(r.keepDamage[1], before[1])],
    survivors: [r.survivors[0].length, r.survivors[1].length], ticks: r.ticks,
    end: r.end ?? (r.timeout ? 'timeout' : r.winner === null ? 'mutualWipe' : 'wipe'), score: r.score ? [r.score[0], r.score[1]] : [0, 0],
    ...(r.helpless ? { helpless: [r.helpless[0], r.helpless[1]] as [boolean, boolean] } : {}),
  });
  const dead0 = s.players[0].keepHp <= 0, dead1 = s.players[1].keepHp <= 0;
  if (dead0 || dead1 || s.round >= MAX_ROUNDS) {
    s.phase = 'over';
    s.overReason = dead0 || dead1 ? 'keep' : 'rounds';
    if (dead0 && dead1) s.winner = before[0] > before[1] ? 0 : before[1] > before[0] ? 1 : 'draw';
    else if (dead0) s.winner = 1;
    else if (dead1) s.winner = 0;
    else s.winner = s.players[0].keepHp > s.players[1].keepHp ? 0 : s.players[1].keepHp > s.players[0].keepHp ? 1 : 'draw';
    return;
  }
  for (const seat of [0, 1] as Seat[]) {
    const p = s.players[seat];
    const n = p.lord === 'skylady' ? 4 : 3;
    // Both players are offered the same items (seeded by the match and the round only).
    p.lootOffer = rollLoot(s.seed, s.round, n, () => s.nextId++);
  }
  s.phase = 'results';
}

/** Results -> next round's planning: the same income for both, the deploy limit, and the round's unlock choice. */
export function nextRound(s: MatchState): void {
  if (s.phase !== 'results') throw new Error('nextRound outside results');
  s.round++;
  s.phase = 'planning';
  for (const p of s.players) {
    resolveDraft(p);
    p.gold += income(s.round);
    let command = 0, march = 0;
    for (const sq of p.squads) { const m = modsOf(sq.items); command += m.command; march += m.march; }
    p.deployLimit = deployLimitFor(p, Math.min(2, command));
    p.deploysUsed = 0;
    p.ready = false;
    rollDraft(s, p);
    // Muster is offered instead of the round's unlock (also once nothing is left to unlock: then it costs nothing).
    p.muster = false;
    p.moveLimit = Math.min(MARCH_CAP, march);
    p.musterOffer = true;
  }
}

/** A round from `seat`'s point of view (spectators: seat 0's). */
export function roundOutcome(r: Pick<RoundSummary, 'winner'>, seat: Seat | null): RoundOutcome {
  if (r.winner === null) return 'draw';
  return r.winner === (seat ?? 0) ? 'won' : 'lost';
}

/**
 * The words for a round result, so the battle banner, results screen and history all say the same thing.
 * `title` is 'Victory' / 'Defeat' / 'Victory on points' / 'Defeat on points' / 'Draw' / 'Stalemate' (a stalemate that
 * one side lost because it could no longer harm the other is a plain 'Victory' / 'Defeat': stalemateField);
 * `detail` explains it from `seat`'s point of view. Spectators (seat null) get seat 0's wording with
 * neutral pronouns; the UI should put player names in itself.
 */
/**
 * Why a stalemate was called, from `seat`'s point of view, as a sentence without the full stop: "The enemy army could
 * no longer harm yours", "Your army could no longer harm the enemy army", "Neither army could harm the other", or
 * "Neither army had landed a blow for a while". `armies` names each seat's army ("the Covenant army"); without it the
 * enemy is "the enemy army" (spectators: "Blue's army" / "Red's army"). Old results without `helpless`: "Neither...".
 */
export function stalemateCause(r: { helpless?: [boolean, boolean] }, seat: Seat | null, armies?: [string, string]): string {
  const me = (seat ?? 0) as Seat, foe = (1 - me) as Seat;
  const h = r.helpless;
  const name = armies ?? (seat === null ? ["Blue's army", "Red's army"] : seat === 0 ? ['your army', 'the enemy army'] : ['the enemy army', 'your army']);
  const cap = (x: string): string => x.charAt(0).toUpperCase() + x.slice(1);
  if (!h || (h[0] && h[1])) return 'Neither army could harm the other';
  if (!h[0] && !h[1]) return 'Neither army had landed a blow for a while';
  const stuck = h[me] ? me : foe, other = (1 - stuck) as Seat;
  // "The Covenant army could no longer harm yours" reads better than "... harm your army"
  return `${cap(name[stuck])} could no longer harm ${seat !== null && other === me ? 'yours' : name[other]}`;
}

/**
 * A stalemate that one side lost because it could no longer harm the other (and so not a points decision): whose the
 * field is, from `seat`'s point of view ("yours" / "theirs"; spectators: "Blue's" / "Red's"). Null for every other
 * ending, including old results in which the helpless side was given the round on points.
 */
export function stalemateField(r: { winner: Seat | null; end?: BattleEnd; helpless?: [boolean, boolean] }, seat: Seat | null): string | null {
  const h = r.helpless;
  if (r.end !== 'stalemate' || !h || h[0] === h[1] || r.winner === null || h[r.winner]) return null;
  if (seat === null) return r.winner === 0 ? "Blue's" : "Red's";
  return r.winner === seat ? 'yours' : 'theirs';
}

export function roundOutcomeText(r: Pick<RoundSummary, 'winner' | 'end' | 'score' | 'helpless'>, seat: Seat | null): { outcome: RoundOutcome; title: string; detail: string } {
  const outcome = roundOutcome(r, seat);
  const me = (seat ?? 0) as Seat, foe = (1 - me) as Seat;
  const sc = r.score ?? [0, 0];
  const mine = seat === null ? "Blue's army" : 'your army', theirs = seat === null ? "Red's army" : 'the enemy';
  const pts = `${sc[me]}% of ${mine} still stands, ${sc[foe]}% of ${theirs}`;
  switch (r.end) {
    case 'mutualWipe':
      return { outcome, title: 'Draw', detail: 'Both armies fell together. Neither keep is harmed.' };
    case 'timeout':
      if (outcome === 'draw') return { outcome, title: 'Draw', detail: `Time ran out with the armies even: ${pts}.` };
      return { outcome, title: outcome === 'won' ? 'Victory on points' : 'Defeat on points', detail: `Time ran out: ${pts}.` };
    case 'stalemate': {
      // One side could no longer harm the other: it lost the field. This is not a points decision.
      const field = stalemateField(r, seat);
      if (field) return { outcome, title: outcome === 'won' ? 'Victory' : 'Defeat', detail: `${stalemateCause(r, seat)}, so the field is ${field}.` };
      if (outcome === 'draw') return { outcome, title: 'Stalemate', detail: `${stalemateCause(r, seat)}, and they stood even: ${pts}.` };
      return { outcome, title: outcome === 'won' ? 'Victory on points' : 'Defeat on points', detail: `${stalemateCause(r, seat)}, so the battle ended early: ${pts}.` };
    }
    default:
      if (outcome === 'draw') return { outcome, title: 'Draw', detail: 'The field falls silent.' };
      return {
        outcome, title: outcome === 'won' ? 'Victory' : 'Defeat',
        detail: seat === null ? `${outcome === 'won' ? "Red's" : "Blue's"} army was routed.` : outcome === 'won' ? 'The enemy army was routed.' : 'Your army was routed.',
      };
  }
}

/** The Lord's stance for the coming battle ('advance' unless he was told otherwise). */
export function lordStance(p: Pick<PlayerState, 'squads'>): LordStance {
  const st = p.squads.find((q) => q.type === 'lord')?.stance;
  if (st?.t === 'follow' && !p.squads.some((q) => q.id === st.squad && q.type !== 'lord')) return { t: 'advance' };
  return st ?? { t: 'advance' };
}

/** Mirror a squad list to the other seat (tests, bots). */
export function mirrorSquads(squads: Squad[], to: Seat): Squad[] {
  return squads.map((q) => ({ ...clone(q), owner: to, pos: mirrorPos(q.pos) }));
}
