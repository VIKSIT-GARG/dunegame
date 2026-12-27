# The Hunger

A multiplayer 3D browser game for 4–8 friends on Discord. Something under the sand is listening.

One player starts as **the Hunger**, a blind burrower under the dunes. It can't see anyone; it only
hears them. Everyone it eats becomes a burrower too, so the hunt starts as one against seven and ends
with the whole pack closing in on the last skimmer. Survive until the timer runs out to win the round.
A match is best of 3 or 5 rounds of about 4 minutes.

- **Play now** drops you into a public match. Bots fill empty spots. During a hunt, you can take over a bot skimmer with fuel and no nearby danger before the last minute. Otherwise matchmaking finds a fresh start.
- **Glass Run** is a solo practice course. Learn the turns and race your personal best without hunters or a game server connection after the page loads.
- **Party** makes a private lobby with an invite link. The host picks bots, round length, number of
  rounds, how many hunters start, and whether decoys are allowed.

## The look: Glass Dunes at Dusk

A low amber sun over endless dunes. Long ago something burned parts of this desert into
mirror-flat **glass pans** that reflect the sky and glow along their fused rims. Sandstone
spires and the rib cages of ancient burrowers throw long shadows through drifting dust.

Everything is generated in code: there are no image or model files.

| Technique | Where you see it |
|---|---|
| Procedural instancing | Thousands of pebbles, scrub, wind-swaying dune-crest grass, crystal clusters, rock and spire variants, fossil ribs and glowing fuel crystals, all drawn as GPU instances from a seeded layout. Smaller crystals grow around the rim clusters at a density set by the graphics preset. Foliage sways in a vertex shader, and heavy types are split into culled chunks. |
| PBR textures | Sand, sandstone and painted hull plating, with albedo, normal, roughness and metalness maps generated at startup (1024² on Ultra). Sand grains glint in the low sun, ripples bend around the dunes, hull paint chips along the seams, and rocks have baked cavity AO. Worm trails reuse sand normal and roughness maps, while rim crystals pick up fine rock facets. Rocks use world-space triplanar mapping, so there are no seams. |
| Planar reflections | On High and Ultra, all glass pans share one mirror plane. Distortion fades at the screen edge. Using the mirror's depth, the glass blurs each reflection more the further the reflected object is from it. Skimmers cut V-shaped wakes that bend the reflection and catch the sun. |
| Emissive bloom | A custom dual-filter bloom with a soft-knee threshold and procedural lens dirt. A soft rolloff keeps the ship visible between bright exhaust trails. Bloom catches fuel crystals (which flare when collected), engine nozzles, white-hot dash plumes, flares, thumpers, and the burrowers' cracks and throats. The Hunger's blind view is its own look: dark sand, glowing contour lines and sonar ripples. |
| Volumetric light | A ray-marched pass through wind-blown dust, using a depth map from the sun so spires and ribs cut real light shafts. Accumulating samples over time cuts the noise about 4×, a depth-aware upsample stops halos at edges, and glowing objects light the dust. On Medium and above, the pilot’s exhaust lights dust during boost and dash when a light slot is free. Flares and attacks take priority. |
| Color grading | ACES tone mapping, then one lookup into a 32³ LUT blended from six moods including calm dusk, final minute, storm, victory, death and blind vision. The two flight grades soften bright highlights while keeping cooler shadows. Chromatic aberration kicks in on dashes and impacts and is off for reduced motion. Vignette and grain finish it. |

The hangar previews your selected hull and paint against the glass basin at sunset.
In flight, twin trails follow your turns and break when you teleport. Enable reduced
motion on your device before loading the game to disable the trails and hangar drift.

Choose **Settings → Graphics** to switch between Lite (2D) and the four 3D presets
(Low, Medium, High, Ultra). The game remembers your choice. Without a saved choice, it
uses Lite when WebGL 2 is unavailable or a software renderer is detected. The 3D presets
can lower resolution automatically. Low also reduces mesh detail and skips reflections
and volumetric lighting.

Press **F3** during play to see frame rate and ping. If the picture stutters, try Low or Lite.
If movement looks smooth but pickups or attacks register late, check ping. The server
decides when those actions land.

## How to play

### Pick a skimmer

| Hull | Multiplayer advantage |
|---|---|
| Dart | Dash every 2 seconds instead of 2.5. |
| Manta | Pick up crystals from 50% farther away. A good first choice while learning to steer. |
| Needle | Make about 36% less noise when boosting. Dashes and crystals are still loud. |

### Survive the hunt

- **Steer** with WASD, arrows, the mouse, a tap or a thumb drag. Up always means up the screen.
  Held directions override the pointer. The cyan chevron shows your requested course and the minimap arrow shows your current heading.
