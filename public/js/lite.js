// Canvas fallback for machines running WebGL in software. The HUD, visibility
// rules, input, prediction and snapshots are shared with the 3D renderer.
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
  return c.createPattern(tile, 'repeat');
}

export class LiteRenderer {
  constructor(canvas, verticalScale) {
    // Prefer CPU rasterization here. Routing each primitive through a
    // software WebGL backend is substantially slower on low-end machines.
    this.c = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    this.verticalScale = verticalScale;
    this.quality = 'lite';
    this.resScale = 1;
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

    this.map.pans.forEach(({ x, y, r }, i) => {
      r = state?.pr?.[i] ?? r;
      if (!visible(x, y, r + 5)) return;
      disc(c, x, y, r, blind ? '#080712' : '#326775', blind ? '#ae503b' : '#b0f9f3', 3);
      disc(c, x, y, r * 0.94, null, blind ? '#602f35' : '#80e3e577', 2);
      if (!blind) disc(c, x, y, r * 0.9, '#75d9d522', '#80e3e544');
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

    for (const p of players) {
      if (!visible(p.x, p.y, 75) || (blind && !p.role)) continue;
      const pilot = roster.get(p.id);
      c.save(); c.translate(p.x, p.y); c.rotate(p.a);
      if (p.role) {
        disc(c, 0, 0, 28, '#441322', p.crown ? '#ffda79' : '#ff8a3d', 3);
        polygon(c, [20,0,-10,-13,-4,0,-10,13], p.id === myId ? '#fff4d3' : '#ff8a3d');
      } else {
        const tail = p.flags & 1 ? 76 : p.flags & 2 ? 50 : 27;
        polygon(c, [-12,-6,-tail,0,-12,6], '#aff8ff');
        polygon(c, hulls[pilot?.hull] || hulls[0], pilot?.color || '#fff', '#26162b');
        polygon(c, [12,0,-7,-5,-5,0,-7,5], '#17203b', '#f8edda');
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
