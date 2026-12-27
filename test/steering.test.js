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

test('holding a course slides past a head-on rock without crossing it or changing heading', () => {
  const map = { pans: [], obstacles: [{ x: 900, y: 900, r: 28 }] };
  for (const offset of [-2, 0, 2]) {
    const p = { role: ROLE.SKIMMER, x: 800, y: 900 + offset, angle: 0, fuel: 60 };
    for (let i = 0; i < 60; i++) {
      stepPlayer(p, { a: 0 }, 1 / K.TICK_RATE, map);
      assert.ok(Math.hypot(p.x - 900, p.y - 900) >= 28 + K.SKIM_RADIUS - 1e-8);
      assert.equal(p.angle, 0);
    }
    assert.ok(p.x > 950);
    if (offset) assert.equal(Math.sign(p.y - 900), Math.sign(offset));
  }
});

test('glass guidance aims for the nearest rim and clears paired boulders without changing the map', async () => {
  const { nearestGlass, glassHeading, glassObstacles } = await import('../public/js/steering.js');
  const { generateMap } = require('../src/shared/world');
  const map = generateMap(K.WORLD, 2);
  const p = { x: 146, y: 99, angle: -1.87, role: ROLE.SKIMMER, fuel: 100, dashT: 0 };
  const obstacles = glassObstacles(map.obstacles, K.SKIM_RADIUS);
  assert.ok(obstacles.length < map.obstacles.length);
  assert.deepEqual(map, generateMap(K.WORLD, 2));
  const pan = map.pans[nearestGlass(p, map.pans)];
  assert.equal(pan.x, 346.1);
  for (let i = 0; i < 180; i++) {
    const a = glassHeading(p, pan, obstacles, K.SKIM_RADIUS);
    if (a === null) break;
    stepPlayer(p, { a }, 1 / K.TICK_RATE, map);
  }
  assert.ok(Math.hypot(p.x - pan.x, p.y - pan.y) <= pan.r - K.SKIM_RADIUS);
  assert.ok(p.fuel < 100);
  assert.equal(glassHeading(p, undefined, obstacles, K.SKIM_RADIUS), null);
  assert.equal(nearestGlass({ x: 0, y: 0 }, [{ x: 100, y: 0, r: 20 }, { x: 110, y: 0, r: 40 }]), 1);
});
