const test = require('node:test');
const assert = require('node:assert');
const { Room, C } = require('../src/game');
const SIM = require('../src/shared/sim');
const { K, ROLE } = SIM;
const { Lobby } = require('../src/lobby');

const DT = 1 / 30;

// deterministic Math.random for a test body (mulberry32)
function seeded(seed, fn) {
  const orig = Math.random;
  let a = seed >>> 0;
  Math.random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  try { return fn(); } finally { Math.random = orig; }
}
const T = (name, fn) => test(name, () => seeded(1234, fn));

// a party room with bots off, no rocks, one known pan, no pickups
function quietRoom(settings = {}) {
  const room = new Room('TEST', { mode: 'party', settings: { bots: false, ...settings } });
  room.map.obstacles = [];
  room.map.pans = [{ x: 600, y: 600, r: 200 }];
  room.setPanScale(1);
  return room;
}
function addHumans(room, n) { const out = []; for (let i = 0; i < n; i++) out.push(room.addPlayer('p' + i)); return out; }
function clearShards(room) { room.shards.clear(); room.spawnShard = () => null; }
function startHunt(room) {
  room.start(room.host);
  room.timeLeft = DT / 2;
  room.step(DT);
  assert.strictEqual(room.phase, 'hunt');
}
const burrowers = room => [...room.players.values()].filter(p => p.alive && p.role === ROLE.BURROWER);
const skimmers = room => [...room.players.values()].filter(p => p.alive && p.role === ROLE.SKIMMER);
const place = (p, x, y, a = 0) => { p.x = x; p.y = y; p.angle = a; p.input = { a, b: false }; p.vx = p.vy = 0; };

// ---------- matchmaking / lobby ----------
test('Play Now fills to 8 with bots; a 9th human goes to another room', () => {
  const lobby = new Lobby();
  const e = lobby.quickplay();
  e.room.addPlayer('one');
  assert.strictEqual(e.room.players.size, C.PUBLIC_FILL);
  for (let i = 0; i < 7; i++) {
    const e2 = lobby.quickplay();
    assert.strictEqual(e2, e);
    e2.room.addPlayer('p' + i);
    assert.strictEqual(e.room.players.size, C.PUBLIC_FILL);
  }
  assert.strictEqual(e.room.humanCount(), 8);
  assert.strictEqual([...e.room.players.values()].filter(p => p.isBot).length, 0);
  assert.notStrictEqual(lobby.quickplay(), e);
});

test('party: only the host changes settings and starts; bots off means 0 bots; settings are validated', () => {
  const room = new Room('PTY', { mode: 'party' });
  const host = room.addPlayer('host'), guest = room.addPlayer('guest');
  assert.strictEqual(room.phase, 'lobby');
  assert.strictEqual(room.players.size, 2);
  assert.strictEqual(room.applySettings(guest.id, { rounds: 5 }), false);
  assert.strictEqual(room.start(guest.id), false);
  assert.ok(room.applySettings(host.id, { rounds: 5, startHunters: 2, sabotage: false, roundSeconds: 300, bots: false }));
  assert.strictEqual(room.settings.rounds, 5);
  assert.strictEqual(room.settings.startHunters, 2);
  assert.strictEqual(room.settings.sabotage, false);
  room.applySettings(host.id, { rounds: 4, startHunters: 3, sabotage: 'yes', roundSeconds: 999, maxPlayers: 50 });
  assert.strictEqual(room.settings.rounds, 5);
  assert.strictEqual(room.settings.startHunters, 2);
  assert.strictEqual(room.settings.sabotage, false);
  assert.strictEqual(room.settings.roundSeconds, 300);
  assert.strictEqual(room.settings.maxPlayers, 8);
  assert.ok(room.start(host.id));
  assert.strictEqual(room.phase, 'drop');
  assert.strictEqual([...room.players.values()].filter(p => p.isBot).length, 0);
  // no thumpers without sabotage
  assert.strictEqual(host.thumpersLeft, 0);
  room.toLobby();
  room.applySettings(host.id, { bots: true, botCount: 3 });
  room.start(host.id);
  assert.strictEqual([...room.players.values()].filter(p => p.isBot).length, 3);
});

// ---------- round flow ----------
T('drop -> hunt makes exactly startHunters burrowers, far from every skimmer', () => {
  for (const n of [1, 2]) {
    const room = quietRoom({ startHunters: n });
    room.map.pans = [];
    room.setPanScale(1);
    addHumans(room, 6);
    room.start(room.host);
    assert.strictEqual(room.phase, 'drop');
    assert.strictEqual(burrowers(room).length, 0);
    for (let i = 0; i < Math.ceil(C.DROP_TIME * 30) + 1; i++) room.step(DT);
    assert.strictEqual(room.phase, 'hunt');
    assert.strictEqual(burrowers(room).length, n);
    for (const b of burrowers(room)) for (const s of skimmers(room)) {
      assert.ok(Math.hypot(b.x - s.x, b.y - s.y) >= C.HUNTER_MIN_DIST - 30, 'hunter spawned too close');
    }
  }
});

