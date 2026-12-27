const test = require('node:test');
const assert = require('node:assert/strict');
const { Room } = require('../src/game');
const SIM = require('../src/shared/sim');

const dt = 1 / SIM.K.TICK_RATE;
const map = { pans: [], obstacles: [] };
const me = { x: 1000, y: 1000, a: 0, alive: true, role: 0, fuel: 60, ack: 0, dcd: 0 };
async function client() {
  globalThis.SSSim = SIM;
  const { Net } = await import('../public/js/net.js');
  const n = new Net();
  n.map = map;
  n.myId = 1;
  n.onState({ k: 0, ph: 'drop', me }, 0);
  return n;
}

test('a local turn is visible before the first tick without spending fuel or consuming a dash', async () => {
  const n = await client();
  const input = { a: Math.PI / 2, dash: true };
  const before = { ...n.pred };
  assert.equal(n.update(dt / 2, input).length, 0);
  const [view] = n.view(dt / 2, input);
  assert.ok(view.a > 0 && view.a < SIM.K.SKIM_TURN * dt);
  assert.ok(view.y > me.y);
  assert.deepEqual(n.pred, before);
  assert.equal(input.dash, true);
  const sent = n.update(dt * 3, input);
  assert.deepEqual(sent.map(i => i.d), [true, false, false]);
  assert.equal(n.pred.dashT > 0, true);
});

test('30 inputs/s even with slow frames or interleaved timer and render callbacks', async () => {
  for (const fps of [10, 15, 30, 60, 144]) {
    const n = await client();
    for (let i = 1; i <= fps; i++) {
      n.update(i / fps, { a: 0 });
      n.update(i / fps, { a: 0 });
    }
    assert.equal(n.seq, 30);
    assert.ok(Math.abs(n.pred.x - me.x - SIM.K.SKIM_SPEED) < 1e-6);
    assert.equal(n.update(60, { a: 0 }).length, 4);
  }
});

test('ordered snapshots delayed by 200 ms plus jitter reconcile while weaving and boosting', async () => {
  const n = await client();
  const server = { ...n.pred };
  const packets = [];
  for (let i = 1; i <= 90; i++) {
    const [input] = n.update(i * dt, { a: Math.sin(i / 6) * 3, b: i % 4 === 0 });
    SIM.stepPlayer(server, input, dt, map);
    packets.push({ k: i, ph: 'hunt', me: { ...me, ...server, a: server.angle, ack: input.s } });
    if (i % 5 !== 0) {
      while (packets.length > 6) n.onState(packets.shift(), i * dt);
    }
    assert.equal(n.pred.x, server.x);
    assert.equal(n.pred.y, server.y);
    assert.equal(n.pred.angle, server.angle);
  }
  assert.ok(n.pending.length >= 6);
  for (const packet of packets) n.onState(packet, (packet.k + 6) * dt);
  assert.equal(n.pending.length, 0);
  assert.deepEqual(n.err, { x: 0, y: 0 });
});

test('no queued dash, stale heading or elapsed time leaks through intermission', async () => {
  const n = await client();
  n.update(dt, { a: 2, dash: true });
  n.onState({ k: 2, ph: 'intermission', me }, 2 * dt);
  assert.equal(n.update(5, { a: 1 }).length, 0);
  n.onState({ k: 180, ph: 'drop', me }, 6);
  assert.equal(n.pred.angle, 0);
  assert.equal(n.pred.dashT, 0);
  assert.equal(n.update(6 + dt, { a: 0 }).length, 1);

  const room = new Room('PAUSE', { mode: 'party' });
  const p = room.addPlayer('pilot');
  room.startDrop();
  room.queueInput(p.id, { s: 1, d: true });
  room.endRound('skimmers');
  room.queueInput(p.id, { s: 2, d: true });
  assert.equal(p.queue.length, 1);
  room.startDrop();
  assert.equal(p.queue.length, 0);
});

test('late snapshot replays a braked turn and a directional dash exactly once', async () => {
  const n = await client();
  const [brake] = n.update(dt, { a: Math.PI / 2, brake: true });
  assert.equal(brake.brake, true);
  const afterBrake = { ...n.pred };
  n.update(2 * dt, { a: Math.PI, dash: true });
  const afterDash = { ...n.pred };
  assert.ok(afterDash.x < afterBrake.x - 20);
  n.onState({ k: 1, ph: 'drop', me: { ...me, ...afterBrake, a: afterBrake.angle, ack: 1 } }, 3 * dt);
  assert.deepEqual(n.pred, afterDash);
});

