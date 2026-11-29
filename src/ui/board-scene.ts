// The 2D planning board (DESIGN §9 "Phones"): the field seen from straight above, every squad its battlefield glyph on
// the rectangle of deploy tiles it takes (match.ts squadTiles), the enemy's last-round ghosts, terrain as flat shapes,
// the march routes, rings and the Lord's stance. Phones plan on it by default (a whole field fits a phone held upright);
// anyone can switch between it and the 3D field (SceneAdapter.setPlanView, remembered per browser).
//
// BoardScene wraps the scene the game already has: in planning with the board on, the planning calls (what is under
// the pointer, where a field point is on screen, the army, ghosts, preview, rings, routes) go to the board, and the 3D
// renderer is suspended (it draws nothing; it still gets every call, so switching back shows the same state). Every
// other mode, and planning in 3D, is the 3D scene as before. The board draws only when something changed (0 fps idle).
//
// Coordinates: field cm (src/sim/types.ts). A seat-1 viewer sees the field turned half a circle (flip.ts), so their own
// Keep is at the bottom too. Touch: one finger on empty ground pans, two fingers pinch; squads are the planning
// screen's (it claims those presses, setPointerClaim).
import type { DecodedReplay, FactionId, ReplayEvent, Seat, SkillEvent, Terrain, Vec2 } from '../sim/types.ts';
import type {
  BackdropHandle, BackdropOptions, CameraMode, PlanView, PlaybackHandle, PreviewSpec, QualityChoice, RangeSpec, SceneAdapter, SceneMode, ScreenPoint,
  SquadVisual, StanceSpec, TimingSpec,
} from './scene-adapter.ts';
import { DEPLOY_GRID, DEPLOY_TILE, squadHalf } from '../sim/match.ts';
import { FIELD_H, FIELD_W, mirrorPos } from '../sim/constants.ts';
import { RIVER_Y0, RIVER_Y1 } from '../sim/terrain.ts';
import { glyphCell } from './art.ts';
import { flipPos } from './flip.ts';
import { store } from './dom.ts';
import { isPhone } from './device.ts';

const ME = '#3b6fd8', FOE = '#d8453b', ME_HI = '#94b6f6', FOE_HI = '#f4a097';
/** The Keep's centre distance from its edge of the field (battle.ts KEEP_Y) and its towers (battle.ts). */
const KEEP_Y = 150;
/** A squad is easier to hit than it is big: at least this many CSS px around its centre. */
const HIT_MIN = 22;
const PLAN_VIEW_KEY = 'plan.view';

/** The view a planner starts in: stored, else 2D on a phone and 3D elsewhere. */
export function storedPlanView(): PlanView {
  const v = store.get(PLAN_VIEW_KEY);
  return v === '2d' || v === '3d' ? v : isPhone() ? '2d' : '3d';
}

interface Glyphs { img: HTMLImageElement; cols: number; rows: number; ok: boolean }

/** The board itself: a canvas, its view (pan and zoom) and what it shows. */
class Board {
  readonly canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  frames = 0;
  private dirty = false;
  // what it shows (field cm, world frame)
  terrain: Terrain | null = null;
  flip = false;
  /** The seat whose deploy zone shows (the viewer, while planning), or null. */
  zone: Seat | null = null;
  viewer: Seat = 0;
  grid = true;
  army: SquadVisual[] = [];
  ghosts: SquadVisual[] | null = null;
  preview: PreviewSpec | null = null;
  selection = new Set<number>();
  hovered: number | null = null;
  hidden: number | null = null;
  range: RangeSpec | null = null;
  timing: TimingSpec | null = null;
  stance: StanceSpec | null = null;
  insets = { left: 0, right: 0, top: 0, bottom: 0 };
  locked = false;
  claim: ((e: PointerEvent) => boolean) | null = null;
  // the view: px per cm, and the view-frame field point at the centre of the free area
  private s = 0.05;
  private cx = FIELD_W / 2;
  private cy = FIELD_H / 2;
  private fitS = 0.05;
  /** The player panned or zoomed: a resize or new insets no longer refit. */
  private touched = false;
  private glyphs: Glyphs | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { d: number; s: number } | null = null;

