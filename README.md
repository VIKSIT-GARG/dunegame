# Sandskimmers

A quick multiplayer 3D browser game in the style of .io games, made for 4–8 friends on Discord.
Rounds last 5 minutes. Open the site, create a room, paste the link in your server, and go.

## The look: Glass Dunes at Dusk

A low amber sun over endless dunes. Long ago something burned parts of this desert into
mirror-flat **glass pans** that reflect the sky and glow along their fused rims. Sandstone
spires and the rib cages of ancient burrowers throw long shadows through drifting dust.

Everything is generated in code: there are no image or model files.

| Technique | Where you see it |
|---|---|
| Procedural instancing | Thousands of pebbles, scrub, crystal clusters, rock and spire variants, fossil ribs, glowing shards, burrower sand trails and sand-burst particles, each drawn as GPU instances from a seeded layout |
| PBR textures | Sand, sandstone and painted hull plating, with albedo, normal, roughness and metalness maps generated at startup. Rocks use world-space triplanar mapping, so there are no seams. |
| Planar reflections | All glass pans share one mirror plane, with a ripple-distorted reflection and fresnel |
| Emissive bloom | Shards, engine nozzles and boost plumes, the burrower warning cracks, its molten throat, and the storm wall |
| Volumetric light | A ray-marched pass through height fog, using a depth map from the sun, so spires and ribs cut real light shafts in the dust |
| Color grading | ACES tone mapping, teal shadows and amber highlights, vignette and grain. The grade burns orange in the storm and drains of color when you die. |

There's a **Graphics: High/Low** toggle on the menu. The game switches itself to Low
if the first few seconds run below about 38 fps.

## How to play

- **Mouse**: steer your skimmer. **Click or Space** (or two fingers on mobile) to boost. Boosting costs shards.
- **Collect shards** to grow. Gold shards are worth 2, pink ones 5.
- **Glass pans** are fast: you glide about 20% quicker on them. Rocks and spires are solid, so you can hide behind them.
- **Ram smaller skimmers** to eat them. You must be noticeably bigger. Similar sizes bounce off.
- **Watch the sand.** A trail of raised sand and ripples means a burrower is moving underground.
  A red circle with cracks means it's about to surface. Get out or get swallowed.
  It leaves a ring of shards behind, if you dare to grab them.
- **More burrowers** wake up as the round goes on.
- **The sandstorm** closes in during the last minute and drains shards from anyone caught outside.
- You respawn 3 seconds after dying. The most shards at the end wins.

Up to 8 players per room. Bots fill in so there are always at least 4 skimmers. Each room code
gets its own map layout.

## Run it locally

Needs Node.js 18 or newer, and a browser with WebGL 2 (any recent Chrome, Edge, Firefox or Safari).

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:3000. Use `ROUND_SECONDS=240 npm start` for 4-minute rounds, or 360 for 6.

## Put it online for your friends (free)

The game is one small Node.js server, so any Node host works. On [Render](https://render.com):

1. Push this repo to GitHub.
2. In Render, choose **New → Web Service** and pick the repo.
3. Build command: `npm install`. Start command: `npm start`. Instance type: Free.
4. Share the `https://<your-app>.onrender.com` link.

Free Render services fall asleep when idle, so the first visit can take up to a minute to load.

For quick testing without hosting, you can tunnel your local server with a tool like `cloudflared tunnel --url http://localhost:3000`.

## Project layout

- `src/game.js`: the whole game simulation (movement, eating, burrowers, storm, bots, rounds)
- `src/world.js`: seeded map layout (glass pans, rocks, spires, rib arches), shared with the client
- `src/server.js`: HTTP and WebSocket server and rooms. It also serves three.js from `node_modules`, so no CDN is needed.
- `public/js/renderer.js`: the 3D renderer (three.js, WebGL 2) and post-processing chain
- `public/js/textures.js`: procedural PBR texture generator
- `public/js/main.js`: menu, networking, HUD and input
- `test/`: game logic tests (`npm test`)

## License

MIT. All names, art and lore are original.
