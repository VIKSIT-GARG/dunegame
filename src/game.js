// Sandskimmers: authoritative game simulation for one room.
// Pure logic, no networking, so it can be unit tested.
const { generateMap, hashString } = require('./world');

const C = {
  WORLD: 2600,            // square world, 0..WORLD on both axes (sized for 4-8 players)
  ROUND_TIME: Number(process.env.ROUND_SECONDS) || 300, // seconds per round
  INTERMISSION: 12,       // seconds of scoreboard between rounds
  STORM_TIME: 60,         // storm closes in during the last N seconds (capped to a third of short rounds)
  STORM_MIN_FRAC: 0.28,   // final safe radius as a fraction of the start radius
  STORM_DRAIN: 9,         // shards lost per second outside the safe zone
  MIN_PLAYERS: 4,         // bots fill up to this many players
  MAX_HUMANS: 8,
  SHARD_TARGET: 420,      // loose shards kept on the map
  PAN_SPEED_MULT: 1.22,   // skimmers glide faster on glass pans
  BASE_SPEED: 230,
  BOOST_MULT: 1.75,
  BOOST_COST_EVERY: 0.22, // seconds between shards dropped while boosting
  MIN_BOOST_SHARDS: 6,
  RESPAWN_TIME: 3,
  SPAWN_PROTECT: 2.5,
  EAT_RATIO: 1.15,        // must be this much bigger (radius) to eat someone
  START_SHARDS: 5,
  BURROWER_SPEED: 290,
  BURROWER_WARN: 1.9,
  BURROWER_ERUPT: 0.9,
  BURROWER_REST: 1.2,
};

const COLORS = ['#e8553d', '#3da5e8', '#5fd16a', '#e8c23d', '#b15fe8', '#e85fae',
  '#3de8d0', '#ff8f3d', '#8fa3ff', '#c8ff5f', '#ff5f5f', '#ffffff'];

const BOT_NAMES = ['Dustbiter', 'Mirage', 'Saltwind', 'Glasshand', 'Ember', 'Drifter', 'Kestrel', 'Scour'];

let nextId = 1;
const uid = () => nextId++;
const dist2 = (ax, ay, bx, by) => (ax - bx) ** 2 + (ay - by) ** 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rand = (lo, hi) => lo + Math.random() * (hi - lo);

function radiusFor(shards) { return 16 + Math.sqrt(Math.max(0, shards)) * 2.3; }
function speedFor(shards) { return C.BASE_SPEED * (1 - Math.min(0.45, shards / 450)); }

