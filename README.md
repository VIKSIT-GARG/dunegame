# Sandskimmers

A quick multiplayer browser game in the style of .io games, made for playing with friends on Discord.
Rounds last 5 minutes. Open the site, create a room, paste the link in your server, and go.

## How to play

- **Mouse**: steer your skimmer. **Click or Space** (or two fingers on mobile) to boost. Boosting costs shards.
- **Collect shards** to grow. Pink shards are worth 5.
- **Ram smaller skimmers** to eat them. You must be noticeably bigger. Similar sizes bounce off.
- **Watch the sand.** A trail of raised sand and ripples means a burrower is moving underground.
  A red circle with cracks means it's about to surface. Get out or get swallowed.
  It leaves a ring of shards behind, if you dare to grab them.
- **More burrowers** wake up as the round goes on.
- **The sandstorm** closes in during the last minute and drains shards from anyone caught outside.
- You respawn 3 seconds after dying. The most shards at the end wins.

Up to 12 players per room. Bots fill in so there are always at least 4 skimmers.

## Run it locally

Needs Node.js 18 or newer.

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
- `src/server.js`: HTTP and WebSocket server and rooms
- `public/`: browser client (`client.js` draws everything on a canvas, no images needed)
- `test/`: game logic tests (`npm test`)

## License

MIT. All names, art and lore are original.