T('an eruption converts a skimmer at the spot and scores 3', () => {
  const room = quietRoom();
  addHumans(room, 3);
  startHunt(room);
  const hunter = burrowers(room)[0], [prey, other] = skimmers(room);
  place(hunter, 1500, 1500); place(prey, 1530, 1500); place(other, 2300, 2300);
  room.queueInput(hunter.id, { s: 1, a: 0, e: true });
  room.step(DT);
  assert.ok(hunter.windT > 0 && hunter.stun > 0);
  const sv = room.sharedViews();
  assert.ok(sv.skim.ev.some(e => e.k === 'warn' && e.id === hunter.id));
  for (let i = 0; i < 25; i++) { prey.x = 1530; prey.y = 1500; room.step(DT); }
  assert.strictEqual(prey.role, ROLE.BURROWER);
  assert.ok(Math.abs(prey.x - 1530) < 20);
  assert.strictEqual(hunter.score, 3);
  assert.strictEqual(hunter.eats, 1);
  const ev = room.sharedViews().burrow.ev;
  assert.ok(ev.some(e => e.k === 'eaten' && e.id === prey.id && e.by === hunter.id));
  assert.ok(ev.some(e => e.k === 'erupt' && e.hit === 1));
  assert.strictEqual(room.phase, 'hunt');
  // eat the last skimmer -> burrowers win, every burrower +3
  place(other, 1000, 2000); place(hunter, 1000, 2000);
  hunter.ecd = 0; hunter.stun = 0;
  room.queueInput(hunter.id, { s: 2, a: 0, e: true });
  for (let i = 0; i < 25; i++) { other.x = 1000; other.y = 2000; room.step(DT); }
  assert.strictEqual(room.phase, 'intermission');
  const end = room.sharedViews().skim.ev.find(e => e.k === 'roundEnd');
  assert.strictEqual(end.winner, 'burrowers');
  assert.strictEqual(hunter.score, 3 + 3 + C.PTS_BURROWER_WIN);
  assert.strictEqual(prey.score, C.PTS_BURROWER_WIN);
});

T('a skimmer on glass survives an eruption; the miss stuns the burrower', () => {
  const room = quietRoom();
  const [a, b, c] = addHumans(room, 3);
  startHunt(room);
  const hunter = burrowers(room)[0];
  const [prey, other] = [a, b, c].filter(p => p !== hunter);
  place(hunter, 600 + 200 + K.BURROW_RADIUS + 1, 600);  // just outside the pan
  place(prey, 600 + 190, 600);                          // on glass, 41 units away
  place(other, 2000, 2000);
  room.queueInput(hunter.id, { s: 1, a: 0, e: true });
  const ticks = Math.ceil(C.ERUPT_WINDUP / DT) + 2;   // just past the eruption
  for (let i = 0; i < ticks; i++) { prey.x = 790; prey.y = 600; room.step(DT); }
  assert.strictEqual(prey.role, ROLE.SKIMMER);
  assert.ok(hunter.stun > C.ERUPT_MISS_STUN - 0.15, 'miss stun');
});

test('burrowers cannot enter glass pans', () => {
  const room = quietRoom();
  addHumans(room, 2);
  startHunt(room);
  const h = burrowers(room)[0];
  place(h, 300, 600, 0);
  for (let i = 0; i < 120; i++) { room.queueInput(h.id, { s: i + 2, a: 0 }); room.step(DT); }
  const d = Math.hypot(h.x - 600, h.y - 600);
  assert.ok(d >= 200 + K.BURROW_RADIUS - 0.01, 'inside pan: ' + d);
});

