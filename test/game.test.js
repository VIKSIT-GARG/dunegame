const test = require('node:test');
const assert = require('node:assert');
const { Room, C, radiusFor } = require('../src/game');
const SIM = require('../src/shared/sim');
const { Lobby } = require('../src/lobby');

function quietRoom(opts) {
  const room = new Room('TEST', opts);
  room.shards.clear();
  room.burrowers = [];
  room.map.obstacles = [];
  room.map.pans = [];
  room.nextEventIn = 1e9;
  return room;
}
const dropBots = room => { for (const b of [...room.players.values()].filter(x => x.isBot)) room.players.delete(b.id); };
function solo(room) {
  const p = room.addPlayer('me');
  dropBots(room);
  room.wantedBots = () => 0;
  p.protect = 0;
  return p;
}
const steer = (p, a, b = false) => { p.angle = a; p.input = { a, b }; };

// ---------- core rules ----------
test('Play Now rooms fill with bots up to 8, bots leave as humans join', () => {
  const room = new Room('A');
  room.addPlayer('one');
  assert.strictEqual(room.players.size, C.PUBLIC_FILL);
  for (let i = 0; i < 3; i++) room.addPlayer('p' + i);
  assert.strictEqual(room.players.size, C.PUBLIC_FILL);
  assert.strictEqual([...room.players.values()].filter(p => p.isBot).length, C.PUBLIC_FILL - 4);
  for (const p of [...room.players.values()].filter(p => !p.isBot)) room.removePlayer(p.id);
  assert.strictEqual(room.players.size, 0);
});

test('picking up a shard adds its value', () => {
  const room = quietRoom();
  const p = solo(room);
  steer(p, 0);
  room.spawnShard(p.x + 5, p.y, 5);
  const before = p.shards;
  room.step(1 / 30);
  assert.ok(p.shards >= before + 5);
});

test('a much bigger skimmer eats a smaller one on contact', () => {
  const room = quietRoom();
  const big = room.addPlayer('big'), small = room.addPlayer('small');
  dropBots(room); room.wantedBots = () => 0;
  big.protect = small.protect = 0;
  big.shards = 200; small.shards = 10;
  big.x = small.x = 1600; big.y = small.y = 1600;
  room.step(1 / 30);
  assert.strictEqual(small.alive, false);
  assert.strictEqual(big.kills, 1);
  assert.ok(big.shards > 200);
});

test('similar sized skimmers bounce past each other', () => {
  const room = quietRoom();
  const a = room.addPlayer('a'), b = room.addPlayer('b');
  dropBots(room); room.wantedBots = () => 0;
  a.protect = b.protect = 0;
  a.shards = 50; b.shards = 48;
  a.x = b.x = 1600; a.y = b.y = 1600;
  room.step(1 / 30);
  assert.ok(a.alive && b.alive);
});

test('burrower eruption kills players inside the warning circle and scatters their shards', () => {
  const room = quietRoom();
  const p = solo(room);
  p.shards = 80;
  const b = room.makeBurrower();
  b.x = p.x; b.y = p.y; b.state = 'warn'; b.timer = 0.01;
  room.burrowers = [b];
  room.step(1 / 30);
  assert.strictEqual(p.alive, false);
  assert.ok(room.shards.size > 14);
});

test('dead players respawn after the respawn time', () => {
  const room = quietRoom();
  const p = room.addPlayer('me');
  room.kill(p, null, 'storm');
  for (let i = 0; i < 30 * (C.RESPAWN_TIME + 0.2); i++) room.step(1 / 30);
  assert.strictEqual(p.alive, true);
});

test('storm shrinks in the last minute and drains players outside it', () => {
  const room = quietRoom();
  const full = room.stormRadius();
  room.timeLeft = 30;
  assert.ok(room.stormRadius() < full);
  const p = solo(room);
  p.x = 10; p.y = 10; p.shards = 50;
  room.step(0.5);
  assert.ok(p.shards < 50);
});