function angleDiff(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

class Room {
  constructor(code) {
    this.code = code;
    this.map = generateMap(C.WORLD, hashString(String(code)));
    this.players = new Map();
    this.shards = new Map();
    this.burrowers = [];
    this.events = [];      // kill feed etc., drained by the server each broadcast
    this.lastResults = null;
    this.startRound();
  }

  // ---------- round lifecycle ----------
  startRound() {
    this.phase = 'playing';
    this.timeLeft = C.ROUND_TIME;
    this.shards.clear();
    this.burrowers = [this.makeBurrower()];
    for (const p of this.players.values()) this.resetPlayer(p);
    for (let i = 0; this.shards.size < C.SHARD_TARGET && i < C.SHARD_TARGET * 3; i++) this.spawnShard();
    this.events.push({ k: 'round' });
  }

  endRound() {
    this.phase = 'intermission';
    this.timeLeft = C.INTERMISSION;
    this.lastResults = [...this.players.values()]
      .map(p => ({ name: p.name, color: p.color, shards: Math.floor(p.shards), kills: p.kills, bot: p.isBot }))
      .sort((a, b) => b.shards - a.shards);
    this.burrowers = [];
  }

  // ---------- players ----------
  addPlayer(name, isBot = false) {
    const used = new Set([...this.players.values()].map(p => p.color));
    const color = COLORS.find(c => !used.has(c)) || COLORS[Math.floor(Math.random() * COLORS.length)];
    const p = {
      id: uid(), name: (name || 'Skimmer').slice(0, 16), isBot, color,
      x: 0, y: 0, angle: 0, targetAngle: 0, boost: false,
      shards: 0, kills: 0, alive: true, respawnAt: 0, protect: 0, dropTimer: 0, stormTime: 0,
      bot: isBot ? { think: 0, goal: null } : null,
    };
    this.resetPlayer(p);
    this.players.set(p.id, p);
    if (!isBot) this.balanceBots();
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    if (p.alive) this.scatter(p.x, p.y, p.shards * 0.7);
    this.players.delete(id);
    this.balanceBots();
  }

  // ---------- map ----------
  insideObstacle(x, y, pad = 0) {
    for (const o of this.map.obstacles) if (dist2(x, y, o.x, o.y) < (o.r + pad) ** 2) return o;
    return null;
  }

  onPan(x, y) {
    for (const p of this.map.pans) if (dist2(x, y, p.x, p.y) < p.r * p.r) return true;
    return false;
  }

  pushOutOfObstacles(p) {
    const R = radiusFor(p.shards) * 0.8;
    for (const o of this.map.obstacles) {
      const dx = p.x - o.x, dy = p.y - o.y, min = o.r + R;
      const d2 = dx * dx + dy * dy;
      if (d2 < min * min) {
        const d = Math.sqrt(d2) || 0.001;
        p.x = o.x + dx / d * min;
        p.y = o.y + dy / d * min;
      }
    }
  }

  humanCount() { return [...this.players.values()].filter(p => !p.isBot).length; }

  balanceBots() {
    const humans = this.humanCount();
    const bots = [...this.players.values()].filter(p => p.isBot);
    const wanted = humans === 0 ? 0 : Math.max(0, C.MIN_PLAYERS - humans);
    for (let i = bots.length; i < wanted; i++) {
      const taken = new Set(bots.map(b => b.name));
      const name = BOT_NAMES.find(n => !taken.has(n)) || 'Drone';
      bots.push(this.addPlayer(name, true));
    }
    while (bots.length > wanted) this.players.delete(bots.pop().id);
  }

  resetPlayer(p) {
    const spot = this.safeSpawnPoint();
    p.x = spot.x; p.y = spot.y;
    p.angle = p.targetAngle = rand(0, Math.PI * 2);
    p.shards = C.START_SHARDS;
    p.alive = true;
    p.protect = C.SPAWN_PROTECT;
    p.stormTime = 0;
    if (this.phase === 'playing' && this.timeLeft === C.ROUND_TIME) p.kills = 0;
  }

  safeSpawnPoint() {
    const r = this.stormRadius() * 0.85;
    const c = C.WORLD / 2;
    let best = null, bestScore = -1;
    for (let i = 0; i < 12; i++) {
      const a = rand(0, Math.PI * 2), d = Math.sqrt(Math.random()) * Math.min(r, C.WORLD * 0.36);
      const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d;
      if (this.insideObstacle(x, y, 70)) continue;
      let nearest = Infinity;
      for (const o of this.players.values()) if (o.alive) nearest = Math.min(nearest, dist2(x, y, o.x, o.y));
      for (const b of this.burrowers) nearest = Math.min(nearest, dist2(x, y, b.x, b.y));
      if (nearest > bestScore) { bestScore = nearest; best = { x, y }; }
    }
    return best || { x: c, y: c };
  }

  setInput(id, angle, boost) {
    const p = this.players.get(id);
    if (!p || p.isBot) return;
    if (Number.isFinite(angle)) p.targetAngle = angle;
    p.boost = !!boost;
  }

  kill(victim, killer, cause) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.respawnAt = C.RESPAWN_TIME;
    this.scatter(victim.x, victim.y, victim.shards, radiusFor(victim.shards) + 30);
    victim.shards = 0;
    if (killer) killer.kills++;
    this.events.push({ k: 'kill', v: victim.name, by: killer ? killer.name : null, cause, vid: victim.id });
  }

  // ---------- shards ----------
  spawnShard(x, y, v) {
    if (x === undefined) {
      const c = C.WORLD / 2, r = Math.min(this.stormRadius(), C.WORLD / 2 - 40);
      const a = rand(0, Math.PI * 2), d = Math.sqrt(Math.random()) * r;
      x = c + Math.cos(a) * d; y = c + Math.sin(a) * d;
      v = Math.random() < 0.08 ? 5 : 1;
      if (this.insideObstacle(x, y, 12)) return null;
    } else {
      const o = this.insideObstacle(x, y, 10);
      if (o) {
        const d = Math.hypot(x - o.x, y - o.y) || 1;
        x = o.x + (x - o.x) / d * (o.r + 12); y = o.y + (y - o.y) / d * (o.r + 12);
      }
    }
    const s = { id: uid(), x: clamp(x, 10, C.WORLD - 10), y: clamp(y, 10, C.WORLD - 10), v };
    this.shards.set(s.id, s);
    return s;
  }

  scatter(x, y, amount, spread = 60) {
    amount = Math.floor(amount);
    if (amount <= 0) return;
    const pieces = Math.min(45, Math.ceil(amount / 3));
    const base = Math.floor(amount / pieces);
    let rem = amount - base * pieces;
    for (let i = 0; i < pieces; i++) {
      const v = base + (rem-- > 0 ? 1 : 0);
      const a = rand(0, Math.PI * 2), d = Math.sqrt(Math.random()) * spread;
      this.spawnShard(x + Math.cos(a) * d, y + Math.sin(a) * d, v);
    }
  }

  // ---------- storm ----------
  stormRadius() {
    const start = C.WORLD * 0.72;
    const stormTime = Math.min(C.STORM_TIME, C.ROUND_TIME / 3);
    if (this.phase !== 'playing' || this.timeLeft >= stormTime) return start;
    const t = 1 - this.timeLeft / stormTime;
    return start * (1 - t * (1 - C.STORM_MIN_FRAC));
  }

  // ---------- burrowers ----------
  makeBurrower() {
    const b = { id: uid(), x: rand(200, C.WORLD - 200), y: rand(200, C.WORLD - 200), tx: 0, ty: 0,
      state: 'roam', timer: 0, radius: 150 };
    this.pickBurrowerTarget(b);
    return b;
  }

  pickBurrowerTarget(b) {
    const alive = [...this.players.values()].filter(p => p.alive);
    if (alive.length && Math.random() < 0.65) {
      // hunt: favour bigger skimmers
      alive.sort((a, c) => c.shards - a.shards);
      const prey = alive[Math.floor(Math.random() * Math.min(3, alive.length))];
      b.tx = prey.x + rand(-90, 90);
      b.ty = prey.y + rand(-90, 90);
    } else {
      const c = C.WORLD / 2, r = this.stormRadius() * 0.9;
      const a = rand(0, Math.PI * 2), d = Math.sqrt(Math.random()) * r;
      b.tx = c + Math.cos(a) * d; b.ty = c + Math.sin(a) * d;
    }
    b.tx = clamp(b.tx, 100, C.WORLD - 100);
    b.ty = clamp(b.ty, 100, C.WORLD - 100);
  }

  wantedBurrowers() {
    const f = this.timeLeft / C.ROUND_TIME;
    if (f < 0.3) return 3;
    if (f < 0.63) return 2;
    return 1;
  }

  updateBurrowers(dt) {
    while (this.burrowers.length < this.wantedBurrowers()) {
      this.burrowers.push(this.makeBurrower());
      this.events.push({ k: 'burrower' });
    }
    for (const b of this.burrowers) {
      b.radius = this.timeLeft < C.ROUND_TIME * 0.3 ? 175 : 150;
      if (b.state === 'roam') {
        const dx = b.tx - b.x, dy = b.ty - b.y, d = Math.hypot(dx, dy);
        const step = C.BURROWER_SPEED * dt;
        if (d <= step) { b.x = b.tx; b.y = b.ty; b.state = 'warn'; b.timer = C.BURROWER_WARN; }
        else { b.x += dx / d * step; b.y += dy / d * step; }
      } else if (b.state === 'warn') {
        b.timer -= dt;
        if (b.timer <= 0) { b.state = 'erupt'; b.timer = C.BURROWER_ERUPT; this.erupt(b); }
      } else if (b.state === 'erupt') {
        b.timer -= dt;
        if (b.timer <= 0) { b.state = 'rest'; b.timer = C.BURROWER_REST; }
      } else if (b.state === 'rest') {
        b.timer -= dt;
        if (b.timer <= 0) { b.state = 'roam'; this.pickBurrowerTarget(b); }
      }
    }
  }

  erupt(b) {
    const r2 = b.radius * b.radius;
    for (const p of this.players.values()) {
      if (p.alive && p.protect <= 0 && dist2(p.x, p.y, b.x, b.y) < r2) this.kill(p, null, 'burrower');
    }
    // the burrower churns up fresh shards around the edge: a reward for daring players
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      this.spawnShard(b.x + Math.cos(a) * b.radius * 0.95, b.y + Math.sin(a) * b.radius * 0.95, 2);
    }
    this.events.push({ k: 'erupt', x: Math.round(b.x), y: Math.round(b.y) });
  }

  // ---------- bots ----------
  botThink(p) {
    const r = radiusFor(p.shards);
    let goal = null, flee = null, boost = false;

    for (const b of this.burrowers) {
      const danger = b.state === 'warn' || (b.state === 'roam' && dist2(b.tx, b.ty, p.x, p.y) < (b.radius + 80) ** 2);
      const cx = b.state === 'roam' ? b.tx : b.x, cy = b.state === 'roam' ? b.ty : b.y;
      if (danger && dist2(cx, cy, p.x, p.y) < (b.radius + r + 90) ** 2) { flee = { x: cx, y: cy }; boost = true; }
    }

    if (!flee) {
      let threatD = 320 ** 2, preyD = 380 ** 2;
      for (const o of this.players.values()) {
        if (o === p || !o.alive) continue;
        const ro = radiusFor(o.shards), d = dist2(o.x, o.y, p.x, p.y);
        if (ro > r * C.EAT_RATIO && d < threatD) { threatD = d; flee = o; }
        else if (r > ro * C.EAT_RATIO && o.protect <= 0 && d < preyD) { preyD = d; goal = o; boost = p.shards > 25; }
      }
    }

    const c = C.WORLD / 2, storm = this.stormRadius();
    if (dist2(p.x, p.y, c, c) > (storm * 0.92) ** 2) { goal = { x: c, y: c }; flee = null; }

    if (!flee && !goal) {
      let best = 650 ** 2;
      for (const s of this.shards.values()) {
        const d = dist2(s.x, s.y, p.x, p.y) / s.v;
        if (d < best) { best = d; goal = s; }
      }
    }
    if (flee) p.targetAngle = Math.atan2(p.y - flee.y, p.x - flee.x) + rand(-0.3, 0.3);
    else if (goal) p.targetAngle = Math.atan2(goal.y - p.y, goal.x - p.x);
    else p.targetAngle = Math.atan2(c - p.y, c - p.x) + rand(-1, 1);
    // steer around rocks and spires in the way
    const R = radiusFor(p.shards);
    for (const o of this.map.obstacles) {
      const dx = o.x - p.x, dy = o.y - p.y, d = Math.hypot(dx, dy);
      if (d > o.r + R + 120) continue;
      const toward = Math.atan2(dy, dx), off = Math.atan2(Math.sin(toward - p.targetAngle), Math.cos(toward - p.targetAngle));
      if (Math.abs(off) < 1.1) p.targetAngle = toward + (off > 0 ? -1.3 : 1.3);
    }
    p.boost = boost && p.shards > C.MIN_BOOST_SHARDS + 4;
  }

  // ---------- main step ----------
  step(dt) {
    if (this.phase === 'intermission') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) this.startRound();
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRound(); return; }

    const center = C.WORLD / 2, storm = this.stormRadius();

    for (const p of this.players.values()) {
      if (!p.alive) {
        p.respawnAt -= dt;
        if (p.respawnAt <= 0) this.resetPlayer(p);
        continue;
      }
      if (p.isBot) {
        p.bot.think -= dt;
        if (p.bot.think <= 0) { p.bot.think = rand(0.15, 0.3); this.botThink(p); }
      }
      p.protect = Math.max(0, p.protect - dt);

      const turnRate = 7 - Math.min(3.5, p.shards / 120);
      const d = angleDiff(p.angle, p.targetAngle);
      p.angle += clamp(d, -turnRate * dt, turnRate * dt);

      const boosting = p.boost && p.shards >= C.MIN_BOOST_SHARDS;
      const speed = speedFor(p.shards) * (boosting ? C.BOOST_MULT : 1) * (this.onPan(p.x, p.y) ? C.PAN_SPEED_MULT : 1);
      p.x = clamp(p.x + Math.cos(p.angle) * speed * dt, 0, C.WORLD);
      p.y = clamp(p.y + Math.sin(p.angle) * speed * dt, 0, C.WORLD);
      this.pushOutOfObstacles(p);

      if (boosting) {
        p.dropTimer -= dt;
        if (p.dropTimer <= 0) {
          p.dropTimer = C.BOOST_COST_EVERY;
          p.shards -= 1;
          const back = radiusFor(p.shards) + 14;
          this.spawnShard(p.x - Math.cos(p.angle) * back, p.y - Math.sin(p.angle) * back, 1);
        }
      }

      if (dist2(p.x, p.y, center, center) > storm * storm) {
        p.stormTime += dt;
        p.shards -= C.STORM_DRAIN * dt;
        if (p.shards <= 0) { p.shards = 0; this.kill(p, null, 'storm'); continue; }
      } else p.stormTime = 0;
    }

    // pickups
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const reach = radiusFor(p.shards) + 8, reach2 = reach * reach;
      for (const s of this.shards.values()) {
        if (dist2(p.x, p.y, s.x, s.y) < reach2) { p.shards += s.v; this.shards.delete(s.id); }
      }
    }

    // ramming: bigger skimmers eat smaller ones
    const alive = [...this.players.values()].filter(p => p.alive);
    for (let i = 0; i < alive.length; i++) {
      for (let j = i + 1; j < alive.length; j++) {
        const a = alive[i], b = alive[j];
        if (!a.alive || !b.alive) continue;
        const ra = radiusFor(a.shards), rb = radiusFor(b.shards);
        const big = ra >= rb ? a : b, small = big === a ? b : a;
        const rBig = Math.max(ra, rb), rSmall = Math.min(ra, rb);
        if (rBig < rSmall * C.EAT_RATIO || small.protect > 0 || big.protect > 0) continue;
        if (dist2(a.x, a.y, b.x, b.y) < (rBig * 0.85) ** 2) {
          big.shards += Math.floor(small.shards * 0.5);
          small.shards = Math.floor(small.shards * 0.5);
          this.kill(small, big, 'eaten');
        }
      }
    }

    this.updateBurrowers(dt);

    if (this.shards.size < C.SHARD_TARGET) {
      const n = Math.min(C.SHARD_TARGET - this.shards.size, Math.ceil(40 * dt));
      for (let i = 0; i < n; i++) this.spawnShard();
    }
  }

  // ---------- snapshot for one viewer ----------
  snapshot(viewerId) {
    const me = this.players.get(viewerId);
    const vx = me ? me.x : C.WORLD / 2, vy = me ? me.y : C.WORLD / 2;
    const view2 = 1500 ** 2;
    const shards = [];
    for (const s of this.shards.values()) {
      if (dist2(s.x, s.y, vx, vy) < view2) shards.push(Math.round(s.x), Math.round(s.y), s.v);
    }
    return {
      t: 'state',
      phase: this.phase,
      time: Math.ceil(this.timeLeft),
      storm: Math.round(this.stormRadius()),
      players: [...this.players.values()].map(p => [
        p.id, Math.round(p.x), Math.round(p.y), +p.angle.toFixed(2), Math.floor(p.shards),
        p.alive ? 1 : 0, p.protect > 0 ? 1 : 0, p.boost && p.shards >= C.MIN_BOOST_SHARDS ? 1 : 0,
        p.alive ? 0 : Math.ceil(p.respawnAt), p.kills,
      ]),
      shards,
      burrowers: this.burrowers.map(b => [Math.round(b.x), Math.round(b.y), b.state, b.radius,
        Math.round(b.tx), Math.round(b.ty), +b.timer.toFixed(2)]),
      results: this.phase === 'intermission' ? this.lastResults : null,
    };
  }

  roster() {
    return [...this.players.values()].map(p => ({ id: p.id, name: p.name, color: p.color, bot: p.isBot }));
  }
}

module.exports = { Room, C, radiusFor, speedFor };
