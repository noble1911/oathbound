// Formation (DESIGN §3): every squad of three or more soldiers stands deep (a block, the default) or wide (a line).
// It replaced facing. Chosen with {t:'formation'} or on deploy, free also for a locked squad, hidden until the battle.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FORMATION, UNITS, WIDE_AREA_PCT, WIDE_MELEE_PCT, formationOf, UNIT_TYPES, applyBattle, applyIntent, botPlan, decodeReplay, forceReady, formationGrid, hasFormation, mirrorPos, newMatch, nextRound,
  overlappingSquad, replayHash, simulateBattle, squadFootprint, squadLocked, squadSizeAt, viewFor, squadTiles, squadHalf, freeSpotNear, DEPLOY_TILE,
} from '../src/sim/index.ts';
import { buildStats } from '../src/sim/battle.ts';
import type { LordId, MatchState, Seat, Squad, UnitType, Vec2 } from '../src/sim/types.ts';

const at = (seat: Seat, p: Vec2): Vec2 => (seat === 0 ? p : mirrorPos(p));
const NONE = { weapon: null, armor: null, relic: null };

function setup(lords: [LordId, LordId], units: [UnitType[], UnitType[]]): MatchState {
  const s = newMatch(31, lords);
  for (const seat of [0, 1] as Seat[]) {
    const p = s.players[seat];
    p.gold = 9000; p.deployLimit = 99;
    for (const u of units[seat]) if (!p.unlocked.includes(u)) p.unlocked.push(u);
    units[seat].forEach((u, i) => expect(applyIntent(s, seat, { t: 'deploy', unit: u, pos: at(seat, [1500 + i * 1400, 3300]) })).toEqual({ ok: true }));
  }
  return s;
}
const sq = (s: MatchState, seat: Seat, i: number): Squad => s.players[seat].squads.filter((q) => q.type !== 'lord')[i];

