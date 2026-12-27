// A local, fixed-layout time trial. No lobby, opponent data or network clock.
const SIM = globalThis.SSSim;
const HZ = SIM.K.TICK_RATE;
const START = [1258, 1418];
const RADIUS = 68;
const GATES = [
  [1500, 1418], [1921, 1140], [1980, 620], [1442, 443], [679, 616],
  [780, 1120], [499, 1826], [970, 1680], START,
];
const MAX_TICKS = HZ * 120;
const SAMPLE = 3;
export const RECORD_KEY = 'ss_glass_run_v1';
export const seconds = ticks => (ticks / HZ).toFixed(2) + 's';

// Keep the racing line and the inside of each gate clear of solid rocks.
function clearLane(o, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = SIM.clamp(((o.x - ax) * dx + (o.y - ay) * dy) / (dx * dx + dy * dy), 0, 1);
  return Math.hypot(o.x - ax - dx * t, o.y - ay - dy * t) > RADIUS + SIM.K.SKIM_RADIUS + o.r;
}

export function courseMap(world) {
  const map = world.generateMap(SIM.K.WORLD, 0x5a1d);
  map.obstacles = map.obstacles.filter(o => GATES.every((g, i) => clearLane(o, GATES[i - 1] || START, g)));
  return map;
}

export function readRecord(raw) {
  try {
    const { ticks, path } = JSON.parse(raw);
    if (Number.isInteger(ticks) && ticks > 0 && ticks <= MAX_TICKS && Array.isArray(path)
      && path.length === Math.floor(ticks / SAMPLE) + 1
      && path.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) && Math.abs(p[2]) <= 3.15)) return { ticks, path };
  } catch { /* first run or old storage */ }
  return null;
}

export class GlassRun {
  constructor(map, best = null) {
    this.map = map;
    this.best = best;
    this.gates = GATES;
    this.p = { role: 0, x: START[0], y: START[1], angle: 0, fuel: 100, blinks: SIM.K.BLINKS, dashT: 0, stun: 0, vx: 0, vy: 0 };
    this.path = [[...START, 0]];
    this.index = 0;
    this.ticks = -2 * HZ;
    this.cooldown = 0;
    this.done = false;
    this.record = false;
    this.acc = 0;
    this.last = null;
  }

  get target() { return GATES[this.index]; }
  get finished() { return this.index === GATES.length; }

  advance(now, input) {
    if (this.last === null) this.last = now;
    if (this.done) return;
    this.acc += Math.max(0, now - this.last) * HZ;
    this.last = now;
    while (!this.done && this.acc >= 1) {
      this.acc--;
      this.step(input);
    }
  }

  step(input) {
    if (this.done) return;
    this.ticks++;
    if (this.ticks <= 0) { input.blink = input.dash = false; return; }
    this.cooldown = Math.max(0, this.cooldown - 1);
    if (input.blink) {
      // Land inside the current gate if the jump would pass through it.
      const { x, y } = this.p, dx = this.target[0] - x, dy = this.target[1] - y;
      const along = dx * Math.cos(input.a) + dy * Math.sin(input.a);
      const across = dx * Math.sin(input.a) - dy * Math.cos(input.a);
      const limit = along > 0 && Math.abs(across) <= RADIUS
        ? SIM.clamp(along, SIM.K.BLINK_MIN, SIM.K.BLINK_RANGE) : SIM.K.BLINK_RANGE;
      if (SIM.blink(this.p, input.a, this.map, limit)) this.jump = { x, y, tx: this.p.x, ty: this.p.y };
    } else if (input.dash && !this.cooldown && this.p.fuel >= SIM.K.DASH_COST) {
      SIM.launchDash(this.p, input.a);
      this.cooldown = Math.round(SIM.K.DASH_CD * HZ);
    }
    input.dash = input.blink = false;
    const motion = SIM.stepPlayer(this.p, input, 1 / HZ, this.map);
    this.boosting = motion.boosting;
    if (this.ticks % SAMPLE === 0) this.path.push([Math.round(this.p.x), Math.round(this.p.y), +this.p.angle.toFixed(3)]);
    if (Math.hypot(this.p.x - this.target[0], this.p.y - this.target[1]) <= RADIUS) {
      this.index++;
      this.cooldown = 0;
      this.p.fuel = Math.min(100, this.p.fuel + 35);
      if (this.finished && (!this.best || this.ticks < this.best.ticks)) {
        this.record = true;
        this.best = { ticks: this.ticks, path: this.path };
      }
    }
    this.done = this.finished || this.ticks >= MAX_TICKS;
  }

  view(input) {
    const p = this.p, next = { ...p };
    if (!this.done && this.ticks >= 0) SIM.stepPlayer(next, input, 1 / HZ, this.map);
    return { id: 1, role: 0, x: p.x + this.acc * (next.x - p.x), y: p.y + this.acc * (next.y - p.y),
      a: p.angle + this.acc * SIM.angleDiff(p.angle, next.angle), flags: p.dashT > 0 ? 1 : this.boosting ? 2 : 0 };
  }
}