  constructor(host: HTMLElement) {
    const c = this.canvas;
    c.className = 'board';
    c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:none;touch-action:none';
    host.appendChild(c);
    c.addEventListener('pointerdown', (e) => this.down(e));
    c.addEventListener('pointermove', (e) => this.moveP(e));
    for (const t of ['pointerup', 'pointercancel'] as const) c.addEventListener(t, (e) => this.up(e));
    c.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  get shown(): boolean {
    return this.canvas.style.display !== 'none';
  }
  show(on: boolean): void {
    this.canvas.style.display = on ? 'block' : 'none';
    if (on) {
      this.resize();
      this.mark();
    }
  }

  /** Something changed: draw once, at the next frame. */
  mark(): void {
    if (this.dirty || !this.shown) return;
    this.dirty = true;
    requestAnimationFrame(() => {
      this.dirty = false;
      if (this.shown && !document.hidden) this.draw();
    });
  }

  // ---------------------------------------------------------------- the view

  private resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    if (!this.touched) this.fit();
    this.mark();
  }

  /** Frame the field in the free area: all of it when held upright, else your half, the river and the enemy's front. */
  fit(): void {
    const { left, right, top, bottom } = this.insets;
    const W = Math.max(50, innerWidth - left - right), H = Math.max(50, innerHeight - top - bottom);
    // upright: the whole field; on its side: to the enemy's front (a phone: your half and the river, it is that short)
    const rw = FIELD_W, rh = H > W * 1.05 ? FIELD_H : document.body.classList.contains('compact') ? 6800 : 8800;
    this.fitS = Math.min(W / rw, H / rh) * 0.97;
    this.s = this.fitS;
    this.cx = rw / 2;
    this.cy = rh / 2;
    this.touched = false;
    this.mark();
  }

  setInsets(i: { left?: number; right?: number; top?: number; bottom?: number }): void {
    this.insets = { left: i.left ?? 0, right: i.right ?? 0, top: i.top ?? 0, bottom: i.bottom ?? 0 };
    if (!this.touched) this.fit();
  }

  /** The centre of the free area, CSS px. */
  private anchor(): [number, number] {
    const { left, right, top, bottom } = this.insets;
    return [left + (innerWidth - left - right) / 2, top + (innerHeight - top - bottom) / 2];
  }
  private view(p: Vec2): Vec2 {
    return this.flip ? flipPos(p) : p;
  }
  /** Field point (world frame) -> CSS px. */
  toScreen(p: Vec2): ScreenPoint {
    const v = this.view(p);
    const [ax, ay] = this.anchor();
    return { x: ax + (v[0] - this.cx) * this.s, y: ay - (v[1] - this.cy) * this.s };
  }
  /** CSS px -> field point (world frame), or null off the field. */
  ground(x: number, y: number): Vec2 | null {
    const [ax, ay] = this.anchor();
    const v: Vec2 = [Math.round(this.cx + (x - ax) / this.s), Math.round(this.cy - (y - ay) / this.s)];
    if (v[0] < 0 || v[0] > FIELD_W || v[1] < 0 || v[1] > FIELD_H) return null;
    return this.flip ? flipPos(v) : v;
  }
  focus(): Vec2 {
    const v: Vec2 = [this.cx, this.cy];
    return this.flip ? flipPos(v) : v;
  }

