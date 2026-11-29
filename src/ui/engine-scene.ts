// SceneAdapter on the render agent's engine (src/render/index.ts: BattleView). The screens keep
// talking to SceneAdapter; this file is the whole mapping:
//   planning   → setPlanning (deploy zone + grid while placing), showArmy (army + ghostOwners +
//                the deploy preview as one more squad, highlight 'selected' / 'invalid'),
//                highlightSquads, pickGround / pickSquad, fieldToScreen, camera.claimPointer
//   battle     → playBattle(replaySource(decoded)) with onEvent / onEnd; speed and seek on the playback
//   camera     → rts / director / free / orbit; onUserControl / onReturnToDirector → onCameraMode
//   power      → setBatterySaver / setFpsCap; framesDrawn = engine.frames
// The attack-range ring is drawn here (a flat ring in the engine's scene); the engine has none.
//
// Viewer-relative sides: the engine paints seat 0 blue and seat 1 red. A seat-1 viewer therefore
// gets the match rotated half a turn with the owners swapped (src/ui/flip.ts; the field is its own
// mirror), so "my army is blue and at the bottom" holds for both seats. Everything crossing this
// seam is mapped (`in*` towards the engine, `out*` back); the screens only ever see sim coordinates.
import * as THREE from 'three';
import type { DecodedReplay, FactionId, Formation, ReplayEvent, Seat, SkillEvent, Terrain, Vec2 } from '../sim/types.ts';
import { sampleReplay, makeTransforms } from '../sim/index.ts';
import { BattleView, replaySource, type ArmySquad } from '../render/index.ts';
import type { BackdropHandle, BackdropOptions, CameraMode, PlaybackHandle, PreviewSpec, QualityChoice, RangeSpec, SceneAdapter, SceneMode, ScreenPoint, SquadVisual, StanceSpec, TagBadge, TimingSpec } from './scene-adapter.ts';
import { squadTiles, DEPLOY_TILE } from '../sim/match.ts';
import { PlanOverlay } from './plan-overlay.ts';
import { flipPos, flippedSource } from './flip.ts';

const PREVIEW_ID = -77;
/** Menu backdrops (the results orbit) draw at most this often. */
const BACKDROP_FPS = 10;
/** Seconds the results / match-over screens keep the full frame rate while they come up (their CSS entrance). */
const RESULTS_ENTRANCE = 3;

export class EngineScene implements SceneAdapter {
  readonly kind = 'engine' as const;
  readonly view: BattleView;
  readonly canvas: HTMLCanvasElement;
  onCameraMode: ((m: CameraMode) => void) | null = null;
  /** The viewer's seat (null = spectator, shown as seat 0). */
  private seat: Seat = 0;
  /** Seat-1 viewer: the engine sees everything rotated half a turn. */
  private flip = false;
  private spectator = false;
  private mode: SceneMode = 'title';
  private terrainSeed = -1;
  /** Each sim seat's faction (its Keep and arrow towers). */
  private factions: [FactionId, FactionId] = ['kingdom', 'kingdom'];
  private army: SquadVisual[] = [];
  private ghosts: SquadVisual[] | null = null;
  private ghostIds = new Set<number>();
  private preview: PreviewSpec | null = null;
  private hidden: number | null = null;
  private selected: number | null = null;
  /** Several of my squads selected (multi-select): plates marked, footprint rings drawn. */
  private selection: number[] = [];
  private timing: TimingSpec | null = null;
  private aura: RangeSpec | null = null;
  private overlay: PlanOverlay;
  private hovered: number | null = null;
  private zoneSeat: Seat | null = null;
  private ring: THREE.Mesh;
  private minRing: THREE.Mesh;
  private pending = false;
  private batterySaver = false;
  private v3 = new THREE.Vector3();