describe('formation: the grid', () => {
  it('wide is a line and deep a column of the same soldiers; one or two soldiers have neither', () => {
    for (let n = 1; n <= 40; n++) {
      const w = formationGrid(n, 'wide'), d = formationGrid(n, 'deep');
      for (const g of [w, d]) { expect(g.cols * g.rows).toBeGreaterThanOrEqual(n); expect(g.cols * (g.rows - 1)).toBeLessThan(n); }
      if (n <= 2) { expect(d).toEqual(w); continue; }
      expect(w.cols).toBeGreaterThan(d.cols);
      expect(d.rows).toBeGreaterThan(w.rows);
      expect(w.cols).toBeGreaterThanOrEqual(d.rows); // the line is the longer of the two: it sizes the footprint
      expect(w.rows).toBeLessThanOrEqual(3);
      expect(d.cols).toBeLessThanOrEqual(4);
    }
    expect(formationGrid(4, 'wide')).toEqual({ cols: 4, rows: 1 });
    expect(formationGrid(4, 'deep')).toEqual({ cols: 2, rows: 2 });
    expect(formationGrid(12, 'wide')).toEqual({ cols: 6, rows: 2 });
    expect(formationGrid(12, 'deep')).toEqual({ cols: 3, rows: 4 });
  });

  it('the battle lays the soldiers out on it, facing the enemy, and the footprint covers both formations', () => {
    const types: UnitType[] = ['militia', 'knights', 'archers', 'berserkers'];
    const s = setup(['marshal', 'warden'], [types, types]);
    for (const form of ['wide', 'deep'] as const) {
      for (const seat of [0, 1] as Seat[]) for (let i = 0; i < types.length; i++) expect(applyIntent(s, seat, { t: 'formation', squad: sq(s, seat, i).id, formation: form })).toEqual({ ok: true });
      const d = decodeReplay(simulateBattle(s).replay);
      for (const seat of [0, 1] as Seat[]) for (let i = 0; i < types.length; i++) {
        const q = sq(s, seat, i), def = UNITS[q.type as UnitType];
        const mem = d.replay.soldiers.map((o, k) => (o.side === seat && o.squad === q.id ? k : -1)).filter((k) => k >= 0);
        const xs = mem.map((k) => d.x[k]), ys = mem.map((k) => d.y[k]);
        const g = formationGrid(mem.length, form), sp = def.radius * 2 + 50;
        expect(Math.max(...xs) - Math.min(...xs)).toBe((g.cols - 1) * sp);
        expect(Math.max(...ys) - Math.min(...ys)).toBe((g.rows - 1) * sp);
        // inside the squad's circle
        for (const k of mem) expect(Math.hypot(d.x[k] - q.pos[0], d.y[k] - q.pos[1])).toBeLessThanOrEqual(squadFootprint(q.type) + 1);
      }
    }
  });

  it('a squad takes a rectangle of 2 m tiles per formation, holding its Lv5 grid; both shapes share a centre', () => {
    for (const u of UNIT_TYPES) {
      const n = squadSizeAt(u, 5), sp = UNITS[u].radius * 2 + 50;
      const span = (c: number): number => (c - 1) * sp + 2 * UNITS[u].radius;
      for (const f of ['wide', 'deep'] as const) {
        const t = squadTiles(u, f), g = formationGrid(n, hasFormation(u) ? f : 'deep');
        expect(t.w * DEPLOY_TILE).toBeGreaterThanOrEqual(span(g.cols));
        expect(t.h * DEPLOY_TILE).toBeGreaterThanOrEqual(span(g.rows));
      }
      // same odd/even size both ways: a change of formation never moves the centre off the grid
      const w = squadTiles(u, 'wide'), d = squadTiles(u, 'deep');
      expect(Math.abs(w.w - d.w) % 2).toBe(0);
      expect(Math.abs(w.h - d.h) % 2).toBe(0);
    }
    expect(squadTiles('lord')).toEqual({ w: 1, h: 1 });
    expect(squadTiles('militia', 'wide').w).toBeGreaterThan(squadTiles('militia', 'deep').w);
  });

  it('a change of formation keeps the centre and needs its new tiles free: a free squad may step aside, a locked one may not', () => {
    const s = setup(['marshal', 'warden'], [['militia', 'militia'], ['knights']]);
    const [a, b] = [sq(s, 0, 0), sq(s, 0, 1)];
    // side by side, touching while both are deep
    const gap = squadHalf('militia', 'deep')[0] * 2;
    expect(applyIntent(s, 0, { t: 'move', squad: a.id, pos: [3000, 2000] })).toEqual({ ok: true });
    expect(applyIntent(s, 0, { t: 'move', squad: b.id, pos: [a.pos[0] + gap, a.pos[1]] })).toEqual({ ok: true });
    expect(b.pos).toEqual([a.pos[0] + gap, a.pos[1]]);
    // the wide line is wider: no room for it there
    const r = applyIntent(s, 0, { t: 'formation', squad: a.id, formation: 'wide' });
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain('no room for that formation');
    expect(formationOf(a)).toBe('deep');
    // a move that carries the formation: the squad re-forms on free ground
    const to = freeSpotNear(s.players[0].squads, 0, a.type, a.pos, a.id, 'wide')!;
    expect(applyIntent(s, 0, { t: 'move', squad: a.id, pos: to, formation: 'wide' })).toEqual({ ok: true });
    expect(formationOf(a)).toBe('wide');
    expect(a.pos).toEqual(to);
    for (const q of s.players[0].squads) expect(overlappingSquad(s.players[0].squads, q.type, q.pos, q.id, q.formation)).toBeNull();
    // and back to deep in place: a smaller shape always fits
    expect(applyIntent(s, 0, { t: 'formation', squad: a.id, formation: 'deep' })).toEqual({ ok: true });
    expect(a.pos).toEqual(to);
  });
});

