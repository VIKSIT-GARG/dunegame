const test = require('node:test');
const assert = require('node:assert/strict');

test('twin trails fade, stay bounded and break on blink, role change or frame stall', async () => {
  const { Exhaust, LIMIT } = await import('../public/js/exhaust.js');
  const path = new Exhaust();
  const p = { id: 3, y: 0, a: 0, flags: 1 };
  for (let i = 0; i < 50; i++) path.sample({ ...p, x: i * 5 }, i / 150);
  assert.equal(path.points.length, LIMIT);
  const stations = [];
  path.trace(0.34, (i, side, x, y, p, fade) => stations.push({ y, fade }));
  assert.deepEqual(stations.slice(0, 2).map(s => s.y), [-9, 9]);
  assert.ok(stations[0].fade > stations.at(-1).fade);
  path.sample({ ...p, x: 480 }, 0.35);
  assert.equal(path.points.length, 1);
  path.sample({ ...p, x: 494 }, 0.55);
  assert.equal(path.points.length, 1);
  path.sample(null);
  assert.equal(path.points.length, 0);
});
