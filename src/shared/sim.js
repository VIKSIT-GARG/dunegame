// Shared skimmer movement, used by the server (authoritative) and the browser
// (client-side prediction). Both must produce identical results for the same input,
// so keep this file free of randomness and side effects.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SSSim = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const K = {
    WORLD: 2600,
    TICK_RATE: 30,
    BASE_SPEED: 230,
    BOOST_MULT: 1.75,
    DASH_MULT: 3.0,
    DASH_TIME: 0.25,
    PAN_SPEED_MULT: 1.22,
    RELIC_SLOW: 0.85,
    MIN_BOOST_SHARDS: 6,
    KNOCK_DECAY: 5,
  };

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const radiusFor = s => 16 + Math.sqrt(Math.max(0, s)) * 2.3;
  const speedFor = s => K.BASE_SPEED * (1 - Math.min(0.45, s / 450));
  function angleDiff(a, b) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function onPan(map, x, y) {
    for (const p of map.pans) if ((x - p.x) ** 2 + (y - p.y) ** 2 < p.r * p.r) return p;
    return null;
  }

  function pushOut(map, p) {
    const R = radiusFor(p.shards) * 0.8;
    for (const o of map.obstacles) {
      const dx = p.x - o.x, dy = p.y - o.y, min = o.r + R;
      const d2 = dx * dx + dy * dy;
      if (d2 < min * min) {
        const d = Math.sqrt(d2) || 0.001;
        p.x = o.x + dx / d * min;
        p.y = o.y + dy / d * min;
      }
    }
  }

  // p: { x, y, angle, shards, dashT, relic, vx, vy }   input: { a, b }
  // Returns true when the skimmer is boosting this step.
  function stepSkimmer(p, input, dt, map) {
    const turnRate = 7 - Math.min(3.5, p.shards / 120);
    if (Number.isFinite(input.a)) {
      const d = angleDiff(p.angle, input.a);
      p.angle += clamp(d, -turnRate * dt, turnRate * dt);
      if (p.angle > Math.PI) p.angle -= Math.PI * 2;
      if (p.angle < -Math.PI) p.angle += Math.PI * 2;
    }
    const boosting = !!input.b && p.shards >= K.MIN_BOOST_SHARDS;
    let mult = boosting ? K.BOOST_MULT : 1;
    if (p.dashT > 0) { mult = Math.max(mult, K.DASH_MULT); p.dashT = Math.max(0, p.dashT - dt); }
    if (onPan(map, p.x, p.y)) mult *= K.PAN_SPEED_MULT;
    if (p.relic) mult *= K.RELIC_SLOW;
    const speed = speedFor(p.shards) * mult;
    p.x += (Math.cos(p.angle) * speed + (p.vx || 0)) * dt;
    p.y += (Math.sin(p.angle) * speed + (p.vy || 0)) * dt;
    const decay = Math.exp(-K.KNOCK_DECAY * dt);
    p.vx = (p.vx || 0) * decay; p.vy = (p.vy || 0) * decay;
    if (Math.abs(p.vx) < 1) p.vx = 0;
    if (Math.abs(p.vy) < 1) p.vy = 0;
    p.x = clamp(p.x, 0, K.WORLD);
    p.y = clamp(p.y, 0, K.WORLD);
    pushOut(map, p);
    return boosting;
  }

  return { K, clamp, radiusFor, speedFor, angleDiff, onPan, pushOut, stepSkimmer };
});
