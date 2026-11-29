# Oathbound v2 — Design

**1v1 PvP fantasy army auto-battler in the browser.** It is Mechabellum's structure in a Fire Emblem-flavoured fantasy world:
- Each round, both players spend gold to deploy and upgrade squads on their half of a battlefield.
- The battle then plays out in real time with no input.
- Armies advance to destroy each other and push on to the enemy **Keep**.
- The army is permanent: every squad returns at full strength next round, in the place it was deployed, and it is **locked there** (a Muster, taken instead of a unit unlock, relocates three).
- Mechabellum's reinforcement cards are replaced by **ARPG loot**: rarity-tiered items with random affixes and uniques, equipped onto squads and onto your Lord.

The target is an AAA-feeling presentation: animated textured models, crowds of soldiers, real VFX and cinematic battle playback.

The v1 co-op FE-grid design is archived in `../oathbound-v1-snapshot.tar`.

## 0. Equal conditions (the fairness principle)

Both players always face **identical conditions and identical options**. The outcome comes from their choices:
which units to unlock, what to deploy and where, which item to take and who wears it, what to level.

- **Nothing is rolled per player.** For a given match seed and round, both players see the same loot offer, may
  unlock from the same list, and get the same income and the same deployment limit. `tests/sim.rules.test.ts`
  checks this every round of whole bot matches.
- **No catch-up and no snowball rule.** Losing a round brings no gold, no extra deployment and no better loot;
  winning brings no keep-damage bonus. Pacing rules (the round bonus to keep damage, sudden death) apply to both
  seats alike.
- **What may differ is what a player chose:** the Lord (both may pick the same one) with its passive, the units
  unlocked, the items picked from the shared offer.
- **The battle rolls nothing.** No random crits, misses or procs: critical hits come on a counter, cover is a flat
  damage reduction. The same two armies always fight the same battle, and swapping the seats gives the exact mirror
  image (`tests/sim.mirror.test.ts`).
- The match seed only decides the (mirrored) terrain and the shared loot offers.

## 1. Match flow

- Each player has a **Keep** with **4000 HP**. You win when the enemy Keep reaches 0. If both reach 0 in the same round, the player with more HP left before the round wins; if that's equal, it's a draw.
- **Round** = Planning (simultaneous, 120 s, +15 s on rounds with a loot pick) → Battle (real-time playback, typically 30–60 s) → Results (5 s).
- **Hidden information (Mechabellum-style):**
  - During planning you see where the enemy's army stood *last* round.
  - You don't see what they buy, move or equip this round until the battle starts.
  - Squads are locked where they were deployed (§2), so the ghosts are where most of the enemy army will stand again.
    Each ghost that stood somewhere else in the battle before is marked **moved** (`EnemyView.lastMoved`), and a squad
    that was new last round is marked **new**. Both battles were public, so the marks add no hidden information.
  - Round 1 shows nothing.
- **Battle end:** one army is wiped out, or 90 s of sim time pass, or the battle **stalls**, which ends it early:
  - neither side has anything that can target what is left of the other (e.g. ground melee against fliers);
  - one side has nothing that can target the other's remaining units for 10 s;
  - no damage is dealt by anyone for 10 s (or there is no contact at all by 60 s).
- **Round outcome** (one rule, one wording: `roundOutcomeText` in `src/sim/match.ts`):
  - **Wipe:** the side left standing wins the round ("Victory" / "Defeat"). Both wiped on the same tick is a "Draw".
  - **A stall in which exactly one side can no longer harm the other:** that side **loses the round**, whatever the
    points say ("Victory" / "Defeat": "Your army could no longer harm the enemy army, so the field is theirs."). An
    army that cannot touch what the enemy has left has lost the field, however much of it still stands: four Golems
    under a lone Wyvern do not win. (`BattleResult.helpless`, `endOnPoints` in `src/sim/battle.ts`, `stalemateField`.)
  - **Timeout, or any other stall** (neither side can harm the other, or no blow has landed for 10 s): decided **on
    points** ("Victory on points" / "Defeat on points"). A side's points are the percent of its army's value still
    standing: each squad's value (gold spent; the Lord 300 + 30 per level) times the share of its soldiers' HP left. A
    lead of 5 points or more wins; closer is a "Draw" (a stall that ends level is shown as "Stalemate").
  - A lost round costs keep life and nothing else is handed out for it: no catch-up gold, no better loot (§0).
