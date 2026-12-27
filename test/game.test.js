const test = require('node:test');
const assert = require('node:assert');
const { Room, C, radiusFor } = require('../src/game');

function quietRoom() {
  const room = new Room('TEST');
  room.shards.clear();
  room.burrowers = [];
  room.map.obstacles = [];
  room.map.pans = [];
  return room;
}

test('first human gets bots up to the minimum, bots leave when humans fill the room', () => {
  const room = new Room('A');
  room.addPlayer('one');
  assert.strictEqual(room.players.size, C.MIN_PLAYERS);
  for (let i = 0; i < 3; i++) room.addPlayer('p' + i);
  assert.strictEqual([...room.players.values()].filter(p => p.isBot).length, 0);
  for (const p of [...room.players.values()]) room.removePlayer(p.id);
  assert.strictEqual(room.players.size, 0);
});

test('picking up a shard adds its value', () => {
  const room = quietRoom();
  const p = room.addPlayer('me');
  for (const b of [...room.players.values()].filter(x => x.isBot)) room.players.delete(b.id);
  p.angle = p.targetAngle = 0;
  room.spawnShard(p.x + 5, p.y, 5);
  const before = p.shards;
  room.step(1 / 30);
  assert.ok(p.shards >= before + 5);
});

test('a much bigger skimmer eats a smaller one on contact', () => {
  const room = quietRoom();
  const big = room.addPlayer('big'), small = room.addPlayer('small');
  for (const b of [...room.players.values()].filter(x => x.isBot)) room.players.delete(b.id);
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
  for (const x of [...room.players.values()].filter(x => x.isBot)) room.players.delete(x.id);
  a.protect = b.protect = 0;
  a.shards = 50; b.shards = 48;
  a.x = b.x = 1600; a.y = b.y = 1600;
  room.step(1 / 30);
  assert.ok(a.alive && b.alive);
});

test('burrower eruption kills players inside the warning circle and scatters their shards', () => {
  const room = quietRoom();
  const p = room.addPlayer('me');
  for (const b of [...room.players.values()].filter(x => x.isBot)) room.players.delete(b.id);
  p.protect = 0; p.shards = 80; p.boost = false;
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
  assert.strictEqual(p.shards >= 0, true);
});

test('storm shrinks in the last minute and drains players outside it', () => {
  const room = quietRoom();
  const full = room.stormRadius();
  room.timeLeft = 30;
  assert.ok(room.stormRadius() < full);
  const p = room.addPlayer('me');
  for (const b of [...room.players.values()].filter(x => x.isBot)) room.players.delete(b.id);
  p.x = 10; p.y = 10; p.shards = 50; p.protect = 0;
  room.step(0.5);
  assert.ok(p.shards < 50);
});

test('round ends with sorted results, then a new round starts', () => {
  const room = new Room('R');
  room.addPlayer('me');
  room.timeLeft = 0.01;
  room.step(1 / 30);
  assert.strictEqual(room.phase, 'intermission');
  assert.ok(room.lastResults.length >= 1);
  for (let i = 1; i < room.lastResults.length; i++) assert.ok(room.lastResults[i - 1].shards >= room.lastResults[i].shards);
  room.timeLeft = 0.01;
  room.step(1 / 30);
  assert.strictEqual(room.phase, 'playing');
  assert.strictEqual(room.timeLeft, C.ROUND_TIME);
});

test('a full simulated round with bots runs without errors', () => {
  const room = new Room('SIM');
  room.addPlayer('me');
  for (let i = 0; i < 30 * C.ROUND_TIME; i++) room.step(1 / 30);
  assert.strictEqual(room.phase, 'intermission');
  const snap = room.snapshot([...room.players.keys()][0]);
  assert.ok(Array.isArray(snap.players));
  assert.ok(radiusFor(100) > radiusFor(10));
});

test('same room code always produces the same map, different codes differ', () => {
  const a = new Room('ABCD').map, b = new Room('ABCD').map, c = new Room('WXYZ').map;
  assert.deepStrictEqual(a, b);
  assert.notDeepStrictEqual(a, c);
  assert.ok(a.pans.length >= 3 && a.obstacles.length >= 20);
});

test('skimmers cannot pass through rocks', () => {
  const room = quietRoom();
  const p = room.addPlayer('me');
  for (const b of [...room.players.values()].filter(x => x.isBot)) room.players.delete(b.id);
  room.map.obstacles = [{ x: 1000, y: 1000, r: 40, kind: 'rock', h: 40, rot: 0 }];
  p.x = 900; p.y = 1000; p.angle = p.targetAngle = 0; p.boost = false;
  for (let i = 0; i < 60; i++) room.step(1 / 30);
  assert.ok(Math.hypot(p.x - 1000, p.y - 1000) >= 40 + radiusFor(p.shards) * 0.8 - 0.01);
});

test('glass pans make skimmers faster', () => {
  const room = quietRoom();
  const p = room.addPlayer('me');
  for (const b of [...room.players.values()].filter(x => x.isBot)) room.players.delete(b.id);
  const run = onPan => {
    room.map.pans = onPan ? [{ x: 1300, y: 1300, r: 600 }] : [];
    p.x = 1300; p.y = 1300; p.angle = p.targetAngle = 0; p.boost = false; p.shards = 10;
    room.step(0.1);
    return p.x - 1300;
  };
  assert.ok(run(true) > run(false) * 1.15);
});

test('shards never spawn inside rocks', () => {
  const room = new Room('ROCKS');
  for (const s of room.shards.values()) assert.strictEqual(room.insideObstacle(s.x, s.y, 9), null);
});
