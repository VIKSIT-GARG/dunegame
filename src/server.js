// The Hunger server: serves the client and runs game rooms over WebSocket.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { C } = require('./game');
const { Lobby } = require('./lobby');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, '..', 'public');
const SHARED = path.join(__dirname, 'shared');
// three.js is served straight from node_modules (no CDN needed)
const THREE_DIR = path.dirname(require.resolve('three')).replace(/[\\/]build$/, '');
const TICK_RATE = 30;
const SEND_EVERY = Number(process.env.SEND_EVERY) || 1; // 30 snapshots per second: smooth and still tiny

const MIME = { '.webp': 'image/webp', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
  let url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url === '/' || url.startsWith('/r/') || url === '/play') url = '/index.html';
  let root = PUBLIC, rel = url;
  if (url.startsWith('/vendor/three/')) { root = THREE_DIR; rel = url.slice('/vendor/three'.length); }
  else if (url.startsWith('/shared/')) { root = SHARED; rel = url.slice('/shared'.length); }
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' };
    if (root === THREE_DIR) headers['Cache-Control'] = 'public, max-age=86400';
    res.writeHead(200, headers);
    res.end(data);
  });
});

const lobby = new Lobby();

function send(ws, msg) { if (ws.readyState === 1) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); }
function broadcast(e, msg) { const s = JSON.stringify(msg); for (const ws of e.clients.keys()) send(ws, s); }
const cleanName = n => String(n || '').replace(/[<>]/g, '').trim().slice(0, 16) || 'Skimmer';

function sendLobby(e) { broadcast(e, { t: 'lobby', ...e.room.lobbyState() }); }

const wss = new WebSocketServer({ server, maxPayload: 2048 });
{
  wss.on('connection', ws => {
    let entry = null, playerId = null;

    function joinEntry(e, msg) {
      const room = e.room;
      if (room.humanCount() >= room.maxHumans()) return send(ws, { t: 'error', msg: 'That party is full' });
      const p = room.addPlayer(cleanName(msg.name), false, { color: msg.color, hull: msg.hull });
      entry = e; playerId = p.id;
      e.clients.set(ws, p.id);
      e.emptySince = null;
      send(ws, { t: 'welcome', id: p.id, room: room.code, mode: room.mode, world: C.WORLD, map: room.map,
        maxHumans: room.maxHumans(), tick: TICK_RATE, shards: room.allShards() });
      broadcast(e, { t: 'roster', players: room.roster() });
      if (room.mode === 'party') sendLobby(e);
      room.events.push({ k: 'join', name: p.name });
    }

    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      switch (msg.t) {
        case 'ping': return send(ws, { t: 'pong', c: msg.c });
        case 'quickplay': if (!entry) joinEntry(lobby.quickplay(), msg); return;
        case 'party:create': if (!entry) joinEntry(lobby.createParty(), msg); return;
        case 'party:join': {
          if (entry) return;
          const e = lobby.findParty(msg.code);
          if (!e) return send(ws, { t: 'error', msg: 'Bad party code' });
          return joinEntry(e, msg);
        }
        case 'input': if (entry) entry.room.queueInput(playerId, msg); return;
      }
      if (!entry || entry.room.mode !== 'party') return;
      const room = entry.room;
      if (msg.t === 'party:settings') {
        if (room.applySettings(playerId, msg.s || {})) {
          if (msg.s && msg.s.reroll) broadcast(entry, { t: 'map', map: room.map });
          sendLobby(entry);
        }
      } else if (msg.t === 'party:ready') {
        const p = room.players.get(playerId);
        if (p) { p.ready = !!msg.v; sendLobby(entry); }
      } else if (msg.t === 'party:start') {
        if (room.start(playerId)) {
          broadcast(entry, { t: 'roster', players: room.roster() });
          broadcast(entry, { t: 'shards', all: room.allShards() });
          room.clearDeltas();
          sendLobby(entry);
        }
      } else if (msg.t === 'party:kick') {
        if (playerId !== room.host || msg.id === playerId) return;
        for (const [w, id] of entry.clients) if (id === msg.id) { send(w, { t: 'kicked' }); w.close(); }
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
      if (entry.room.mode === 'party') sendLobby(entry);
    });
  });
}

function sendTick(e) {
  const room = e.room;
  const v = room.sharedViews();
  room.clearDeltas();
  // each shared view is serialized once; every client gets its private `me` appended
  const cache = {};
  const str = key => cache[key] || (cache[key] = JSON.stringify(key === 's' ? v.skim : key === 'b' ? v.burrow : v.burrowBlind).slice(0, -1));
  for (const [ws, id] of e.clients) {
    if (ws.readyState !== 1) continue;
    const me = room.privateState(id);
    let key = room.viewFor(id);
    if (key === 'b' && me && me.blind > 0) key = 'bb';
    ws.send(str(key) + ',"me":' + JSON.stringify(me) + '}');
  }
}

// Fixed 30 Hz clock: setInterval truncates 33.3 ms to 33 and drifts under load, which made the
// server run slightly faster or slower than the clients' 30 Hz input stream. Ticks are counted
// against real time instead, so the average rate is exact and a late tick is caught up.
const TICK_MS = 1000 / TICK_RATE;
let nextTick = performance.now();
function loop() {
  const now = performance.now();
  let n = 0;
  while (now >= nextTick && n < 4) { tickAll(); nextTick += TICK_MS; n++; }
  if (now - nextTick > TICK_MS * 4) nextTick = now;            // hopelessly behind (machine slept): resync
  setTimeout(loop, Math.max(1, nextTick - performance.now()));
}
setTimeout(loop, TICK_MS);

function tickAll() {
  lobby.sweep();
  for (const e of lobby.rooms.values()) {
    if (e.clients.size === 0) continue;
    const room = e.room;
    const beforeSize = room.players.size, beforePhase = room.phase;
    try {
      room.step(1 / TICK_RATE);
    } catch (err) {
      console.error('room', room.code, 'step failed:', err);
      continue;
    }
    if (room.players.size !== beforeSize || room.phase !== beforePhase || (room.rosterDirty && room.tick % 15 === 0)) {
      room.rosterDirty = false;
      broadcast(e, { t: 'roster', players: room.roster() });
    }
    if (room.phase !== beforePhase) {
      if (room.phase === 'drop') { broadcast(e, { t: 'shards', all: room.allShards() }); room.clearDeltas(); }
      if (room.mode === 'party') sendLobby(e);
    }
    if (room.tick % SEND_EVERY !== 0) continue;
    sendTick(e);
  }
}

server.listen(PORT, () => console.log(`The Hunger running on http://localhost:${PORT}`));