- **Keep damage:** every surviving squad marches on the enemy Keep and attacks it on screen.
  - A wipe: the winner deals the sum of each surviving squad's `keepDamage` (its cost tier × its level factor, see §3),
    plus the **round bonus**.
  - The round bonus is 70 × the round number, **paid in proportion to the winning margin**: a win by 40 points or more
    (the winner's points minus the loser's; a wipe's loser has 0) earns all of it, a win by 10 points a quarter
    (`roundBonus`, `ROUND_BONUS_FULL_MARGIN`). Close rounds are decided by fine details nobody can plan for, so a narrow
    win should not pay like a clear one. The survivors' own `keepDamage` is never scaled.
  - A points win counts in full: the winner's survivors deal their `keepDamage` plus the round bonus for its margin; the
    loser's deal none.
  - A stall won because the enemy could no longer harm you pays the same way: your survivors' `keepDamage` plus the
    round bonus for your points lead. If you are *behind* on points you have no lead, so there is no round bonus (the
    margin is floored at 0; nothing is ever taken off the survivors' own damage). A lone surviving flier over an intact
    ground army wins the round but deals only its own small keep damage.
  - A points draw: both sides deal half damage from their survivors.
  - **Sudden death:** from round 8, all keep damage grows by 25% per round (round 8 ×1.25, round 9 ×1.5, ...), so
    late matches resolve (`suddenDeathPct`).
  - **Match length** comes from these numbers alone: there is no final round and no forced end. A surviving squad
    deals 55 × its cost tier × (1 + level) / 2 and the Lord 60 × (9 + level) / 10, so a clear win hurts much more
    than a narrow one. Matches average 8–9 rounds and almost never pass round 12 (see `docs/BALANCE.md`).
  - Keep damage is clamped to the life the Keep has left, in the result, the replay's `keepHit` events and the history.
- **Conceding:** a player may give up at any time (`concede(state, seat)`; the `concede` message, or leaving a running
  match). The match ends at once, the opponent wins, and `overReason` is `'concede'`. A lost connection is not a
  concession: the AI plays the seat after the grace period until the player returns.
- A Keep is also a structure on the map with its own HP and weak arrow towers. Survivors physically walk to it and hit it. The HP removed equals the formula above, not raw unit damage, so that balance stays predictable.

## 2. Economy and limits

- **Supply** (gold): 300 in round 1, then income of `200 + 25 × round`, capped at 500 per round.
  - The schedule is the same for both players every round, whoever is ahead. There is no comeback gold and no
    underdog deployment (`PlayerState.comeback` is kept for older UIs and is always zeros).
  - Unspent gold carries over.
- **Deploy points (the per-round unit limit, weighted):** every round each player has **4 deploy points**, the same for both
  players. A squad's **deploy weight** is set by its cost: **100 gold = 1**, **150–300 = 2**, **400+ = 3**. So a round
  can bring four cheap squads, two mid ones, or a Golem and a cheap squad. Only choices add to it: the Marshal's passive
  (+2 points) and each "of Command" relic you picked (+2 points). The code and the UI use the same whole numbers
  (`deployWeight` 1/2/3 against `DEPLOY_BUDGET` 4, `DEPLOY_BONUS` 2 per bonus; `PlayerState.deploysUsed` /
  `deployLimit`), and the UI writes them "Deploys left: 3 of 4 this round". (They were once shown halved, as "½",
  "1" and "1½" of 2; only the display changed.) Selling a squad in its round refunds its
  weight. Upgrades and equipping have no limit.
- **Army cap:** 16 squads.
- **Unit unlocks (no random drafts):** you start with your Lord's 2 signature units. Every round, round 1 included, you may unlock **any one** locked unit whose `minRound` has come: in round 1 any unit of the basic pool, from round 2 any unit at all (the Dragon from round 5). It is a free strategic choice from the full list, the same rule for both players (`unlockOptions`; `PlayerState.draftOptions` holds that list). This is the Mechabellum-style counter-picking arms race, without the luck of the draw.
- **Squad level-ups:** gold upgrades a squad from Lv1 to Lv5. Every level costs the same, **40% of the unit's cost**
  (`LEVEL_COST_PCT`; a Lv5 squad costs 2.6× its price in all). Each level gives +25% HP and +20% damage, and Lv2 opens
  the relic slot. **Swarm squads level by adding soldiers instead** (`squadSizeAt`, `SWARM_GROWTH_PCT` = 25): each
  level adds 25% of the base squad size, rounded down (Militia 12 → 15 → 18 → 21 → 24; Skeletons and Levy 10 → 12 → 15
  → 17 → 20), with no per-soldier gain. A grown squad adds a file or a rank (`formationGrid`), and its
  ground footprint is always that of its Lv5 size, so a level-up never makes it overlap. Levelling is a real alternative to recruiting: a new squad is more raw power, a level is cheaper,
  needs no deployment and no army slot, and makes a squad's items count for more.
- **Selling** in the round a squad was deployed is an undo: it refunds everything spent on it (its cost and any
  level-ups). A squad deployed in an earlier round refunds nothing.
- **Relocation (Mechabellum-style; `squadLocked`, `relocationsLeft` in `src/sim/match.ts`).**
  - **Locked:** a squad deployed in an earlier round is locked in place. The server refuses a move of it.
  - **Free:** the Lord, every round; a squad bought this round, until the battle starts; and any squad's **formation**
    (§3: wide or deep), which changes how it stands, not where. Squads no longer turn: rotation measured as noise
    (docs/reviews/POSITIONING-AND-ECONOMY.md §1) and was removed; every squad faces the enemy.
  - **No free moves.** A round has 0 relocations.
  - **Muster** (`{t:'muster'}`) is taken **instead of that round's unit unlock**: it allows **3 relocations**
    (`MUSTER_MOVES`) of locked squads that round. A relocated squad may be moved again as often as you like, and moving
    it back to where it stood gives the relocation back, so a Muster is three squads, not three drags. It is offered
    from round 2, once a round, and cannot be taken after the unlock (or the unlock after it). When nothing is left to
    unlock, Muster is still offered and then costs nothing.
  - **"of the March"** (a Rare+ relic suffix): each one worn when a round begins allows one relocation that round
    without a Muster, at most 2 (`MARCH_CAP`). A Muster adds its three on top.
  - **Selling is not a way round it:** an older squad refunds nothing, so selling and rebuying it costs the full price,
    deploy points, its levels and (until re-equipped) its items.
  - The rule is the same for both seats (`tests/sim.relocation.test.ts`).
- **The deploy grid.** Squads are placed on a grid of **2 m tiles** covering the deploy zone (38 × 18 tiles,
  `DEPLOY_GRID` / `DEPLOY_TILE` in `src/sim/match.ts`). Each squad takes a rectangle of whole tiles (`squadTiles(type,
  formation)`: the ground its formation needs at its Lv5 size, so a level-up never outgrows it), its centre is the
  rectangle's centre, and two squads of a player never share a tile: a deploy or move onto another of your squads is
  refused ("overlaps another squad"). The server snaps any spot it is sent to the nearest grid spot for that shape
  (`snapToGrid`); the client already sends grid spots. The grid is laid out in each seat's own frame, so the two sides
  are exact mirror images. Planning draws the tile lines (G hides them) and every squad's own rectangle, so where one
  squad's ground ends and the next begins is always visible; the squad being placed shows green or red tiles.
  - A type's wide and deep rectangles have the same odd/even size each way, so **a change of formation keeps the
    centre**: the rectangle grows or shrinks around it. The new tiles must be free and inside the grid. A squad that
    may move steps to the nearest ground that fits (`{t:'move', formation}` moves and re-forms in one intent); a squad
    locked in place keeps its formation until its neighbours make room.

## 3. Units (squads)

The battlefield is continuous (only placement uses the 2 m deploy grid, §2): **80 m wide (x) × 120 m long (y)**.
- Player 0 deploys in y ∈ [4, 40] and their Keep is at y = 0.
- Player 1 deploys in y ∈ [80, 116] and their Keep is at y = 120.
- The field is **mirrored** for fairness: player 1's terrain is player 0's rotated 180°.
- **March speeds are kept within about 2:1 among the units that fight in the line** (2026-11-29): Golems 2.0 m/s,
  Knights 2.4, infantry 2.6 to 3.2, Berserkers 3.2, fliers 3.4 to 4.2, cavalry 4.0 to 4.2 (Lords alike: the flying Lords
  3.8 to 4.0). Siege stays slow (1.4 to 1.8). With 20 m from the zone's front edge to the river, a squad twice as fast
  as another must start 20 m behind it to arrive together, which the 36 m deep zone allows; at the old 3.6:1 (cavalry
  6.4 m/s against Golems 1.8) it needed 51 m, so slow-front / fast-back timing (Sync, Hard's speed stagger) could not
  be built. Raiders pick up enemies 6 m beyond the usual aggro range (`RAIDER_AGGRO`, was 12 m), so a screen has time
  to meet them before they turn onto the backline.

A squad is N identical soldiers with shared orders. Each soldier has its own HP and position.

| Unit | Squad size | Wheel class | Role | Weapon | Cost | Notes (FE flavour) |
|---|---|---|---|---|---|---|
| Militia | 12 | Swarm | chaff screen | sword | 100 | cheap; absorbs splash; grows by soldiers |
| Pikemen | 8 | Line | anti-cavalry | lance | 100 | brace |
| Berserkers | 6 | Line | melee DPS | axe | 150 | lifesteal 20%; fast attack |
| Archers | 9 | Ranged | ranged | bow | 100 | range 25 m |
| Knights | 4 | Line | tank | lance | 200 | armor: −60% from arrows and physical; weak to magic |
| Cavaliers | 4 | Cavalry | flanker | sword | 200 | fast; charge: first hit ×2 |
| Mages | 4 | Magic | AoE | fire tome | 200 | 3 m splash; ignores armor |
| Clerics | 3 | Magic | support | staff | 150 | heal the nearest wounded ally squad; no attack |
| Pegasus Knights | 3 | Air | air raider | lance | 200 | flier: ignores terrain, only hit by bows, magic and fliers |
| Ballista | 1 | Siege | bolt-thrower | bolt | 200 | range 40 m; pierces in a line |
| Trebuchet | 1 | Siege | artillery | stone | 300 | range 60 m; 6 m splash; slow turn; min range 12 m |
| Stone Golem | 1 | Giant | giant tank | fists | 400 | Large; huge HP; slow; stomp AoE |
| Wyvern Riders | 2 | Air | heavy air | axe | 300 | flier + Large; melee vs ground and air |
| Dragon | 1 | Air | late game | fire breath | 500 | flier + Large; cone AoE; unlockable from round 5 only |

- **Formation (`Formation`, `{t:'formation'}`, `formationGrid` / `formationOf` in `src/sim/data/units.ts`).** Every squad
  of three or more soldiers stands in one of two formations. It replaced rotation (facing), is chosen per squad in
  planning or on deploy, is **free at any time, also for a squad locked in place** (rotation was free too; the new
  shape needs its tiles free, §2), and lasts from round to round. Squads of one or two (and the Lord) have none.
  - **Deep** (the default): a block, one file wide for up to 3 soldiers, two for up to 8, three for up to 16, then
    four. It is the squad exactly as its numbers describe it: a player who never touches the control changes nothing.
  - **Wide:** a line of one rank for up to 6 soldiers, two for up to 16, then three. Spread out, it takes
    **40% less** damage from every hit that was not aimed at the soldier (`WIDE_AREA_PCT`: splash, cones, piercing
    bolts, cleaves, stomps, meteors and skill blasts). With no ranks behind the first, it takes **50% more** from melee
    blows aimed at it (`WIDE_MELEE_PCT`).
  - So it is a read of the enemy army: wide against mages, siege, giants and dragons; deep against a melee line or a
    cavalry charge; an archer line stands wide until raiders come for it.
  - The geometry alone decides nothing in this sim (a line against a column of the same men measures as noise, like
    rotation did), which is why the trade-off is two explicit numbers. Both were set by measurement (`docs/BALANCE.md`).
  - **Hidden like positions:** the enemy sees each squad's formation as it stood in the last battle
    (`EnemyView.lastArmy`), never this round's. Nothing is rolled; the seats mirror (`tests/sim.formation.test.ts`).
- **The counter wheel (the one counter rule).** Every unit (`UnitDef.class`) and every Lord (`LordDef.class`) belongs
  to exactly one of 8 classes. Each class beats the next one around the ring and is beaten by the one before it:
  **Swarm → Giant → Line → Cavalry → Ranged → Air → Siege → Magic → Swarm** (`src/sim/data/wheel.ts`). A unit deals
  **`COUNTER_PCT` = 150%** damage to a unit of the class it beats (`constants.ts`); every other pairing is neutral.
  Ranged squads aim first at the class they beat (archers at fliers, siege at casters). Healers count as Magic. The
  reasons: many bodies drag a giant down (Swarm > Giant); a giant tramples a packed formation (Giant > Line); braced
  pikes and shields stop the charge (Line > Cavalry); riders ride down the archers (Cavalry > Ranged); bows shoot fliers
  down (Ranged > Air); fliers dive on crews who cannot aim upwards (Air > Siege); siege outranges and splashes fragile
  casters (Siege > Magic); splash wrecks packed weak men (Magic > Swarm). If playtests feel flat, the planned fallback
  is a second, smaller bonus (×1.25) against the class two steps ahead; it is not built.
- **Removed with the wheel (2026-11-16):** the weapon triangle (sword > axe > lance, ±25%), every per-unit tag bonus
  (`UnitDef.effective`: Pikemen ×2.5 vs mounted, Skeleton Spearmen and Spear Levy ×2 vs mounted, Ballista ×2 vs Large,
  Archers, Bone Archers and Camel Archers ×1.25 vs fliers), the crushing ×1.5 vs Armored (crushing still ignores half
  of armour) and the brace −30% from mounted melee (brace still cancels the charge's double blow). Item affixes
  ("Slaying"), legendary powers (Kingsbane: ×3 to Lords and the Giant class) and Lord passives stay: they are choices,
  not the base rule.
- **Kept as stats:** armour, magic resistance, splash and "melee cannot hit fliers". They must never contradict the
  wheel (Line armour must not make Magic useless against it, and so on).
- Every faction has a Siege unit, so every roster has an answer to Magic: the Ballista and Trebuchet, the Corpse
  Catapult, and the Sun Mirror (added 2026-11-17; before it the Caliphate had nothing that beat Magic).
- **Fliers** ignore terrain and can only be hit by bows, magic, bolts and other fliers. Shots from the ground lose 30% against them (`FLIER_EVADE_PCT`).
- **Tags:** `mounted`, `armored`, `flier`, `large`, `infantry`. They drive mechanics (who can hit fliers, Slaying affixes, Lord passives), not counters.
- **Stats:** the sim agent tunes HP, damage, attack interval, range, speed, armor and magic resist per soldier, and they live in `src/sim/data/units.ts`.
- **Balance target:** no unit's cost-normalised win-rate is outside 40–60% across the bot tournament (§8); every unit has exactly one hard counter, the class before it on the wheel.

## 4. Lords (the "commander" / FE-Lord layer, also the ARPG hero)

At match start, each player picks a faction (§4b) and one of its four Lords. Every faction has one Lord in each role (infantry, magic, armour, fliers), and each newer Lord's passive and ability have a clear counterpart in the Kingdom Lord of the same role, so the twelve balance against comparable numbers. They are mirrored-available, so both players can pick the same one. The Lord:
- Is a single hero unit on the field, deployed like a squad. It does not count against the deployment limit.
- Gains XP from kills, levels up during the match (to Lv10), and has **3 item slots** (weapon, armor, relic) from the start.
- Has a passive and an active ability that fires automatically in battle.
- Has a **wheel class** (§3): the class of its body or mount, checked against its data and model:
  - Marshal Aldric: **Line** (armoured, on foot);
  - Archmage Sefa: **Magic**;
  - Warden Hrolf: **Line**;
  - Skylady Ione: **Air** (pegasus);
  - Lich-Priest Morthen: **Magic**;
  - Sultana Zahira: **Line**. She fights on foot: her model is a warrior queen with a scimitar and a sun banner, and her tags are `infantry`;
  - Death Knight Vaelric: **Line**. He is on foot too: a plate-armoured knight with a greatsword, tagged `infantry`;
  - Ossuary Warden Gorrath: **Giant**. His body is a hulking bone-and-iron colossus (one of the largest Lord models);
  - Drake Rider Nyssara: **Air**;
  - Grand Vizier Kasim: **Magic**;
  - Rajah Bahadur: **Giant** (the war elephant);
  - Roc Rider Amira: **Air**.

| Lord | Signature units | Passive | Auto ability |
|---|---|---|---|
| **Marshal Aldric** (sword) | Militia, Cavaliers | +2 deploy points per round | Rally: +40% attack speed to squads within 20 m for 10 s |
| **Archmage Sefa** (tome) | Mages, Clerics | Magic damage +55% | Meteor: a 10 m AoE at the densest enemy cluster (18 + 3 per Lord level) |
| **Warden Hrolf** (axe) | Berserkers, Knights | Keep +800 HP; squads +10% HP | Bulwark: allies within 12 m take −40% damage for 6 s |
| **Skylady Ione** (lance) | Pegasus, Archers | Loot picks see 4 items instead of 3 | Skyfall: dive on the furthest enemy ranged squad |
| **Lich-Priest Morthen** (tome; Ashen Covenant) | Skeleton Spearmen, Grave Acolytes | Squads deal +12% damage | Necromancy: raises 3 (+1 per 3 Lord levels) skeletons from the fallen within 25 m |
| **Sultana Zahira** (sword; Sun Caliphate) | Spear Levy, Camel Archers | Squads attack 12% faster | Radiance: 20 (+4 per Lord level) magic damage to enemies within 8 m, and as much life restored to allies |

The other six Lords of the Ashen Covenant and the Sun Caliphate. The exact numbers live in `src/sim/data/lords.ts` (the
constants above each Lord) and are what the tournament tuned; the text the game shows is built from them.

| Lord (role, plays like) | Signature units | Passive | Auto ability (one mechanic each) |
|---|---|---|---|
| **Death Knight Vaelric** (greatsword; Ashen; infantry, like the Marshal) | Skeleton Spearmen, Wraith Riders | Infantry squads (and he) deal +15% damage | **Soul Reaping**: allies within 20 m drain 35% of the damage they deal as life for 10 s (Rally's aura, with life instead of speed) |
| **Ossuary Warden Gorrath** (bone maul; Ashen; armour, like the Warden) | Grave Knights, Bone Archers | Keep +500 HP; squads +8 armour | **Grave Taunt**: needs 3 enemies within 10 m; they must attack him for 5 s while he takes 40% less damage |
| **Drake Rider Nyssara** (lance, flier; Ashen; fliers, like the Skylady) | Wraith Riders, Bone Archers | Squads move 10% faster | **Plague Breath**: dives onto the densest enemy cluster within 30 m (3 or more within 4.5 m): 120% of her damage as magic, then a plague of 10 (+1 per level) a second for 3 s |
| **Grand Vizier Kasim** (staff; Caliphate; magic, like the Archmage) | Djinn-Binders, Sun Priests | Magic squads attack 20% faster | **Djinn Whirlwind**: on the densest enemy cluster within 40 m, 4 s: each second 10 (+2 per level) magic damage within 5 m and a 40% slow |
| **Rajah Bahadur** (war elephant, Large; Caliphate; armour and giants, like the Warden) | Scimitar Guard, Mamluk Lancers | Giants (and he) +20% life and +10 armour | **Stampede**: charges through the nearest ground enemy within 12 m, trampling everything within 2.8 m of the path for 40 (+6 per level) and throwing it 2 m aside; he ends the charge where it stops |
| **Roc Rider Amira** (bow, flier; Caliphate; fliers, like the Skylady) | Camel Archers, Mamluk Lancers | Archer squads deal +25% damage | **Talon Strike**: the roc seizes the toughest enemy within 30 m that is not Large, strikes it for 250% of her damage, drops it 8 m towards her own lines and stuns it for 1.5 s |

Every Ashen Lord is undead (the Sultana's sunlight and the Sun Priests burn them for 50% more). A taunted soldier keeps
its taunt only while it can hit the Warden (fliers cannot be made to strike him from the ground); a stunned soldier
neither moves nor attacks. All six are integer-only and seat-symmetric (`tests/sim.lords.test.ts`, `tests/sim.mirror.test.ts`).

If the Lord dies in battle, it respawns next round like everything else. The death only costs you its presence in that fight.

**Stance (the Lord's orders for the battle; `LordStance`, `{t:'stance'}`, `lordStance` in `src/sim/match.ts`).** In
planning the player tells the Lord how to behave in the coming battle. It is free, can be changed as often as you like
until you are ready, and lasts from round to round.
- **Advance** (the default): he marches on the nearest enemy squad like any squad. A player who never touches the
  control gets exactly the battle the game had before stances.
- **Hold:** he waits on the spot he was placed on until an enemy soldier comes within **25 m** of it (`HOLD_WATCH`), or
  until no other squad of his army is left; from then on he advances. While he waits he strikes only what is in his
  reach. Posted at the front edge he joins a few seconds after the lines meet; posted deep he is a late reserve.
- **Follow a squad** (picked by clicking it): he stays **6 m behind** that squad's centre (`FOLLOW_BEHIND`, towards his
  own Keep) and leaves the spot only for enemies within 14 m of it (`HOLD_LEASH`; a ranged Lord: his range + 3 m). When
  the squad falls he advances. Selling the squad puts him back on Advance.
- **Hidden like positions:** the stance lives on the Lord's squad (`Squad.stance`), so the enemy sees the stance he
  fought the *last* battle with on his ghost (`EnemyView.lastArmy`), never this round's.
- It is an input of the battle like a position: nothing is rolled, the same orders always give the same battle, and the
  seats mirror (`tests/sim.stance.test.ts`, `tests/sim.mirror.test.ts`).
- What it is worth is measured in `docs/BALANCE.md`: in Hard's hands the flying Lords and the Archmage gain a great deal
  from following a squad (alone they reach the enemy long before their army); every other Lord is best on Advance; Hold
  loses a little wherever the Lord is posted, so it is a tool for a particular plan, not a default, and the bots never use it.

A Lord is strong but must not carry the army: the balance target is that a Lord deals 25% or less of its army's
damage on average (see `docs/BALANCE.md`). Lord power therefore sits in the passive and the army-wide ability
rather than in the hero's own stats, and Lord levels come slowly (Lv10 needs 1375 XP).

## 4b. Factions

There are three playable factions, so a match is no longer two copies of one army. Each player picks a faction at
match start, then one of its Lords. Either player can pick any faction, including the same one.

- **A faction is a roster and nothing else.** Only its units can be unlocked (`unlockOptions`), and its Lords start
  with two of them. Income, loot offers, the deployment limit, keep HP and every rule of battle are identical for all
  factions (§0). Items and skills are faction-neutral: every unit maps onto one of the existing skill classes.
- **Picking** (`lordPick` phase): `{t:'pickFaction', faction}` is optional and can be changed until the Lord is picked;
  `{t:'pickLord', lord}` must name a Lord of that faction, and a Lord picked without a faction implies its own. The
  enemy's faction and Lord stay hidden until both have picked.
- Every unit has a **wheel class** (§3), the one counter rule for all three rosters, and names the Kingdom unit it
  plays **like** (`UnitDef.like`), its battlefield role, which the bots use for formations. Unit ids are also the renderer's model ids.
- **Balance levers** (`src/sim/data/balance.ts`): `UNIT_POWER` per unit, `LORD_POWER` per Lord, and `FACTION_POWER`
  per faction in per mille, applied to every unit of the faction. The target is equal-level play (Hard vs Hard), as
  two humans play; see `docs/BALANCE.md`.

**1. The Oathsworn Kingdom** (blue, steel, gold): the original 14 units and Lords. The broadest roster, with healers.

**2. The Ashen Covenant** (bone white, ash grey, tarnished bronze, green soul-fire). No healers; the fallen rise instead.

| Unit (id) | Size | Cost | Kind (wheel class) | Plays like | What it does |
|---|---|---|---|---|---|
| Skeleton Spearmen (`skeleton`) | 10 | 100 | infantry (Swarm) | Pikemen | chaff; braces against charges; grows by soldiers |
| Grave Knights (`grave_knight`) | 4 | 200 | infantry (Line) | Knights | heavy armour (55%); drains 10% of its damage as life |
| Bone Archers (`bone_archer`) | 9 | 100 | ranged (Ranged) | Archers | 24 m bows |
| Wraith Riders (`wraith_rider`) | 4 | 200 | mounted (Cavalry) | Cavaliers | charge and raid the backline; **ethereal**: 45% less physical damage, 40% more magic damage; spectral steeds are not `mounted` (Slaying-vs-mounted misses them), but they are Cavalry on the wheel |
| Grave Acolytes (`grave_acolyte`) | 3 | 200 | caster (Magic) | Mages | 18 m soul bolts that drain 30% as life; **raise the fallen** as skeletons (3 + squad level per battle) |
| Bone Drake (`bone_drake`) | 1 | 300 | flier (Air) | Wyvern | Large flier, 2 m sweep; arrows rattle through its ribs (40% armour), magic is the answer |
| Corpse Catapult (`corpse_catapult`) | 1 | 300 | siege (Siege) | Trebuchet | 55 m, 5 m splash; **plague**: hits fester for 4 damage a second over 3 s |
| Bone Golem (`bone_golem`) | 1 | 400 | giant (Giant) | Golem | Large, stomps, crushing blows ignore half of armour |

Lords: the **Death Knight** (`deathknight`), the **Lich-Priest** (`lich`, a soul-lantern caster), the **Ossuary Warden** (`ossuary`) and the **Drake Rider** (`drakerider`); models `lord_<id>`. Raised skeletons (by Acolytes, the Lich
or the Gravebloom legendary) are summoned soldiers of type `skeleton` (120 life, 16 damage a blow): they fight until the
battle ends and are gone.
Each side can raise a given corpse once; Lords and Large units leave no usable corpse.

**3. The Sun Caliphate** (white, ochre, turquoise, gold). Fast, blessed and hard to pin down.

| Unit (id) | Size | Cost | Kind (wheel class) | Plays like | What it does |
|---|---|---|---|---|---|
| Spear Levy (`spear_levy`) | 10 | 100 | infantry (Swarm) | Pikemen | chaff; braces; grows by soldiers |
| Scimitar Guard (`scimitar`) | 6 | 150 | infantry (Line) | Berserkers | fast sword line |
| Camel Archers (`camel_archer`) | 4 | 200 | ranged (Ranged) | Archers | mounted bows: 18 m range, fast, tougher than foot archers |
| Mamluk Lancers (`mamluk`) | 4 | 200 | mounted (Cavalry) | Cavaliers | armoured shock cavalry: charge, raid the backline |
| Djinn-Binders (`djinn_binder`) | 4 | 200 | caster (Magic) | Mages | whirlwind: 3 m splash that **slows 25%** for 2 s |
| Sun Priests (`sun_priest`) | 3 | 150 | caster (Magic) | Clerics | heal; **bless**: what they heal attacks 15% faster for 4 s; **radiant**: their sunbolts deal 50% more to the undead |
| Bound Djinn (`djinn`) | 2 | 300 | flier (Air) | Pegasus | flier with wind-blades: melee that deals magic damage; not Large |
| War Elephant (`war_elephant`) | 1 | 400 | giant (Giant) | Golem | Large, tramples (3 m); **howdah archers** let it strike fliers in reach; from round 3 |
| Sand Golem (`sand_golem`) | 1 | 300 | giant (Giant) | Golem | Large; **regenerates 1.5% of its life a second** |
| Sun Mirror (`sun_mirror`) | 1 | 250 | siege (Siege) | Ballista | Large; a crewed bronze mirror that focuses the sun into a **single-target beam** at 45 m (no splash, unlike the Trebuchet and the Corpse Catapult); **burning**: the target takes 12 damage a second for 3 s; hits fliers; slow |

Lords: the **Sultana** (`sultana`, a sun-banner commander), the **Grand Vizier** (`vizier`), the **Rajah** (`rajah`) and the
**Roc Rider** (`rocrider`); models `lord_<id>`. Sunlight burns the dead: the Sultana's blade and her Radiance deal 50% more
to the undead (Ashen units, the Ashen Lords, raised skeletons; `SULTANA_HOLY`).

Future work: one or two faction-flavoured item skills.

## 5. Loot (the core replacement for spell cards)

After every round, each player picks **1 item from 3**, in the next planning phase. **Both players are offered
exactly the same items** (`rollLoot`, seeded by the match and the round only), and simply pick differently:

- **One item per slot, one kind per slot.** Every offer is a **weapon (offence)**, an **armor (defence)** and a
  **relic (utility)**, so there is always something usable. The offer does not look at either army. Skylady's passive
  adds a fourth item of the same rarity in a rolled slot (two Skyladies see the same one).
- **Equal power.** All items of one offer share **one rarity** (`lootRarity`) and so **one power budget**
  (`itemBudget`: `ITEM_BUDGET[rarity]` at item level 1, +`BUDGET_GROWTH`% per level). After rolling, an item's
  implicit and affixes are scaled so its `itemPower` equals the budget (flags such as Phoenix and Command, the skill
  and the legendary power are counted first). The choice is "what does my army need against this enemy?", never
  "take the biggest number".
- **A fixed rarity schedule by round**, applied to the whole offer, with no rarity rolls and no bonus tier for the loser:

  | Rounds | Offer |
  |---|---|
  | 1–2 | 3 Magic |
  | 4 on | 3 Rare |
  | every 3rd round (3, 6, 9, 12...) | **3 Legendary** |

- Affix values, legendary powers and skills still vary from round to round (rolled from the shared seed), and one
  offer never shows the same legendary power or skill twice.

**Rarity tiers and affix counts** (ARPG-style, Diablo-like naming and colours):

| Rarity | Colour | Affixes | Budget at ilvl 1 |
|---|---|---|---|
| Common | white | 0 + base implicit (not offered any more; kept for old items) | 10 |
| Magic | blue | 2 | 20 |
| Rare | yellow | 3 (or 2 and an active skill) | 36 |
| Legendary | orange | 2 affixes + 1 legendary power (worth `LEGENDARY_POWER` = 16) | 40 |

- **Slots:** a squad has Weapon and Armor from Lv1 and Relic from Lv2 (`SLOT_UNLOCK_LEVEL`; it was Lv3 until 2026-11-18: one level, 40% of the unit's price, now opens every slot). The Lord has all three from the start. An item applies to *every soldier in the squad*.
- **Bases** (by slot; the implicit is of the slot's kind):
  - Weapon: Steel Blade (+damage), Ironbark Bow (Slaying fliers), War Axe (attack speed), Ash Spear (Slaying
    mounted), Grimoire (crit).
  - Armor: Mail Hauberk (+life), Warded Robe (+magic resist), Plate Cuirass (+armour), Studded Jerkin (thorns).
  - Relic: Bone Charm (leech), Sun Medallion (range), Rime Ring (frost), War Banner (move speed).
- **Affix pool by kind** (every affix rolls on exactly one slot):

  | Kind (slot) | Affixes |
  |---|---|
  | Offence (weapon) | Keen (+crit), Vicious (+damage), Slaying (+damage vs a tag), of Haste (+attack speed), of Embers (burn) |
  | Defence (armor) | Stalwart (+life), Plated (+physical reduction), of Warding (+magic resist), of Thorns (reflect melee), of the Phoenix (first death revived) |
  | Utility (relic) | Fleet (+move speed), Far-reaching (+range, ranged only), of the Leech (lifesteal), of Frost (slow on hit, stacks to 50%), of Command (+2 deploy points next round, Rare+), of the March (relocate 1 locked squad every round, Rare+; §2) |

  Leech sits in utility rather than offence or defence: it is sustain that only works through damage dealt, so it
  suits neither pure kind, and it keeps the relic worth taking for melee armies.
- **Legendary powers: narrow and build-defining.** Each power works **only on the wheel classes it is built for**
  (`LegendaryDef.best`; a Lord counts as the class of its body or mount). On any other squad the item is just its two
  affixes, so a Legendary that does not fit your army is a genuine pass. Tooltips show "Best on: <classes>".

  | Legendary | Slot | Power | Best on |
  |---|---|---|---|
  | Stormcaller | weapon | chain lightning to 3 nearby enemies for 30% | Magic, Air |
  | Kingsbane | weapon | triple damage to Lords and Giants | Siege, Cavalry |
  | Bloodthirst | weapon | each kill heals 10% and gives +10% attack speed (x3) | Cavalry, Air |
  | Earthshaker | weapon | every 4th attack deals full damage within 3 m | Giant, Line |
  | Frostheart | weapon | 40% slow; +30% damage to slowed enemies | Ranged, Magic |
  | Hydra Volley | weapon | strikes 2 more enemies for 40% | Ranged, Siege |
  | Undying Oath | armor | each soldier rises once at 50% life | Line, Magic |
  | Mirror Aegis | armor | the first 3 projectiles per soldier are reflected | Air, Giant |
  | Sunfire Mantle | armor | burns enemies within 4 m | Line, Giant |
  | Lifebinder | armor | regenerates 1.5% life per second | Giant, Siege |
  | Ember Crown | relic | fallen soldiers explode for fire damage | Swarm |
  | Warhorn of Valor | relic | Swarm +4 soldiers, Line +2 (a Line Lord: +35% life and damage) | Swarm, Line |
  | Gravebloom | relic | slain enemies rise as skeletons (max 14) | Swarm, Cavalry |
  | Windrunner | relic | +40% move, +25% attack speed, 300% first strike | Cavalry, Ranged |

  Every class has at least one Legendary built for it.
- **Skill items:** a Rare item has a 50% chance to grant an **active skill** in place of its last affix (§5b). Skill
  items are class-locked and their tooltip shows the skill block and "Usable by: ...". The offer is the same for both
  players, so a skill item may suit one army better than the other: that is part of the choice.
- **Unequipping:** items can be moved between squads freely during planning. A sold squad's items go to your stash.
- **Balance:** item power is budgeted (see above), so one item ≈ 20–35% of the squad's base value, and every item of an offer is worth the same. Affix values scale with the round (item level). Offers are rolled once per round from the match seed, so both players get the same items.

## 5b. Skills

Everything a squad can do is data, so the inspector can show it (`src/sim/data/skills.ts`):

- **Innate abilities** (`unitSkills(type)`): the unit's traits and counters with their real numbers, e.g. Brace,
  Charge, Heal (active, 1.5 s), "Flying bane ×2", Piercing bolt, Stomp, Fire breath, Crushing, Heavy armor.
- **Lord skills** (`lordSkills(lord, level)`): the passive and the auto ability with its cooldown
  (Rally 14 s, Meteor 15 s, Bulwark 17 s, Skyfall 18 s).
- **Item skills and legendary powers** (`squadSkills(squad, lord)` adds these to the two lists above).

**Unit classes** gate skill items. Every unit type has exactly one class; a Lord has `lord` plus the class of its
fighting style. Knights do not cast fireballs: `applyIntent` refuses to equip a skill item on the wrong class
("only Casters can use Fireball"), and the battle ignores a skill on the wrong class.

| Class | Units |
|---|---|
| caster | Mages, Clerics, Archmage Sefa (and the Ashen and Caliphate casters, the Lich-Priest, the Grand Vizier) |
| infantry | Militia, Pikemen, Berserkers, Knights, Marshal Aldric, Warden Hrolf (and their counterparts, the Sultana, the Death Knight, the Ossuary Warden) |
| ranged | Archers, Bone Archers, Camel Archers |
| mounted | Cavaliers, Wraith Riders, Mamluk Lancers |
| flier | Pegasus Knights, Wyvern Riders, Dragon, Skylady Ione, Bone Drake, Bound Djinn, the Drake Rider, the Roc Rider |
| siege | Ballista, Trebuchet, Corpse Catapult |
| giant | Stone Golem, Bone Golem, War Elephant, Sand Golem, the Rajah |
| lord | all twelve Lords |

**Item skills.** It is an auto-battler, so a squad casts a skill by itself whenever its cooldown is up and its
trigger holds (checked 4 times a second; the first cast is possible 2 s into the battle). `L` is the item level
(the round the item dropped in). Flat damage goes through the usual armour and resistance rules.

| Skill | Slot | Classes | Cooldown | Trigger | Effect |
|---|---|---|---|---|---|
| Fireball | weapon | caster | 10 s | 3+ enemies bunched within 22 m | 36 + 6L magic damage within 3.5 m; burns 3 + L/2 per second for 3 s |
| Chain Lightning | weapon | caster | 8 s | an enemy within 20 m | 40 + 6L magic to the nearest enemy, leaps to 4 more at −20% each |
| Frost Nova | relic | caster | 10 s | 2+ enemies within 7 m of the squad | 28 + 5L magic and a 50% slow for 4 s within 7 m |
| Mending Light | relic | caster | 8 s | an allied squad within 18 m below 70% life | restores 14 + L % of max life to every soldier of the most wounded squad |
| Shield Wall | armor | infantry, giant | 14 s | in combat and below 85% life | the squad takes 28 + 2L % (max 50%) less damage for 5 s |
| War Cry | relic | infantry, lord | 16 s | an enemy within 8 m | allies within 10 m attack 14 + 2L % faster for 6 s (no stacking with Rally) |
| Cleave | weapon | infantry | 12 s | 4+ enemies within 4 m | for 4 s melee blows also hit enemies within 2.5 m of the target for 40 + 4L % damage |
| Fire Arrows | weapon | ranged | 10 s | enemies in bow range | an extra volley at full damage; each hit burns 4 + L per second for 3 s |
| Pinning Shot | weapon | ranged | 9 s | enemies in bow range | an extra volley at 60 + 5L % damage that slows by 50% for 4 s |
| Rain of Arrows | armor | ranged | 14 s | 5+ enemies bunched in bow range | 3 waves of 11 + 2L physical damage on a 5 m circle (hits fliers) |
| Thunderous Charge | weapon | mounted | 14 s | the first impact, then whenever ready | 30 + 5L physical within 3 m; ground enemies are thrown back 2 m |
| Trample | armor | mounted, giant | 10 s | 3+ ground enemies within 3.5 m | 36 + 6L physical and a 30% slow for 2 s within 3.5 m |
| Dive Strike | weapon | flier | 12 s | the squad reaches an enemy | every soldier strikes its target for 180 + 12L % damage, also hitting within 2 m |
| Incendiary Payload | weapon | siege | 14 s | 3+ ground enemies bunched in range | the ground within 4 m burns for 4 s, 6 + L magic damage per second |

**How skills enter loot.** No new item bases: a Rare item has a 50% chance (`SKILL_CHANCE`) to grant a skill of its
slot instead of its last affix, so a skill Rare has 2–3 affixes plus the skill, and its name ends in the skill
("Doom Brand, Vicious Grimoire of Fireball"). Common and Magic items never grant skills, and a Legendary keeps its
legendary power instead, so the rarity tiers stay distinct. Offers are identical for both players and do not look
at their armies; one offer never shows the same skill twice.

**Bots.** All three levels choose from the same shared offer and the full unlock list. Easy ignores skills (random loot, random unlocks, random equips; the class gate simply refuses bad ones). Normal picks
the strongest usable item and puts it on its most valuable squad that can use it. Hard weighs each skill by how
often its trigger will hold against the enemy's last army (Frost Nova and Pinning Shot against cavalry and fliers,
area skills against infantry) and re-gears every round.

## 6. Battlefield

- Mirrored terrain features are seeded per match:
  - **Forest** patches: units inside take 40% less ranged damage (a flat reduction; nothing "misses"), and movement is slowed 30%.
  - **Hills** give +15% range and damage to ranged units standing on them.
  - **A river** across the middle (y ≈ 55–65) with 2–3 bridges/fords: −50% speed in the water; fliers ignore it.
  - **Ruins** (light cover, −25% ranged damage taken).
- Pathing uses a flow field per side over a 1 m nav grid, so 100+ soldiers path cheaply. Soldiers separate from each other (boids-style) and squads keep a loose formation until engaged.

## 7. Battle simulation (deterministic, server-authoritative)

- Fixed tick **20 Hz**. Integer / fixed-point math only. No `Math.random`, `Date`, `Math.sin`, `Math.sqrt` or `Math.hypot`; use integer approximations and lookup tables. The battle uses **no random numbers at all**:
  - a critical hit (×1.5) comes on a per-soldier counter: with 20% crit every fifth attack is critical;
  - forest and ruins cover are flat reductions of ranged damage;
  - first attacks are staggered by a soldier's place in its own army, not by a seed.
- The server simulates the whole battle at the end of planning and sends a **compact replay**, which the clients only play back. The clients never simulate.
  - The replay is a **keyframe stream**: every 4 ticks (0.2 s), the quantised positions, facing and HP of every soldier. It also carries an **event list**: attack (with projectile type), hit, death, ability, keep hit, item procs, at tick precision.
  - Replay version 3 adds, in the same binary stream but decoded into their own lists so the classic event list is unchanged:
    - **skill casts** (`DecodedReplay.skills`): the casting soldier and squad, the skill, the target point, soldier and squad, the radius and the duration;
    - the **statistics ledger** (`DecodedReplay.tallies`): every 0.5 s, per (source squad, target squad, cause), the life removed (no overkill), the damage mitigated, the life restored (no overheal) and the hit count. Causes are plain attacks, burns, thorns, towers, legendary procs, Lord abilities, heals and each item skill.
    - a `squads` header (one row per squad, with its soldiers, skills and items).
  - **Debuff windows** are `ability` events emitted once when the debuff starts on a soldier (`tgt`), with `src` = the
    soldier that applied it and `dur` in ticks: `burn` (a burn, or the Corpse Catapult's plague; the damage ticks
    themselves are not events), `frost` (a slow), and `war_cry` with radius 0 (a Sun Priest's blessing).
  - `squadStatsAt(decoded, tick)` reads the ledger into per-squad statistics (damage dealt, taken and mitigated, healing done and received, kills, losses, soldiers, skill casts and totals, HP over time). It is the single source of truth for the inspector and the battle report. `squadSheet` / `replaySquadSheet` give a squad's stats "base → effective", items and skills.
  - The size target is under 400 KB uncompressed for a 90 s battle with 200 soldiers. Use delta and RLE encoding if needed, and gzip via `permessage-deflate`.
- Targeting: nearest valid enemy, biased by the unit role (ballista → Large, archers → fliers in range, cavalry → backline after charging).
- **Targeting and routes** (`src/sim/route.ts`, 2026-11-29). "Nearest" is the real walk, not the straight line: a
  ground squad reckons an enemy across the river by the best way over (wading anywhere at half speed, a ford at 80%,
  a bridge at full speed), and it walks that route, along its bank to the crossing, then straight over. It never wades
  along the river. Fliers take the straight line. A marching squad at a bridge or ford files over it: its soldiers'
  places across the march are squeezed onto the crossing (`funnelX`), and it re-forms on the far bank; a squad wider
  than the bridge no longer sends its outer files wading beside it. Soldiers already fighting go straight for their
  enemy, water or not.
- **Sight and the siege of an open side.** A squad only goes for enemy squads within **30 m of walking** (`SIGHT`; a
  ranged squad: its range + 3 m if that is more). With none in sight it marches on the enemy Keep, and once within
  36 m of it, it **besieges it during the fight**: every 30 s of siege a squad deals its end-of-round Keep damage
  (`SIEGE_TICKS`, sudden death included), counted in the round's Keep damage on top of what the survivors deal. The
  Keep's two arrow towers shoot besiegers (24 damage every 1.5 s each). A Keep never falls during the fight (sieges
  stop at 1 HP); the round's end decides that. So a side left open is the enemy's road to the Keep: guard it, or win
  the other side fast enough to come back.
  - The stall rule (10 s with neither army hurting the other: the round goes to points) does not count tower fire,
    and does not fire while one side is marching on or besieging the other's Keep and the other is not at the enemy's
    Keep too: the besieged side must come back or race it. Both Keeps under siege for 10 s, the armies nowhere near
    each other, ends the fight on points.

## 8. Balance process (required)

- `tools/tournament.ts`: a headless bot-vs-bot round robin. Bots use different strategies: rush, ranged-heavy, armor, air, and a "counter-picker" that reads the opponent's last army. They also use random-but-sensible play.
- The tournament reports the win rate per Lord, per unit (cost-normalised presence in winning armies), per item legendary, and P0 vs P1 side advantage.
- Targets:
  - Side advantage under 52/48.
  - Every Lord between 45% and 55%.
  - No unit, legendary or item skill outside 40–60%.
  - A Lord deals 25% or less of its army's damage on average.
  - Average match 9–12 rounds, 95th percentile 15 rounds or fewer.
- Run it in CI tests at a small sample size, and fully by hand before tuning commits.

## 9. Presentation (AAA-in-browser targets)

- three.js WebGL2:
  - PBR materials with an HDR environment and ACES tone mapping.
  - Cascaded shadows. Bloom, SSAO (or GTAO), colour grading, vignette and depth-of-field in the battle cinematic camera.
- **Models:** an AI pipeline in which a local image model makes concept art and TRELLIS.2 turns it into a textured mesh. Blender then cleans up, decimates, auto-rigs the humanoids to a shared skeleton and retargets a CC0 animation set (idle, walk, run, attack variants, hit, death). Units carry LODs.
- **Crowds:** GPU-instanced skinned meshes using baked vertex-animation textures (VAT), so 200+ animated soldiers stay smooth.
- **VFX:** projectiles with trails, fire, lightning chains, heal glows, hit sparks, dust from marching, death ragdoll-ish falls, Keep destruction stages, and loot beams (rarity coloured) on the pick screen.
- **Camera:** free RTS camera in planning. During battle, a cinematic auto-director that cuts between the frontline, big hits and Lord abilities; you can override it.
- **UI:** a premium dark-fantasy HUD. The loot screen looks like an ARPG tooltip (rarity colours, affix lines, legendary orange text).

### Phones

A phone is a touch screen whose short side is at most 600 CSS px (`src/ui/device.ts`; `?compact=1` / `?compact=0`
force it). Tablets keep the desktop layout; touch works there too. Both orientations are supported.

- **The 2D planning board** (`src/ui/board-scene.ts`). Phones plan on it by default: the field from straight above,
  each squad its battlefield glyph on the rectangle of deploy tiles it takes (§2), the enemy's last-round ghosts,
  terrain as light washes, the march routes and timings, range rings and the Lord's stance. Held upright the whole field
  fits; on its side the board frames your half and the river. The 2D / 3D button on the actions rail (or V) switches,
  remembered per browser, for anyone. While the board is up the 3D renderer draws nothing (idle planning is 0 fps).
- **Compact layout** (`body.compact`): 13 px type and no key caps; notices as chips; the corner tools as a row
  (upright) or a column; the actions rail over the foot (upright) or down the side; the shop a strip that scrolls
  sideways; the squad panel a sheet over the top half (upright, your squads are below it) or a drawer on the right;
  toasts from the foot. Every control is at least 34 px.
- **Touch.** A tap on a shop card puts its ghost on free ground in your zone; drag it into place and press **Place** on
  the rail: letting go never deploys. A drag up out of the shop strip places by dragging (sideways scrolls the strip).
  A dragged squad or ghost rides 56 px above the finger. One finger on empty ground pans, two pinch. A long press shows
  any tooltip (a shop unit, an item, a button) and, on a squad, adds it to the selection or takes it out.
- **Battle.** On a screen taller than it is wide the camera widens its view to cover what a square screen would, so
  the director's shots and the planning home view keep their subject in frame.
- **Power.** Phones start on the low tier, battles cap at 30 fps unless the player chose otherwise, and the title
  shows a still instead of the live battle.
- **Install.** `app.webmanifest` and the home-screen meta tags let a phone add the game to its home screen and run it
  fullscreen, without the browser's bars.

## 10. Multiplayer

The same infrastructure as v1 (cue-club pattern):
- Rooms have 2 seats with codes and invite links, plus token rejoin.
- A **vs AI** option with three levels, all limited to what a player may see (`viewFor`):
  - **Easy** under-spends (about 65% of its gold), rarely levels up, drafts, loots and equips at random, doesn't
    counter-pick, and lines its army up in one naive row.
  - **Normal** reads the counter wheel exactly as Hard does (one unit score for every level) but misjudges more. It
    buys and unlocks counters to the enemy's last army, keeps a frontline and an answer to fliers, keeps part of its
    gold in reserve (per Lord, `NORMAL_RESERVE` in `src/sim/data/balance.ts`: the lever that keeps Normal against
    Normal even), equips each item on the most valuable squad it works on, and sets each new squad down in its role
    lane opposite what it beats. Squads are locked once placed (§2); it calls Muster when its locked squads stand far
    from what they beat (its archers away from the enemy's fliers, say) and no unit on offer is worth more. In
    practice that is mostly once its roster is fully unlocked and the Muster is free.
  - Every level **saves up** for a dear unit it wants (a Dragon costs more than a round's income).
  - **Hard** spends everything, sets each new squad and its Lord into a formation against the enemy's last one
    (counters opposite what they counter, raiders on the flank holding the enemy backline, melee set back by speed
    against a fixed pace so squads bought rounds apart still arrive together), gears squads by affix fit, and makes
    slot-aware level-ups and counter drafts. It calls **Muster** instead of an unlock after a round it did not win,
    when three of its locked squads stand far from their place in that formation and no unit on offer is clearly
    better than what it has; with nothing left to unlock it musters whenever a relocation is worth making.
  - **Easy** never musters.
  - A disconnected player's seat is played by Hard after the grace period, until they rejoin.
- Spectators are allowed (read-only seats beyond 2).
- **Conceding:** the `concede` message (or leaving a running match) ends the match with the opponent as the winner;
  `RoomView.over = { reason: 'concede', by: seat }`. A disconnect keeps the AI takeover.
- **Asset caching:** JSON metadata (`manifest.json`, VAT `.json`, `/asset-versions.json`) is `no-cache`; the server
  appends a `hashes` map to every `manifest.json` it serves and lists every art, texture and audio file's content hash
  in `/asset-versions.json`. A file requested with `?v=<hash>` is immutable for a year; without it, it revalidates.
- The server validates every intent with the shared rules. Hidden information is enforced *server-side*: planning snapshots sent to a player contain only the enemy's previous-round army, never their current changes.