test('round ends with results sorted by banked + carried, then a new round starts', () => {
  const room = new Room('R');
  room.addPlayer('me');
  [...room.players.values()][1].banked = 99;
  room.timeLeft = 0.01;
  room.step(1 / 30);
  assert.strictEqual(room.phase, 'intermission');
  assert.ok(room.lastResults.length >= 1);
  assert.ok(room.lastResults[0].score >= 99);
  for (let i = 1; i < room.lastResults.length; i++) assert.ok(room.lastResults[i - 1].score >= room.lastResults[i].score);
  room.timeLeft = 0.01;
  room.step(1 / 30);
  assert.strictEqual(room.phase, 'playing');
  assert.strictEqual(room.timeLeft, C.ROUND_TIME);
});

test('a full simulated round with bots (abilities, banking, events) runs without errors', () => {
  const room = new Room('SIM');
  const me = room.addPlayer('me');
  let sawEvent = false, sawBank = false, sawPulse = false;
  for (let i = 0; i < 30 * C.ROUND_TIME; i++) {
    room.step(1 / 30);
    for (const e of room.events) { if (e.k === 'event') sawEvent = true; if (e.k === 'bank') sawBank = true; if (e.k === 'pulse') sawPulse = true; }
    room.events.length = 0;
    room.sharedState(); room.clearDeltas();
  }
  assert.strictEqual(room.phase, 'intermission');
  assert.ok(sawEvent, 'a map event happened');
  assert.ok(sawBank, 'bots banked shards');
  assert.ok(sawPulse, 'bots used Sand Pulse');
  assert.ok(Array.isArray(room.sharedState().p));
  assert.ok(room.privateState(me.id));
});

test('same room code always produces the same map, different codes differ', () => {
  const a = new Room('ABCD').map, b = new Room('ABCD').map, c = new Room('WXYZ').map;
  assert.deepStrictEqual(a, b);
  assert.notDeepStrictEqual(a, c);
  assert.ok(a.pans.length >= 3 && a.obstacles.length >= 20);
});

test('skimmers cannot pass through rocks', () => {
  const room = quietRoom();
  const p = solo(room);
  room.map.obstacles = [{ x: 1000, y: 1000, r: 40, kind: 'rock', h: 40, rot: 0 }];
  p.x = 900; p.y = 1000; steer(p, 0);
  for (let i = 0; i < 60; i++) room.step(1 / 30);
  assert.ok(Math.hypot(p.x - 1000, p.y - 1000) >= 40 + radiusFor(p.shards) * 0.8 - 0.01);
});

test('glass pans make skimmers faster', () => {
  const room = quietRoom();
  const p = solo(room);
  const run = pan => {
    room.map.pans = pan ? [{ x: 1300, y: 1300, r: 600 }] : [];
    p.x = 1300; p.y = 1300; steer(p, 0); p.shards = 10;
    room.step(0.1);
    return p.x - 1300;
  };
  assert.ok(run(true) > run(false) * 1.15);
});

test('shards never spawn inside rocks', () => {
  const room = new Room('ROCKS');
  for (const s of room.shards.values()) assert.strictEqual(room.insideObstacle(s.x, s.y, 9), null);
});

// ---------- prediction ----------
test('client replay of the shared sim matches the server exactly', () => {
  const room = new Room('PRED');
  const p = room.addPlayer('me');
  dropBots(room); room.wantedBots = () => 0; room.burrowers = []; room.shards.clear();
  room.spawnShard = () => null;
  room.stormRadius = () => 1e9;   // this test is about movement: no storm, no eruptions
  room.erupt = () => {};
  p.protect = 0;
  const client = { x: p.x, y: p.y, angle: p.angle, shards: p.shards, dashT: 0, vx: 0, vy: 0, relic: false };
  for (let s = 1; s <= 90; s++) {
    const inp = { s, a: Math.sin(s / 9) * 3, b: s % 30 > 20 };
    // shards come from the server (pickups, boost costs, banking): step the client with the
    // count the server moved with, i.e. the one before this tick's pickups and banking
    client.shards = p.shards;
    room.queueInput(p.id, inp);
    room.step(1 / 30);
    SIM.stepSkimmer(client, inp, 1 / 30, room.map);
  }
  assert.strictEqual(p.ack, 90);
  assert.ok(Math.abs(client.x - p.x) < 1e-6 && Math.abs(client.y - p.y) < 1e-6, `client ${client.x},${client.y} server ${p.x},${p.y}`);
});

