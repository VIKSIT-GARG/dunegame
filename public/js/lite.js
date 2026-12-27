// Canvas fallback for machines running WebGL in software. The HUD, visibility
// rules, input, prediction and snapshots are shared with the 3D renderer.
import { Exhaust } from './exhaust.js';
const TAU = Math.PI * 2;
const hulls = [
  [24,0,-16,-16,-10,0,-16,16],
  [19,0,0,-12,-19,-18,-12,0,-19,18,0,12],
  [28,0,-17,-10,-12,0,-17,10],
];
const clock = () => performance.now() / 1000;

function disc(c, x, y, r, fill, stroke, width = 1) {
  c.beginPath(); c.arc(x, y, r, 0, TAU);
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(); }
}

function polygon(c, points, fill, stroke) {
  c.beginPath();
  for (let i = 0; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  c.closePath();
  c.fillStyle = fill; c.fill();
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1.5; c.stroke(); }
}

// Sand piles up at the leading edge, then falls away in smaller grains.
function drawWake(c, wake, blind, now, visible) {
  for (const p of wake) {
    const s = p.strength;
    if (!s || !visible(p.x, p.y, 55)) continue;
    const r = 10 + 14 * s, age = now - p.start;
    c.globalAlpha = s;
    disc(c, p.x + 3, p.y + 6, r, blind ? '#723f90' : '#773c31');
    disc(c, p.x, p.y, r, blind ? '#a05ac7' : '#edaa5b');
    disc(c, p.x + 1, p.y + 2, r * 0.84, blind ? '#522764' : '#bb6a3e');
    c.beginPath(); c.arc(p.x, p.y, r * 0.95, 3.45, 5.45);
    c.strokeStyle = blind ? '#ffc3fc' : '#ffdc90'; c.lineWidth = 3; c.stroke();
    for (let i = 0; i < 6; i++) {
      const a = p.x * 0.73 + p.y + i * 2.4;
      const d = 17 + age * (23 + 8 * (i % 3));
      const x = p.x + Math.cos(a) * d, y = p.y + Math.sin(a) * d - 9 * Math.sin(Math.min(1, age * 3) * Math.PI);
      disc(c, x, y, 1 + i % 3, blind ? '#ffacee' : i % 2 ? '#ffd890' : '#854333');
    }
  }
  c.globalAlpha = 1;
}

function drawBreach(c, b, now) {
  c.save();
  // The offset shadow and articulated body follow the 3D jump.
  for (const p of b.body) {
    if (p.height <= 0) continue;
    disc(c, p.x + p.height * 0.25, p.y + 6, p.r, '#41182b33');
  }
  for (let i = b.body.length - 1; i >= 0; i--) {
    const p = b.body[i];
    if (p.height < -p.r) continue;
    const r = p.r + Math.min(0, p.height), y = p.y - 0.82 * p.height;
    disc(c, p.x, y, r, '#652d26', '#381724', 2);
    disc(c, p.x - 2, y - 3, r * 0.87, '#b35635');
    disc(c, p.x, y, r * 0.79, '#73352d');
    if (i || r < 4) continue;
    const slope = Math.sin(p.pitch), up = Math.cos(p.pitch);
    const facing = 0.8 * up + 0.6 * b.dy * slope;
    if (facing < -0.25) continue;
    c.save();
    c.translate(p.x + b.dx * slope * r * 0.58, y + (b.dy * slope - up * 0.82) * r * 0.58);
    c.rotate(Math.atan2(b.dy * slope - 0.82 * up, b.dx * slope));
    c.scale(Math.max(0.32, facing), 1);
    disc(c, 0, 0, r, '#300f20', '#e58344', 3);
    disc(c, 0, 0, r * 0.59, '#c42b19');
    disc(c, 0, 0, r * 0.35, '#ff9246');
    for (let j = 0; j < 18; j++) {
      c.rotate(TAU / 18);
      polygon(c, [r * 0.91,-3,r * (j % 2 ? 0.57 : 0.42),0,r * 0.91,3], '#fff2c4');
    }
    c.restore();
  }
  if (b.landed) {
    const t = Math.min(1, (now - b.impactTime) / 0.45);
    c.globalAlpha = 1 - t;
    disc(c, b.tx, b.ty, 20 + 65 * t, '#ffac5322', '#ffdc96', 3);
    for (let i = 0; i < 28; i++) {
      const a = i * 2.4, d = 17 + t * (38 + 12 * (i % 5));
      disc(c, b.tx + Math.cos(a) * d, b.ty + Math.sin(a) * d - 110 * t * (1 - t),
        2 + i % 4, i % 2 ? '#ffce80' : '#9f4e32');
    }
  }
  c.restore();
}

