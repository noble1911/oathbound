// Faction and Lord pick, one screen, kept light (the same layout is the basis of the mobile one): the title, a row of
// three faction emblems, then the chosen faction's four Lords (one per role: infantry, magic, armour, fliers;
// FACTIONS[f].lords is in that order) as a column of small square portraits beside ONE large square, the Lord in view:
// the portrait, who they are, their passive and their ability, and the button that picks them. Choosing an emblem
// sends {t:'pickFaction'} and can be changed until a Lord is picked; picking a Lord sends {t:'pickLord'}. Picks stay
// hidden until both players have chosen; the reveal (yours vs theirs) plays as the match moves into round 1.
//
// The Lord in view is the square under the mouse or with keyboard focus, or the one tapped. A mouse click or Enter on
// a square picks it; a tap only brings it into view, and the big square's button picks.
import type { FactionId, LordId, UnitType } from '../sim/types.ts';
import type { RoomView } from '../net/protocol.ts';
import { LORDS, LORD_ROLE, LORD_ROLE_NAME } from '../sim/data/lords.ts';
import { FACTIONS, FACTION_IDS, factionOfLord } from '../sim/data/factions.ts';
import { unitSkills } from '../sim/data/skills.ts';
import { sound } from '../audio.ts';
import { playLordLine } from '../audio/voice.ts';
import { $, el, esc, secsLeft, store } from './dom.ts';
import { icon } from './icons.ts';
import { LORD_HUE } from './units.ts';
import { art } from './art.ts';

/** A faction's emblem when its art (public/ui/emblem_<faction>.webp) has not loaded: a plain glyph. */
const EMBLEM_GLYPH: Record<FactionId, string> = { kingdom: 'crown', ashen: 'skull', caliphate: 'star' };

export function lordPortrait(id: LordId, cls = ''): string {
  const L = LORDS[id];
  const img = art(`lord_${id}`);
  if (img) return `<div class="lport art ${cls}" style="--hue:${LORD_HUE[id]};--img:url(${img})"><div class="lport-img"></div></div>`;
  // placeholder portrait: heraldic field, the Lord's weapon and initial, until rendered portraits land
  return `<div class="lport ${cls}" style="--hue:${LORD_HUE[id]}">
    <div class="lport-rays"></div>
    <div class="lport-sigil">${icon(L.weapon)}</div>
    <div class="lport-init">${esc(L.name[0]!)}</div>
  </div>`;
}

/**
 * What sets a faction apart on the field, read from its units' own abilities: raise dead, ethereal,
 * plague, life drain, sun blessing, whirlwind, regeneration, howdah archers, healing. A faction
 * with no healer says so.
 */
const MECHANIC_IDS = ['raise', 'ethereal', 'plague', 'lifesteal', 'bless', 'slowing', 'regen', 'howdah', 'sunbeam', 'heal'];
export interface FactionMechanic { id: string; name: string; text: string; units: UnitType[]; tone: 'good' | 'bad' }
export function factionMechanics(f: FactionId): FactionMechanic[] {
  const out = new Map<string, FactionMechanic>();
  for (const u of FACTIONS[f].units) {
    for (const k of unitSkills(u)) {
      if (!MECHANIC_IDS.includes(k.id)) continue;
      const m = out.get(k.id);
      if (m) m.units.push(u);
      else out.set(k.id, { id: k.id, name: k.name, text: k.text, units: [u], tone: 'good' });
    }
  }
  const list = MECHANIC_IDS.map((id) => out.get(id)).filter((m): m is FactionMechanic => !!m);
  if (!out.has('heal')) list.push({ id: 'no_heal', name: 'No healers', text: 'This faction has no unit that heals. Its losses are answered another way.', units: [], tone: 'bad' });
  return list;
}