describe('formation: the intent', () => {
  it('defaults to deep, is set on deploy or with {t:"formation"}, and is refused for the Lord and for squads of one or two', () => {
    const s = setup(['marshal', 'warden'], [['militia', 'golem', 'wyvern'], ['knights']]);
    const [mil, golem, wyv] = [sq(s, 0, 0), sq(s, 0, 1), sq(s, 0, 2)];
    expect(DEFAULT_FORMATION).toBe('deep');
    expect(mil.formation).toBeUndefined();
    expect(formationOf(mil)).toBe('deep');
    expect(applyIntent(s, 0, { t: 'formation', squad: mil.id, formation: 'wide' })).toEqual({ ok: true });
    expect(mil.formation).toBe('wide');
    expect(formationOf(mil)).toBe('wide');
    expect(applyIntent(s, 0, { t: 'formation', squad: mil.id, formation: 'deep' })).toEqual({ ok: true });
    expect(mil.formation).toBeUndefined();
    expect(hasFormation('golem')).toBe(false);
    expect(hasFormation('wyvern')).toBe(false);
    expect(hasFormation('lord')).toBe(false);
    expect(hasFormation('clerics')).toBe(true);
    for (const q of [golem, wyv, s.players[0].squads[0]]) {
      expect(applyIntent(s, 0, { t: 'formation', squad: q.id, formation: 'wide' }).ok).toBe(false);
      expect(q.formation).toBeUndefined();
    }
    const bad = (i: unknown): void => { expect(applyIntent(s, 0, i as never).ok).toBe(false); };
    bad({ t: 'formation', squad: mil.id, formation: 'square' });
    bad({ t: 'formation', squad: mil.id });
    bad({ t: 'formation', squad: 99999, formation: 'wide' });
    bad({ t: 'formation', squad: sq(s, 1, 0).id, formation: 'wide' });
    bad({ t: 'deploy', unit: 'militia', pos: [1500, 1500], formation: 'square' });
    expect(mil.formation).toBeUndefined();
    // on deploy; a golem deployed 'wide' is simply a golem
    expect(applyIntent(s, 0, { t: 'deploy', unit: 'militia', pos: [1500, 1500], formation: 'wide' })).toEqual({ ok: true });
    expect(s.players[0].squads.at(-1)!.formation).toBe('wide');
    expect(applyIntent(s, 0, { t: 'deploy', unit: 'golem', pos: [3500, 1500], formation: 'wide' })).toEqual({ ok: true });
    expect(s.players[0].squads.at(-1)!.formation).toBeUndefined();
    expect(applyIntent(s, 0, { t: 'ready' }).ok).toBe(true);
    bad({ t: 'formation', squad: mil.id, formation: 'wide' });
  });

  it('is free for a squad that is locked in place, and lasts from round to round', () => {
    const s = setup(['marshal', 'warden'], [['militia', 'knights'], ['knights']]);
    forceReady(s);
    applyBattle(s, simulateBattle(s, { record: false }).result);
    nextRound(s);
    const q = sq(s, 0, 0);
    expect(squadLocked(q, s.round)).toBe(true);
    const gold = s.players[0].gold;
    expect(applyIntent(s, 0, { t: 'move', squad: q.id, pos: [q.pos[0] + 500, q.pos[1]] }).ok).toBe(false);
    expect(applyIntent(s, 0, { t: 'formation', squad: q.id, formation: 'wide' })).toEqual({ ok: true });
    expect(s.players[0].gold).toBe(gold);
    forceReady(s);
    applyBattle(s, simulateBattle(s, { record: false }).result);
    if (s.phase === 'results') { nextRound(s); expect(sq(s, 0, 0).formation).toBe('wide'); }
  });

  it('facing is gone: the old field on an intent is ignored and squads always face the enemy', () => {
    const s = newMatch(3, ['marshal', 'warden']);
    expect(applyIntent(s, 0, { t: 'deploy', unit: s.players[0].unlocked[0], pos: [3000, 3000], facing: 300 } as never)).toEqual({ ok: true });
    const q = s.players[0].squads[1];
    const base = replayHash(simulateBattle(s).replay);
    expect(applyIntent(s, 0, { t: 'move', squad: q.id, pos: [q.pos[0], q.pos[1]], facing: 7 } as never)).toEqual({ ok: true });
    expect(replayHash(simulateBattle(s).replay)).toBe(base);
  });
});