// Prepaint repeating wind lines once, so the per-frame cost is a single fill.
function dunes(c, blind) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 512;
  const g = tile.getContext('2d');
  g.fillStyle = blind ? '#161321' : '#b65f39';
  g.fillRect(0, 0, 512, 512);
  for (let y = -48; y < 560; y += 8) {
    g.beginPath();
    for (let x = 0; x <= 512; x += 4) {
      g.lineTo(x, y + 18 * Math.sin((x + y) * TAU / 512) + 8 * Math.cos((2 * x - y) * TAU / 512));
    }
    g.lineWidth = y % 64 ? 1 : 3;
    g.strokeStyle = blind ? '#9384bb20' : '#f8bf832b';
    g.stroke();
  }
  if (!blind) {
    // Periodic wave field gives the crests asymmetric highlights across tile seams.
    const pixels = g.getImageData(0, 0, 512, 512);
    let seed = 47;
    for (let row = 0; row < 512; row++) {
      const y = row * TAU / 512;
      for (let col = 0; col < 512; col++) {
        const x = col * TAU / 512, j = (row * 512 + col) * 4;
        const phase = y * 2 + x + 0.8 * Math.sin(x + y) + 0.4 * Math.cos(2 * x - y);
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const l = 20 * Math.sin(phase) + 9 * Math.sin(2 * phase) + (seed / 4294967296 - 0.5) * 20;
        pixels.data[j] += l; pixels.data[j + 1] += l * 0.92; pixels.data[j + 2] += l * 0.5;
      }
    }
    g.putImageData(pixels, 0, 0);
  }
  return c.createPattern(tile, 'repeat');
}

// Bake a sunset reflection and the fractured outer rim once, then scale with the pan.
function glassTile() {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 640;
  const g = tile.getContext('2d');
  g.translate(320, 320);
  const sky = g.createLinearGradient(-80, -320, 80, 320);
  for (const [k, color] of [[0,'#142341'],[0.36,'#406486'],[0.5,'#bf8278'],[0.57,'#58486a'],[1,'#10283e']]) {
    sky.addColorStop(k, color);
  }
  disc(g, 0, 0, 320, sky);
  g.clip();
  const sun = g.createRadialGradient(-110, -47, 1, -110, -47, 170);
  sun.addColorStop(0, '#fff4b5bb'); sun.addColorStop(1, '#ffb16b00');
  g.fillStyle = sun; g.fillRect(-320, -320, 640, 640);
  g.rotate(-0.24);
  for (let i = 0; i < 145; i++) {
    const y = i * 2 - 135, x = -95 + Math.sin(i * 39) * (22 + i * 0.6);
    g.fillStyle = i % 3 ? '#ffe5a83d' : '#fff8da88';
    g.fillRect(x, y, 5 + (i * 71 % 55), 0.5 + i % 2);
  }
  const rim = g.createRadialGradient(0, 0, 212, 0, 0, 320);
  rim.addColorStop(0, '#00394c00'); rim.addColorStop(0.8, '#096075af');
  rim.addColorStop(0.94, '#4fc6ce'); rim.addColorStop(1, '#dcffeb');
  disc(g, 0, 0, 320, rim);
  for (let i = 0; i < 120; i++) {
    g.rotate(TAU / 120);
    polygon(g, [318,-8,286 + i * 29 % 26,4,320,12], i % 3 ? '#bffff332' : '#10234833');
  }
  return tile;
}

export class LiteRenderer {
  constructor(canvas, verticalScale) {
    // Prefer CPU rasterization here. Routing each primitive through a
    // software WebGL backend is substantially slower on low-end machines.
    this.c = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    this.exhaust = new Exhaust();
    this.reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.verticalScale = verticalScale;
    this.quality = 'lite';
    this.resScale = 1;
    this.glass = glassTile();
    this.sand = dunes(this.c, false);
    this.dark = dunes(this.c, true);
    this.resize();
  }

  resize() {
    this.c.canvas.width = innerWidth;
    this.c.canvas.height = innerHeight;
  }

  buildWorld(world, map) {
    this.world = world;
    this.map = map;
    this.x = this.y = world / 2;
    this.scale = innerHeight / 520;
    this.effects = [];
    this.exhaust.sample(null);
  }

  toScreen(x, y) {
    return { x: innerWidth / 2 + (x - this.x) * this.scale,
      y: innerHeight / 2 + (y - this.y) * this.scale * this.verticalScale };
  }