// ---------- visibility ----------
T('burrower view has no skimmer rows but has ripples; skimmer view hides underground burrowers', () => {
  const room = quietRoom();
  const [a, b, c] = addHumans(room, 3);
  startHunt(room);
  const hunter = burrowers(room)[0];
  room.step(DT);
  let v = room.sharedViews();
  assert.ok(v.burrow.p.length === 1 && v.burrow.p.every(r => r[4] === ROLE.BURROWER));
  assert.ok(v.burrow.rp.length >= 2, 'ripples from skimmers');
  assert.strictEqual(v.burrow.th, undefined);
  assert.strictEqual(v.skim.rp, undefined);
  assert.ok(Array.isArray(v.skim.th));
  assert.strictEqual(v.skim.p.length, 2);
  assert.ok(v.skim.p.every(r => r[4] === ROLE.SKIMMER));
  assert.strictEqual(v.skim.sk, 2); assert.strictEqual(v.skim.bw, 1);
  assert.strictEqual(room.viewFor(hunter.id), 'b');
  // row shape
  assert.strictEqual(v.skim.p[0].length, 7);
  for (const k of ['k', 'ph', 'tm', 'rd', 'rn', 'll', 'pr', 'sk', 'bw']) assert.ok(k in v.skim && k in v.burrow, k);
  // surfaced burrower shows in the skimmer view
  place(hunter, 2000, 2000);
  room.queueInput(hunter.id, { s: 1, a: 0, e: true });
  room.step(DT);
  v = room.sharedViews();
  const row = v.skim.p.find(r => r[0] === hunter.id);
  assert.ok(row, 'surfaced burrower visible');
  assert.ok(row[5] & 4 && row[5] & 8);
  // private me shape
  const me = room.privateState(a.id);
  for (const k of ['ack', 'role', 'x', 'y', 'a', 'vx', 'vy', 'dashT', 'stun', 'fuel', 'dcd', 'flares', 'thumpers', 'ecd', 'crown', 'dusk', 'alive', 'score']) assert.ok(k in me, k);
});

T('thumpers appear as exact ripples and in the skimmer view', () => {
  const room = quietRoom();
  const [a, b] = addHumans(room, 2);
  startHunt(room);
  const sk = skimmers(room)[0];
  place(sk, 1200, 1300);
  room.queueInput(sk.id, { s: 5, a: 0, h: true });
  room.step(DT);
  const v = room.sharedViews();
  assert.deepStrictEqual(v.skim.th.map(t => [t[0], t[1]]), [[1200, 1300]]);
  assert.ok(v.burrow.rp.some(r => r[0] === 1200 && r[1] === 1300 && r[2] === 9));
  assert.ok(v.skim.ev.some(e => e.k === 'thump'));
  assert.ok(!v.burrow.ev.some(e => e.k === 'thump'));
  assert.strictEqual(sk.thumpersLeft, C.THUMPERS - 1);
  for (let i = 0; i < C.THUMPER_TIME * 30 + 2; i++) room.step(DT);
  assert.strictEqual(room.thumpers.length, 0);
});

T('a flare blinds nearby burrowers (their ripples are emptied) and scores vs a windup', () => {
  const room = quietRoom();
  const [a, b, c] = addHumans(room, 3);
  startHunt(room);
  const hunter = burrowers(room)[0];
  const [s1, s2] = skimmers(room);
  place(hunter, 1500, 1500); place(s1, 1700, 1500); place(s2, 2400, 300);
  room.queueInput(hunter.id, { s: 1, a: 0, e: true });
  room.step(DT);
  assert.ok(hunter.windT > 0);
  room.queueInput(s1.id, { s: 9, a: 0, f: true });
  room.step(DT);
  assert.ok(hunter.blindT > 0);
  assert.strictEqual(s1.flares, 0);
  assert.strictEqual(s1.score, C.PTS_FLARE_WINDUP);
  const v = room.sharedViews();
  assert.deepStrictEqual(v.burrowBlind.rp, []);
  assert.ok(v.burrow.rp.length > 0);
  assert.ok(v.burrow.p.find(r => r[0] === hunter.id)[5] & 16);
  assert.ok(room.privateState(hunter.id).blind > 0);
  assert.ok(v.skim.ev.some(e => e.k === 'flare'));
});

T('fuel drains and pickups refill it', () => {
  const room = quietRoom();
  const [a, b] = addHumans(room, 2);
  startHunt(room);
  clearShards(room);
  const s = skimmers(room)[0];
  place(s, 1500, 1500);
  s.fuel = 50;
  room.queueInput(s.id, { s: 1, a: 0, b: true });
  room.step(DT);
  assert.ok(s.fuel < 50);
  const f = s.fuel;
  const sh = { id: 999999, x: Math.round(s.x + 5), y: Math.round(s.y), v: 5 };
  room.shards.set(sh.id, sh);
  room.step(DT);
  assert.ok(s.fuel > f + C.FUEL_BIG - 2, 'big pickup refills');
  assert.ok(!room.shards.has(sh.id));
  assert.ok(room.sharedViews().skim.ev.some(e => e.k === 'pick' && e.big === 1));
  // dash costs fuel
  const before = s.fuel;
  room.queueInput(s.id, { s: 3, a: 0, d: true });
  room.step(DT);
  assert.ok(s.fuel <= before - C.DASH_COST);
  assert.ok(s.dashT > 0 && s.dcd > 0);
});

