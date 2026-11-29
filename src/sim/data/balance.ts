// Balance multipliers (percent) applied to both HP and damage of each unit / Lord (so power scales with the square).
// Tuned by `node tools/tournament.ts --tune`; see docs/BALANCE.md.
import type { FactionId, LordId, UnitType } from '../types.ts';

/**
 * One multiplier per faction, in PER MILLE (1000 = x1), applied to every unit of the faction (not its Lords) on top of UNIT_POWER. It is the
 * lever for faction-against-faction balance at equal skill (`--same --tune-what factions`), so that UNIT_POWER only
 * has to balance units against each other and LORD_POWER the Lords within a faction. Per mille because equal-level
 * play is very sensitive: with no catch-up and no dice, 1% of unit power is worth about 7 points of win rate.
 */
export const FACTION_POWER: Record<FactionId, number> = { kingdom: 900, ashen: 996, caliphate: 1100 };

export const UNIT_POWER: Record<UnitType, number> = { militia: 147, pikemen: 139, berserkers: 156, archers: 73, knights: 135, cavaliers: 160, mages: 75, clerics: 169, pegasus: 141, ballista: 104, trebuchet: 107, golem: 83, wyvern: 96, dragon: 59, skeleton: 170, grave_knight: 133, bone_archer: 86, wraith_rider: 80, grave_acolyte: 168, bone_drake: 66, corpse_catapult: 127, bone_golem: 85, spear_levy: 137, scimitar: 117, camel_archer: 111, mamluk: 135, djinn_binder: 68, sun_priest: 125, djinn: 71, war_elephant: 88, sand_golem: 96, sun_mirror: 68 };
export const LORD_POWER: Record<LordId, number> = { marshal: 145, archmage: 72, warden: 106, skylady: 51, lich: 93, sultana: 125, deathknight: 130, ossuary: 72, drakerider: 92, vizier: 135, rajah: 90, rocrider: 59 };

/**
 * Bot levers, not game rules (read only by src/sim/bot.ts): the share of its gold, in PER MILLE, that the Normal bot
 * (NORMAL_RESERVE) and the classic tournament strategies (CLASSIC_RESERVE) keep back each round, per Lord. Every level
 * reads the counter wheel the same way and the game's numbers are balanced on Hard against Hard; a weaker planner still
 * gets more out of some Lords than others (it does not re-form, gears simply, misjudges more), so its spending
 * discipline per Lord is what keeps Normal against Normal and the tournament field inside the gates. One per cent of
 * reserve is worth about one point of win rate. Tuned by `node tools/tournament.ts --fields normal:16 --tune N
 * --tune-what reserve` (and `--fields classic:1`); see docs/BALANCE.md.
 */
export const NORMAL_RESERVE: Record<LordId, number> = { marshal: 342, archmage: 252, warden: 294, skylady: 112, lich: 231, sultana: 413, deathknight: 340, ossuary: 257, drakerider: 259, vizier: 323, rajah: 351, rocrider: 298 };
export const CLASSIC_RESERVE: Record<LordId, number> = { marshal: 337, archmage: 315, warden: 236, skylady: 84, lich: 357, sultana: 431, deathknight: 373, ossuary: 308, drakerider: 336, vizier: 391, rajah: 359, rocrider: 192 };