test('inputs are applied one per tick in order, and a lag burst does not lose a dash press', () => {
  const room = quietRoom();
  const p = solo(room);
  for (let s = 1; s <= 12; s++) room.queueInput(p.id, { s, a: 0, b: false, d: s === 2 });
  assert.ok(p.queue.length <= 8);
  room.step(1 / 30);
  assert.ok(p.dashT > 0, 'dash survived the queue trim');
});

// ---------- abilities ----------
test('dash gives a short speed burst with a cooldown', () => {
  const room = quietRoom();
  const p = solo(room);
  steer(p, 0); p.x = 1000; p.y = 1000;
  room.step(1 / 30); const normal = p.x - 1000;
  p.x = 1000;
  room.queueInput(p.id, { s: 1, a: 0, d: true });
  room.step(1 / 30);
  assert.ok(p.x - 1000 > normal * 2.5);
  assert.ok(p.dashCd > 4);
  const cd = p.dashCd;
  room.queueInput(p.id, { s: 2, a: 0, d: true });
  room.step(1 / 30);
  assert.ok(p.dashCd < cd, 'second dash ignored while cooling down');
});

test('sand pulse knocks rivals back and spills their shards', () => {
  const room = quietRoom();
  const a = room.addPlayer('a'), b = room.addPlayer('b');
  dropBots(room); room.wantedBots = () => 0;
  a.protect = b.protect = 0;
  a.x = 1000; a.y = 1000; b.x = 1100; b.y = 1000; b.shards = 100;
  steer(a, Math.PI); steer(b, Math.PI / 2);
  room.queueInput(a.id, { s: 1, a: Math.PI, e: true });
  room.step(1 / 30);
  assert.ok(b.vx > 300, 'pushed away');
  assert.strictEqual(b.shards, 85);
  assert.ok(room.shards.size > 0);
  assert.ok(a.pulseCd > 8);
});

// ---------- banking ----------
test('sitting on a glass pan for 2s banks carried shards, and death keeps the bank', () => {
  const room = quietRoom();
  const p = solo(room);
  room.map.pans = [{ x: 1300, y: 1300, r: 2000 }];
  p.x = 1300; p.y = 1300; p.shards = 50;
  steer(p, 0);
  for (let i = 0; i < 30 * 1.5; i++) room.step(1 / 30);
  assert.strictEqual(p.banked, 0);
  for (let i = 0; i < 30 * 0.6; i++) room.step(1 / 30);
  assert.ok(p.banked >= 50);
  assert.ok(p.shards < 3);
  const banked = p.banked;
  room.kill(p, null, 'storm');
  assert.strictEqual(p.banked, banked);
});

test('boosting cancels banking', () => {
  const room = quietRoom();
  const p = solo(room);
  room.map.pans = [{ x: 1300, y: 1300, r: 2000 }];
  p.x = 1300; p.y = 1300; p.shards = 50;
  for (let i = 0; i < 30 * 3; i++) { room.queueInput(p.id, { s: i + 1, a: 0, b: i % 20 === 19 }); room.step(1 / 30); }
  assert.strictEqual(p.banked, 0);
});

// ---------- perks ----------
test('collecting enough shards offers 3 perk cards and picking one applies it', () => {
  const room = quietRoom();
  const p = solo(room);
  room.collect(p, C.PERK_FIRST);
  assert.strictEqual(p.perkChoices.length, 3);
  const choice = p.perkChoices[1];
  room.queueInput(p.id, { s: 1, a: 0, pk: 1 });
  room.step(1 / 30);
  assert.strictEqual(p.perks[choice], 1);
  assert.strictEqual(p.perkChoices, null);
});

test('reinforced hull makes you harder to eat', () => {
  const room = quietRoom();
  const big = room.addPlayer('big'), small = room.addPlayer('small');
  dropBots(room); room.wantedBots = () => 0;
  big.protect = small.protect = 0;
  small.shards = 40; big.shards = 62; // ratio ~1.17: normally eatable
  small.perks.hull = 1;
  big.x = small.x = 1600; big.y = small.y = 1600;
  room.step(1 / 30);
  assert.ok(small.alive);
});