  private zoomAt(x: number, y: number, k: number): void {
    const [ax, ay] = this.anchor();
    const ns = Math.min(this.fitS * 5, Math.max(this.fitS * 0.85, this.s * k));
    // keep the field point under (x, y) where it is
    const fx = this.cx + (x - ax) / this.s, fy = this.cy - (y - ay) / this.s;
    this.s = ns;
    this.cx = fx - (x - ax) / ns;
    this.cy = fy + (y - ay) / ns;
    this.clamp();
  }
  private clamp(): void {
    this.cx = Math.min(FIELD_W, Math.max(0, this.cx));
    this.cy = Math.min(FIELD_H, Math.max(0, this.cy));
    this.touched = true;
    this.mark();
  }

  // ---------------------------------------------------------------- pan and pinch (presses the planning screen leaves)

  private down(e: PointerEvent): void {
    if (this.locked || (this.claim && this.claim(e))) return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ }
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = { d: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1, s: this.s };
    }
  }
  private moveP(e: PointerEvent): void {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    if (this.locked) { this.pointers.clear(); this.pinch = null; return; }
    if (this.pointers.size >= 2 && this.pinch) {
      const prev = [...this.pointers.values()];
      const mx0 = (prev[0]!.x + prev[1]!.x) / 2, my0 = (prev[0]!.y + prev[1]!.y) / 2;
      p.x = e.clientX; p.y = e.clientY;
      const [a, b] = [...this.pointers.values()];
      const mx = (a!.x + b!.x) / 2, my = (a!.y + b!.y) / 2;
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1;
      // pan with the midpoint, zoom about it
      this.cx -= (mx - mx0) / this.s;
      this.cy += (my - my0) / this.s;
      this.zoomAt(mx, my, (this.pinch.s * (d / this.pinch.d)) / this.s);
      return;
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    this.cx -= dx / this.s;
    this.cy += dy / this.s;
    this.clamp();
  }
  private up(e: PointerEvent): void {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
  }
  private wheel(e: WheelEvent): void {
    if (!this.shown) return;
    e.preventDefault();
    this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
  }

  // ---------------------------------------------------------------- hit tests

  /** The squad under a screen point: mine first, then the ghosts; a small squad is hit within HIT_MIN px of its centre. */
  squadAt(x: number, y: number): { id: number; ghost: boolean } | null {
    const hit = (list: SquadVisual[], ghost: boolean): { id: number; ghost: boolean; area: number } | null => {
      let best: { id: number; ghost: boolean; area: number } | null = null;
      for (const q of list) {
        if (q.id === this.hidden) continue;
        const c = this.toScreen(q.pos);
        const [hw, hh] = squadHalf(q.type, q.formation);
        const w = Math.max(HIT_MIN, hw * this.s), h = Math.max(HIT_MIN, hh * this.s);
        if (Math.abs(x - c.x) <= w && Math.abs(y - c.y) <= h && (!best || w * h < best.area)) best = { id: q.id, ghost, area: w * h };
      }
      return best;
    };
    const own = hit(this.army, false) ?? hit(this.ghosts ?? [], true);
    return own ? { id: own.id, ghost: own.ghost } : null;
  }

  // ---------------------------------------------------------------- drawing

  private glyph(id: string): { img: HTMLImageElement; sx: number; sy: number; sw: number; sh: number } | null {
    const cell = glyphCell(id);
    if (!cell) return null;
    if (!this.glyphs) {
      const img = new Image();
      const g: Glyphs = { img, cols: cell.cols, rows: cell.rows, ok: false };
      img.onload = () => { g.ok = true; this.mark(); };
      img.src = cell.url;
      this.glyphs = g;
    }
    const g = this.glyphs;
    if (!g.ok) return null;
    const sw = g.img.naturalWidth / g.cols, sh = g.img.naturalHeight / g.rows;
    return { img: g.img, sx: (cell.i % g.cols) * sw, sy: Math.floor(cell.i / g.cols) * sh, sw, sh };
  }

  /** A field rectangle (world frame, cm) as a screen rectangle. */
  private rect(x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
    const a = this.toScreen([x0, y0]), b = this.toScreen([x1, y1]);
    return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)];
  }

  private draw(): void {
    const ctx = this.ctx;
    const dpr = this.canvas.width / Math.max(1, innerWidth);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#15171c';
    ctx.fillRect(0, 0, innerWidth, innerHeight);
    this.drawField();
    this.drawZones();
    for (const q of this.ghosts ?? []) this.drawSquad(q, 'ghost');
    for (const q of this.army) if (q.id !== this.hidden) this.drawSquad(q, 'own');
    if (this.preview) {
      const p = this.preview;
      this.drawSquad({ id: -1, type: p.type, lord: p.lord, owner: p.seat, pos: p.pos, formation: p.formation, level: 1 }, p.valid ? 'ok' : 'bad');
    }
    this.drawRange();
    this.drawStance();
    this.drawTiming();
    this.frames++;
  }

  private drawField(): void {
    const ctx = this.ctx;
    // parchment ground
    ctx.fillStyle = '#cbbf9e';
    ctx.fillRect(...this.rect(0, 0, FIELD_W, FIELD_H));
    const t = this.terrain;
    // the river, then its crossings
    ctx.fillStyle = '#6f8ea4';
    ctx.fillRect(...this.rect(0, RIVER_Y0, FIELD_W, RIVER_Y1 + 1));
    for (const f of t?.features ?? []) {
      if (f.kind !== 'bridge' && f.kind !== 'ford') continue;
      const r = this.rect(f.x, f.y, f.x + f.w, f.y + f.h);
      ctx.fillStyle = f.kind === 'bridge' ? '#8b6b48' : '#9bb9c9';
      ctx.fillRect(...r);
      if (f.kind === 'bridge') {
        ctx.strokeStyle = 'rgba(40, 28, 16, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(...r);
      }
    }
    for (const f of t?.features ?? []) {
      if (f.kind === 'river' || f.kind === 'bridge' || f.kind === 'ford') continue;
      // light washes: the squads are what the board is about
      const style = f.kind === 'forest' ? ['rgba(84, 110, 62, 0.34)', 'rgba(60, 82, 44, 0.55)'] : f.kind === 'hill' ? ['rgba(160, 128, 80, 0.22)', 'rgba(120, 92, 56, 0.5)'] : ['rgba(130, 124, 112, 0.22)', 'rgba(80, 76, 68, 0.6)'];
      ctx.fillStyle = style[0]!;
      ctx.strokeStyle = style[1]!;
      ctx.lineWidth = 1.2;
      ctx.setLineDash(f.kind === 'ruins' ? [3, 3] : []);
      ctx.beginPath();
      if (f.shape === 'circle') {
        const c = this.toScreen([f.x, f.y]);
        ctx.arc(c.x, c.y, f.r * this.s, 0, Math.PI * 2);
      } else ctx.rect(...this.rect(f.x, f.y, f.x + f.w, f.y + f.h));
      ctx.fill();
      ctx.stroke();
      if (f.kind === 'hill' && f.shape === 'circle') {
        const c = this.toScreen([f.x, f.y]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, f.r * this.s * 0.55, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    // the Keeps and their towers
    for (const seat of [0, 1] as Seat[]) {
      const k: Vec2 = seat === 0 ? [3999, KEEP_Y] : mirrorPos([3999, KEEP_Y]);
      const mine = seat === this.viewer;
      ctx.fillStyle = mine ? 'rgba(59, 111, 216, 0.85)' : 'rgba(216, 69, 59, 0.85)';
      ctx.strokeStyle = 'rgba(20, 16, 12, 0.8)';
      ctx.lineWidth = 1.2;
      const r = this.rect(k[0] - 700, k[1] - 140, k[0] + 700, k[1] + 140);
      ctx.fillRect(...r);
      ctx.strokeRect(...r);
      const sg = seat === 0 ? 1 : -1;
      for (const dx of [-1500, 1500]) {
        const c = this.toScreen([k[0] + dx * sg, k[1] + 500 * sg]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, Math.max(3, 180 * this.s), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  private drawZones(): void {
    const ctx = this.ctx;
    for (const seat of [0, 1] as Seat[]) {
      const g = DEPLOY_GRID;
      const a: Vec2 = seat === 0 ? [g.x0, g.y0] : mirrorPos([g.x0, g.y0]);
      const b: Vec2 = seat === 0 ? [g.x1, g.y1] : mirrorPos([g.x1, g.y1]);
      const r = this.rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]));
      const mine = seat === this.zone;
      if (mine) {
        ctx.fillStyle = 'rgba(59, 111, 216, 0.1)';
        ctx.fillRect(...r);
        // the deploy grid: a line on every 2 m tile edge, a firmer one every 10 m
        if (this.grid) {
          const step = DEPLOY_TILE * this.s;
          if (step >= 4) {
            ctx.lineWidth = 1;
            const cols = Math.round(r[2] / step), rows = Math.round(r[3] / step);
            for (let i = 1; i < cols; i++) {
              ctx.strokeStyle = i % 5 === 0 ? 'rgba(40, 70, 150, 0.35)' : 'rgba(40, 70, 150, 0.16)';
              const x = Math.round(r[0] + i * step) + 0.5;
              ctx.beginPath(); ctx.moveTo(x, r[1]); ctx.lineTo(x, r[1] + r[3]); ctx.stroke();
            }
            for (let i = 1; i < rows; i++) {
              ctx.strokeStyle = i % 5 === 0 ? 'rgba(40, 70, 150, 0.35)' : 'rgba(40, 70, 150, 0.16)';
              const y = Math.round(r[1] + i * step) + 0.5;
              ctx.beginPath(); ctx.moveTo(r[0], y); ctx.lineTo(r[0] + r[2], y); ctx.stroke();
            }
          }
        }
      }
      ctx.strokeStyle = seat === this.viewer ? ME : FOE;
      ctx.globalAlpha = mine ? 0.95 : 0.4;
      ctx.lineWidth = mine ? 2 : 1.2;
      ctx.strokeRect(...r);
      ctx.globalAlpha = 1;
    }
  }

  private drawSquad(q: SquadVisual, kind: 'own' | 'ghost' | 'ok' | 'bad'): void {
    const ctx = this.ctx;
    const c = this.toScreen(q.pos);
    const [hw, hh] = squadHalf(q.type, q.formation);
    const w = 2 * hw * this.s, h = 2 * hh * this.s;
    const x = c.x - w / 2, y = c.y - h / 2;
    const sel = kind === 'own' && this.selection.has(q.id), hov = kind === 'own' && this.hovered === q.id;
    const mine = kind !== 'ghost' && (kind !== 'own' || q.owner === this.viewer);
    ctx.fillStyle = kind === 'ok' ? 'rgba(80, 220, 110, 0.35)' : kind === 'bad' ? 'rgba(230, 70, 60, 0.4)' : mine ? 'rgba(59, 111, 216, 0.3)' : 'rgba(216, 69, 59, 0.22)';
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = sel ? 2.5 : 1.5;
    ctx.strokeStyle = kind === 'ok' ? '#3fd06a' : kind === 'bad' ? '#ff4d4d' : sel ? '#ffe9a8' : hov ? ME_HI : mine ? ME : FOE_HI;
    ctx.setLineDash(kind === 'ghost' ? [4, 3] : []);
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.setLineDash([]);
    // the battlefield glyph, at least big enough to read
    const g = this.glyph(q.type === 'lord' ? `lord_${q.lord ?? 'marshal'}` : `unit_${q.type}`);
    const gs = Math.max(18, Math.min(44, Math.min(w, h) * 0.9, Math.max(w, h) * 0.55));
    ctx.globalAlpha = kind === 'ghost' ? 0.7 : 1;
    if (g) ctx.drawImage(g.img, g.sx, g.sy, g.sw, g.sh, c.x - gs / 2, c.y - gs / 2, gs, gs);
    else {
      ctx.fillStyle = mine ? ME : FOE;
      ctx.beginPath(); ctx.arc(c.x, c.y, gs / 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (sel) {
      ctx.strokeStyle = 'rgba(255, 233, 168, 0.9)';
      ctx.lineWidth = 2;
      ctx.strokeRect(c.x - gs / 2 - 2, c.y - gs / 2 - 2, gs + 4, gs + 4);
    }
  }

  private circle(p: Vec2, r: number, stroke: string, dash: number[] = [], fill: string | null = null): void {
    const ctx = this.ctx;
    const c = this.toScreen(p);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r * this.s, 0, Math.PI * 2);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.setLineDash(dash);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private label(x: number, y: number, text: string, tone: 'tag' | 'hot' | 'mark' | 'dim'): void {
    const ctx = this.ctx;
    ctx.font = `600 ${tone === 'tag' || tone === 'hot' ? 11 : 10}px system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 8, h = 15;
    ctx.fillStyle = tone === 'hot' ? 'rgba(120, 30, 20, 0.92)' : 'rgba(14, 16, 20, 0.82)';
    ctx.fillRect(Math.round(x - w / 2), Math.round(y - h / 2), w, h);
    ctx.fillStyle = tone === 'dim' ? '#b9bfca' : '#f2efe6';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
  }

  private drawRange(): void {
    const r = this.range;
    if (!r) return;
    const col = r.enemy ? FOE_HI : ME_HI;
    if (r.range > 400) this.circle(r.pos, r.range, col, [], r.enemy ? 'rgba(216, 69, 59, 0.06)' : 'rgba(59, 111, 216, 0.06)');
    if (r.minRange > 0) this.circle(r.pos, r.minRange, col, [3, 4]);
    if (r.aura) {
      this.circle(r.pos, r.aura.radius, '#e8c66a', [6, 4]);
      const c = this.toScreen(r.pos);
      this.label(c.x, c.y - r.aura.radius * this.s - 9, `${r.aura.label} · ${Math.round(r.aura.radius / 100)} m`, 'mark');
    }
  }

  private drawStance(): void {
    const st = this.stance;
    if (!st) return;
    const ctx = this.ctx;
    const a = this.toScreen(st.lord), p = this.toScreen(st.post);
    ctx.strokeStyle = st.focus ? '#e8c66a' : 'rgba(232, 198, 106, 0.7)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    if (st.lead) { const l = this.toScreen(st.lead); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(l.x, l.y); ctx.stroke(); }
    ctx.setLineDash([]);
    if (st.kind === 'hold' || st.focus) this.circle(st.post, st.leash, 'rgba(232, 198, 106, 0.8)', [6, 4]);
    ctx.fillStyle = '#e8c66a';
    ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill();
    this.label(p.x, p.y - 12, st.label, 'mark');
  }

  private drawTiming(): void {
    const t = this.timing;
    if (!t) return;
    const ctx = this.ctx;
    for (const r of t.routes) {
      ctx.strokeStyle = r.hot ? 'rgba(255, 233, 168, 0.95)' : 'rgba(148, 182, 246, 0.85)';
      ctx.lineWidth = r.hot ? 2.5 : 1.8;
      ctx.beginPath();
      r.pts.forEach((p, i) => { const s = this.toScreen(p); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
      ctx.stroke();
      for (const m of r.marks) { const s = this.toScreen(m.pos); this.label(s.x, s.y, m.text, m.dim ? 'dim' : 'mark'); }
    }
    for (const g of t.tags) {
      if (g.id === this.hidden) continue;
      const sq = this.army.find((q) => q.id === g.id) ?? this.ghosts?.find((q) => q.id === g.id);
      const [, hh] = sq ? squadHalf(sq.type, sq.formation) : [0, 200];
      const c = this.toScreen(g.pos);
      this.label(c.x, c.y + hh * this.s + 9, g.text || (g.badge ? '•' : ''), g.hot ? 'hot' : 'tag');
    }
  }
}

/**
 * The scene the screens see: the 3D scene, with the board in front of it while planning in 2D. Every call reaches the
 * 3D scene (so switching views keeps everything); while the board is up the 3D scene is suspended and the planning
 * queries (ground, squads, screen points) are the board's.
 */
export class BoardScene implements SceneAdapter {
  readonly kind: SceneAdapter['kind'];
  readonly playBackdrop?: SceneAdapter['playBackdrop'];
  private board: Board;
  private mode: SceneMode = 'title';
  private pv: PlanView = storedPlanView();
  private active = false;

  /** The 3D scene's own handles (render view, overlay, timing), for the e2e checks that read them directly. */
  get view(): unknown { return (this.inner as unknown as { view?: unknown }).view; }
  get overlay(): unknown { return (this.inner as unknown as { overlay?: unknown }).overlay; }
  get timing(): unknown { return (this.inner as unknown as { timing?: unknown }).timing; }
  /** The board's view state, for the e2e checks. */
  get board2d(): { active: boolean; frames: number } { return { active: this.active, frames: this.board.frames }; }

  readonly inner: SceneAdapter;

  constructor(inner: SceneAdapter, host: HTMLElement) {
    this.inner = inner;
    this.kind = inner.kind;
    if (inner.playBackdrop) this.playBackdrop = (d: DecodedReplay, o: BackdropOptions): BackdropHandle => inner.playBackdrop!(d, o);
    this.board = new Board(host);
  }

  private sync(): void {
    const on = this.mode === 'planning' && this.pv === '2d';
    if (on === this.active) return;
    this.active = on;
    this.board.show(on);
    this.inner.setSuspended?.(on);
    document.body.classList.toggle('board-on', on);
  }

  setPlanView(v: PlanView): void {
    this.pv = v;
    store.set(PLAN_VIEW_KEY, v);
    this.sync();
  }
  planView(): PlanView {
    return this.pv;
  }

  get canvas(): HTMLCanvasElement {
    return this.active ? this.board.canvas : this.inner.canvas;
  }
  get framesDrawn(): number {
    return this.inner.framesDrawn + this.board.frames;
  }
  get onCameraMode(): ((m: CameraMode) => void) | null {
    return this.inner.onCameraMode;
  }
  set onCameraMode(f: ((m: CameraMode) => void) | null) {
    this.inner.onCameraMode = f;
  }

  setMode(m: SceneMode): void {
    this.mode = m;
    this.inner.setMode(m);
    this.sync();
  }
  setPerspective(seat: Seat | null): void {
    this.board.flip = seat === 1;
    this.board.viewer = seat ?? 0;
    this.board.mark();
    this.inner.setPerspective(seat);
  }
  setTerrain(t: Terrain): void {
    this.board.terrain = t;
    this.board.mark();
    this.inner.setTerrain(t);
  }
  setKeeps(hp: [number, number], max: [number, number]): void {
    this.inner.setKeeps(hp, max);
  }
  setFactions(f: [FactionId | null, FactionId | null]): void {
    this.inner.setFactions(f);
  }

  // ---- planning: the board's while it is up, and always passed on to the 3D scene
  groundAt(x: number, y: number): Vec2 | null {
    return this.active ? this.board.ground(x, y) : this.inner.groundAt(x, y);
  }
  squadAt(x: number, y: number): { id: number; ghost: boolean } | null {
    return this.active ? this.board.squadAt(x, y) : this.inner.squadAt(x, y);
  }
  toScreen(pos: Vec2, heightM?: number): ScreenPoint | null {
    return this.active ? this.board.toScreen(pos) : this.inner.toScreen(pos, heightM);
  }
  cameraFocus(): { pos: Vec2; dist: number } | null {
    return this.active ? { pos: this.board.focus(), dist: 60 } : this.inner.cameraFocus?.() ?? null;
  }
  resetCamera(): void {
    if (this.active) this.board.fit();
    else this.inner.resetCamera?.();
  }
  showDeployZone(seat: Seat | null): void {
    this.board.zone = seat;
    this.board.mark();
    this.inner.showDeployZone(seat);
  }
  setGridLines(on: boolean): void {
    this.board.grid = on;
    this.board.mark();
    this.inner.setGridLines(on);
  }
  setArmy(squads: SquadVisual[]): void {
    this.board.army = squads;
    this.board.mark();
    this.inner.setArmy(squads);
  }
  setGhosts(squads: SquadVisual[] | null): void {
    this.board.ghosts = squads;
    this.board.mark();
    this.inner.setGhosts(squads);
  }
  setPreview(p: PreviewSpec | null): void {
    this.board.preview = p;
    this.board.mark();
    this.inner.setPreview(p);
  }
  setSelected(id: number | null): void {
    this.board.selection = new Set(id === null ? [] : [id]);
    this.board.mark();
    this.inner.setSelected(id);
  }
  setSelection(ids: number[]): void {
    this.board.selection = new Set(ids);
    this.board.mark();
    this.inner.setSelection?.(ids);
  }
  setTiming(t: TimingSpec | null): void {
    this.board.timing = t;
    this.board.mark();
    this.inner.setTiming?.(t);
  }
  setStance(s: StanceSpec | null): void {
    this.board.stance = s;
    this.board.mark();
    this.inner.setStance?.(s);
  }
  setHovered(id: number | null): void {
    if (this.board.hovered !== id) { this.board.hovered = id; this.board.mark(); }
    this.inner.setHovered(id);
  }
  setRange(r: RangeSpec | null): void {
    this.board.range = r;
    this.board.mark();
    this.inner.setRange(r);
  }
  setHidden(id: number | null): void {
    this.board.hidden = id;
    this.board.mark();
    this.inner.setHidden(id);
  }
  setInputLocked(locked: boolean): void {
    this.board.locked = locked;
    this.inner.setInputLocked(locked);
  }
  setPointerClaim(fn: ((e: PointerEvent) => boolean) | null): void {
    this.board.claim = fn;
    this.inner.setPointerClaim(fn);
  }
  setInsets(i: { left?: number; right?: number; top?: number; bottom?: number }): void {
    this.board.setInsets(i);
    this.inner.setInsets(i);
  }

  // ---- everything else is the 3D scene's
  playReplay(d: DecodedReplay, o: { offsetMs: number; onEvent(e: ReplayEvent, ms: number): void; onSkill?(e: SkillEvent, ms: number): void; onEnd(): void }): PlaybackHandle {
    return this.inner.playReplay(d, o);
  }
  clearReplay(): void {
    this.inner.clearReplay();
  }
  pickSoldier(x: number, y: number): number | null {
    return this.inner.pickSoldier?.(x, y) ?? null;
  }
  markSquads(selected: number[], hovered: number | null): void {
    this.inner.markSquads?.(selected, hovered);
  }
  setCameraMode(m: CameraMode): void {
    this.inner.setCameraMode(m);
  }
  cameraMode(): CameraMode {
    return this.inner.cameraMode?.() ?? 'director';
  }
  setPower(p: { batterySaver?: boolean; fpsCap?: number }): void {
    this.inner.setPower(p);
  }
  power(): { batterySaver: boolean; fpsCap: number } {
    return this.inner.power?.() ?? { batterySaver: false, fpsCap: 0 };
  }
  setQuality(q: QualityChoice): void {
    this.inner.setQuality?.(q);
  }
  quality(): { choice: QualityChoice; tier: string } {
    return this.inner.quality?.() ?? { choice: 'auto', tier: 'low' };
  }
  setSuspended(on: boolean): void {
    this.inner.setSuspended?.(on || this.active);
  }
  dispose(): void {
    this.board.canvas.remove();
    this.inner.dispose();
  }
}
