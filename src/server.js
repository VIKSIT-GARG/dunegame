// Sandskimmers server: serves the client and runs game rooms over WebSocket.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Room, C } = require('./game');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');
// three.js is served straight from node_modules (no CDN needed)
const THREE_DIR = path.dirname(require.resolve('three')).replace(/[\\/]build$/, '');
const TICK_RATE = 30;
const SEND_EVERY = 2; // 15 snapshots per second

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
  let url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url === '/' || url.startsWith('/r/')) url = '/index.html';
  let root = PUBLIC, rel = url;
  if (url.startsWith('/vendor/three/')) { root = THREE_DIR; rel = url.slice('/vendor/three'.length); }
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

const rooms = new Map(); // code -> { room, clients: Map<ws, playerId>, emptySince }

function cleanCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

function getRoom(code) {
  let r = rooms.get(code);
  if (!r) { r = { room: new Room(code), clients: new Map(), emptySince: null }; rooms.set(code, r); }
  return r;
}

function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(r, msg) { const s = JSON.stringify(msg); for (const ws of r.clients.keys()) if (ws.readyState === 1) ws.send(s); }

const wss = new WebSocketServer({ server, maxPayload: 1024 });

wss.on('connection', ws => {
  let entry = null, playerId = null;

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.t === 'join' && !entry) {
      const code = cleanCode(msg.room);
      if (!code) return send(ws, { t: 'error', msg: 'Bad room code' });
      const r = getRoom(code);
      if (r.room.humanCount() >= C.MAX_HUMANS) return send(ws, { t: 'error', msg: 'Room is full' });
      const name = String(msg.name || '').replace(/[<>]/g, '').trim().slice(0, 16) || 'Skimmer';
      const p = r.room.addPlayer(name);
      entry = r; playerId = p.id;
      r.clients.set(ws, p.id);
      r.emptySince = null;
      send(ws, { t: 'welcome', id: p.id, room: code, world: C.WORLD, map: r.room.map, maxHumans: C.MAX_HUMANS });
      broadcast(r, { t: 'roster', players: r.room.roster() });
      r.room.events.push({ k: 'join', name: p.name });
    } else if (msg.t === 'input' && entry) {
      entry.room.setInput(playerId, Number(msg.a), msg.b);
    }
  });

  ws.on('close', () => {
    if (!entry) return;
    entry.clients.delete(ws);
    const p = entry.room.players.get(playerId);
    if (p) entry.room.events.push({ k: 'leave', name: p.name });
    entry.room.removePlayer(playerId);
    if (entry.clients.size === 0) entry.emptySince = Date.now();
    broadcast(entry, { t: 'roster', players: entry.room.roster() });
  });
});

let tick = 0;
setInterval(() => {
  tick++;
  for (const [code, r] of rooms) {
    if (r.clients.size === 0) {
      if (Date.now() - r.emptySince > 60000) rooms.delete(code);
      continue;
    }
    const before = r.room.players.size;
    r.room.step(1 / TICK_RATE);
    if (r.room.players.size !== before) broadcast(r, { t: 'roster', players: r.room.roster() });
    if (tick % SEND_EVERY === 0) {
      const events = r.room.events.splice(0);
      for (const [ws, id] of r.clients) {
        const snap = r.room.snapshot(id);
        snap.events = events;
        send(ws, snap);
      }
    }
  }
}, 1000 / TICK_RATE);

server.listen(PORT, () => console.log(`Sandskimmers running on http://localhost:${PORT}`));