/** The two colours a faction is known by in the HUD (a small band; team blue and red stay the sides' colours). */
export function factionAccent(f: FactionId): [string, string] {
  const c = FACTIONS[f].colors;
  return f === 'kingdom' ? [c[1], c[0]] : f === 'ashen' ? [c[0], c[2]] : [c[2], c[1]];
}

const FOOT = 'Picks are revealed together.';
const FOOT_TIMED = ' If time runs out, a Lord is chosen for you.';
/**
 * A press this soon after the screen appears was meant for the screen before it: in vs-AI the lobby's
 * "Begin the war" sits where the Lord cards land, and the auto-start swaps the screen under the
 * pointer. Such a press only brings the Lord into view; it never picks.
 */
export const LORD_PICK_ARM_MS = 600;
/** A pick the server has not confirmed after this long is sent again (a send while the socket was down is dropped). */
const RESEND_MS = 1500;

export class LordPickScreen {
  readonly root: HTMLElement;
  private timer: HTMLElement;
  private iv: ReturnType<typeof setInterval>;
  private picked: LordId | null = null;
  /** the Lord whose sheet is shown */
  private shown: LordId | null = null;
  private pick: (l: LordId) => void;
  private faction: FactionId;
  private endsAt = 0;
  private spectator = false;
  private pickFaction: ((f: FactionId) => void) | null;
  /** when the screen was first painted (performance.now); presses before LORD_PICK_ARM_MS after it never pick */
  private shownAt = Infinity;
  /** when the pick was last sent, for the resend */
  private sentAt = 0;

  /** `initial`: the faction shown first (the tutorial opens on the Kingdom); else the one played last. */
  constructor(ui: HTMLElement, pick: (l: LordId) => void, spectator: boolean, pickFaction: ((f: FactionId) => void) | null = null, initial: FactionId | null = null) {
    const stored = store.get('faction') as FactionId | null;
    this.faction = initial ?? (stored && FACTION_IDS.includes(stored) ? stored : 'kingdom');
    this.pickFaction = pickFaction;
    this.pick = pick;
    this.root = el(`<div class="screen lordpick">
      <header class="lp-head"><h2>Choose your Lord</h2><div class="lp-timer hidden">${icon('timer')}<b>30</b></div></header>
      <div class="lp-factions" role="radiogroup" aria-label="Faction">${FACTION_IDS.map((f) => this.banner(f)).join('')}</div>
      <div class="lp-body"><div class="lp-pane">
        <div class="lp-row" role="group" aria-label="Lords"></div>
        <section class="lp-detail" aria-label="The Lord in view"><div class="ld-stack"></div>
          <button class="btn primary lp-go" type="button"></button></section>
      </div></div>
      <p class="lp-foot muted">${spectator ? 'The commanders are choosing…' : FOOT}</p>
    </div>`);
    this.spectator = spectator;
    this.timer = $(this.root, '.lp-timer b');
    ui.appendChild(this.root);
    if (spectator) this.root.classList.add('spect');
    this.root.querySelectorAll<HTMLElement>('.fcard').forEach((b) => {
      b.addEventListener('pointerenter', () => sound.hover());
      b.addEventListener('click', () => {
        if (this.picked || this.spectator) return;
        sound.click();
        this.setFaction(b.dataset.faction as FactionId, true);
      });
    });
    const cards = $(this.root, '.lp-row');
    const cardOf = (e: Event): HTMLElement | null => (e.target as HTMLElement).closest<HTMLElement>('.lcard');
    // a finger has no hover: its tap brings the Lord into view, and the sheet's button picks
    let touch = false;
    // when the press began: a click that started before the screen was armed only shows (see LORD_PICK_ARM_MS)
    let downAt = 0;
    // (event times are when the input happened: a press queued while the screen was still being built counts as early)
    const early = (e: MouseEvent): boolean => (e.detail === 0 ? e.timeStamp : downAt) < this.shownAt + LORD_PICK_ARM_MS;
    this.root.addEventListener('pointerdown', (e) => { downAt = e.timeStamp; }, true);
    // the screen is on view after its first frame: the second animation frame runs once that frame is painted
    requestAnimationFrame(() => requestAnimationFrame(() => { this.shownAt = performance.now(); }));
    cards.addEventListener('pointerdown', (e) => { touch = e.pointerType !== 'mouse'; });
    cards.addEventListener('keydown', (e) => {
      touch = false;
      const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight', back = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
      if (!fwd && !back) return;
      const all = [...cards.querySelectorAll<HTMLElement>('.lcard')];
      const i = all.indexOf(document.activeElement as HTMLElement);
      if (i < 0) return;
      e.preventDefault();
      all[(i + (fwd ? 1 : all.length - 1)) % all.length]!.focus();
    });
    cards.addEventListener('click', (e) => {
      const c = cardOf(e);
      if (!c) return;
      const id = c.dataset.lord as LordId;
      if (this.picked || this.spectator || touch || early(e)) {
        if (this.shown !== id && !this.picked) sound.click();
        this.show(id);
        return;
      }
      this.choose(id);
    });
    cards.addEventListener('pointerover', (e) => {
      const c = cardOf(e);
      if (!c || c.contains(e.relatedTarget as Node | null)) return;
      sound.hover();
      if (e.pointerType === 'mouse') this.show(c.dataset.lord as LordId);
    });
    cards.addEventListener('focusin', (e) => {
      const c = cardOf(e);
      // focus that a pointer gave is the click's business (a tap shows, a mouse click picks)
      if (c?.matches(':focus-visible')) this.show(c.dataset.lord as LordId);
    });
    $(this.root, '.lp-go').addEventListener('click', (e) => { if (this.shown && !early(e)) this.choose(this.shown); });
    this.setFaction(this.faction, false);
    this.iv = setInterval(() => this.tick(), 1000);
  }

