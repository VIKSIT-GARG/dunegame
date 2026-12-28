// Shared movement for The Hunger, used by the server (authoritative) and the browser
// (client-side prediction). Both must produce identical results for the same input,
// so keep this file free of randomness and side effects.
//
// Two roles share one player shape:
//   skimmer  (role 0): hovers on the sand, burns fuel, blocked by rocks, fast on glass
//   burrower (role 1): swims under the sand, ignores rocks, can never enter a glass pan
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SSSim = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const K = {
    WORLD: 2600,
    TICK_RATE: 30,
    ERUPT_WINDUP: 10 / 30,
    ERUPT_RADIUS: 92,
    // skimmer
    SKIM_RADIUS: 18,
    SKIM_SPEED: 215,
    CRAWL_SPEED: 85,           // out of fuel
    BOOST_MULT: 1.7,
    DASH_MULT: 3.0,
    DASH_TIME: 0.22,
    DASH_COST: 12,
    BLINKS: 2,
    BLINK_RANGE: 240,
    BLINK_MIN: 48,
    DASH_CD: 2.5,
    SHIELD_CHARGE: 5,
    BRAKE_MULT: 0.25,
    PAN_SPEED_MULT: 1.18,
    FUEL_MAX: 100,
    FUEL_START: 60,
    FUEL_IDLE: 1.6,            // per second, always (engines idle)
    FUEL_BOOST: 13,            // extra per second while boosting
    SKIM_TURN: 12,             // rad/s: 90 degrees in four ticks
    // burrower
    BURROW_RADIUS: 30,
    BURROW_SPEED: 236,
    BURROW_TURN: 4.2,
    CROWN_MULT: 1.12,          // last round's top eater hunts a little faster
    DUSK_MULT: 1.15,           // last light: burrowers speed up
    KNOCK_DECAY: 5,
  };

  // Multiplayer equipment. Glass Run uses the base rules for every hull.
  const HULLS = [
    { name: 'Dart', dashCD: 2 },
    { name: 'Manta', scoop: 1.5 },
    { name: 'Needle', boostNoise: 0.45 },
  ];

  const ROLE = { SKIMMER: 0, BURROWER: 1 };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function angleDiff(a, b) {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function onPan(map, x, y, pad = 0) {
    for (const p of map.pans) if ((x - p.x) ** 2 + (y - p.y) ** 2 < (p.r + pad) * (p.r + pad)) return p;
    return null;
  }

  function pushOutRocks(map, p, R) {
    for (const o of map.obstacles) {
      const dx = p.x - o.x, dy = p.y - o.y, min = o.r + R;
      const d2 = dx * dx + dy * dy;
      if (d2 < min * min) {
        const d = Math.sqrt(d2);
        const nx = d ? dx / d : 1, ny = d ? dy / d : 0;
        // A head-on hit has no tangential velocity. Deflect part of the
        // blocked movement toward the nearer side so holding a key doesn't
        // pin the hull. Leave glancing hits and the pilot's heading alone.
        const tangent = Number.isFinite(p.angle) ? nx * Math.sin(p.angle) - ny * Math.cos(p.angle) : 1;
        const slide = Math.max(0, 0.5 - Math.abs(tangent)) * (min - d) / min;
        const turn = tangent < 0 ? -slide : slide;
        const scale = min / Math.sqrt(1 + turn * turn);
        p.x = o.x + (nx - ny * turn) * scale;
        p.y = o.y + (ny + nx * turn) * scale;
      }
    }
  }

  // burrowers can't break through glass: keep their whole body outside every pan
  function pushOutPans(map, p, R) {
    for (const pan of map.pans) {
      const dx = p.x - pan.x, dy = p.y - pan.y, min = pan.r + R;
      const d2 = dx * dx + dy * dy;
      if (d2 < min * min) {
        const d = Math.sqrt(d2) || 0.001;
        p.x = pan.x + dx / d * min;
        p.y = pan.y + dy / d * min;
      }
    }
  }

  function turn(p, target, rate, dt) {
    if (!Number.isFinite(target)) return;
    const d = angleDiff(p.angle, target);
    p.angle += clamp(d, -rate * dt, rate * dt);
    if (p.angle > Math.PI) p.angle -= Math.PI * 2;
    if (p.angle < -Math.PI) p.angle += Math.PI * 2;
  }

  function knock(p, dt) {
    const decay = Math.exp(-K.KNOCK_DECAY * dt);
    p.vx = (p.vx || 0) * decay; p.vy = (p.vy || 0) * decay;
    if (Math.abs(p.vx) < 1) p.vx = 0;
    if (Math.abs(p.vy) < 1) p.vy = 0;
  }

  // Call only when the command is accepted. Replay uses the same launch
  // angle as the server, even if the pilot reverses and dashes in one tick.
  function launchDash(p, a) {
    if (Number.isFinite(a)) p.angle = Math.atan2(Math.sin(a), Math.cos(a));
    p.fuel = Math.max(0, p.fuel - K.DASH_COST);
    p.dashT = K.DASH_TIME;
  }

  // Jump over rocks, never into them. Search back along the intended course
  // and keep the charge if there isn't enough room to get clear.
  function blink(p, angle, map, range = K.BLINK_RANGE) {
    if (p.role !== ROLE.SKIMMER || !(p.blinks > 0) || !Number.isFinite(angle)) return false;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const edge = (coord, dir) => Math.abs(dir) < 1e-9 ? Infinity : ((dir > 0 ? K.WORLD : 0) - coord) / dir;
    const limit = Math.min(range, edge(p.x, dx), edge(p.y, dy));
    for (let d = limit; d >= K.BLINK_MIN; d -= 4) {
      const x = clamp(p.x + d * dx, 0, K.WORLD), y = clamp(p.y + d * dy, 0, K.WORLD);
      if (map.obstacles.some(o => (x - o.x) ** 2 + (y - o.y) ** 2 < (o.r + K.SKIM_RADIUS) ** 2)) continue;
      p.x = x; p.y = y; p.angle = Math.atan2(dy, dx);
      p.dashT = 0;
      p.blinks--;
      return true;
    }
    return false;
  }

  // p: { role, x, y, angle, fuel, dashT, stun, vx, vy, crown, dusk }
  // input: { a: target angle, b: boost held, brake: air brake held }
  // Moves the player one tick. Returns { boosting, braking?, moving }. Fuel is spent here so
  // prediction matches. launchDash handles dash cost. Pickups and noise are server-only.
  function stepPlayer(p, input, dt, map) {
    const out = { boosting: false, moving: true };
    if (p.stun > 0) {                     // burrower winding up / stuck after a miss
      p.stun = Math.max(0, p.stun - dt);
      out.moving = false;
      knock(p, dt);
      return out;
    }
    if (p.role === ROLE.BURROWER) {
      turn(p, input.a, K.BURROW_TURN, dt);
      let speed = K.BURROW_SPEED;
      if (p.crown) speed *= K.CROWN_MULT;
      if (p.dusk) speed *= K.DUSK_MULT;
      p.x += (Math.cos(p.angle) * speed + (p.vx || 0)) * dt;
      p.y += (Math.sin(p.angle) * speed + (p.vy || 0)) * dt;
      knock(p, dt);
      p.x = clamp(p.x, 0, K.WORLD);
      p.y = clamp(p.y, 0, K.WORLD);
      pushOutPans(map, p, K.BURROW_RADIUS);
      return out;
    }
    // skimmer
    const braking = !!input.brake && !input.b && p.dashT <= 0;
    turn(p, input.a, K.SKIM_TURN * (braking ? 2 : 1), dt);
    out.braking = braking;
    const boosting = !!input.b && p.fuel > 1;
    let speed = p.fuel > 0 ? K.SKIM_SPEED : K.CRAWL_SPEED;
    if (braking) speed *= K.BRAKE_MULT;
    if (boosting) speed *= K.BOOST_MULT;
    if (p.dashT > 0) { speed = Math.max(speed, K.SKIM_SPEED * K.DASH_MULT); p.dashT = Math.max(0, p.dashT - dt); }
    if (onPan(map, p.x, p.y)) speed *= K.PAN_SPEED_MULT;
    p.fuel = Math.max(0, p.fuel - (K.FUEL_IDLE + (boosting ? K.FUEL_BOOST : 0)) * dt);
    p.x += (Math.cos(p.angle) * speed + (p.vx || 0)) * dt;
    p.y += (Math.sin(p.angle) * speed + (p.vy || 0)) * dt;
    knock(p, dt);
    p.x = clamp(p.x, 0, K.WORLD);
    p.y = clamp(p.y, 0, K.WORLD);
    pushOutRocks(map, p, K.SKIM_RADIUS);
    out.boosting = boosting;
    return out;
  }

  return { K, ROLE, HULLS, clamp, angleDiff, onPan, pushOutRocks, pushOutPans, launchDash, blink, stepPlayer };
});