test('teleport prediction replays once per press and never blends a short jump across a rock', async () => {
  const n = await client();
  const state = { ...me, blinks: 2, dcd: 1 };
  n.onState({ k: 1, ph: 'hunt', me: state }, dt);
  const [press] = n.update(dt, { a: 0, blink: true });
  assert.equal(press.w, true);
  assert.equal(press.jump.tx - press.jump.x, SIM.K.BLINK_RANGE);
  const after = { ...n.pred };
  assert.equal(after.blinks, 1);
  n.onState({ k: 2, ph: 'hunt', me: state }, 3 * dt);
  assert.deepEqual(n.pred, after);
  n.onState({ k: 3, ph: 'hunt', me: { ...state, ...after, ack: press.s } }, 4 * dt);
  assert.deepEqual(n.pred, after);
  assert.deepEqual(n.err, { x: 0, y: 0 });
  n.onState({ k: 4, p: [[2, 500, 500, 0, 0, 0, 0]] }, 4 * dt);
  n.onState({ k: 5, p: [[2, 590, 500, 0, 0, 0, 0]], ev: [{ k: 'blink', id: 2 }] }, 5 * dt);
  assert.equal(n.view(4.5 * dt + 0.1).find(p => p.id === 2).x, 590);
});

test('erupt sends between ticks, predicts the rise once and repays the borrowed tick', async () => {
  const n = await client();
  const worm = { ...me, role: 1, ecd: 0 };
  n.onState({ k: 1, ph: 'hunt', me: worm }, 0);
  const input = { a: 0, erupt: true };
  const [strike] = n.update(0, input);
  assert.ok(strike.e && strike.pe);
  assert.equal(input.erupt, false);
  assert.equal(n.eruptReady, false);
  assert.equal(n.view(0, input)[0].flags & 12, 12);
  assert.equal(n.update(dt, input).length, 0);
  n.onState({ k: 2, ph: 'hunt', me: worm }, dt);
  assert.equal(n.eruptReady, false);
  assert.ok(n.windup(dt) > 0);
  n.onState({ k: 3, ph: 'hunt', me: { ...worm, ack: 1, windup: 0.3, stun: 0.3 } }, dt * 2);
  assert.ok(n.windup(dt * 2) < 0.3);
  n.onState({ k: 4, ph: 'hunt', me: { ...worm, ack: 1, ecd: 2.2, blind: 3 } }, dt * 3);
  assert.equal(n.windup(dt * 3), 0);
  assert.equal(n.view(dt * 3, input)[0].flags & 8, 0);
  for (let i = 2; i <= 30; i++) n.update(i * dt, input);
  assert.equal(n.seq, 30);
});

test('rejected windup clears on acknowledgement, without a false hit', async () => {
  const n = await client();
  const worm = { ...me, role: 1, ecd: 0 };
  n.onState({ k: 1, ph: 'hunt', me: worm }, 0);
  n.update(dt / 2, { a: 0, erupt: true });
  n.onState({ k: 2, ph: 'hunt', me: { ...worm, ack: 1 } }, dt);
  assert.equal(n.windup(dt), 0);
  assert.equal(n.eruptReady, true);
});

test('late impact confirmation cannot drag the hunter past the advertised strike', async () => {
  const n = await client();
  const worm = { ...me, role: 1, ecd: 0 };
  n.onState({ k: 1, ph: 'hunt', me: worm }, 0);
  const input = { a: 0, erupt: true };
  n.update(dt / 2, input);
  for (let i = 1; i <= 16; i++) n.update(i * dt, input);
  assert.equal(n.pred.x, worm.x);
  n.onState({ k: 2, ph: 'hunt', me: { ...worm, ack: 1, windup: 0.1, stun: 0.1 } }, 16 * dt);
  assert.equal(n.pred.x, worm.x);
  assert.ok(n.windup(16 * dt) > 0);
  n.onState({ k: 3, ph: 'hunt', me: { ...worm, ack: 16, windup: 0, ecd: 2.2, stun: 1.6 } }, 17 * dt);
  assert.equal(n.windup(17 * dt), 0);
});