  private choose(id: LordId): void {
    if (this.picked || this.spectator) return;
    sound.unlock();
    sound.deploy();
    this.picked = id;
    this.root.classList.add('has-pick');
    this.root.querySelector(`.lcard[data-lord="${id}"]`)?.classList.add('chosen');
    this.show(id);
    store.set('faction', factionOfLord(id));
    this.sentAt = performance.now();
    this.pick(id);
    playLordLine(id, 'pick', { delay: 0.25 });
  }

  /** Bring a Lord's sheet into view (once a Lord is picked, the sheet stays on that Lord). */
  private show(id: LordId): void {
    if (this.picked) id = this.picked;
    this.shown = id;
    this.root.querySelectorAll<HTMLElement>('.lcard, .ld').forEach((n) => n.classList.toggle('on', n.dataset.lord === id));
    const go = $(this.root, '.lp-go') as HTMLButtonElement;
    go.disabled = !!this.picked;
    go.innerHTML = this.picked ? `${icon('ready')}<span>${esc(LORDS[id].name)} leads</span>` : `<small>Lead with</small><span>${esc(LORDS[id].name)}</span>`;
  }

  /** A faction: its emblem and its name (its one-line blurb on hover). */
  private banner(f: FactionId): string {
    const F = FACTIONS[f];
    const img = art(`emblem_${f}`);
    return `<button class="fcard" data-faction="${f}" role="radio" aria-checked="false" data-tip="${esc(F.blurb)}" style="--f1:${F.colors[0]};--f2:${F.colors[1]};--f3:${F.colors[2]}">
      <span class="fc-emb${img ? ' art' : ''}"${img ? ` style="--img:url(${img})"` : ''}>${img ? '' : icon(EMBLEM_GLYPH[f])}</span>
      <b>${esc(F.name)}</b>
    </button>`;
  }

