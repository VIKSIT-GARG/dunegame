// Seeded map generation, shared by the server and the browser (menu backdrop).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SSWorld = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // Deterministic map layout for a room: glass pans, solid rocks and spires, and
  // decorative rib arches. The server uses it for collisions and speed; the client
  // gets the same data in the welcome message and builds the 3D scene from it.

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  function generateMap(world, seed) {
    const rnd = mulberry32(seed);
    const r = (lo, hi) => lo + rnd() * (hi - lo);
    const c = world / 2;
    const pans = [], obstacles = [], arches = [];

    const fits = (x, y, rad, pad) => {
      if (x < rad + 80 || y < rad + 80 || x > world - rad - 80 || y > world - rad - 80) return false;
      for (const p of pans) if (Math.hypot(p.x - x, p.y - y) < p.r + rad + pad) return false;
      for (const o of obstacles) if (Math.hypot(o.x - x, o.y - y) < o.r + rad + pad) return false;
      return true;
    };

    // one big glass pan near the middle, a few smaller ones further out
    pans.push({ x: c + r(-120, 120), y: c + r(-120, 120), r: r(210, 250) });
    for (let tries = 0; pans.length < 5 && tries < 300; tries++) {
      const a = r(0, Math.PI * 2), d = r(world * 0.22, world * 0.4), rad = r(110, 170);
      const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d;
      if (fits(x, y, rad, 260)) pans.push({ x, y, r: rad });
    }

    // tall spires (great for hiding behind and for light shafts)
    for (let tries = 0, n = 0; n < 18 && tries < 600; tries++) {
      const rad = r(26, 44), x = r(0, world), y = r(0, world);
      if (fits(x, y, rad, 160)) { obstacles.push({ x, y, r: rad, kind: 'spire', h: r(160, 300), rot: r(0, 6.28) }); n++; }
    }
    // boulders, sometimes in small clusters
    for (let tries = 0, n = 0; n < 34 && tries < 900; tries++) {
      const rad = r(16, 38), x = r(0, world), y = r(0, world);
      if (fits(x, y, rad, 90)) {
        obstacles.push({ x, y, r: rad, kind: 'rock', h: rad * r(0.8, 1.3), rot: r(0, 6.28) }); n++;
        if (rnd() < 0.4) {
          const a = r(0, 6.28), rad2 = rad * r(0.45, 0.7);
          const x2 = x + Math.cos(a) * (rad + rad2 + 6), y2 = y + Math.sin(a) * (rad + rad2 + 6);
          if (fits(x2, y2, rad2, 4)) obstacles.push({ x: x2, y: y2, r: rad2, kind: 'rock', h: rad2 * r(0.8, 1.2), rot: r(0, 6.28) });
        }
      }
    }
    // giant fossil rib arches: decorative, skimmers pass underneath
    for (let tries = 0; arches.length < 4 && tries < 200; tries++) {
      const x = r(300, world - 300), y = r(300, world - 300);
      if (pans.some(p => Math.hypot(p.x - x, p.y - y) < p.r + 260)) continue;
      if (arches.some(a => Math.hypot(a.x - x, a.y - y) < 700)) continue;
      arches.push({ x, y, rot: r(0, Math.PI), len: r(260, 420), span: r(150, 220), ribs: 5 + Math.floor(rnd() * 4) });
    }

    const round = v => Math.round(v * 10) / 10;
    return {
      seed,
      pans: pans.map(p => ({ x: round(p.x), y: round(p.y), r: round(p.r) })),
      obstacles: obstacles.map(o => ({ x: round(o.x), y: round(o.y), r: round(o.r), kind: o.kind, h: round(o.h), rot: round(o.rot) })),
      arches: arches.map(a => ({ x: round(a.x), y: round(a.y), rot: round(a.rot), len: round(a.len), span: round(a.span), ribs: a.ribs })),
    };
  }

  return { generateMap, hashString, mulberry32 };
});