  warn(x, y) { this.effects.push({ x, y, t: clock(), life: 0.44, warn: true }); }
  interrupt(x, y) {
    this.effects = this.effects.filter(e => !e.warn || Math.hypot(e.x - x, e.y - y) >= 2);
  }
  erupt(x, y) { this.effects.push({ x, y, t: clock(), life: 0.7 }); }
  blink(x, y, tx, ty) { this.effects.push({ x, y, tx, ty, t: clock(), life: 0.42, blink: true }); }
  flare(x, y) { this.effects.push({ x, y, t: clock(), life: 0.65, flare: true }); }

  render(dt, ctx) {
    const c = this.c, w = innerWidth, h = innerHeight, now = clock();
    if (c.canvas.width !== w || c.canvas.height !== h) this.resize();
    const { players, state, myId, roster } = ctx;
    const blind = ctx.myRole === 1;
    const me = players.find(p => p.id === myId);
    const focus = me || ctx.follow;
    if (focus) { this.x = focus.x; this.y = focus.y; }
    if (ctx.cinematic) {
      this.x = this.world / 2 + Math.cos(now * 0.05) * 550;
      this.y = this.world / 2 + Math.sin(now * 0.05) * 550;
    }
    // Match the 3D camera's field of view at hull height.
    this.scale = Math.min(h / (blind ? 640 : 610), w / 486);
    const sx = this.scale, sy = sx * this.verticalScale;
    const left = this.x - w / (2 * sx), top = this.y - h / (2 * sy);
    const right = left + w / sx, bottom = top + h / sy;
    const visible = (x, y, r) => x + r > left && y + r > top && x - r < right && y - r < bottom;
    c.setTransform(sx, 0, 0, sy, -left * sx, -top * sy);
    c.lineJoin = 'round';
    c.fillStyle = '#291b29'; c.fillRect(left - 1, top - 1, right - left + 2, bottom - top + 2);
    c.fillStyle = blind ? this.dark : this.sand;
    c.fillRect(0, 0, this.world, this.world);
    c.strokeStyle = '#ffae60'; c.lineWidth = 4; c.strokeRect(0, 0, this.world, this.world);
    if (!blind) {
      const sun = c.createLinearGradient(left, top, right, bottom);
      sun.addColorStop(0, '#ffda82aa'); sun.addColorStop(1, state?.ll ? '#330d3999' : '#43163177');
      c.fillStyle = sun; c.fillRect(0, 0, this.world, this.world);
    }

    if (ctx.sand) drawWake(c, ctx.sand.wake, blind, now, visible);
    this.map.pans.forEach(({ x, y, r }, i) => {
      r = state?.pr?.[i] ?? r;
      if (!visible(x, y, r + 5)) return;
      if (blind) {
        disc(c, x, y, r, '#080712', '#ae503b', 3);
        disc(c, x, y, r * 0.94, null, '#602f35', 2);
      } else {
        c.drawImage(this.glass, x - r, y - r, r * 2, r * 2);
        disc(c, x, y, r, null, '#d8fff7', 2);
      }
    });
    if (!blind) {
      for (const { x, y, r, kind } of this.map.obstacles) {
        if (!visible(x, y, r * 2)) continue;
        c.save(); c.translate(x, y); c.scale(r, r);
        disc(c, 0.34, 0.42, 1, '#41192d66');
        polygon(c, [-1,0,-0.6,-0.8,0.35,-1,0.98,-0.3,0.8,0.7,-0.2,1,-0.9,0.5], '#502539');
        polygon(c, [-1,0,-0.6,-0.8,0.35,-1,0.98,-0.3,0.2,0.35,-0.9,0.5], '#8c4140');
        polygon(c, [-1,0,-0.6,-0.8,0.35,-1,-0.25,-0.2], '#ed9862');
        if (kind === 'spire') disc(c, -0.1, -0.34, 0.45, '#b96043');
        c.restore();
      }
      for (const [x, y, value] of ctx.shards.values()) {
        if (!visible(x, y, 18)) continue;
        const big = value >= 5, r = big ? 8 : 5;
        disc(c, x, y, 2.2 * r, big ? '#ffbe5555' : '#69ffff44');
        polygon(c, [x,y-r*1.5,x+r,y,x,y+r*1.5,x-r,y], big ? '#ffda79' : '#7efaff', '#fffde6');
      }
      for (const [x,y] of state?.th || []) {
        disc(c, x, y, 9, '#142338', '#7efaff', 2);
        disc(c, x, y, 12 + (now * 54) % 40, null, '#7efaff', 2);
      }
    } else if (!state?.me?.blind) {
      for (const { x, y, s, t } of ctx.recentRipples || []) {
        const age = now - t;
        if (age > 1 || !visible(x, y, 100)) continue;
        c.globalAlpha = (1 - age) * (0.3 + 0.7 * s);
        disc(c, x, y, 4 + 90 * age, null, '#91f4ff', 1 + 3 * s);
      }
      c.globalAlpha = 1;
      for (const { x, y, s } of ctx.tremors || []) {
        disc(c, x, y, 13 + s * 10 + Math.sin(now * 10) * 4, '#ff6a4255', '#ffac78', 2);
        disc(c, x, y, 5, '#ffe7b0');
      }
    }

    this.effects = this.effects.filter(e => now - e.t < e.life);
    for (const e of this.effects) {
      const t = (now - e.t) / e.life;
      c.globalAlpha = e.warn ? 0.65 + 0.35 * Math.cos(t * 18) : 1 - t;
      if (e.blink) {
        c.save(); c.translate(e.x, e.y); c.rotate(Math.atan2(e.ty - e.y, e.tx - e.x));
        const d = Math.hypot(e.tx - e.x, e.ty - e.y);
        disc(c, 0, 0, 33 - t * 30, null, '#95fff7', 4);
        disc(c, d, 0, 24 + t * 52, null, '#caffff', 3);
        for (let i = -2; i <= 2; i++) {
          const from = (0.04 + t * 0.7 + Math.abs(i) * 0.07) * d;
          const to = d * (1 - Math.abs(i) * 0.03), h = i * 7;
          polygon(c, [from,h,to,h-2,to,h+2], i === 0 ? '#ffffff' : '#8ffdfc');
        }
        c.restore();
        continue;
      }
      disc(c, e.x, e.y, e.flare ? 260 * t : ctx.eruptR, e.flare ? '#fff3bc99' : '#ff441866', '#ffdd88', 4);
    }
    c.globalAlpha = 1;
    if (blind && me) disc(c, me.x, me.y, ctx.eruptR, ctx.windup ? '#ff552233' : null, ctx.inRange ? '#ff9245' : '#ffce8c99', 2);

    this.exhaust.sample(!blind && !this.reduceMotion && !me?.role ? me : null, now);
    if (this.exhaust.points.length > 1) {
      const prev = [];
      c.save();
      c.strokeStyle = '#89ffff';
      c.lineCap = 'round';
      this.exhaust.trace(now, (i, side, x, y, p, fade) => {
        const k = side + 1;
        if (i) {
          c.globalAlpha = fade;
          c.lineWidth = 1 + 4 * fade;
          c.beginPath(); c.moveTo(prev[k], prev[k + 1]); c.lineTo(x, y); c.stroke();
        }
        prev[k] = x; prev[k + 1] = y;
      });
      c.restore();
    }
    if (ctx.sand) for (const b of ctx.sand.breaches) drawBreach(c, b, now);
    for (const p of players) {
      if (!visible(p.x, p.y, 75) || (blind && !p.role) || (!blind && p.role)) continue;
      const pilot = roster.get(p.id);
      c.save(); c.translate(p.x, p.y); c.rotate(p.a);
      if (p.role) {
        disc(c, 0, 0, 28, '#441322', p.crown ? '#ffda79' : '#ff8a3d', 3);
        polygon(c, [20,0,-10,-13,-4,0,-10,13], p.id === myId ? '#fff4d3' : '#ff8a3d');
      } else {
        const tail = p.flags & 1 ? 76 : p.flags & 2 ? 50 : 27;
        const hull = hulls[pilot?.hull] || hulls[0];
        c.save(); c.translate(4, 6); polygon(c, hull, '#36172f66'); c.restore();
        for (const y of [-8, 8]) {
          polygon(c, [-12,y-3,-tail,y,-12,y+3], tail > 50 ? '#ffaf52' : '#66edf8');
          polygon(c, [-12,y-1.5,-tail * 0.8,y,-12,y+1.5], '#ffffec');
        }
        polygon(c, hull, pilot?.color || '#fff', '#26162b');
        c.save(); c.clip();
        polygon(c, [-24,-24,30,-24,30,0,-24,-4], '#fff4c87a');
        polygon(c, [-24,4,28,0,-24,22], '#18132b88');
        c.restore();
        polygon(c, [15,0,1,-5,-10,-4,-6,0,-10,4,1,5], '#17203b', '#f8edda');
        polygon(c, [10,0,0,-3,-3,0,0,2], '#7bf6ff');
      }
      c.restore();
      if (p.id !== myId && p.role === ctx.myRole && pilot) {
        const pos = this.toScreen(p.x, p.y);
        c.save(); c.resetTransform(); c.font = 'bold 13px system-ui'; c.textAlign = 'center';
        c.strokeStyle = '#191229'; c.lineWidth = 3; c.fillStyle = '#fff';
        c.strokeText(pilot.name, pos.x, pos.y - 34); c.fillText(pilot.name, pos.x, pos.y - 34);
        c.restore();
      }
    }
  }
}