test('fuel pickups never spawn on glass', () => {
  const room = new Room('GLASS', { mode: 'party' });
  room.addPlayer('x');
  room.start(room.host);
  for (const s of room.shards.values()) assert.ok(!SIM.onPan(room.map, s.x, s.y));
  assert.ok(room.shards.size > 200);
});

// ---------- round end / last light / match ----------
T('time-out: surviving skimmers win and get +8', () => {
  const room = quietRoom();
  const [a, b, c] = addHumans(room, 3);
  startHunt(room);
  const surv = skimmers(room);
  for (const p of surv) place(p, 2300, 2300);
  room.timeLeft = DT / 2;
  room.step(DT);
  assert.strictEqual(room.phase, 'intermission');
  const v = room.sharedViews();
  const end = v.skim.ev.find(e => e.k === 'roundEnd');
  assert.strictEqual(end.winner, 'skimmers');
  assert.deepStrictEqual(end.survivors.sort(), surv.map(p => p.id).sort());
  for (const p of surv) assert.ok(p.score >= C.PTS_SURVIVOR);
});

T('last light sets dusk on burrowers and shrinks pans to 55%', () => {
  const room = quietRoom();
  addHumans(room, 3);
  startHunt(room);
  room.timeLeft = C.LAST_LIGHT + DT / 2;
  room.step(DT);
  assert.strictEqual(room.lastLight, 1);
  for (const b of burrowers(room)) assert.strictEqual(b.dusk, 1);
  for (const s of skimmers(room)) place(s, 2300 + Math.random() * 100, 2300);
  let v = room.sharedViews();
  assert.ok(v.skim.ev.some(e => e.k === 'lastlight'));
  assert.strictEqual(v.skim.ll, 1);
  room.timeLeft = DT * 1.5;
  room.step(DT);
  v = room.sharedViews();
  assert.ok(Math.abs(v.skim.pr[0] - 200 * C.PAN_MIN_FRAC) < 1, 'pan radius ' + v.skim.pr[0]);
  assert.ok(Math.abs(room.simMap.pans[0].r - 200 * C.PAN_MIN_FRAC) < 1);
});

T('a skimmer on the cracked-away rim is no longer safe', () => {
  const room = quietRoom();
  const [a, b, c] = addHumans(room, 3);
  startHunt(room);
  room.setPanScale(0.55);  // radius 110
  const hunter = burrowers(room)[0];
  const [prey, other] = skimmers(room);
  place(hunter, 600 + 110 + K.BURROW_RADIUS + 20, 600); place(prey, 600 + 150, 600); place(other, 2300, 2300);
  room.timeLeft = 50; room.lastLight = 1;
  room.setPanScale = function (s) { Room.prototype.setPanScale.call(this, 0.55); };
  room.queueInput(hunter.id, { s: 1, a: 0, e: true });
  for (let i = 0; i < 22; i++) { prey.x = 750; prey.y = 600; room.step(DT); }
  assert.strictEqual(prey.role, ROLE.BURROWER);
});

T('the match ends after N rounds and a party returns to the lobby; first eaten hunts first next round', () => {
  const room = quietRoom({ rounds: 3 });
  const players = addHumans(room, 4);
  startHunt(room);
  // round 1: the hunter eats one specific skimmer, then time runs out
  const hunter = burrowers(room)[0];
  const victim = skimmers(room)[0];
  for (const p of skimmers(room)) place(p, 2300, 2300 - p.id);
  place(hunter, 1500, 1500); place(victim, 1520, 1500);
  room.queueInput(hunter.id, { s: 1, a: 0, e: true });
  for (let i = 0; i < 25; i++) { victim.x = 1520; victim.y = 1500; room.step(DT); }
  assert.strictEqual(victim.role, ROLE.BURROWER);
  room.timeLeft = DT / 2;
  room.step(DT);
  assert.strictEqual(room.phase, 'intermission');
  assert.strictEqual(room.crownId, hunter.id);
  // intermission -> drop -> hunt
  room.timeLeft = DT / 2; room.step(DT);
  assert.strictEqual(room.phase, 'drop');
  assert.strictEqual(room.round, 2);
  assert.ok(players.every(p => p.role === ROLE.SKIMMER && p.alive));
  assert.strictEqual(hunter.crown, 1);
  room.timeLeft = DT / 2; room.step(DT);
  assert.strictEqual(room.phase, 'hunt');
  assert.deepStrictEqual(burrowers(room).map(p => p.id), [victim.id]);
  // rounds 2 and 3 end by time-out
  for (let r = 2; r <= 3; r++) {
    if (r === 3) { room.timeLeft = DT / 2; room.step(DT); room.timeLeft = DT / 2; room.step(DT); assert.strictEqual(room.phase, 'hunt'); }
    room.timeLeft = DT / 2; room.step(DT);
  }
  assert.strictEqual(room.phase, 'final');
  const v = room.sharedViews();
  const me = v.skim.ev.find(e => e.k === 'matchEnd');
  assert.ok(me && me.standings.length === 4);
  assert.ok(me.standings[0][1] >= me.standings[3][1]);
  room.timeLeft = DT / 2; room.step(DT);
  assert.strictEqual(room.phase, 'lobby');
  const r = room.roster()[0];
  for (const k of ['score', 'eats', 'crown']) assert.ok(k in r, k);
});

