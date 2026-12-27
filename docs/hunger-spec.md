# The Hunger: build spec (contract between server and client)

Sandskimmers becomes **The Hunger**: a desert hide-and-hunt. One player starts as a blind
burrower under the sand. Everyone it eats becomes a burrower too. The last skimmer alive
when time runs out wins the round. Matches are best of N rounds.

Movement for both roles lives in `src/shared/sim.js` (`stepPlayer`, `launchDash`, `blink`, constants `K`, `HULLS`, `ROLE`).
It is shared by server and client prediction. Do not add randomness there.
Skimmers turn at 12 rad/s (a right angle takes four 30 Hz steps). Head-on rock
collisions divert some blocked movement sideways without changing the requested
heading. Burrowers turn at 4.2 rad/s and ignore rocks.

Play Now prioritises public rooms in the drop phase. Before last light, a new pilot
can replace an active bot skimmer whose danger level is zero, with no dash in progress
and at least 12 fuel. They keep its position, heading, fuel, shield and teleport charges, cooldowns and
consumables. They get their chosen hull and start with a fresh score and input queue.
If no seat qualifies, a new public room opens. Private parties keep their own rules.

## Rules (server, `src/game.js`)

Constants (put them in `C` in game.js):

| name | value | meaning |
|---|---|---|
| DROP_TIME | 8 | s, spawn + countdown before the hunt |
| LAST_LIGHT | 60 | s, final stretch of each round |
| INTERMISSION | 7 | s between rounds |
| MATCH_END | 12 | s results screen after the last round |
| FUEL_SMALL / FUEL_BIG | 9 / 24 | fuel per pickup (big = ~1 in 8) |
| FUEL_PICKUPS | 260 | target pickups on the map (never spawn on glass) |
| DASH_COST / DASH_CD | 12 / 2.5 | fuel, seconds (Dart recharges in 2 s) |
| K.BLINKS | 2 | teleports per skimmer per round or solo attempt |
| K.BLINK_MIN / K.BLINK_RANGE | 48 / 240 | minimum and maximum teleport distance in world units |
| K.BRAKE_MULT | 0.25 | speed while braking, with double turn rate |
| K.SHIELD_CHARGE | 5 | charges for a one-hit shield |
| PICKUP_REACH | 32 | units, increased to 48 for Manta |
| FLARES | 1 | per skimmer per round |
| FLARE_RADIUS / FLARE_BLIND | 260 / 3 | units, seconds burrowers within radius are blinded |
| THUMPERS | 2 | per skimmer per round (only when settings.sabotage) |
| THUMPER_TIME | 6 | s a thumper keeps pounding |
| K.ERUPT_WINDUP | 10/30 | seconds for human hunters, including the activation tick |
| BOT_WINDUP | 0.44 | seconds for bot hunters |
| ERUPT_RADIUS | 92 | units, catches unprotected skimmers off glass |
| ERUPT_MISS_STUN | 1.6 | s stuck above ground after a miss (0.5 after a hit) |
| ERUPT_CD | 2.2 | s between eruptions |
| PAN_CRACK_START | last light | pans shrink to 55% radius over last light (send current radii) |

Round flow: phases `lobby` (party only) -> `drop` -> `hunt` -> `intermission` -> next round,
or after the final round `final` -> (party: `lobby`; public: new match `drop`).

- **drop**: everyone respawns as a skimmer on/near glass pans, fuel = K.FUEL_START, flares and
  thumpers refilled. Pickups work immediately. At the end of drop the round's hunters become burrowers:
  `settings.startHunters` (1 or 2) players. The first player eaten last round goes first;
  then random. A burrower starts at a random sand spot at least 600 units from every skimmer.
- **hunt**: lasts `settings.roundSeconds` (default 240). Last light is the final 60 s:
  `dusk = 1` on burrowers (sim speed boost), pans crack/shrink.
- Each small pickup adds one charge and each large pickup adds two. Bots bank up to four.
  At five, a shield blocks one hit off glass, then grants 1 s of protection, clears the dash
  cooldown and raises fuel to at least 16. The shield stays spent until the next drop.
  Glass always takes precedence. An unprotected victim becomes a burrower at that spot.
- Boost or an active dash overrides braking. A dash starts on the requested heading.
  The client predicts an eligible launch and replays its fuel cost once per pending press.
- A second press within 440 ms requests a teleport. The first press dashes immediately if
  eligible. A teleport is independent of fuel and cooldown. Both simulations search back
  along the heading for a landing clear of rocks and inside the arena. A blocked jump
  keeps the charge. Success ends an active dash and makes the same noise as a dash.
- Round ends when no skimmers remain (burrowers win) or time runs out (surviving skimmers win;
  if exactly one remains they are "last light survivor").
- **Noise** (server, each tick, per skimmer): brake 0.1, cruise 0.25, boost 0.7 (Needle 0.45), dash 1.0 (for 0.4 s),
  fuel pickup 0.6 (big 0.9) for 0.3 s, flare 1.0, out of fuel 0.1. On glass noise x0.5.
  Thumpers emit noise 1.0 for their lifetime. Burrowers also feel nearby skimmers off glass within 240 units.
