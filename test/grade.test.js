const test = require('node:test');
const assert = require('node:assert/strict');

test('flight grades preserve highlight detail and keep the blind palette independent', async () => {
  const { MoodLUT, LUT_SIZE: n } = await import('../public/js/grade.js');
  const lut = new MoodLUT();
  const gray = i => {
    const start = 4 * i * (n * n + n + 1);
    return lut.data.slice(start, start + 3);
  };
  for (const final of [0, 0.5, 1]) {
    lut.update({ final });
    for (let i = n - 6; i < n; i++) {
      const prev = gray(i - 1);
      assert.ok(gray(i).every((v, c) => v > prev[c] && v < 255));
    }
  }
  lut.update({ blind: 1 });
  const blind = lut.data.slice();
  lut.update({ blind: 1, final: 1 });
  assert.deepEqual(lut.data, blind);
  lut.texture.dispose();
});