test('public match loops into a new match after the final', () => {
  const room = new Room('PUB');
  room.addPlayer('me');
  room.settings.rounds = 3;
  room.round = 3;
  room.phase = 'hunt';
  room.timeLeft = DT / 2;
  room.step(DT);
  assert.strictEqual(room.phase, 'final');
  room.timeLeft = DT / 2;
  room.step(DT);
  assert.strictEqual(room.phase, 'drop');
  assert.strictEqual(room.round, 1);
});

test('lag burst trimming keeps flare, thumper, dash and erupt presses', () => {
  const room = quietRoom();
  const [a] = addHumans(room, 2);
  room.start(room.host);
  room.queueInput(a.id, { s: 1, a: 0, d: true });
  room.queueInput(a.id, { s: 2, a: 0, f: true });
  room.queueInput(a.id, { s: 3, a: 0, h: true });
  room.queueInput(a.id, { s: 4, a: 0, e: true });
  for (let i = 5; i <= 24; i++) room.queueInput(a.id, { s: i, a: 0 });
  assert.ok(a.queue.length <= 20);
  const q = a.queue[0];
  assert.ok(q.d && q.f && q.h && q.e);
});

test('a small input backlog is worked off without dropping inputs, and acks every seq', () => {
  const room = quietRoom();
  const [a] = addHumans(room, 2);
  room.start(room.host);
  for (let i = 1; i <= 6; i++) room.queueInput(a.id, { s: i, a: 0 });
  room.step(DT); assert.strictEqual(a.ack, 2);           // backlog > 2: two steps this tick
  room.step(DT); assert.strictEqual(a.ack, 4);
  room.step(DT); assert.strictEqual(a.ack, 5);           // back to one per tick
  room.step(DT); assert.strictEqual(a.ack, 6);
  const x = a.x; room.step(DT); assert.strictEqual(a.x, x);  // no input yet: hold, don't run ahead
});

T('a full simulated match with bots runs without errors and bots play both roles', () => {
  const room = new Room('BOTS', { mode: 'party', settings: { bots: true, botCount: 7, difficulty: 'easy', roundSeconds: 180, rounds: 5 } });
  const h = room.addPlayer('human');
  room.start(h.id);
  let eaten = 0, erupts = 0, sawHunt = false;
  for (let i = 0; i < 30 * 900 && !(eaten && i > 30 * 200); i++) {
    room.step(DT);
    if (room.phase === 'hunt') sawHunt = true;
    if (i % 3 === 0) {
      const v = room.sharedViews();
      for (const e of v.burrow.ev) { if (e.k === 'eaten') eaten++; if (e.k === 'erupt') erupts++; }
      JSON.stringify(v.skim); JSON.stringify(v.burrow);
    }
  }
  assert.ok(sawHunt);
  assert.ok(erupts > 0, 'burrower bots erupt');
  assert.ok(eaten > 0, 'burrower bots eat');
});

// ---------- prediction ----------
function replayCheck(role) {
  const room = quietRoom();
  room.map.obstacles = [{ x: 1500, y: 1350, r: 30 }];
  room.setPanScale(1);
  const [a, b, c] = addHumans(room, 3);
  startHunt(room);
  clearShards(room);
  const me = role === ROLE.BURROWER ? burrowers(room)[0] : skimmers(room)[0];
  place(me, 1300, 1300, 0);
  me.fuel = 30;
  // snapshot as a client would receive it in `me`, then replay the inputs it sent
  const snap = room.privateState(me.id);
  const client = { role: snap.role, x: snap.x, y: snap.y, angle: snap.a, vx: snap.vx, vy: snap.vy, dashT: snap.dashT,
    stun: snap.stun, fuel: me.fuel, crown: snap.crown, dusk: snap.dusk };
  const clientMap = { obstacles: room.map.obstacles, pans: room.map.pans.map((p, i) => ({ x: p.x, y: p.y, r: room.sharedViews().skim.pr[i] })) };
  const inputs = [];
  for (let i = 0; i < 90; i++) inputs.push({ s: 100 + i, a: Math.sin(i / 9) * 2.5, b: i % 20 < 8 });
  for (const inp of inputs) { room.queueInput(me.id, inp); room.step(DT); }
  for (const inp of inputs) SIM.stepPlayer(client, inp, DT, clientMap);
  assert.strictEqual(me.ack, 189);
  assert.strictEqual(me.role, role);
  assert.strictEqual(client.x, me.x);
  assert.strictEqual(client.y, me.y);
  assert.strictEqual(client.angle, me.angle);
  assert.strictEqual(client.fuel, me.fuel);
}
T('prediction replay matches the server exactly over 90 ticks (skimmer)', () => replayCheck(ROLE.SKIMMER));
T('prediction replay matches the server exactly over 90 ticks (burrower)', () => replayCheck(ROLE.BURROWER));