- **Burrower blind**: a flare removes ripples and tremors for FLARE_BLIND seconds. It also cancels any windup in range and starts the normal eruption cooldown.
- **Scoring** (match points): survive 1 pt per 10 s alive as a skimmer during hunt; each eat 3;
  every surviving skimmer at time-out 8; burrowers win -> every burrower 3; flare that blinds a
  burrower currently in windup 2. Crown: most eats in a round gets `crown = 1` next round
  (only matters if they become a burrower).
- **Bots** (must play both roles):
  - Skimmer bots collect fuel; avoid warn cracks and any burrower they can see (surfaced);
    retreat toward glass when a warn/eruption happened within 400 units in the last 3 s;
    boost rarely; use their flare when a warn is within 120 of them; drop a thumper sometimes when
    fleeing. Difficulty scales reaction time and how sneaky (low noise) they are.
  - Burrower bots steer toward the strongest/nearest ripple from the burrower view, erupt when
    a ripple is within ~60 units; wander otherwise. Never cheat with true skimmer positions.

## Inputs (client -> server), message `{t:'input', s, a, b, brake, d, w, f, h, e}`
`s` sequence, `a` target angle, `b` boost held, `brake` brake held, `d` dash pressed, `w` teleport requested, `f` flare pressed,
`h` thumper pressed, `e` erupt pressed (burrower). Pressed flags are edge-triggered and must
survive the server's input-queue trimming. Only send movement during active play
(drop or hunt). The server clears any leftover queue at spawn. A timer and the
render loop advance a single 30 Hz accumulator with monotonic elapsed time.
A local fractional preview between ticks never consumes ability presses or
changes the replay buffer.

A ready hunter sends Erupt immediately. If a movement tick is not yet due, the
client sends the next tick early and waits for the accumulator to catch up.
The server processes the strike with the oldest queued movement while keeping
movement acknowledgements in sequence. Extra movement steps cannot advance the
windup or change its location. The client predicts the closing ring and sound.
Only a server event confirms an eruption, an interruption or a hit. The public
warning includes the windup duration in seconds for both graphics modes.

## Visibility: two shared views per tick
The server builds TWO shared JSON strings per tick and sends each client the one for its role,
plus its private `me`:

- **skimmer view**: all skimmers; burrowers only while surfaced (windup or stunned/out).
- **burrower view**: all burrowers (pack sense); NO skimmers. Instead `rp` ripples.

State message (both views):
```
{ t:'s', k:tick, ph:phase, tm:secondsLeft, rd:round, rn:roundsTotal, ll:lastLight 0|1,
  p:[ [id, x, y, angle, role, flags, crown], ... ],          // flags: 1 dash, 2 boost, 4 surfaced, 8 windup, 16 blind
  pr:[ r0, r1, ... ],                                          // current pan radii (cracking)
  th:[ [x, y, ttlTenths], ... ],                               // thumpers: SKIMMER VIEW ONLY
  rp:[ [x, y, strength0to9], ... ],                            // ripples: BURROWER VIEW ONLY
  sk:skimmersLeft, bw:burrowerCount,
  sa / sr / sall as before (fuel pickups, delta-coded; both views),
  me:{ ... } }
```
Ripple rules: one per noisy skimmer or thumper per tick, position jittered by
`(1 - strength) * 60` units (loud = exact). Thumpers look exactly like skimmers in ripples.

Private `me`: `{ ack, role, x, y, a, vx, vy, dashT, stun, fuel, dcd, flares, thumpers, ecd,
crown, dusk, alive, score, blind, windup, noise }` with durations in seconds.
Active skimmers also receive `blinks` (remaining teleports), `shield` (0–5, or −1 once spent), remaining `guard` seconds
during protection, and `danger` in hunts. Danger is 2 inside 160 units, 1 inside 320,
otherwise 0. Glass mutes it. Exposed hunters recovering from a strike are ignored.
Within 520 units, skimmers receive optional `wake` pairs in a flat array [x, y, ...]
rounded to a 16-unit grid. These anonymous disturbances fade over 1.12 seconds and
never add a player row or minimap marker. Surfaced hunters use the normal visible
rows instead. Hunters receive
`tr` entries with a nearby skimmer's id, approximate position and strength.

Events `ev` (array on the state message, same for both views unless noted):
- `{k:'warn', id, x, y, duration}` eruption windup started (show crack)
- `{k:'erupt', id, x, y, a, hit}` starts the jumping worm animation along heading `a`. Only the strike at (x, y) deals damage.
- `{k:'blink', id, x, y, tx, ty}` teleport origin and landing point for skimmers only. Remote clients snap to the new position.
- `{k:'block', id, by}` shield blocked an eruption by the named hunter
- `{k:'interrupt', id, by, x, y}` the pilot's flare canceled the hunter's windup
- `{k:'eaten', id, by, x, y}` id became a burrower
- `{k:'flare', id, x, y}`
- `{k:'thump', id, x, y}` (skimmer view only)
- `{k:'pick', id, x, y, big}` (skimmer view only)
- `{k:'phase', ph, rd}` and `{k:'lastlight'}`
- `{k:'roundEnd', winner:'skimmers'|'burrowers', survivors:[ids], crown:id|null}`
- `{k:'matchEnd', standings:[[id, score], ...]}`