- **Hold X or Brake** for quiet, tight turns. Hold Space, left click or two fingers on the sand to boost. Boost overrides the brake and burns fuel quickly.
- **Press G or To glass** to glide to the nearest glass pan. Tap the minimap to choose a different pan. The assist steers around rocks and releases once inside the pan. Keep steering to stay on glass. You can steer manually or press G again to cancel.
- **Watch the sand.** A moving ridge and a spray of grit trace a nearby worm. It leaps out during an attack and dives back in head first. Only the original strike can hurt you. A pulse warns of nearby hunters and points to glass. Glass blocks attacks and halves noise, but the pans shrink in the last minute.
- **Grab crystals** as soon as you spawn. Each refuels you and adds one shield charge, or two for a large gold crystal. Five charges block one eruption per round. When the shield breaks, you get one second of protection, a dash reset and enough fuel to escape. Bots can bank four charges for someone taking over. Below 20 fuel, follow the gold diamond to the nearest crystal.
- **Aim and dash** with Shift or right click for 12 fuel, even when reversing.
- **Double-tap Dash, Shift or right click** to teleport along your heading. The first press still dashes if ready. The second can jump over rocks even if Dash is cooling down or fuel is empty. **TP** shows how many of your two jumps remain this round. You can steer with one thumb while tapping with the other. A blocked landing keeps the charge.
- **Watch for cracks.** Press **F** during a nearby windup to interrupt it and earn 2 points. Your one flare per round blinds nearby hunters for 3 seconds. **Q** drops a noisy decoy when sabotage is enabled.

### Glass Run

Follow the gold rings in order. Each of the nine gates restores 35 fuel and resets Dash. All hulls use the same rules here. You have two minutes and two teleports per attempt. Press **R** or tap **Retry** for a fresh attempt. Your fastest time and a ghost of that run stay in this browser's local storage.

### As the Hunger

Follow noise ripples and close-range tremors. Click or press Space to erupt just ahead of a moving target. A skimmer caught off glass without a shield joins your pack. A miss leaves you exposed. In the last minute you swim faster.

Hold **Tab** for scores. You earn 1 point per 10 seconds you survive, 3 per eat, 8 for surviving the round, and 3 as a burrower if the pack eats everyone. The top eater wears the crown next round, and the first skimmer eaten starts the next round as the Hunger.

## Why it feels smooth

- The client samples controls on a timer and before rendering. Both use one clock to send
  30 movement steps per second, even when the frame rate drops below 20 FPS. After a long stall,
  the client catches up at most four steps at once.
- **Client-side prediction**: your skimmer runs the same movement code as the server (`src/shared/sim.js`),
  so it reacts on the next frame. When the server's answer arrives, the client replays the inputs the server
  hasn't seen yet and blends away any small difference.
- **Snapshot interpolation**: other skimmers are drawn 100 ms in the past, between two real server snapshots, so they glide instead of stepping.
- **Small, fast updates**: 30 updates per second. Fuel pickups are sent as add and remove changes instead of the full list every time.
- **Pick the nearest server region.** Prediction hides most of the lag, but eating and pickups are still decided by the server.

## Run it locally

Needs Node.js 18 or newer and a modern browser. The 3D presets require WebGL 2.

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:3000. `ROUND_SECONDS=240 npm start` sets the Play Now round length (parties choose their own).

## Put it online for your friends (free)

The game is one small Node.js server, so any Node host works. On [Render](https://render.com):

1. Push this repo to GitHub.
2. In Render, choose **New → Web Service** and pick the repo.
3. Build command: `npm install`. Start command: `npm start`. Instance type: Free.
   Pick the **region** closest to you and your friends (for example Singapore or Frankfurt). It matters more than anything else for lag.
4. Share the `https://<your-app>.onrender.com` link.

Free Render services fall asleep when idle, so the first visit can take up to a minute to load.

For quick testing without hosting, you can tunnel your local server with a tool like `cloudflared tunnel --url http://localhost:3000`.

## Project layout

- `src/game.js`: the game rules (rounds, roles, eruptions, noise and ripples, flares, thumpers, scoring, bots for both sides) and the separate skimmer and burrower views
- `src/shared/sim.js`: skimmer movement, shared by the server and the browser for prediction
- `src/shared/world.js`: seeded map layout (glass pans, rocks, spires, rib arches), shared with the browser
- `src/lobby.js`: Play Now matchmaking and party lobbies
- `src/server.js`: HTTP and WebSocket server. It also serves three.js from `node_modules`, so no CDN is needed.
- `public/js/net.js`: client-side prediction and the snapshot interpolation buffer
- `public/js/renderer.js`: the 3D renderer (three.js, WebGL 2), post-processing chain and graphics presets
- `public/js/lite.js` draws the same game from above using Canvas 2D.
- `public/js/sand.js` animates the moving sand and worm dive in Lite and 3D.
- `public/js/exhaust.js` samples the pilot’s engine trails for both renderers.
- `public/js/steering.js` maps controls to a heading and guides a skimmer around rocks toward glass.
- `public/js/glass-run.js` runs the solo course and draws gates, the racing line and a local ghost.
- `public/js/textures.js`: procedural PBR texture generator
- `public/js/audio.js`: synthesized sound effects (WebAudio, no files)
- `public/js/main.js`: menu, party lobby, networking, HUD and input
- `test/`: game logic, prediction and matchmaking tests (`npm test`)

## License

MIT. All names, art and lore are original.
