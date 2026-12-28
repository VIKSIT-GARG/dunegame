# Contributing to The Hunger

Thanks for helping out. This is a small hobby project, so friendly, focused pull requests are the best kind.

## Get it running

You need Node.js 18 or newer and a browser with WebGL 2 (the Canvas Lite view works without it).

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000. For quick testing, shorten the rounds:

```bash
DROP_TIME=3 INTERMISSION=3 ROUND_SECONDS=90 npm start
```

Run the tests before every commit:

```bash
npm test
```

To try multiplayer on one machine, open the game in two browser windows. Press F3 in game for the FPS and ping overlay.

## How the code is laid out

| Path | What it does |
|---|---|
| `src/server.js` | HTTP + WebSocket server. Fixed 30 Hz tick, one serialized view per role per tick. |
| `src/game.js` | Game rules, rounds, eruptions, noise and ripples, scoring and bots. Tunable constants are in `C` and `DIFFICULTY`. |
| `src/lobby.js` | Play Now matchmaking and party lobbies. |
| `src/shared/sim.js` | Movement for both roles. The server and the browser run this same code, so client prediction matches. |
| `src/shared/world.js` | Seeded map layout (glass pans, rocks, spires). |
| `public/js/net.js` | Client prediction (input replay) and snapshot interpolation. |
| `public/js/main.js` | Menu, lobby, HUD, input and networking glue. |
| `public/js/renderer.js` | three.js renderer, the worm's blind view and graphics presets. |
| `public/js/lite.js` | Canvas 2D view for machines without good WebGL. |
| `public/js/steering.js`, `sand.js`, `glass-run.js` | Steering assists, moving sand, the solo Glass Run course. |
| `public/js/textures.js`, `bloom.js`, `grade.js`, `audio.js` | Procedural textures, bloom, color grading and synthesized sound. |
| `docs/hunger-spec.md` | The rules and network message format in detail. |
| `test/` | Game logic, prediction and matchmaking tests. |

## Rules that keep the game working

Please keep these true in every change. Reviewers will check them.

- **The worm stays blind.** Burrowers never receive skimmer positions, except the short-range tremor sense (`me.tr`, skimmers within `SENSE_RADIUS`). Never add skimmer data to the burrower view.
- **The server decides.** The client only predicts its own movement through `src/shared/sim.js`. Any change to movement goes in `sim.js` so both sides stay in step.
- **Keep copied constants in sync.** Shared constants such as the eruption radius live in `sim.js`'s `K` (`K.ERUPT_RADIUS`, like `ERUPT_WINDUP`) and are read from there by `src/game.js`, `public/js/renderer.js` and `public/js/main.js`. Add new shared constants to `K` instead of copying a value into each file.
- **No shader compiles mid-game.** New effects must be warmed up at load. Check that `renderer.info.programs.length` stays the same after role switches, flares and eruptions.
- **No asset files in the game.** Textures, models and sounds are all generated in code. Screenshots in `docs/` are the only images.
- **Every graphics preset still works.** Check Low, Medium, High and Ultra, plus Canvas Lite. Low has to run on weak laptops.
- **Measure tuning changes.** For balance changes, run bot matches before and after and put the numbers in the PR. For performance changes, include FPS or draw-call counts.

## Proposing changes

- **Bugs:** open an issue with the bug template. Include your browser, GPU, graphics preset and the F3 overlay numbers.
- **Small fixes and polish:** just send a pull request.
- **New mechanics or big changes:** open an issue first so we can agree on the idea before you spend time on it.
- **Good first issues:** look for the [`good first issue`](https://github.com/VIKSIT-GARG/dunegame/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) label.

## Pull requests

1. Fork the repo and create a branch from `main` (for example `fix/flare-touch-button`).
2. Keep each commit to one logical change. Write the subject in the imperative, under about 72 characters (`Add touch buttons for flare and decoy`). Use the body to say why, and what you measured.
3. Run `npm test`. CI runs it too, on Node 18 and 22.
4. Play a round yourself, as a skimmer and as the worm if your change touches either.
5. Open the PR using the template, with screenshots or a short clip for anything visual.

By contributing, you agree that your work is released under the [MIT License](LICENSE).