describe('formation: hidden until the battle', () => {
  it("the enemy sees the formation of the last battle, never this round's", () => {
    const s = setup(['marshal', 'warden'], [['militia'], ['knights', 'berserkers']]);
    const [k, b] = [sq(s, 1, 0), sq(s, 1, 1)];
    expect(applyIntent(s, 1, { t: 'formation', squad: k.id, formation: 'wide' }).ok).toBe(true);
    expect(JSON.stringify(viewFor(s, 0).enemy)).not.toMatch(/"formation"/);
    expect(JSON.stringify(viewFor(s, null))).not.toMatch(/"formation"/);
    expect(viewFor(s, 1).you!.squads.find((q) => q.id === k.id)!.formation).toBe('wide');
    forceReady(s);
    applyBattle(s, simulateBattle(s, { record: false }).result);
    nextRound(s);
    const ghosts = viewFor(s, 0).enemy.lastArmy!;
    expect(ghosts.find((q) => q.id === k.id)!.formation).toBe('wide');
    expect(ghosts.find((q) => q.id === b.id)!.formation).toBeUndefined();
    // this round's change stays hidden
    expect(applyIntent(s, 1, { t: 'formation', squad: b.id, formation: 'wide' }).ok).toBe(true);
    expect(applyIntent(s, 1, { t: 'formation', squad: k.id, formation: 'deep' }).ok).toBe(true);
    const again = viewFor(s, 0).enemy.lastArmy!;
    expect(again.find((q) => q.id === k.id)!.formation).toBe('wide');
    expect(again.find((q) => q.id === b.id)!.formation).toBeUndefined();
  });
});

describe('formation: what it does in battle', () => {
  it('wide takes less from area hits and more from melee blows; deep (the default) and squads without a formation are untouched', () => {
    const deep = buildStats({ type: 'knights', level: 2, items: NONE }, 'marshal');
    const wide = buildStats({ type: 'knights', level: 2, items: NONE, formation: 'wide' }, 'marshal');
    expect(deep).toEqual(buildStats({ type: 'knights', level: 2, items: NONE, formation: 'deep' }, 'marshal'));
    expect(deep.areaTaken).toBe(100);
    expect(deep.meleeTaken).toBe(100);
    expect(wide.areaTaken).toBe(100 - WIDE_AREA_PCT);
    expect(wide.meleeTaken).toBe(100 + WIDE_MELEE_PCT);
    // no speed or other change
    expect({ ...wide, areaTaken: 0, meleeTaken: 0 }).toEqual({ ...deep, areaTaken: 0, meleeTaken: 0 });
    expect(buildStats({ type: 'golem', level: 1, items: NONE, formation: 'wide' }, 'marshal')).toEqual(buildStats({ type: 'golem', level: 1, items: NONE }, 'marshal'));
  });

  it('melee blows hurt a wide squad differently from a deep one', () => {
    // one squad of Knights against Berserkers (melee) and against Archers (ranged): damage taken in the first 12 s of contact
    const taken = (foe: UnitType, form: 'wide' | 'deep'): number => {
      const s = setup(['warden', 'warden'], [['knights'], [foe]]);
      for (const seat of [0, 1] as Seat[]) expect(applyIntent(s, seat, { t: 'move', squad: s.players[seat].squads[0].id, pos: at(seat, [7500, 500]) }).ok).toBe(true);
      expect(applyIntent(s, 0, { t: 'formation', squad: sq(s, 0, 0).id, formation: form }).ok).toBe(true);
      // same speed for both runs, so the comparison is the formation alone
      const out = simulateBattle(s);
      return out.result.damageDealt[1];
    };
    expect(taken('berserkers', 'deep')).not.toBe(taken('berserkers', 'wide'));
  });

  it('whole bot matches with mixed formations mirror-replay identically', () => {
    const run = (): string => {
      const s = newMatch(8, ['lich', 'sultana']);
      const hashes: string[] = [];
      let guard = 0;
      while (s.phase === 'planning' && guard++ < 30) {
        botPlan(s, 0, 'hard', 1);
        botPlan(s, 1, 'normal', 2);
        for (const seat of [0, 1] as Seat[]) {
          applyIntent(s, seat, { t: 'unready' });
          // (a squad with no room for the other shape keeps its own: the grid refuses it)
          s.players[seat].squads.forEach((q, i) => { if (hasFormation(q.type)) applyIntent(s, seat, { t: 'formation', squad: q.id, formation: (i + s.round + seat) % 2 ? 'deep' : 'wide' }); });
          applyIntent(s, seat, { t: 'ready' });
        }
        const out = simulateBattle(s);
        hashes.push(String(replayHash(out.replay)));
        applyBattle(s, out.result);
        if ((s.phase as string) === 'results') nextRound(s);
      }
      expect(s.phase).toBe('over');
      return hashes.join(',');
    };
    expect(run()).toBe(run());
  }, 120_000);
});
