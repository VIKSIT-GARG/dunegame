// Both cameras follow the same world-space arc. Only a confirmed eruption
// launches the worm. The visual re-entry never moves the actual hit circle.
const PI = Math.PI;
const WAKE_LIFE = 1.12;
const SEGMENTS = 10;

// Pick a landing on sand, even when attacking at the rim of a glass pan.
function landingAngle(ev, map, world) {
  const heading = ev.a || 0;
  for (const offset of [0, 1, -1, 2, -2, PI]) {
    const a = heading + offset, x = ev.x + 104 * Math.cos(a), y = ev.y + 104 * Math.sin(a);
    if (Math.min(x, y, world - x, world - y) < 20) continue;
    if (!map.pans.some(p => Math.hypot(x - p.x, y - p.y) < p.r + 24)) return a;
  }
  return heading;
}

function breach(ev, now, map, world) {
  const a = landingAngle(ev, map, world);
  const dx = Math.cos(a), dy = Math.sin(a);
  return {
    a, dx, dy, x: ev.x, y: ev.y, tx: ev.x + 104 * dx, ty: ev.y + 104 * dy,
    start: now, life: ev.hit ? 0.55 : 1.6, landed: false,
    body: Array.from({ length: SEGMENTS }, () => ({})),
  };
}

function animate(b, now) {
  const t = Math.max(0, (now - b.start) / b.life);
  // The head slows at the crest and pitches nose-first into the sand.
  // Each following segment traces the same path with a short delay.
  const u = 1.94 * t - 0.16 + 0.055 * Math.sin(2 * PI * t);
  for (let i = 0; i < SEGMENTS; i++) {
    const part = b.body[i];
    const f = u - i * 0.078;
    const angle = PI * Math.min(1, Math.max(0, f));
    const along = 52 * (1 - Math.cos(angle));
    part.x = b.x + b.dx * along;
    part.y = b.y + b.dy * along;
    part.height = 80 * Math.sin(angle) + 240 * Math.min(0, f, 1 - f);
    part.pitch = Math.atan2(52 * Math.sin(angle), 80 * Math.cos(angle));
    part.r = 24 - i * 1.15;
  }
  b.impact = !b.landed && u >= 1;
  if (b.impact) { b.landed = true; b.impactTime = now; }
}

export class SandMotion {
  constructor() {
    this.wake = [];
    this.breaches = [];
    this.previous = new Set();
  }

  sample(state, now, map, world) {
    if (state.ph !== 'hunt') {
      this.wake.length = 0;
      this.previous.clear();
      if (state.ph !== 'intermission' && state.ph !== 'final') this.breaches.length = 0;
    }
    for (const ev of state.ev || []) {
      if (ev.k === 'erupt') this.breaches.push(breach(ev, now, map, world));
    }
    const cells = state.me?.role === 1 ? [] : state.me?.wake || [];
    if (state.ph === 'hunt' && state.me?.role === 1) {
      for (const [, x, y, , role, flags] of state.p) {
        if (role === 1 && !(flags & 4)) cells.push(Math.round(x / 16) * 16, Math.round(y / 16) * 16);
      }
    }
    const current = new Set();
    for (let i = 0; i < cells.length; i += 2) {
      const x = cells[i], y = cells[i + 1], key = x + y * (world + 16);
      if (!this.previous.has(key) && !current.has(key)) this.wake.push({ x, y, start: now });
      current.add(key);
    }
    this.previous = current;
    // Also bound the list when rendering is suspended in a background tab.
    while (this.wake.length && now - this.wake[0].start >= WAKE_LIFE) this.wake.shift();
  }

  frame(now) {
    for (let i = this.breaches.length - 1; i >= 0; i--) {
      const b = this.breaches[i];
      if (now - b.start > b.life) this.breaches.splice(i, 1);
      else animate(b, now);
    }
    for (const pt of this.wake) {
      const age = Math.min(1, Math.max(0, (now - pt.start) / WAKE_LIFE));
      pt.strength = Math.min(1, 0.55 + age * 6) * (1 - age);
    }
    return this;
  }
}