test('same room code always produces the same map', () => {
  assert.deepStrictEqual(new Room('X1', { mode: 'party' }).map, new Room('X1', { mode: 'party' }).map);
});

T('a burrower feels skimmers close above it, but not on glass or while blinded', () => {
  const room = quietRoom();
  const [a, b, c] = addHumans(room, 3);
  startHunt(room);
  const hunter = burrowers(room)[0];
  const [near, far] = [a, b, c].filter(p => p !== hunter);
  place(hunter, 1500, 1500); place(near, 1500 + 120, 1500); place(far, 1500 + 600, 1500);
  let tr = room.privateState(hunter.id).tr;
  assert.strictEqual(tr.length, 1);
  assert.strictEqual(tr[0][0], near.id);
  assert.ok(Math.abs(tr[0][1] - near.x) <= C.SENSE_WOBBLE + 1 && tr[0][3] >= 3);
  assert.strictEqual(room.privateState(near.id).tr, undefined);   // skimmers get nothing
  place(near, 600 + 50, 600); place(hunter, 600 + 200 + K.BURROW_RADIUS + 10, 600);
  assert.strictEqual(room.privateState(hunter.id).tr.length, 0);   // on glass: silent
  place(near, hunter.x + 60, hunter.y + 200); hunter.blindT = 2;
  assert.strictEqual(room.privateState(hunter.id).tr.length, 0);   // blinded: nothing
});

T('air brake tightens the turn quietly, dash reverses immediately, boost releases the brake', () => {
  const room = quietRoom();
  const [p] = addHumans(room, 2);
  room.start(room.host);
  clearShards(room);
  place(p, 1200, 1200);
  room.queueInput(p.id, { s: 1, a: Math.PI, brake: true });
  room.step(DT);
  assert.ok(Math.abs(p.angle - 2 * K.SKIM_TURN * DT) < 1e-6);
  assert.ok(Math.hypot(p.x - 1200, p.y - 1200) < 2);
  assert.ok(room.noiseOf(p) < C.NOISE_CRUISE);
  const x = p.x;
  room.queueInput(p.id, { s: 2, a: Math.PI, d: true, brake: true });
  room.step(DT);
  assert.ok(p.x < x - 20);
  assert.ok(!p.braking);
  const fuel = p.fuel;
  room.queueInput(p.id, { s: 3, a: 0, b: true, d: true, brake: true });
  room.step(DT);
  assert.ok(p.boosting && !p.braking);
  assert.ok(p.fuel > fuel - 1, 'cooldown prevents another dash');
});

T('drop pickups charge one shield, glass saves it, and a block opens a one-second escape window', () => {
  const room = quietRoom();
  const [p, h] = addHumans(room, 2);
  room.start(room.host);
  room.shards.clear();
  place(p, 1200, 1200);
  place(h, 2000, 2000);
  p.fuel = 10;
  for (const big of [true, true, false]) room.spawnShard(p.x, p.y, big);
  room.step(DT);
  assert.strictEqual(room.privateState(p.id).shield, K.SHIELD_CHARGE);
  assert.ok(p.fuel >= 66);
  room.firstEatenLast = h.id;
  room.startHunt();
  place(p, 780, 600); place(h, 840, 600);
  room.erupt(h);
  assert.strictEqual(p.charge, K.SHIELD_CHARGE);
  place(p, 830, 600);
  p.fuel = 0; p.dcd = 1;
  room.erupt(h);
  room.erupt(h);
  assert.strictEqual(h.eats, 0);
  assert.strictEqual(room.privateState(p.id).shield, -1);
  assert.ok(p.fuel >= C.DASH_COST && p.dcd === 0 && p.guardT > 0);
  assert.strictEqual(room.events.filter(e => e.k === 'block').length, 1);
  for (let i = 0; i < 6; i++) room.spawnShard(p.x, p.y, true);
  for (let i = 0; i < 32; i++) room.step(DT);
  place(p, 1200, 1200); place(h, 1200, 1200);
  room.erupt(h);
  assert.strictEqual(h.eats, 1);
  room.startDrop();
  assert.strictEqual(room.privateState(p.id).shield, 0);
  assert.strictEqual(p.guardT, 0);
});

