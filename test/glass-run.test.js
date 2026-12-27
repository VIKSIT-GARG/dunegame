const test = require('node:test');
const assert = require('node:assert/strict');
const world = require('../src/shared/world');
globalThis.SSSim = require('../src/shared/sim');

async function setup() {
  const { GlassRun, courseMap, readRecord } = await import('../public/js/glass-run.js');
  const map = courseMap(world);
  return { run: new GlassRun(map), map, GlassRun, readRecord };
}

test('Glass Run completes all nine gates on the racing line, saves the fastest run and permits a clean restart', async () => {
  const { run, map, GlassRun, readRecord } = await setup();
  function fly(r, boost) {
    while (!r.done) {
      const [x,y] = r.target;
      r.step({ a: Math.atan2(y - r.p.y, x - r.p.x), b: boost });
    }
    assert.equal(r.index, 9);
    assert.ok(r.finished && r.ticks < 900);
  }
  fly(run, true);
  assert.ok(run.record);
  const best = readRecord(JSON.stringify(run.best));
  assert.deepEqual(best, run.best);
  const retry = new GlassRun(map, best);
  assert.equal(retry.index, 0);
  assert.equal(retry.cooldown, 0);
  fly(retry, false);
  assert.ok(retry.ticks > best.ticks && !retry.record);
  assert.deepEqual(retry.best, best);
});

test('Glass Run has a countdown, refills on passing a gate and stops on timeout', async () => {
  const { run, readRecord } = await setup();
  assert.equal(readRecord('{'), null);
  assert.equal(readRecord('{"ticks":30,"path":[]}'), null);
  run.advance(0, {});
  run.advance(2, { dash: true });
  assert.equal(run.ticks, 0);
  assert.equal(run.p.fuel, 100);
  run.step({ a: 0, dash: true });
  assert.ok(run.cooldown > 0);
  for (let i = 0; i < 12; i++) run.step({ a: 0 });
  assert.equal(run.index, 1);
  assert.equal(run.cooldown, 0);
  assert.ok(run.p.fuel > 99);
  run.advance(125, { a: 0 });
  assert.ok(run.done && !run.finished);
  assert.equal(run.best, null);
});

test('a solo teleport lands in the gate, spends one charge and resets on retry', async () => {
  const { run, map, GlassRun } = await setup();
  run.advance(0, {});
  run.advance(2, {});
  for (let i = 0; i < 15; i++) run.step({ a: 0 });
  run.step({ a: 0, blink: true });
  assert.equal(run.index, 1);
  assert.equal(run.p.blinks, 1);
  assert.equal(new GlassRun(map).p.blinks, 2);
});