const GOLD = '#ffcf75', ICE = '#84fffa', INK = '#132133';
function ring(c, x, y, radius, color, width) {
  c.beginPath(); c.arc(x, y, radius, 0, Math.PI * 2);
  c.strokeStyle = color; c.lineWidth = width; c.stroke();
}

// Project the gates through the active camera so Lite and 3D use identical targets.
export function drawRun(run, renderer, c, mini, pilot) {
  const w = innerWidth, h = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
  if (c.canvas.width !== Math.round(w * dpr)) c.canvas.width = Math.round(w * dpr);
  if (c.canvas.height !== Math.round(h * dpr)) c.canvas.height = Math.round(h * dpr);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  const k = (mini.canvas.width - 16) / SIM.K.WORLD;
  mini.clearRect(0, 0, mini.canvas.width, mini.canvas.height);
  mini.save(); mini.translate(8, 8);
  mini.lineWidth = 2; mini.strokeStyle = '#a6d1dc77'; mini.beginPath();
  for (const [x, y] of [START, ...GATES]) mini.lineTo(x * k, y * k);
  mini.stroke();
  GATES.forEach(([x, y], i) => ring(mini, x * k, y * k, i === run.index ? 7 : 3, i < run.index ? ICE : i === run.index ? GOLD : '#ffffff99', 2));
  mini.translate(pilot.x * k, pilot.y * k); mini.rotate(pilot.a);
  mini.beginPath(); mini.moveTo(9, 0); mini.lineTo(-6, -6); mini.lineTo(-6, 6); mini.closePath();
  mini.fillStyle = '#fff'; mini.fill(); mini.restore();
  if (run.done) return;
  const project = (x, y) => renderer.toScreen(x, y, 3);
  const [x, y] = run.target;
  // Dotted racing line and a preview of the turn after the active gate.
  for (const [i, from, to] of [[0, [pilot.x, pilot.y], run.target], [1, run.target, GATES[run.index + 1]]]) {
    if (!to) continue;
    const dx = to[0] - from[0], dy = to[1] - from[1], d = Math.hypot(dx, dy);
    for (let f = RADIUS; f < d - RADIUS; f += 32) {
      const point = project(from[0] + f * dx / d, from[1] + f * dy / d);
      if (point) ring(c, point.x, point.y, 2, i ? '#adffff88' : GOLD, 3);
    }
  }
  const at = project(x, y);
  if (at && at.x > 20 && at.x < w - 20 && at.y > 80 && at.y < h - 90) {
    c.save(); c.beginPath();
    for (let i = 0; i <= 48; i++) {
      const a = i * Math.PI / 24;
      const p = project(x + Math.cos(a) * RADIUS, y + Math.sin(a) * RADIUS);
      if (p) c.lineTo(p.x, p.y);
    }
    c.closePath(); c.fillStyle = '#ffbc4433'; c.fill();
    c.lineWidth = 8; c.strokeStyle = '#612f2066'; c.stroke();
    c.lineWidth = 4; c.strokeStyle = GOLD; c.shadowBlur = 14; c.shadowColor = GOLD; c.stroke();
    c.restore();
  }
  const a = Math.atan2((y - pilot.y) * 0.82, x - pilot.x);
  const distance = Math.hypot(x - pilot.x, y - pilot.y);
  const rad = Math.min(122, w * 0.3, h * 0.21);
  c.save(); c.translate(w / 2 + rad * Math.cos(a), h / 2 + rad * Math.sin(a));
  c.fillStyle = INK; c.beginPath(); c.roundRect(-37, -13, 74, 26, 12); c.fill();
  c.fillStyle = GOLD; c.font = 'bold 12px system-ui'; c.textAlign = 'center';
  c.fillText((run.index + 1) + '  ·  ' + Math.round(distance), 0, 4);
  c.rotate(a);
  const offset = 14 + 23 * Math.abs(Math.cos(a));
  c.beginPath(); c.moveTo(offset + 10, 0); c.lineTo(offset, 6); c.lineTo(offset, -6); c.fill(); c.restore();

  const sample = Math.max(0, (run.ticks + run.acc) / SAMPLE);
  const i = Math.floor(sample), prev = run.best?.path[i], next = run.best?.path[i + 1];
  if (prev && next) {
    const t = sample - i;
    const point = project(prev[0] + (next[0] - prev[0]) * t, prev[1] + (next[1] - prev[1]) * t);
    if (!point || Math.hypot(point.x - w / 2, point.y - h / 2) < 26) return;
    c.save(); c.translate(point.x, point.y);
    c.fillStyle = ICE; c.font = 'bold 10px system-ui'; c.textAlign = 'center'; c.fillText('BEST', 0, -20);
    c.rotate(prev[2] + SIM.angleDiff(prev[2], next[2]) * t);
    c.beginPath(); c.moveTo(18, 0); c.lineTo(-12, 11); c.lineTo(-7, 0); c.lineTo(-12, -11); c.closePath();
    c.globalAlpha = 0.6; c.fill(); c.restore();
  }
}