T('danger readings are coarse, private to skimmers, and muted over safe glass', () => {
  const room = quietRoom();
  addHumans(room, 3);
  startHunt(room);
  const [h] = burrowers(room), [p, q] = skimmers(room);
  place(h, 840, 600); place(p, 780, 600); place(q, 1100, 600);
  assert.strictEqual(room.privateState(p.id).danger, 0);
  assert.strictEqual(room.privateState(q.id).danger, 1);
  place(p, 890, 600);
  assert.strictEqual(room.privateState(p.id).danger, 2);
  assert.strictEqual(room.privateState(h.id).danger, undefined);
  assert.ok(!room.sharedViews().skim.p.some(row => row[0] === h.id));
  room.tryErupt(h);
  room.tryFlare(p);
  assert.strictEqual(h.windT, 0);
  assert.ok(h.ecd > 0);
  assert.ok(room.events.some(e => e.k === 'interrupt' && e.by === p.id));
  for (let i = 0; i < 20; i++) room.step(DT);
  assert.strictEqual(p.role, ROLE.SKIMMER);
  assert.ok(!room.events.some(e => e.k === 'erupt'));
});

T('Play Now hands off an available skimmer, never a hunter or a late spectator seat', () => {
  const lobby = new Lobby();
  const entry = lobby.quickplay(), room = entry.room;
  room.addPlayer('first');
  room.startHunt();
  const bot = skimmers(room).find(p => p.isBot);
  place(bot, room.map.pans[0].x, room.map.pans[0].y);
  for (const other of skimmers(room)) if (other.isBot && other !== bot) other.fuel = 0;
  bot.score = 10; bot.fuel = 37; bot.charge = 3;
  const before = skimmers(room).length;
  assert.strictEqual(lobby.quickplay(), entry);
  const joined = room.addPlayer('new');
  assert.ok(joined.alive && !joined.isBot && !room.players.has(bot.id));
  assert.strictEqual(joined.x, bot.x);
  assert.strictEqual(joined.charge, 3);
  assert.strictEqual(joined.score, 0);
  assert.strictEqual(joined.fuel, 37);
  assert.strictEqual(skimmers(room).length, before);
  assert.strictEqual(burrowers(room).length, 1);
  assert.notStrictEqual(lobby.quickplay(), entry);
  room.lastLight = 1;
  assert.strictEqual(room.openSkimmer(), null);
});

T('only Manta collects crystals at 40 units, and only Dart has a two-second dash', () => {
  const room = quietRoom();
  const pilots = [0, 1, 2].map(hull => room.addPlayer('pilot', false, { hull }));
  room.start(room.host);
  room.shards.clear();
  pilots.forEach((p, i) => {
    place(p, 1200 + 200 * i, 1200);
    room.spawnShard(p.x + 40, p.y, false);
  });
  room.step(DT);
  assert.deepStrictEqual(pilots.map(p => p.charge), [0, 1, 0]);
  for (const p of pilots) room.tryDash(p);
  assert.deepStrictEqual(pilots.map(p => p.dcd), [2, 2.5, 2.5]);
});

T('Needle suppresses engine noise during boost only and unknown hulls fall back to Dart', () => {
  const room = quietRoom();
  const pilots = [-1, 1.5, 2].map(hull => room.addPlayer('pilot', false, { hull }));
  assert.deepStrictEqual(pilots.map(p => p.hull), [0, 0, 2]);
  room.start(room.host);
  for (const p of pilots) {
    place(p, 1200, 1200);
    assert.strictEqual(room.noiseOf(p), C.NOISE_CRUISE);
    p.boosting = true;
    assert.strictEqual(room.noiseOf(p), p.hull === 2 ? 0.45 : C.NOISE_BOOST);
    room.tryDash(p);
    assert.strictEqual(room.noiseOf(p), C.NOISE_DASH);
  }
});

T('bot pickups leave the final shield charge for the human who takes control', () => {
  const room = new Room('PGLD', { mode: 'public' });
  room.addPlayer('first');
  room.startHunt();
  const p = skimmers(room).find(p => p.isBot);
  const pan = room.map.pans[0];
  place(p, pan.x, pan.y);
  for (let i = 0; i < 3; i++) room.spawnShard(p.x, p.y, true);
  room.step(DT);
  assert.strictEqual(p.charge, K.SHIELD_CHARGE - 1);
  const joined = room.addPlayer('new');
  assert.strictEqual(joined.charge, K.SHIELD_CHARGE - 1);
  room.spawnShard(joined.x, joined.y, false);
  room.step(DT);
  assert.strictEqual(joined.charge, K.SHIELD_CHARGE);
});

