const test = require('node:test');
const assert = require('node:assert/strict');

const map = { pans: [] };
const state = { ph: 'hunt', me: { role: 0 }, p: [] };
const eruption = { k: 'erupt', x: 400, y: 400, hit: 0, a: 0 };

test('nearby movement disturbs each cell once and fades after a worm leaves', async () => {
  const { SandMotion } = await import('../public/js/sand.js');
  const sand = new SandMotion();
  for (let i = 0; i < 4; i++) sand.sample({ ...state, me: { wake: [16, 48, 16, 48] } }, i / 30, map, 2600);
  sand.sample({ ...state, me: { wake: [32, 48] } }, 0.4, map, 2600);
  const { wake } = sand.frame(0.55);
  assert.equal(wake.length, 2);
  assert.ok(wake[1].strength > wake[0].strength);
  sand.sample(state, 1.6, map, 2600);
  assert.equal(sand.frame(1.6).wake.length, 0);
});

test('only confirmed hits and misses launch a head-first arc with a single re-entry', async () => {
  const { SandMotion } = await import('../public/js/sand.js');
  for (const hit of [0, 1]) {
    const sand = new SandMotion();
    sand.sample({ ...state, ev: [{ k: 'warn' }, { k: 'interrupt' }] }, 0, map, 2600);
    assert.equal(sand.breaches.length, 0);
    sand.sample({ ...state, ev: [{ ...eruption, hit }] }, 1, map, 2600);
    const [b] = sand.breaches;
    const head = b.body[0];
    let impacts = 0, peak = 0;
    for (let i = 0; i <= 60; i++) {
      sand.frame(1 + b.life * i / 60);
      if (b.impact) {
        impacts++;
        assert.equal(head.x, b.tx);
        assert.ok(head.pitch > Math.PI * 0.95 && b.body[5].height > 0);
      }
      peak = Math.max(peak, head.height);
    }
    assert.equal(impacts, 1);
    assert.ok(peak > 75 && head.height < 0);
    assert.equal(sand.frame(3).breaches.length, 0);
  }
});

test('worms turn their dive away from glass and the arena edge, and clear between rounds', async () => {
  const { SandMotion } = await import('../public/js/sand.js');
  const sand = new SandMotion();
  const pan = { x: 520, y: 400, r: 85 };
  sand.sample({ ...state, ev: [eruption, { ...eruption, x: 2590 }] }, 0, { pans: [pan] }, 2600);
  const [first, second] = sand.breaches;
  assert.ok(Math.hypot(first.tx - pan.x, first.ty - pan.y) > pan.r + 20);
  assert.ok(second.tx < 2600);
  sand.sample({ ...state, ph: 'drop' }, 0.3, map, 2600);
  assert.equal(sand.breaches.length, 0);
});
