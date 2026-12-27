const test = require('node:test');
const assert = require('node:assert/strict');
const { stepPlayer, K, ROLE } = require('../src/shared/sim');

test('held keys win over pointer drift, aliases agree, taps latch until a new direction', async () => {
  const { Steering } = await import('../public/js/steering.js');
  const s = new Steering(0.8);
  s.key('KeyW', true);
  s.point(300, 1);
  assert.equal(s.angle, -Math.PI / 2);
  s.key('ArrowUp', true);
  s.key('KeyD', true);
  assert.equal(s.angle, Math.atan2(-1.25, 1));
  s.key('KeyW', false);
  s.key('ArrowUp', false);
  s.key('KeyD', false);
  s.point(-4, -3);
  assert.equal(s.angle, 0);
  s.point(-100, 80);
  assert.equal(s.angle, 3 * Math.PI / 4);
  s.key('ArrowLeft', true);
  s.key('ArrowLeft', false);
  assert.equal(s.angle, Math.PI);
  s.key('KeyS', true);
  s.reset(-1);
  assert.equal(s.angle, -1);
  s.point(100, 0);
  assert.equal(s.angle, 0);
});

test('skimmers turn 90 degrees in four ticks, reverse in eight and take the short arc', () => {
  const p = { role: ROLE.SKIMMER, x: 900, y: 900, angle: 0, fuel: 60 };
  const tick = a => stepPlayer(p, { a }, 1 / K.TICK_RATE, { pans: [], obstacles: [] });
  for (let i = 0; i < 4; i++) tick(Math.PI / 2);
  assert.equal(p.angle, Math.PI / 2);
  for (let i = 0; i < 8; i++) tick(-Math.PI / 2);
  assert.equal(p.angle, -Math.PI / 2);
  p.angle = Math.PI - 0.05;
  tick(-Math.PI + 0.05);
  assert.ok(Math.abs(p.angle + Math.PI - 0.05) < 1e-10);
  p.role = ROLE.BURROWER;
  p.angle = 0;
  tick(Math.PI);
  assert.equal(p.angle, 4.2 / K.TICK_RATE);
});