// ---------- events ----------
test('relic: pick it up, get slowed, deliver to a pan for a bonus', () => {
  const room = quietRoom();
  const p = solo(room);
  room.startEvent('relic');
  room.relic.x = p.x; room.relic.y = p.y;
  room.step(1 / 30);
  assert.ok(p.relic);
  room.map.pans = [{ x: p.x, y: p.y, r: 2000 }];
  p.shards = 10;
  for (let i = 0; i < 30 * 2.2; i++) room.step(1 / 30);
  assert.ok(p.banked >= C.RELIC_BONUS + 10);
  assert.strictEqual(room.relic, null);
});

test('relic drops when the carrier dies', () => {
  const room = quietRoom();
  const p = solo(room);
  room.startEvent('relic');
  room.relic.x = p.x; room.relic.y = p.y;
  room.step(1 / 30);
  room.kill(p, null, 'burrower');
  assert.strictEqual(p.relic, false);
  assert.strictEqual(room.relic.carrier, 0);
});

test('meteor shower drops shard-rich craters', () => {
  const room = quietRoom();
  solo(room);
  room.startEvent('meteor');
  for (let i = 0; i < 30 * 12; i++) room.step(1 / 30);
  assert.ok(room.shards.size >= 50);
  assert.strictEqual(room.meteors.length, 0);
});

test('burrower frenzy adds two burrowers for a while', () => {
  const room = quietRoom();
  solo(room);
  room.startEvent('frenzy');
  room.step(1 / 30);
  assert.strictEqual(room.burrowers.length, 3);
});

// ---------- matchmaking and parties ----------
test('Play Now puts players in the same public room until it is full', () => {
  const lobby = new Lobby();
  const rooms = new Set();
  for (let i = 0; i < 8; i++) { const e = lobby.quickplay(); e.room.addPlayer('p' + i); rooms.add(e); }
  assert.strictEqual(rooms.size, 1);
  const first = [...rooms][0];
  assert.strictEqual(first.room.players.size, 8);
  assert.strictEqual([...first.room.players.values()].filter(p => p.isBot).length, 0);
  const ninth = lobby.quickplay();
  assert.notStrictEqual(ninth, first);
});

test('a party waits in the lobby; only the host changes settings and starts', () => {
  const lobby = new Lobby();
  const e = lobby.createParty();
  const host = e.room.addPlayer('host'), guest = e.room.addPlayer('guest');
  assert.strictEqual(e.room.phase, 'lobby');
  assert.strictEqual(e.room.host, host.id);
  assert.strictEqual(e.room.players.size, 2);
  assert.strictEqual(e.room.applySettings(guest.id, { bots: false }), false);
  assert.strictEqual(e.room.applySettings(host.id, { bots: false, roundSeconds: 180 }), true);
  assert.strictEqual(e.room.start(guest.id), false);
  assert.strictEqual(e.room.start(host.id), true);
  assert.strictEqual(e.room.phase, 'playing');
  assert.strictEqual(e.room.players.size, 2, 'bots off means no bots');
  assert.strictEqual(e.room.timeLeft, 180);
});

test('party bots follow the host setting and the party returns to the lobby after a round', () => {
  const e = new Lobby().createParty();
  const host = e.room.addPlayer('host');
  e.room.applySettings(host.id, { bots: true, botCount: 5, difficulty: 'hard' });
  e.room.start(host.id);
  assert.strictEqual([...e.room.players.values()].filter(p => p.isBot).length, 5);
  e.room.timeLeft = 0.01; e.room.step(1 / 30);
  assert.strictEqual(e.room.phase, 'intermission');
  e.room.timeLeft = 0.01; e.room.step(1 / 30);
  assert.strictEqual(e.room.phase, 'lobby');
  assert.strictEqual(e.room.players.size, 1);
});

test('host leaving passes host to the next human', () => {
  const e = new Lobby().createParty();
  const a = e.room.addPlayer('a'), b = e.room.addPlayer('b');
  e.room.removePlayer(a.id);
  assert.strictEqual(e.room.host, b.id);
});