T('teleports clear rocks, respect edges and spend only two charges per skimmer per round', () => {
  const room = quietRoom();
  addHumans(room, 2);
  startHunt(room);
  clearShards(room);
  const [p] = skimmers(room), [h] = burrowers(room);
  place(p, 1200, 1200); place(h, 1800, 1000);
  room.map.obstacles.push({ x: 1320, y: 1200, r: 32 }, { x: 1440, y: 1200, r: 30 });
  p.fuel = 0; p.dcd = 1;
  room.queueInput(p.id, { s: 1, a: 0, w: true });
  room.queueInput(h.id, { s: 1, a: 0, w: true });
  room.step(DT);
  assert.ok(p.x > 1320 && p.x < 1440);
  assert.ok(Math.hypot(p.x - 1440, p.y - 1200) >= 30 + K.SKIM_RADIUS - 1e-8);
  assert.strictEqual(room.privateState(p.id).blinks, 1);
  assert.strictEqual(room.privateState(h.id).blinks, undefined);
  assert.ok(h.x < 1820);
  const views = room.sharedViews();
  assert.strictEqual(views.skim.ev.filter(e => e.k === 'blink').length, 1);
  assert.ok(!views.burrow.ev.some(e => e.k === 'blink'));
  place(p, K.WORLD - 5, 1000);
  room.tryBlink(p);
  assert.strictEqual(p.blinks, 1);
  p.input.a = Math.PI;
  room.tryBlink(p);
  assert.strictEqual(p.x, K.WORLD - 5 - K.BLINK_RANGE);
  room.tryBlink(p);
  assert.strictEqual(p.x, K.WORLD - 5 - K.BLINK_RANGE);
  assert.strictEqual(p.blinks, 0);
  room.startDrop();
  assert.strictEqual(p.blinks, 2);
});

T('only close skimmers receive coarse underground sand movement, which stops during attacks', () => {
  const room = quietRoom();
  addHumans(room, 3);
  startHunt(room);
  const [h] = burrowers(room), [near, far] = skimmers(room);
  place(h, 1202, 1101); place(near, 1400, 1100); place(far, 2300, 1000);
  assert.deepStrictEqual(room.privateState(near.id).wake, [1200, 1104]);
  assert.strictEqual(room.privateState(far.id).wake, undefined);
  assert.strictEqual(room.privateState(h.id).wake, undefined);
  assert.ok(!room.sharedViews().skim.p.some(row => row[0] === h.id));
  room.tryErupt(h);
  assert.strictEqual(room.privateState(near.id).wake, undefined);
  room.erupt(h);
  assert.strictEqual(room.privateState(near.id).wake, undefined);
});

test('a horizontal teleport along the bottom edge is not blocked by floating-point drift', () => {
  const p = { role: ROLE.SKIMMER, x: 600, y: K.WORLD, blinks: 2 };
  assert.ok(SIM.blink(p, Math.PI, { obstacles: [] }));
  assert.strictEqual(p.x, 600 - K.BLINK_RANGE);
  assert.strictEqual(p.y, K.WORLD);
});

T('a human strike starts ahead of stale steering and stays on its warning through catch-up', () => {
  const room = quietRoom();
  addHumans(room, 3);
  startHunt(room);
  const h = burrowers(room)[0];
  place(h, 1500, 1500);
  for (let s = 1; s <= 20; s++) room.queueInput(h.id, { s, a: 0, e: s === 20 });
  room.step(DT);
  const warn = room.events.find(e => e.k === 'warn');
  assert.strictEqual(warn.duration, K.ERUPT_WINDUP);
  assert.strictEqual(h.ack, 2);
  for (let tick = 2; tick <= 9; tick++) {
    room.step(DT);
    assert.ok(h.windT > 0 && h.stun > 0);
    assert.deepStrictEqual([h.x, h.y], [warn.x, warn.y]);
  }
  room.step(DT);
  const strikes = room.events.filter(e => e.k === 'erupt');
  assert.strictEqual(strikes.length, 1);
  assert.deepStrictEqual([strikes[0].x, strikes[0].y], [warn.x, warn.y]);
  assert.ok(!h.queue.some(q => q.e));
  assert.ok(h.ecd > 0);
  room.tryErupt(h);
  assert.strictEqual(h.windT, 0);
});

T('bot hunters retain the longer warning', () => {
  const room = quietRoom();
  addHumans(room, 3);
  startHunt(room);
  const h = burrowers(room)[0];
  h.isBot = true;
  room.tryErupt(h);
  assert.strictEqual(h.windT, 0.44);
  assert.strictEqual(room.events.find(e => e.k === 'warn').duration, h.windT);
});