  constructor(host: HTMLElement) {
    // no `quality` here: the engine restores the stored tier (the settings popover's choice)
    this.view = new BattleView(host, { idleFps: 0, artManifest: 'models/v2/manifest.json', seat: 0 });
    this.canvas = this.view.engine.canvas;
    this.batterySaver = !!this.view.stats.batterySaver;
    const mk = (color: string, inner: number) => {
      const g = new THREE.RingGeometry(inner, 1, 96);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7, depthWrite: false, depthTest: false }));
      m.renderOrder = 10;
      m.visible = false;
      this.view.engine.scene.add(m);
      return m;
    };
    this.ring = mk('#ffd77a', 0.985);
    this.minRing = mk('#ff6a5a', 0.975);
    this.overlay = new PlanOverlay(this.view.engine.scene, (x, z) => this.view.field.heightAt(x, z));
    this.view.camera.onUserControl = () => this.mode === 'battle' && this.onCameraMode?.('free');
    this.view.camera.onReturnToDirector = () => this.mode === 'battle' && this.onCameraMode?.('director');
  }

  get framesDrawn(): number {
    return this.view.engine.frames;
  }

  // ---------------------------------------------------------------- viewer-relative mapping

  private inPos(p: Vec2): Vec2 {
    return this.flip ? flipPos(p) : p;
  }
  private inSeat(s: Seat): Seat {
    return this.flip ? ((1 - s) as Seat) : s;
  }

  // ---------------------------------------------------------------- the battle behind the title

  private backdrop: BackdropHandle | null = null;

  playBackdrop(d: DecodedReplay, o: BackdropOptions): BackdropHandle {
    this.backdrop?.stop();
    const v = this.view;
    // cheap whatever the settings say: a fixed tier, a reduced drawing buffer and a frame cap
    v.engine.setOverride({ tier: o.tier, renderScale: o.scale, maxFps: o.fps });
    this.setRange(null);
    this.overlay.setRings([]);
    v.setTerrain(d.replay.terrain);
    this.terrainSeed = -1; // the match's own terrain is applied again afterwards
    v.setKeepFactions(o.factions);
    v.setSquadPlates(false);
    const pb = v.playBattle(replaySource(d, sampleReplay, makeTransforms), { onEnd: o.onEnd, damageNumbers: 'off', director: true, ghosts: false });
    pb.damageNumbers = 'off';
    pb.playing = false;
    v.director.style = 'cinematic';
    v.director.cineSide = o.side;
    const rest = v.camera.smoothing;
    let live = true;
    const h: BackdropHandle = {
      get playing() { return live && pb.playing && !pb.ended; },
      set playing(on: boolean) {
        if (!live) return;
        // moving: a slow rig (no cuts, long glides). Stopping: it comes to rest quickly, then nothing is drawn
        v.camera.smoothing = on ? 1.2 : rest;
        pb.playing = on;
        v.engine.wake();
      },
      get timeMs() { return pb.timeMs; },
      get durationMs() { return pb.durationMs; },
      loaded: () => v.units.artPending === 0,
      frameAt: (ms) => {
        if (!live) return;
        pb.seek(ms);
        pb.refresh();
        v.director.pose();
        v.engine.wake();
      },
      still: () => (live ? v.engine.snapshot() : Promise.resolve(null)),
      setInsets: (i) => live && v.engine.setInsets(i),
      stop: () => {
        if (!live) return;
        live = false;
        this.backdrop = null;
        v.stopBattle();
        v.director.style = 'match';
        v.camera.smoothing = rest;
        v.setSquadPlates(true);
        for (const s of [0, 1] as const) v.field.keep(s).setStage(0);
        v.engine.setInsets({});
        v.engine.setOverride(null);
        this.syncFactions();
        // straight back to the home view: no glide is drawn behind the screen that comes next
        v.setCameraMode('rts');
        v.camera.home(v.seat);
        v.camera.snap();
        this.rebuild();
      },
    };
    this.backdrop = h;
    return h;
  }

  setMode(m: SceneMode): void {
    const was = this.mode;
    this.mode = m;
    if (m !== 'title') this.backdrop?.stop();
    const eng = this.view.engine as unknown as { backdropFps?: number };
    if (m === 'title' || m === 'lobby' || m === 'lordPick') {
      // these screens cover the canvas (or, on the title, the backdrop battle draws itself): nothing else to draw
      this.view.setPlanning({ visible: false });
      if (!this.backdrop) this.view.setCameraMode('rts');
    } else if (m === 'results') {
      // the aftermath turns slowly behind the results card; no motion at all in battery saver
      if (this.batterySaver) this.view.setCameraMode('rts');
      else {
        if ('backdropFps' in eng) eng.backdropFps = BACKDROP_FPS;
        this.view.setCameraMode('orbit');
        // the card makes its entrance over a field still moving at the battle's rate; the backdrop cap comes after
        if (was !== 'results') this.view.holdFullRate(RESULTS_ENTRANCE);
      }
    } else if (m === 'planning') {
      this.view.setPlanning({ visible: this.zoneSeat !== null, seat: this.zoneSeat !== null ? this.inSeat(this.zoneSeat) : 0, grid: this.gridAmount() });
      if (was !== 'planning') {
        this.view.setCameraMode('rts');
        this.resetCamera();
      }
    }
    if (m !== 'planning') {
      this.setRange(null);
      this.setSelection([]);
      this.setTiming(null);
      this.setStance(null);
    }
    this.view.engine.wake();
  }

  setPerspective(seat: Seat | null): void {
    const s = (seat ?? 0) as Seat;
    this.spectator = seat === null;
    if (s === this.seat) return;
    this.seat = s;
    this.flip = s === 1;
    // the engine always looks from seat 0's end; a seat-1 viewer's world is rotated instead
    this.syncHomeFar();
    this.syncFactions();
    this.rebuild();
  }

  setTerrain(t: Terrain): void {
    if (t.seed === this.terrainSeed) return;
    this.terrainSeed = t.seed;
    // the field is its own half-turn mirror, so the same features serve both viewers
    this.view.setTerrain(t);
  }

  setFactions(f: [FactionId | null, FactionId | null]): void {
    const next: [FactionId, FactionId] = [f[0] ?? this.factions[0], f[1] ?? this.factions[1]];
    if (next[0] === this.factions[0] && next[1] === this.factions[1]) return;
    this.factions = next;
    this.syncFactions();
  }

  /** The engine's seat 0 (blue, near side) is the viewer: hand each engine seat its sim seat's faction. */
  private syncFactions(): void {
    const f = this.factions;
    this.view.setKeepFactions(this.flip ? [f[1], f[0]] : [f[0], f[1]]);
  }

  setKeeps(hp: [number, number], max: [number, number]): void {
    for (const s of [0, 1] as Seat[]) {
      const f = hp[s] / Math.max(1, max[s]);
      const stage = f <= 0 ? 4 : f < 0.25 ? 3 : f < 0.5 ? 2 : f < 0.75 ? 1 : 0;
      const k = this.view.field.keep(this.inSeat(s));
      if (k.stage !== stage) k.setStage(stage);
    }
    this.view.engine.wake();
  }

  setInsets(i: { left?: number; right?: number; top?: number; bottom?: number }): void {
    this.view.engine.setInsets(i);
  }

  // ---------------------------------------------------------------- planning

  groundAt(x: number, y: number): Vec2 | null {
    // the sim wants integer centimetres
    const g = this.view.pickGround(x, y);
    return g ? this.inPos([Math.round(g[0]), Math.round(g[1])]) : null;
  }

  /**
   * The squad under the pointer. A soldier under the cursor wins (the engine's ray pick); otherwise
   * the squad whose screen footprint holds the pointer: the box around every soldier's feet and
   * head as drawn, so the gaps inside a loose formation and airborne squads (whose models hang far
   * above their ground position) pick as well.
   */
  squadAt(x: number, y: number): { id: number; ghost: boolean } | null {
    // a Lord under the pointer wins over the soldiers around or in front of him (he is one model among his escort)
    const lord = this.lordAt(x, y);
    if (lord !== null) return { id: lord, ghost: this.ghostIds.has(lord) };
    const direct = this.view.pickSquad(x, y);
    if (direct !== null && direct > PREVIEW_ID && direct !== this.hidden) return { id: direct, ghost: this.ghostIds.has(direct) };
    const boxes = new Map<number, { x0: number; y0: number; x1: number; y1: number }>();
    const eng = this.view.engine;
    for (const s of this.view.units.slots) {
      if (!s.visible || s.deadAt >= 0) continue;
      const id = s.header.squad;
      if (id <= PREVIEW_ID) continue;
      const top = Math.max(1.2, s.arch.chest * 1.7);
      // from the ground under the model (where its plate, ring and shadow sit) up to its head: an
      // airborne squad picks both at its ground position and where it is drawn
      const ground = Math.min(s.pos.y, this.view.field.heightAt(s.pos.x, s.pos.z));
      for (const y of [ground, s.pos.y + top]) {
        const p = eng.toScreen(this.v3.set(s.pos.x, y, s.pos.z));
        if (!p) continue;
        const b = boxes.get(id);
        if (!b) boxes.set(id, { x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        else {
          if (p.x < b.x0) b.x0 = p.x;
          if (p.x > b.x1) b.x1 = p.x;
          if (p.y < b.y0) b.y0 = p.y;
          if (p.y > b.y1) b.y1 = p.y;
        }
      }
    }
    let best: number | null = null;
    let bd = Infinity;
    for (const [id, b] of boxes) {
      // a lone model's two points make a sliver: give every box a body's width
      const padX = Math.max(10, 26 - (b.x1 - b.x0) / 2);
      const padY = 8;
      if (x < b.x0 - padX || x > b.x1 + padX || y < b.y0 - padY || y > b.y1 + padY) continue;
      const cx = (b.x0 + b.x1) / 2;
      const cy = (b.y0 + b.y1) / 2;
      // own squads before ghosts when both hold the pointer
      const d = Math.hypot(x - cx, y - cy) + (this.ghostIds.has(id) ? 40 : 0);
      if (d < bd) {
        bd = d;
        best = id;
      }
    }
    return best === null ? null : { id: best, ghost: this.ghostIds.has(best) };
  }

  /** Draw nothing while another view (the 2D planning board) covers the field; resuming draws the current state. */
  setSuspended(on: boolean): void {
    this.view.engine.setSuspended(on);
  }

  showDeployZone(seat: Seat | null): void {
    this.zoneSeat = seat;
    this.view.setPlanning({ visible: seat !== null && this.mode === 'planning', seat: seat !== null ? this.inSeat(seat) : 0, grid: this.gridAmount() });
  }

  private gridOn = true;

  /** The deploy grid's tile lines: on (the default) or off; they brighten while a squad is being placed or moved. */
  setGridLines(on: boolean): void {
    if (this.gridOn === on) return;
    this.gridOn = on;
    if (this.zoneSeat !== null && this.mode === 'planning') this.view.setPlanning({ visible: true, seat: this.inSeat(this.zoneSeat), grid: this.gridAmount() });
  }

  private gridAmount(): number {
    return this.gridOn ? (this.preview ? 1 : 0.55) : 0;
  }

  setArmy(squads: SquadVisual[]): void {
    this.army = squads;
    this.rebuild();
  }

  setGhosts(squads: SquadVisual[] | null): void {
    this.ghosts = squads;
    this.ghostIds = new Set((squads ?? []).map((s) => s.id));
    this.syncHomeFar();
    this.rebuild();
  }

  setPreview(p: PreviewSpec | null): void {
    const grid = !!p !== !!this.preview;
    this.preview = p;
    if (grid && this.zoneSeat !== null) this.view.setPlanning({ visible: true, seat: this.inSeat(this.zoneSeat), grid: this.gridAmount() });
    this.rebuild();
  }

  setHidden(id: number | null): void {
    if (this.hidden === id) return;
    this.hidden = id;
    this.rebuild();
  }

  setSelected(id: number | null): void {
    this.selected = id;
    this.selection = id === null || !this.army.some((s) => s.id === id) ? [] : [id];
    this.highlight();
    this.syncRings();
  }

  setSelection(ids: number[]): void {
    this.selection = ids;
    this.selected = ids.length === 1 ? ids[0]! : null;
    this.highlight();
    this.syncRings();
  }

  /**
   * The deploy-grid tiles of my squads, where they are drawn (match.ts squadTiles: the rectangle each one takes, so
   * where one squad's ground ends and the next begins reads at a glance): the selection brighter, the squad being
   * placed or dragged green where it may land and red where it may not. A spectator's view shows none.
   */
  private syncRings(): void {
    const list: { pos: [number, number]; w: number; d: number; tone: 'own' | 'sel' | 'ok' | 'bad' }[] = [];
    const m = DEPLOY_TILE / 100;
    if (this.mode === 'planning' && !this.view.battle && this.zoneSeat !== null) {
      const sel = new Set(this.selection);
      const put = (s: { type: SquadVisual['type']; formation?: SquadVisual['formation']; pos: Vec2 }, tone: 'own' | 'sel' | 'ok' | 'bad') => {
        const t = squadTiles(s.type, s.formation);
        const p = this.inPos(s.pos);
        list.push({ pos: [p[0], p[1]], w: t.w * m, d: t.h * m, tone });
      };
      for (const s of this.army) if (s.id !== this.hidden && s.owner === this.zoneSeat) put(s, sel.has(s.id) ? 'sel' : 'own');
      if (this.preview) put(this.preview, this.preview.valid ? 'ok' : 'bad');
    }
    this.overlay.setRings([]);
    this.view.setTileMarks(list, this.zoneSeat !== null ? this.inSeat(this.zoneSeat) : 0);
  }

  setTiming(t: TimingSpec | null): void {
    this.timing = t;
    const routes = (t?.routes ?? []).map((r) => ({
      hot: r.hot,
      pts: r.pts.map((p) => this.inPos(p) as [number, number]),
      marks: r.marks.map((m) => ({ pos: this.inPos(m.pos) as [number, number], text: m.text, dim: m.dim })),
    }));
    this.overlay.setRoutes(routes);
    this.layoutTags();
    this.view.engine.wake();
  }

  private stance: string | null = null;

  /** My Lord's stance markers (src/ui/stance.ts); drawn only when they change. */
  setStance(st: StanceSpec | null): void {
    const key = st ? JSON.stringify(st) : null;
    if (key === this.stance) return;
    this.stance = key;
    this.overlay.setStance(st ? { ...st, lord: this.inPos(st.lord), post: this.inPos(st.post), lead: st.lead ? this.inPos(st.lead) : undefined } : null);
    this.overlay.layoutLabels();
    this.view.engine.wake();
  }

  /**
   * Plate tags hang just under each squad's plate: the plate floats over the centroid of the squad's
   * models (src/render/plates.ts), so the tag does too once the models are placed; until then (and for
   * the squad being dragged) over its ground position.
   */
  private layoutTags(): void {
    const tags = this.timing?.tags ?? [];
    const out: { pos: THREE.Vector3; text: string; hot: boolean; badge?: TagBadge; foe?: boolean; form?: Formation }[] = [];
    if (tags.length && this.mode === 'planning' && !this.view.battle) {
      const acc = new Map<number, { x: number; y: number; z: number; n: number; top: number }>();
      for (const s of this.view.units.slots) {
        if (!s.visible || s.deadAt >= 0) continue;
        const id = s.header.squad;
        let a = acc.get(id);
        if (!a) acc.set(id, (a = { x: 0, y: 0, z: 0, n: 0, top: 0 }));
        a.x += s.pos.x;
        a.y += s.pos.y;
        a.z += s.pos.z;
        a.n++;
        a.top = Math.max(a.top, s.arch.render === 'hero' ? 3.4 : 2.5);
      }
      for (const t of tags) {
        const a = t.id === this.hidden ? null : acc.get(t.id);
        let v: THREE.Vector3;
        if (a && a.n) v = new THREE.Vector3(a.x / a.n, a.y / a.n + a.top, a.z / a.n);
        else {
          const p = this.inPos(t.pos);
          const x = p[0] / 100 - 40;
          const z = 60 - p[1] / 100;
          v = new THREE.Vector3(x, this.view.field.heightAt(x, z) + 2.5, z);
        }
        out.push({ pos: v, text: t.text, hot: !!t.hot, badge: t.badge, foe: t.foe, form: t.form });
      }
    }
    this.overlay.setTags(out);
    this.overlay.layoutLabels();
  }

  setHovered(id: number | null): void {
    if (this.hovered === id) return;
    this.hovered = id;
    this.highlight();
  }

  private highlights(): Record<number, 'hover' | 'selected' | 'invalid'> {
    const h: Record<number, 'hover' | 'selected' | 'invalid'> = {};
    if (this.hovered !== null) h[this.hovered] = 'hover';
    if (this.selected !== null) h[this.selected] = 'selected';
    for (const id of this.selection) h[id] = 'selected';
    if (this.preview) h[PREVIEW_ID] = this.preview.valid ? 'selected' : 'invalid';
    return h;
  }

  private highlight(): void {
    if (this.view.battle) return;
    this.view.highlightSquads(this.highlights());
  }

  /** One showArmy per animation frame at most (drag previews move every pointer event). */
  private rebuild(): void {
    if (this.view.battle || this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      if (this.view.battle) return;
      const list: ArmySquad[] = [];
      // every squad faces the enemy and stands in its formation (the engine lays the soldiers out like the sim)
      const add = (s: SquadVisual) => list.push({ id: s.id, owner: this.inSeat(s.owner), type: s.type, lord: s.lord ?? null, pos: this.inPos([s.pos[0], s.pos[1]]), formation: s.formation, level: s.level, size: s.size });
      for (const s of this.army) if (s.id !== this.hidden) add(s);
      for (const s of this.ghosts ?? []) add(s);
      const p = this.preview;
      if (p) add({ id: PREVIEW_ID, type: p.type, lord: p.lord, owner: p.seat, pos: p.pos, formation: p.formation, level: 1 });
      const ghostOwners = this.ghosts?.length ? [this.inSeat(this.ghosts[0]!.owner)] : [];
      this.view.showArmy(list, { ghostOwners, highlight: this.highlights() });
      // the overlays that sit on squads follow where they are drawn now
      this.syncRings();
      if (this.timing?.tags.length) this.layoutTags();
    });
  }

  setRange(r: RangeSpec | null): void {
    this.ring.visible = !!r;
    this.minRing.visible = !!r && r.minRange > 0;
    if (r) {
      const c = this.inPos(r.pos);
      const place = (m: THREE.Mesh, rcm: number) => {
        const x = c[0] / 100 - 40;
        const z = 60 - c[1] / 100;
        m.position.set(x, this.view.field.heightAt(x, z) + 0.2, z);
        m.scale.set(rcm / 100, 1, rcm / 100);
      };
      (this.ring.material as THREE.MeshBasicMaterial).color.set(r.enemy ? '#ff6a5a' : '#ffd77a');
      place(this.ring, Math.max(150, r.range));
      if (r.minRange) place(this.minRing, r.minRange);
    }
    const aura = r?.aura ? { pos: this.inPos(r.pos) as [number, number], radius: r.aura.radius, label: r.aura.label } : null;
    if (aura || this.aura?.aura) {
      this.aura = r;
      this.overlay.setAura(aura);
      this.overlay.layoutLabels();
    }
    this.view.engine.wake();
  }

  toScreen(pos: Vec2, h = 0): ScreenPoint | null {
    const p = this.inPos(pos);
    return this.view.fieldToScreen(p[0], p[1], h);
  }

  cameraFocus(): { pos: Vec2; dist: number } | null {
    // world metres → field cm (core/coords.ts: X = x/100 − 40, Z = 60 − y/100)
    const t = this.view.camera.target;
    return { pos: this.inPos([(t.x + 40) * 100, (60 - t.z) * 100]), dist: this.view.camera.dist };
  }

  setInputLocked(_locked: boolean): void {
    /* the engine's camera asks setPointerClaim instead */
  }

  setPointerClaim(fn: ((e: PointerEvent) => boolean) | null): void {
    this.view.camera.claimPointer = fn;
  }

  /** Back to the home framing of the current screen (planning: the deploy zone inside the HUD insets). */
  resetCamera(): void {
    const v = this.view as unknown as { resetCamera?: () => void };
    if (this.spectator && !this.view.battle) {
      // a spectator watches both halves: the whole field, not one deploy zone
      this.view.setCameraMode('rts');
      this.view.camera.home(0, true);
    } else {
      this.syncHomeFar();
      if (typeof v.resetCamera === 'function') v.resetCamera();
      else this.view.camera.home(0);
    }
  }

  /**
   * The planning home view reaches the rearmost squad of last round's enemy army (the ghosts), so they
   * never sit under the top HUD; with no ghosts it ends at the enemy front line again.
   */
  private syncHomeFar(): void {
    const v = this.view as unknown as { setHomeFarEdge?: (yCm: number | null) => void };
    if (typeof v.setHomeFarEdge !== 'function') return;
    let far: number | null = null;
    // engine frame: the viewer always sits at the low-y end (a seat-1 viewer's world is rotated)
    if (!this.spectator) for (const g of this.ghosts ?? []) far = Math.max(far ?? -Infinity, this.inPos([g.pos[0], g.pos[1]])[1]);
    if (far === this.homeFar) return;
    this.homeFar = far;
    v.setHomeFarEdge(far);
  }
  private homeFar: number | null = null;

  // ---------------------------------------------------------------- battle

  playReplay(d: DecodedReplay, o: { offsetMs: number; onEvent(e: ReplayEvent, ms: number): void; onSkill?(e: SkillEvent, ms: number): void; onEnd(): void }): PlaybackHandle {
    this.setRange(null);
    let src;
    let onEvent = o.onEvent;
    if (this.flip) {
      const f = flippedSource(d, sampleReplay, makeTransforms);
      src = f;
      onEvent = (e, ms) => o.onEvent(f.original.get(e) ?? e, ms);
    } else src = replaySource(d, sampleReplay, makeTransforms);
    // skill casts: only the target point is rotated for a seat-1 viewer; the squad row and skill id are the replay's own
    const pb = this.view.playBattle(src, { onEvent, onSkill: o.onSkill ? (e, ms) => o.onSkill!(e, ms) : undefined, onEnd: o.onEnd, damageNumbers: 'important', director: true });
    if (o.offsetMs > 0) pb.seek(o.offsetMs);
    return {
      get speed() { return pb.speed; },
      set speed(v: number) { pb.speed = v; },
      get timeMs() { return pb.timeMs; },
      get durationMs() { return pb.durationMs; },
      seek: (ms: number) => pb.seek(ms),
      stop: () => (pb.playing = false),
    };
  }

  clearReplay(): void {
    this.markSquads([], null);
    this.view.stopBattle();
    this.rebuild();
  }

  /**
   * The Lord whose body holds the pointer: the box from his feet to his head as drawn, at least a body wide (own
   * Lords before ghosts, then the nearest centre), or null.
   */
  private lordAt(x: number, y: number): number | null {
    const eng = this.view.engine;
    let best: number | null = null;
    let bd = Infinity;
    for (const s of this.view.units.slots) {
      if (s.header.type !== 'lord' || !s.visible || s.deadAt >= 0) continue;
      const id = s.header.squad;
      if (id <= PREVIEW_ID || id === this.hidden) continue;
      const ground = Math.min(s.pos.y, this.view.field.heightAt(s.pos.x, s.pos.z));
      const foot = eng.toScreen(this.v3.set(s.pos.x, ground, s.pos.z));
      if (!foot) continue;
      const fx = foot.x, fy = foot.y;
      // the model's own feet (a flier's hang above the ground): the body's height on screen sets its width
      const body = eng.toScreen(this.v3.set(s.pos.x, s.pos.y, s.pos.z));
      if (!body) continue;
      const by = body.y;
      const head = eng.toScreen(this.v3.set(s.pos.x, s.pos.y + Math.max(1.2, s.arch.chest * 1.7), s.pos.z));
      if (!head) continue;
      const halfW = Math.max(10, (by - head.y) * 0.3);
      if (x < Math.min(fx, head.x) - halfW || x > Math.max(fx, head.x) + halfW || y < head.y - 6 || y > fy + 6) continue;
      const d = Math.hypot(x - (fx + head.x) / 2, y - (fy + head.y) / 2) + (this.ghostIds.has(id) ? 1000 : 0);
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  }

  /** The replay soldier under the pointer: the same pick as planning (ray, then screen footprint), by soldier. */
  pickSoldier(x: number, y: number): number | null {
    if (!this.view.battle) return null;
    const hit = this.squadAt(x, y);
    if (!hit) return null;
    let dead: number | null = null;
    for (const s of this.view.units.slots) {
      if (s.header.squad !== hit.id) continue;
      if (s.visible && s.deadAt < 0) return s.header.id;
      dead ??= s.header.id;
    }
    return dead;
  }

  private marked = new Set<number>();
  markSquads(selected: number[], hovered: number | null): void {
    const want = new Map<number, { selected?: boolean; hovered?: boolean }>();
    if (hovered !== null) want.set(hovered, { hovered: true });
    for (const id of selected) want.set(id, { selected: true });
    for (const id of this.marked) if (!want.has(id)) this.view.setSquadPlate(id, {});
    for (const [id, st] of want) this.view.setSquadPlate(id, st);
    this.marked = new Set(want.keys());
    this.view.engine.wake();
  }

  /** Explicit, both ways: the UI owns the C key (the rig's own toggle only ever went one way). */
  setCameraMode(m: CameraMode): void {
    this.view.setCameraMode(m === 'director' ? 'director' : 'free');
  }

  cameraMode(): CameraMode {
    return this.view.camera.mode === 'director' ? 'director' : 'free';
  }

  setPower(p: { batterySaver?: boolean; fpsCap?: number }): void {
    if (p.batterySaver !== undefined) {
      this.batterySaver = p.batterySaver;
      this.view.setBatterySaver(p.batterySaver);
      if (this.mode === 'results') this.setMode('results');
    }
    if (p.fpsCap !== undefined) this.view.setFpsCap(p.fpsCap as 0 | 30 | 60);
  }

  power(): { batterySaver: boolean; fpsCap: number } {
    const s = this.view.stats;
    return { batterySaver: !!s.batterySaver, fpsCap: s.fpsCap || 0 };
  }

  setQuality(q: QualityChoice): void {
    this.view.setQuality(q);
  }

  quality(): { choice: QualityChoice; tier: string } {
    // the player's setting, not what a backdrop override happens to draw with
    return { choice: this.view.engine.choice, tier: this.view.engine.assetTier };
  }

  dispose(): void {
    this.overlay.dispose();
    this.view.dispose();
  }
}