`roster` message entries gain `score`, `eats`, `crown`. `welcome` keeps its shape
(`perks` removed). Lobby settings: `bots, botCount, difficulty, roundSeconds (180/240/300/360),
rounds (3|5), startHunters (1|2), sabotage (bool), maxPlayers, reroll`.

## Client
- `net.js`: predict own movement with `SSSim.stepPlayer` for either role (role from `me`).
  Interpolate others from snapshot rows `[id,x,y,angle,role,flags,crown]`.
- **Renderer, skimmer view**: as today, plus burrower surfacing (reuse the worm fx), warn crack
  at `warn` (reuse the burrower warn disc), eruption burst, thumper fx (pounding dust ring),
  flare (bright ember star + light), fuel pickups (reuse shard crystals), cracking pans
  (pan radii from `pr`), last light (sun lower/redder, grade toward "final" mood).
- **Renderer, burrower view ("blind")**: dark, desaturated world with only dune contours,
  rocks as faint shapes and glass pans as dark no-go discs. Ripples are expanding rings at
  their position, brightness by strength. Other burrowers glow faintly under the sand.
  Own burrower: a moving bulge/trail in the sand. When flared: white-out then fade.
- **HUD**: role banner ("You are a skimmer / You are the hunger"), fuel bar, dash/flare/thumper
  (skimmer) or erupt cooldown (burrower) with keys, skimmers-left counter, round x/N, timer,
  last-light warning, "you were eaten -> you hunt now" moment, round end and match standings,
  scoreboard (Tab). Party lobby shows the new settings.
- Lite uses Canvas 2D and the same role-filtered snapshots, HUD and input pipeline as 3D.
- Steer with WASD, arrows, mouse or one finger. Held directions override pointer movement.
  Hold left mouse, Space or two fingers to boost. Shift or right-click dashes, F flares,
  and Q deploys a thumper. Double-tap Dash, Shift or right click to teleport. Burrowers erupt with left click, Space, E or a second finger.

Hold X to brake or drag a finger to steer relative to the drag origin. Press G for
the closest glass rim or tap the minimap to select a pan. Guidance adjusts only the
input angle, uses the current pan radii and ends on arrival or manual steering.

## Glass Run
`public/js/glass-run.js` runs locally with shared physics and base dash rules.
A two-second countdown precedes a 120-second course. Passing each gate in sequence
within 68 units adds 35 fuel and resets dash cooldown. A teleport through the active gate aims for a landing inside the ring. Only restarting the course restores teleport charges. Timing uses 30 Hz simulation
ticks. The fastest completed run stays in `ss_glass_run_v1` in local storage as
`{ticks, path}` with a rounded [x, y, angle] sample every three ticks. No ghost,
race inputs or times are sent to the multiplayer server.

## Renderer API (contract between `main.js` and `renderer.js`)
Unchanged: `buildWorld(world, map)`, `setQuality`, `resize`, `adaptResolution`, `quality`,
`resScale`, `players` (Map id -> skimmer visuals, used for labels/minimap), `screenToGround`,
`toScreen`, `shake`, `flashOnce`, `burst`, `ring`.

`render(dt, ctx)` where ctx is
`{ players, shards, state, sand, myId, myRole, roster, ripples, follow, cinematic }`:
- `players`: interpolated objects `{ id, x, y, a, role, flags, crown }` (as many as the view has).
  Role 0 -> skimmer model (as today). Role 1 -> burrower: only drawn when `flags & 4` (surfaced)
  in skimmer view; in blind view drawn as a glowing under-sand shape.
- `shards`: Map id -> [x, y, v] fuel pickups (v >= 5 = big). Hidden in blind view.
- `sand` carries fading wake samples and the articulated body poses from `public/js/sand.js`. Only confirmed eruptions trigger a breach.
- `state`: latest state message (uses `ph`, `tm`, `ll`, `pr`, `th`, `sk`).
- `myRole`: 0 or 1. When 1 the renderer switches to the blind look.
- `ripples`: array of `{ x, y, s }` (s 0..1) from `state.rp`; the renderer animates each as an
  expanding ring (it must cope with a new array every tick: dedupe by spawning a ring per entry
  per state tick, not per frame; `ctx.rippleTick` = state tick number).

New one-shot methods main.js calls on events:
`blink(x, y, tx, ty)`, `warn(x, y)`, `interrupt(x, y)`, `erupt(x, y, hit)`, `eaten(x, y, color)`, `flare(x, y)`, `thump(x, y)`,
`pickup(x, y, big)`, `blind(seconds)` (own burrower got flared), `setDusk(0..1)`.
