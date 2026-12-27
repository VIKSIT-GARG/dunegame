# Sandskimmers

A quick multiplayer 3D browser game in the style of .io games, made for 4–8 friends on Discord.
Rounds last 3–6 minutes. Two ways in:

- **Play now** drops you into a public match with whoever else is online. Bots fill the empty spots, up to 8 skimmers.
- **Party** makes a private lobby with an invite link for Discord. The host picks bots on or off, how many,
  how good they are, the round length and the max players, then starts the match. After each round the party goes back to the lobby.

## The look: Glass Dunes at Dusk

A low amber sun over endless dunes. Long ago something burned parts of this desert into
mirror-flat **glass pans** that reflect the sky and glow along their fused rims. Sandstone
spires and the rib cages of ancient burrowers throw long shadows through drifting dust.

Everything is generated in code: there are no image or model files.

| Technique | Where you see it |
|---|---|
| Procedural instancing | Thousands of pebbles, scrub, wind-swaying dune-crest grass, crystal clusters, rock and spire variants, fossil ribs and glowing shards, all drawn as GPU instances from a seeded layout. Every instance gets its own tint, foliage sways in a vertex shader, and heavy types are split into culled chunks. |
| PBR textures | Sand, sandstone and painted hull plating, with albedo, normal, roughness and metalness maps generated at startup (1024² on Ultra). Sand grains glint in the low sun, ripples bend around the dunes, hull paint chips along the seams, and rocks have baked cavity AO. Rocks use world-space triplanar mapping, so there are no seams. |
| Planar reflections | All glass pans share one mirror plane. Using the mirror's depth, the glass blurs each reflection more the further the reflected object is from it. Skimmers cut V-shaped wakes that bend the reflection and catch the sun. |
| Emissive bloom | A custom dual-filter bloom with a soft-knee threshold and procedural lens dirt. It catches shards (which flare when collected), engine nozzles, white-hot dash plumes, the pulsing relic, the burrower's cracks and throat, and the storm wall. |
| Volumetric light | A ray-marched pass through wind-blown dust, using a depth map from the sun so spires and ribs cut real light shafts. Accumulating samples over time cuts the noise about 4×, a depth-aware upsample stops halos at edges, and glowing objects light the dust. |
| Color grading | ACES tone mapping, then one lookup into a 32³ LUT blended from five moods: calm dusk, final minute, storm, victory and death. Chromatic aberration kicks in on dashes and impacts and is off for reduced motion. Vignette and grain finish it. |

**Settings** on the menu has four graphics presets (Low, Medium, High, Ultra). The game picks a starting
preset from your GPU, and dynamic resolution lowers the render resolution on the fly to hold about 60 fps.
Low drops the mirror and volumetric passes and uses a 3-level bloom. It should run on almost anything.

## How to play

- **Mouse**: steer. **Click or Space** (or two fingers on mobile) to boost. Boosting costs shards.
- **Shift or right-click**: dash, a short burst of speed (5 s cooldown). Good for escapes and last-second eats.
- **E**: sand pulse. It knocks nearby rivals away and makes each one spill 15% of their carried shards (9 s cooldown).
- **Collect shards** to grow. Gold shards are worth 2, pink ones 5.
- **Bank on the glass.** Shards you carry make you big, but you lose them when you die. Stay on a glass pan
  for 2 seconds (a ring fills under you) to bank everything you carry. Banked shards are safe.
  **Your score is banked + carried.** Boosting, dashing or getting pulsed cancels banking, so pans are ambush spots.
- **Perks**: every 40 shards collected, pick 1 of 3 cards with 1, 2 or 3. Options include Magnet, Thrusters,
  Quick Bank, Seismic Sense, Reinforced Hull, Cooldown Coils, Wide Pulse and Lucky Shards. Perks reset each round.
- **Events** happen about once a minute:
  - **Relic**: carry it to a glass pan for +60. It slows you down, everyone can see it, and it drops when you die.
  - **Meteor shower**: impact markers, then craters full of shards.
  - **Burrower frenzy**: two extra burrowers for 20 seconds.
- **Ram smaller skimmers** to eat them. You must be noticeably bigger. Similar sizes bounce off.
- **Watch the sand.** Ripples mean a burrower is moving underground. A red cracked circle means it's about to surface.
- **The sandstorm** closes in during the last minute and drains shards from anyone caught outside.
- You respawn 3 seconds after dying. The highest score at the end wins. Press **F3** to show FPS and ping.

Each room gets its own map layout. Party hosts can reroll the map.

## Why it feels smooth

- **Client-side prediction**: your skimmer runs the same movement code as the server (`src/shared/sim.js`),
  so it reacts on the next frame. When the server's answer arrives, the client replays the inputs the server
  hasn't seen yet and blends away any small difference.
- **Snapshot interpolation**: other skimmers are drawn 100 ms in the past, between two real server snapshots, so they glide instead of stepping.
- **Small, fast updates**: 30 updates per second. Shards are sent as add and remove changes instead of the full list every time.
- **Pick the nearest server region.** Prediction hides most of the lag, but eating and pickups are still decided by the server.

## Run it locally

Needs Node.js 18 or newer, and a browser with WebGL 2 (any recent Chrome, Edge, Firefox or Safari).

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

- `src/game.js`: the game simulation (eating, banking, abilities, perks, events, burrowers, storm, bots, rounds)
- `src/shared/sim.js`: skimmer movement, shared by the server and the browser for prediction
- `src/shared/world.js`: seeded map layout (glass pans, rocks, spires, rib arches), shared with the browser
- `src/lobby.js`: Play Now matchmaking and party lobbies
- `src/server.js`: HTTP and WebSocket server. It also serves three.js from `node_modules`, so no CDN is needed.
- `public/js/net.js`: client-side prediction and the snapshot interpolation buffer
- `public/js/renderer.js`: the 3D renderer (three.js, WebGL 2), post-processing chain and graphics presets
- `public/js/textures.js`: procedural PBR texture generator
- `public/js/audio.js`: synthesized sound effects (WebAudio, no files)
- `public/js/main.js`: menu, party lobby, networking, HUD and input
- `test/`: game logic, prediction and matchmaking tests (`npm test`)

## License

MIT. All names, art and lore are original.