  /** Show a faction's identity and Lords; `send` tells the server (a player's own click). */
  private setFaction(f: FactionId, send: boolean): void {
    this.faction = f;
    const F = FACTIONS[f];
    this.root.dataset.faction = f;
    this.root.querySelectorAll<HTMLElement>('.fcard').forEach((b) => {
      const on = b.dataset.faction === f;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
    const cards = $(this.root, '.lp-row');
    cards.innerHTML = F.lords.map((id) => this.card(id)).join('');
    $(this.root, '.ld-stack').innerHTML = F.lords.map((id) => this.sheet(id)).join('');
    if (this.picked) cards.querySelector(`.lcard[data-lord="${this.picked}"]`)?.classList.add('chosen');
    this.show(this.picked ?? F.lords[0]!);
    if (send) {
      store.set('faction', f);
      this.pickFaction?.(f);
    }
  }

  /** A Lord in the column: a small square portrait (who it is on hover; the big square says the rest). */
  private card(id: LordId): string {
    const L = LORDS[id];
    return `<button class="lcard" type="button" data-lord="${id}" aria-label="${esc(`${L.title} ${L.name}`)}" aria-describedby="ld-${id}" data-tip="${esc(`${L.title} ${L.name}`)}" style="--hue:${LORD_HUE[id]}">
      ${lordPortrait(id)}
      <div class="lc-seal">${icon('ready')}<span>Chosen</span></div>
    </button>`;
  }

  /**
   * The big square for a Lord: the portrait, and over its foot who they are, their passive and their ability. A
   * faction's four squares share one cell, so nothing moves as the Lord in view changes.
   */
  private sheet(id: LordId): string {
    const L = LORDS[id];
    return `<article class="ld" id="ld-${id}" data-lord="${id}" style="--hue:${LORD_HUE[id]}">
      ${lordPortrait(id, 'full')}
      <div class="ld-info"><small>${esc(L.title)} · ${esc(LORD_ROLE_NAME[LORD_ROLE[id]])}</small><b>${esc(L.name)}</b>
        <p class="ld-pas">${esc(L.passive)}</p>
        <p class="ld-abil">${icon('lightning')}<span><b>${esc(L.abilityName)}</b> ${esc(L.abilityText)}</span></p></div>
    </article>`;
  }

  private tick(): void {
    // untimed (the tutorial): no countdown
    this.timer.parentElement!.classList.toggle('hidden', !this.endsAt);
    if (!this.endsAt) return;
    const s = secsLeft(this.endsAt);
    this.timer.textContent = String(s);
    this.timer.parentElement!.classList.toggle('hurry', s <= 5 && !this.picked);
  }

  update(room: RoomView): void {
    this.endsAt = room.phaseEndsAt ? room.phaseEndsAt - room.serverNow + Date.now() : 0;
    const me = room.view?.you;
    if (me?.lord && me.lord !== this.picked) {
      // picked elsewhere (a rejoin, or the timer chose first): the server's Lord is the one, shown sealed
      this.picked = me.lord;
      this.root.classList.add('has-pick');
      this.root.querySelectorAll('.lcard.chosen').forEach((n) => n.classList.remove('chosen'));
      this.setFaction(factionOfLord(me.lord), false);
    } else if (me && !me.lord && this.picked && !this.spectator && room.phase === 'lordPick' && performance.now() - this.sentAt > RESEND_MS) {
      // our pick never reached the server (sent while the socket was down): send it again
      this.sentAt = performance.now();
      this.pick(this.picked);
    }
    const foot = $(this.root, '.lp-foot');
    // the timer is only mentioned when there is one (the tutorial has none)
    if (!this.picked && !this.spectator) foot.textContent = FOOT + (this.endsAt ? FOOT_TIMED : '');
    if (this.picked) foot.textContent = room.view?.enemy.ready || room.view?.enemy.lord ? 'Your rival has chosen. Revealing…' : 'Waiting for your rival to choose…';
    this.tick();
  }

  dispose(): void {
    clearInterval(this.iv);
    this.root.remove();
  }
}
