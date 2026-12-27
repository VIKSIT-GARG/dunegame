// Sandskimmers: authoritative game simulation for one room.
// Pure logic, no networking, so it can be unit tested.
const { generateMap, hashString } = require('./world');
const SIM = require('./shared/sim');
const { K, radiusFor, speedFor, clamp, onPan } = SIM;

const C = {
  WORLD: K.WORLD,
  ROUND_TIME: Number(process.env.ROUND_SECONDS) || 300,
  INTERMISSION: 12,
  STORM_TIME: 60,
  STORM_MIN_FRAC: 0.28,
  STORM_DRAIN: 9,
  MAX_PLAYERS: 8,
  PUBLIC_FILL: 8,          // Play Now rooms: bots fill up to this many skimmers
  SHARD_TARGET: 420,
  PAN_SPEED_MULT: K.PAN_SPEED_MULT,
  BOOST_COST_EVERY: 0.22,
  MIN_BOOST_SHARDS: K.MIN_BOOST_SHARDS,
  RESPAWN_TIME: 3,
  SPAWN_PROTECT: 2.5,
  EAT_RATIO: 1.15,
  START_SHARDS: 5,
  BURROWER_SPEED: 290,
  BURROWER_WARN: 1.9,
  BURROWER_ERUPT: 0.9,
  BURROWER_REST: 1.2,
  // abilities
  DASH_CD: 5,
  PULSE_CD: 9,
  PULSE_RADIUS: 180,
  PULSE_FORCE: 720,
  PULSE_SPILL: 0.15,
  // banking
  BANK_TIME: 2,
  RELIC_BONUS: 60,
  // perks
  PERK_FIRST: 40,
  PERK_STEP: 40,
  PERK_PICK_TIME: 8,
  PERK_MAX: 3,
};

const PERKS = {
  magnet:   { name: 'Magnet',          desc: 'Grab shards from further away' },
  thrust:   { name: 'Thrusters',       desc: 'Boosting burns fewer shards' },
  quickbank:{ name: 'Quick Bank',      desc: 'Bank on glass faster' },
  seismic:  { name: 'Seismic Sense',   desc: 'See where burrowers will surface' },
  hull:     { name: 'Reinforced Hull', desc: 'Others must be bigger to eat you' },
  coils:    { name: 'Cooldown Coils',  desc: 'Dash and Pulse recharge faster' },
  wide:     { name: 'Wide Pulse',      desc: 'Sand Pulse reaches further' },
  lucky:    { name: 'Lucky Shards',    desc: 'Some pickups count double' },
};
const PERK_IDS = Object.keys(PERKS);

const DIFFICULTY = {
  easy:   { think: [0.35, 0.55], noise: 0.5, ability: 0.15, bankAt: 45, aggro: 0.5 },
  normal: { think: [0.16, 0.3],  noise: 0.22, ability: 0.45, bankAt: 70, aggro: 1 },
  hard:   { think: [0.08, 0.15], noise: 0.08, ability: 0.85, bankAt: 95, aggro: 1.4 },
};

const COLORS = ['#e8553d', '#3da5e8', '#5fd16a', '#e8c23d', '#b15fe8', '#e85fae', '#3de8d0', '#ff8f3d',
  '#8fa3ff', '#c8ff5f', '#ff5f5f', '#ffffff'];
const BOT_NAMES = ['Dustbiter', 'Mirage', 'Saltwind', 'Glasshand', 'Ember', 'Drifter', 'Kestrel', 'Scour', 'Sirocco', 'Flint'];

let nextId = 1;
const uid = () => nextId++;
const dist2 = (ax, ay, bx, by) => (ax - bx) ** 2 + (ay - by) ** 2;
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

const DEFAULT_PARTY = { bots: true, botCount: 3, difficulty: 'normal', roundSeconds: 300, maxPlayers: 8 };

class Room {
  // opts.mode: 'public' (Play Now) or 'party' (private lobby with host settings)
  constructor(code, opts = {}) {
    this.code = code;
    this.mode = opts.mode || 'public';
    this.settings = { ...DEFAULT_PARTY, roundSeconds: C.ROUND_TIME, ...(opts.settings || {}) };
    this.seed = hashString(String(code));
    this.map = generateMap(C.WORLD, this.seed);
    this.players = new Map();
    this.shards = new Map();
    this.burrowers = [];
    this.events = [];
    this.shardAdds = [];
    this.shardRemoves = [];
    this.shardReset = false;
    this.lastResults = null;
    this.host = null;
    this.tick = 0;
    if (this.mode === 'party') {
      this.phase = 'lobby';
      this.timeLeft = 0;
      this.roundTime = this.settings.roundSeconds;
    } else {
      this.startRound();
    }
  }

  get roundTimeTotal() { return this.roundTime || C.ROUND_TIME; }

  // ---------- round lifecycle ----------
  startRound() {
    this.phase = 'playing';
    this.roundTime = this.mode === 'party' ? this.settings.roundSeconds : C.ROUND_TIME;
    this.timeLeft = this.roundTime;
    this.shards.clear();
    this.shardAdds.length = 0; this.shardRemoves.length = 0; this.shardReset = true;
    this.burrowers = [this.makeBurrower()];
    this.relic = null;
    this.meteors = [];
    this.activeEvent = null;
    this.frenzyT = 0;
    this.nextEventIn = rand(55, 70);
    this.balanceBots();
    for (const p of this.players.values()) { this.resetPlayer(p, true); }
    for (let i = 0; this.shards.size < C.SHARD_TARGET && i < C.SHARD_TARGET * 3; i++) this.spawnShard();
    this.events.push({ k: 'round' });
  }

  endRound() {
    this.phase = 'intermission';
    this.timeLeft = C.INTERMISSION;
    this.lastResults = [...this.players.values()]
      .map(p => ({ id: p.id, name: p.name, color: p.color, score: Math.floor(p.banked + p.shards), banked: Math.floor(p.banked), kills: p.kills, bot: p.isBot }))
      .sort((a, b) => b.score - a.score);
    this.burrowers = [];
    this.relic = null;
    this.meteors = [];
    this.activeEvent = null;
  }

  toLobby() {
    this.phase = 'lobby';
    this.timeLeft = 0;
    this.burrowers = [];
    this.shards.clear();
    this.shardReset = true;
    for (const p of [...this.players.values()]) if (p.isBot) this.players.delete(p.id);
    for (const p of this.players.values()) p.ready = false;
  }

  // ---------- players ----------
  addPlayer(name, isBot = false, prefs = {}) {
    const used = new Set([...this.players.values()].map(p => p.color));
    let color = prefs.color && COLORS.includes(prefs.color) && !used.has(prefs.color) ? prefs.color : null;
    color = color || COLORS.find(c => !used.has(c)) || pick(COLORS);
    const p = {
      id: uid(), name: (name || 'Skimmer').slice(0, 16), isBot, color, hull: Number(prefs.hull) % 3 || 0,
      x: 0, y: 0, angle: 0, vx: 0, vy: 0, input: { a: 0, b: false }, queue: [], ack: 0,
      shards: 0, banked: 0, kills: 0, alive: false, respawnAt: 0, protect: 0, dropTimer: 0,
      dashT: 0, dashCd: 0, pulseCd: 0, bankT: 0, relic: false, boosting: false,
      perks: {}, collected: 0, nextPerk: C.PERK_FIRST, perkChoices: null, perkTimer: 0, ready: false,
      bot: isBot ? { think: 0, wantDash: false, wantPulse: false, diff: DIFFICULTY[this.settings.difficulty] || DIFFICULTY.normal } : null,
    };
    this.players.set(p.id, p);
    if (!isBot && this.mode === 'party' && this.host === null) this.host = p.id;
    if (this.phase !== 'lobby') this.resetPlayer(p, true);
    if (!isBot) this.balanceBots();
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    if (p.alive && this.phase === 'playing') { this.dropRelic(p); this.scatter(p.x, p.y, p.shards * 0.7); }
    this.players.delete(id);
    if (this.host === id) {
      const next = [...this.players.values()].find(o => !o.isBot);
      this.host = next ? next.id : null;
    }
    this.balanceBots();
  }

  humanCount() { let n = 0; for (const p of this.players.values()) if (!p.isBot) n++; return n; }
  maxHumans() { return this.mode === 'party' ? this.settings.maxPlayers : C.MAX_PLAYERS; }

  wantedBots() {
    const humans = this.humanCount();
    if (humans === 0 || this.phase === 'lobby') return 0;
    if (this.mode === 'public') return Math.max(0, C.PUBLIC_FILL - humans);
    if (!this.settings.bots) return 0;
    return Math.max(0, Math.min(this.settings.botCount, C.MAX_PLAYERS - humans));
  }

  balanceBots() {
    const bots = [...this.players.values()].filter(p => p.isBot);
    const wanted = this.wantedBots();
    for (let i = bots.length; i < wanted; i++) {
      const taken = new Set([...this.players.values()].map(b => b.name));
      bots.push(this.addPlayer(BOT_NAMES.find(n => !taken.has(n)) || 'Drone', true));
    }
    while (bots.length > wanted) {
      const b = bots.pop();
      if (b.alive && this.phase === 'playing') this.dropRelic(b);
      this.players.delete(b.id);
    }
    for (const b of this.players.values()) if (b.isBot) b.bot.diff = DIFFICULTY[this.settings.difficulty] || DIFFICULTY.normal;
  }

  resetPlayer(p, newRound = false) {
    const spot = this.safeSpawnPoint();
    p.x = spot.x; p.y = spot.y; p.vx = p.vy = 0;
    p.angle = rand(-Math.PI, Math.PI);
    p.input = { a: p.angle, b: false };
    p.shards = C.START_SHARDS;
    p.alive = true;
    p.protect = C.SPAWN_PROTECT;
    p.dashT = 0; p.bankT = 0; p.relic = false;
    if (newRound) {
      p.kills = 0; p.banked = 0; p.perks = {}; p.collected = 0; p.nextPerk = C.PERK_FIRST;
      p.perkChoices = null; p.dashCd = 0; p.pulseCd = 0;
    }
  }

  safeSpawnPoint() {
    const r = this.stormRadius() * 0.85, c = C.WORLD / 2;
    let best = null, bestScore = -1;
    for (let i = 0; i < 14; i++) {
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

  // input from a client: { s: seq, a: angle, b: boost, d: dash, e: pulse, pk: perk index }
  queueInput(id, inp) {
    const p = this.players.get(id);
    if (!p || p.isBot) return;
    const seq = Number(inp.s) | 0;
    if (seq <= p.ack && p.queue.length === 0 && seq !== 0) return;
    p.queue.push({ s: seq, a: Number(inp.a), b: !!inp.b, d: !!inp.d, e: !!inp.e, pk: Number.isInteger(inp.pk) ? inp.pk : -1 });
    if (p.queue.length > 8) {
      // client is far ahead (lag spike): keep the newest few but don't lose ability presses
      const dropped = p.queue.splice(0, p.queue.length - 3);
      if (dropped.some(q => q.d)) p.queue[0].d = true;
      if (dropped.some(q => q.e)) p.queue[0].e = true;
      const pk = dropped.reverse().find(q => q.pk >= 0);
      if (pk && p.queue[0].pk < 0) p.queue[0].pk = pk.pk;
    }
  }

  // kept for tests and simple callers
  setInput(id, angle, boost) { this.queueInput(id, { s: 0, a: angle, b: boost }); }

  // ---------- map ----------
  insideObstacle(x, y, pad = 0) {
    for (const o of this.map.obstacles) if (dist2(x, y, o.x, o.y) < (o.r + pad) ** 2) return o;
    return null;
  }
  onPan(x, y) { return !!onPan(this.map, x, y); }
  pushOutOfObstacles(p) { SIM.pushOut(this.map, p); }

  rerollMap() {
    this.seed = (Math.random() * 4294967296) >>> 0;
    this.map = generateMap(C.WORLD, this.seed);
  }

  // ---------- death ----------
  kill(victim, killer, cause) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.respawnAt = C.RESPAWN_TIME;
    this.dropRelic(victim);
    this.scatter(victim.x, victim.y, victim.shards, radiusFor(victim.shards) + 30);
    victim.shards = 0;
    victim.bankT = 0;
    if (killer) killer.kills++;
    this.events.push({ k: 'kill', v: victim.name, by: killer ? killer.name : null, cause, vid: victim.id, kid: killer ? killer.id : 0,
      x: Math.round(victim.x), y: Math.round(victim.y) });
  }

  // ---------- shards ----------
  spawnShard(x, y, v) {
    if (x === undefined) {
      const c = C.WORLD / 2, r = Math.min(this.stormRadius(), C.WORLD / 2 - 40);
      const a = rand(0, Math.PI * 2), d = Math.sqrt(Math.random()) * r;
      x = c + Math.cos(a) * d; y = c + Math.sin(a) * d;
      v = Math.random() < 0.08 ? 5 : Math.random() < 0.12 ? 2 : 1;
      if (this.insideObstacle(x, y, 12)) return null;
    } else {
      const o = this.insideObstacle(x, y, 10);
      if (o) {
        const d = Math.hypot(x - o.x, y - o.y) || 1;
        x = o.x + (x - o.x) / d * (o.r + 12); y = o.y + (y - o.y) / d * (o.r + 12);
      }
    }
    const s = { id: uid(), x: Math.round(clamp(x, 10, C.WORLD - 10)), y: Math.round(clamp(y, 10, C.WORLD - 10)), v };
    this.shards.set(s.id, s);
    this.shardAdds.push(s.id, s.x, s.y, s.v);
    return s;
  }

  removeShard(id) {
    if (this.shards.delete(id)) this.shardRemoves.push(id);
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
    const stormTime = Math.min(C.STORM_TIME, this.roundTimeTotal / 3);
    if (this.phase !== 'playing' || this.timeLeft >= stormTime) return start;
    const t = 1 - this.timeLeft / stormTime;
    return start * (1 - t * (1 - C.STORM_MIN_FRAC));
  }

  // ---------- burrowers ----------
  makeBurrower() {
    const b = { id: uid(), x: rand(200, C.WORLD - 200), y: rand(200, C.WORLD - 200), tx: 0, ty: 0, state: 'roam', timer: 0, radius: 150 };
    this.pickBurrowerTarget(b);
    return b;
  }

  pickBurrowerTarget(b) {
    const alive = [...this.players.values()].filter(p => p.alive);
    if (alive.length && Math.random() < 0.65) {
      alive.sort((a, c) => (c.shards + (c.relic ? 80 : 0)) - (a.shards + (a.relic ? 80 : 0)));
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
    const f = this.timeLeft / this.roundTimeTotal;
    const base = f < 0.3 ? 3 : f < 0.63 ? 2 : 1;
    return base + (this.frenzyT > 0 ? 2 : 0);
  }

  updateBurrowers(dt) {
    while (this.burrowers.length < this.wantedBurrowers()) {
      this.burrowers.push(this.makeBurrower());
      if (this.frenzyT <= 0) this.events.push({ k: 'burrower' });
    }
    if (this.burrowers.length > this.wantedBurrowers()) {
      const i = this.burrowers.findIndex(b => b.state === 'roam');
      if (i >= 0) this.burrowers.splice(i, 1);
    }
    for (const b of this.burrowers) {
      b.radius = this.timeLeft < this.roundTimeTotal * 0.3 ? 175 : 150;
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
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      this.spawnShard(b.x + Math.cos(a) * b.radius * 0.95, b.y + Math.sin(a) * b.radius * 0.95, 2);
    }
    this.events.push({ k: 'erupt', x: Math.round(b.x), y: Math.round(b.y) });
  }

  // ---------- abilities ----------
  perk(p, id) { return p.perks[id] || 0; }
  cooldownMul(p) { return Math.pow(0.75, this.perk(p, 'coils')); }

  tryDash(p) {
    if (p.dashCd > 0) return;
    p.dashT = K.DASH_TIME;
    p.dashCd = C.DASH_CD * this.cooldownMul(p);
    p.bankT = 0;
    this.events.push({ k: 'dash', id: p.id });
  }

  tryPulse(p) {
    if (p.pulseCd > 0) return;
    p.pulseCd = C.PULSE_CD * this.cooldownMul(p);
    const R = C.PULSE_RADIUS * (1 + 0.4 * this.perk(p, 'wide')) + radiusFor(p.shards);
    let hits = 0;
    for (const o of this.players.values()) {
      if (o === p || !o.alive) continue;
      const dx = o.x - p.x, dy = o.y - p.y, d = Math.hypot(dx, dy) || 1;
      if (d > R + radiusFor(o.shards) * 0.5) continue;
      const f = C.PULSE_FORCE * (1 - 0.5 * Math.min(1, d / R));
      o.vx += dx / d * f; o.vy += dy / d * f;
      o.bankT = 0;
      if (o.protect <= 0) {
        const spill = Math.floor(o.shards * C.PULSE_SPILL);
        if (spill > 0) {
          o.shards -= spill;
          // spill on the far side so the attacker has to chase
          const off = radiusFor(o.shards) + 75;
          this.scatter(o.x + dx / d * off, o.y + dy / d * off, spill, 30);
        }
      }
      hits++;
    }
    this.events.push({ k: 'pulse', id: p.id, x: Math.round(p.x), y: Math.round(p.y), r: Math.round(R), hits });
  }

  // ---------- banking ----------
  bankTime(p) { return Math.max(0.8, C.BANK_TIME - 0.4 * this.perk(p, 'quickbank')); }

  updateBank(p, dt) {
    const pan = this.onPan(p.x, p.y);
    if (!pan || p.boosting || (p.shards < 1 && !p.relic)) { p.bankT = 0; return; }
    p.bankT += dt;
    if (p.bankT >= this.bankTime(p)) {
      const amount = Math.floor(p.shards);
      p.banked += amount;
      p.shards -= amount;
      p.bankT = 0;
      let bonus = 0;
      if (p.relic) { p.relic = false; bonus = C.RELIC_BONUS; p.banked += bonus; this.relic = null; this.activeEvent = null; }
      this.events.push({ k: 'bank', id: p.id, n: amount, bonus });
    }
  }

  // ---------- perks ----------
  offerPerks(p) {
    const pool = PERK_IDS.filter(id => this.perk(p, id) < C.PERK_MAX);
    const choices = [];
    while (choices.length < 3 && pool.length) choices.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    if (!choices.length) return;
    p.perkChoices = choices;
    p.perkTimer = C.PERK_PICK_TIME;
    if (p.isBot) this.choosePerk(p, Math.floor(Math.random() * choices.length));
  }

  choosePerk(p, index) {
    if (!p.perkChoices) return;
    const id = p.perkChoices[clamp(index | 0, 0, p.perkChoices.length - 1)];
    p.perks[id] = (p.perks[id] || 0) + 1;
    p.perkChoices = null;
    if (!p.isBot) this.events.push({ k: 'perk', id: p.id, perk: id });
  }

  collect(p, value) {
    if (this.perk(p, 'lucky') && Math.random() < 0.08 * this.perk(p, 'lucky')) value *= 2;
    p.shards += value;
    p.collected += value;
    if (p.collected >= p.nextPerk && !p.perkChoices) {
      const level = Object.values(p.perks).reduce((a, b) => a + b, 0);
      p.nextPerk += C.PERK_STEP + level * 10;
      this.offerPerks(p);
    }
  }

  // ---------- map events ----------
  freeSpot(pad = 60, nearCenter = 0.8) {
    const c = C.WORLD / 2, r = this.stormRadius() * nearCenter;
    for (let i = 0; i < 40; i++) {
      const a = rand(0, Math.PI * 2), d = Math.sqrt(Math.random()) * r;
      const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d;
      if (!this.insideObstacle(x, y, pad) && !this.onPan(x, y)) return { x, y };
    }
    return { x: c, y: c };
  }

  startEvent(kind) {
    kind = kind || pick(['relic', 'relic', 'meteor', 'meteor', 'frenzy']);
    if (kind === 'relic') {
      const s = this.freeSpot(60, 0.75);
      this.relic = { x: s.x, y: s.y, carrier: 0 };
      this.activeEvent = { k: 'relic', t: 0, x: s.x, y: s.y };
    } else if (kind === 'meteor') {
      const s = this.freeSpot(0, 0.7);
      this.meteors = [];
      for (let i = 0; i < 7; i++) {
        const a = rand(0, Math.PI * 2), d = rand(0, 260);
        this.meteors.push({ x: clamp(s.x + Math.cos(a) * d, 80, C.WORLD - 80), y: clamp(s.y + Math.sin(a) * d, 80, C.WORLD - 80), t: 1.6 + i * 1.3 });
      }
      this.activeEvent = { k: 'meteor', t: 1.6 + 7 * 1.3 + 1, x: s.x, y: s.y };
    } else {
      this.frenzyT = 20;
      this.activeEvent = { k: 'frenzy', t: 20, x: C.WORLD / 2, y: C.WORLD / 2 };
    }
    this.events.push({ k: 'event', e: kind, x: Math.round(this.activeEvent.x), y: Math.round(this.activeEvent.y) });
  }

  updateEvents(dt) {
    if (this.activeEvent) {
      const ev = this.activeEvent;
      if (ev.k !== 'relic') { ev.t -= dt; if (ev.t <= 0) this.activeEvent = null; }
    } else if (this.timeLeft > 40) {
      this.nextEventIn -= dt;
      if (this.nextEventIn <= 0) { this.nextEventIn = rand(55, 75); this.startEvent(); }
    }
    this.frenzyT = Math.max(0, this.frenzyT - dt);

    for (let i = this.meteors.length - 1; i >= 0; i--) {
      const m = this.meteors[i];
      m.t -= dt;
      if (m.t <= 0) {
        this.meteors.splice(i, 1);
        for (const p of this.players.values()) {
          if (!p.alive) continue;
          const dx = p.x - m.x, dy = p.y - m.y, d = Math.hypot(dx, dy) || 1;
          if (d < 90 + radiusFor(p.shards)) { p.vx += dx / d * 600; p.vy += dy / d * 600; }
        }
        for (let k = 0; k < 10; k++) {
          const a = rand(0, Math.PI * 2), d = rand(20, 80);
          this.spawnShard(m.x + Math.cos(a) * d, m.y + Math.sin(a) * d, Math.random() < 0.25 ? 5 : 2);
        }
        this.events.push({ k: 'meteor', x: Math.round(m.x), y: Math.round(m.y) });
      }
    }

    const r = this.relic;
    if (r) {
      if (r.carrier) {
        const c = this.players.get(r.carrier);
        if (!c || !c.alive || !c.relic) { r.carrier = 0; }
        else { r.x = c.x; r.y = c.y; }
      }
      if (!r.carrier) {
        for (const p of this.players.values()) {
          if (!p.alive || p.protect > 0) continue;
          if (dist2(p.x, p.y, r.x, r.y) < (radiusFor(p.shards) + 22) ** 2) {
            r.carrier = p.id; p.relic = true;
            this.events.push({ k: 'relic', id: p.id, name: p.name });
            break;
          }
        }
      }
      if (this.activeEvent && this.activeEvent.k === 'relic') { this.activeEvent.x = r.x; this.activeEvent.y = r.y; }
    }
  }

  dropRelic(p) {
    if (!p.relic || !this.relic) { p.relic = false; return; }
    p.relic = false;
    this.relic.carrier = 0;
    this.relic.x = p.x; this.relic.y = p.y;
    if (this.onPan(p.x, p.y) || this.insideObstacle(p.x, p.y, 20)) {
      const s = this.freeSpot(60, 0.6); this.relic.x = s.x; this.relic.y = s.y;
    }
    this.events.push({ k: 'relicDrop', name: p.name });
  }

  // ---------- bots ----------
  botThink(p) {
    const diff = p.bot.diff, r = radiusFor(p.shards), c = C.WORLD / 2;
    let goal = null, flee = null, boost = false, urgent = false;

    for (const b of this.burrowers) {
      const cx = b.state === 'roam' ? b.tx : b.x, cy = b.state === 'roam' ? b.ty : b.y;
      const danger = b.state === 'warn' || (b.state === 'roam' && dist2(b.tx, b.ty, p.x, p.y) < (b.radius + 80) ** 2);
      if (danger && dist2(cx, cy, p.x, p.y) < (b.radius + r + 90) ** 2) { flee = { x: cx, y: cy }; boost = true; urgent = b.state === 'warn'; }
    }
    for (const m of this.meteors) if (m.t < 1.2 && dist2(m.x, m.y, p.x, p.y) < 130 ** 2) { flee = m; urgent = true; }

    let threat = null, prey = null;
    if (!flee) {
      let threatD = 320 ** 2, preyD = 400 ** 2 * diff.aggro;
      for (const o of this.players.values()) {
        if (o === p || !o.alive) continue;
        const ro = radiusFor(o.shards), d = dist2(o.x, o.y, p.x, p.y);
        if (ro > r * C.EAT_RATIO && d < threatD) { threatD = d; threat = o; }
        else if (r > ro * C.EAT_RATIO * (1 + 0.25 * this.perk(o, 'hull')) && o.protect <= 0 && d < preyD) { preyD = d; prey = o; }
      }
      if (threat) { flee = threat; boost = p.shards > 20; }
      else if (prey) { goal = prey; boost = p.shards > 25; }
    }

    // abilities
    if (Math.random() < diff.ability) {
      if (urgent || (threat && dist2(threat.x, threat.y, p.x, p.y) < 200 ** 2)) {
        if (p.pulseCd <= 0 && threat && dist2(threat.x, threat.y, p.x, p.y) < 170 ** 2) p.bot.wantPulse = true;
        else if (p.dashCd <= 0) p.bot.wantDash = true;
      } else if (prey && dist2(prey.x, prey.y, p.x, p.y) < 160 ** 2 && p.dashCd <= 0) p.bot.wantDash = true;
      else if (p.pulseCd <= 0) {
        let near = 0;
        for (const o of this.players.values()) if (o !== p && o.alive && dist2(o.x, o.y, p.x, p.y) < 160 ** 2) near++;
        if (near >= 2 || (this.relic && this.relic.carrier && this.relic.carrier !== p.id && dist2(this.relic.x, this.relic.y, p.x, p.y) < 160 ** 2)) p.bot.wantPulse = true;
      }
    }

    // objectives: bank when carrying a lot or holding the relic, chase the relic
    if (!flee && !prey) {
      if (p.relic || p.shards > diff.bankAt) {
        let best = null, bd = Infinity;
        for (const pan of this.map.pans) { const d = dist2(pan.x, pan.y, p.x, p.y); if (d < bd) { bd = d; best = pan; } }
        if (best) goal = this.onPan(p.x, p.y) ? null : best;
        if (this.onPan(p.x, p.y)) { p.input.b = false; p.input.a = p.angle + 0.6; return; } // circle while banking
      } else if (this.relic && !this.relic.carrier && dist2(this.relic.x, this.relic.y, p.x, p.y) < 1100 ** 2) {
        goal = this.relic;
      }
    }

    const storm = this.stormRadius();
    if (dist2(p.x, p.y, c, c) > (storm * 0.92) ** 2) { goal = { x: c, y: c }; flee = null; }

    if (!flee && !goal) {
      let best = 650 ** 2;
      for (const s of this.shards.values()) {
        const d = dist2(s.x, s.y, p.x, p.y) / s.v;
        if (d < best) { best = d; goal = s; }
      }
    }
    let a;
    if (flee) a = Math.atan2(p.y - flee.y, p.x - flee.x) + rand(-0.3, 0.3);
    else if (goal) a = Math.atan2(goal.y - p.y, goal.x - p.x);
    else a = Math.atan2(c - p.y, c - p.x) + rand(-1, 1);
    a += rand(-diff.noise, diff.noise);
    for (const o of this.map.obstacles) {
      const dx = o.x - p.x, dy = o.y - p.y, d = Math.hypot(dx, dy);
      if (d > o.r + r + 120) continue;
      const toward = Math.atan2(dy, dx), off = Math.atan2(Math.sin(toward - a), Math.cos(toward - a));
      if (Math.abs(off) < 1.1) a = toward + (off > 0 ? -1.3 : 1.3);
    }
    p.input.a = a;
    p.input.b = boost && p.shards > C.MIN_BOOST_SHARDS + 4;
  }

  // ---------- main step ----------
  step(dt) {
    this.tick++;
    if (this.phase === 'lobby') return;
    if (this.phase === 'intermission') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { if (this.mode === 'party') this.toLobby(); else this.startRound(); }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRound(); return; }

    const center = C.WORLD / 2, storm = this.stormRadius();

    for (const p of this.players.values()) {
      if (!p.alive) {
        p.queue.length = Math.min(p.queue.length, 1);
        if (p.queue.length) p.ack = p.queue.shift().s || p.ack;
        p.respawnAt -= dt;
        if (p.respawnAt <= 0) this.resetPlayer(p);
        continue;
      }
      let dash = false, pulse = false;
      if (p.isBot) {
        p.bot.think -= dt;
        if (p.bot.think <= 0) { p.bot.think = rand(p.bot.diff.think[0], p.bot.diff.think[1]); this.botThink(p); }
        dash = p.bot.wantDash; pulse = p.bot.wantPulse; p.bot.wantDash = p.bot.wantPulse = false;
      } else if (p.queue.length) {
        const q = p.queue.shift();
        if (Number.isFinite(q.a)) p.input.a = q.a;
        p.input.b = q.b; dash = q.d; pulse = q.e;
        if (q.pk >= 0) this.choosePerk(p, q.pk);
        if (q.s) p.ack = q.s;
      }
      p.protect = Math.max(0, p.protect - dt);
      p.dashCd = Math.max(0, p.dashCd - dt);
      p.pulseCd = Math.max(0, p.pulseCd - dt);
      if (p.perkChoices) { p.perkTimer -= dt; if (p.perkTimer <= 0) this.choosePerk(p, 0); }
      if (dash) this.tryDash(p);
      if (pulse) this.tryPulse(p);

      p.boosting = SIM.stepSkimmer(p, p.input, dt, this.map);

      if (p.boosting) {
        p.dropTimer -= dt;
        if (p.dropTimer <= 0) {
          p.dropTimer = C.BOOST_COST_EVERY * (1 + 0.5 * this.perk(p, 'thrust'));
          p.shards -= 1;
          const back = radiusFor(p.shards) + 14;
          this.spawnShard(p.x - Math.cos(p.angle) * back, p.y - Math.sin(p.angle) * back, 1);
        }
      }

      if (dist2(p.x, p.y, center, center) > storm * storm) {
        p.shards -= C.STORM_DRAIN * dt;
        p.bankT = 0;
        if (p.shards <= 0) { p.shards = 0; this.kill(p, null, 'storm'); continue; }
      }
      this.updateBank(p, dt);
    }

    // pickups
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const reach = radiusFor(p.shards) + 8 + 28 * this.perk(p, 'magnet'), reach2 = reach * reach;
      for (const s of this.shards.values()) {
        if (dist2(p.x, p.y, s.x, s.y) < reach2) { this.collect(p, s.v); this.removeShard(s.id); }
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
        const need = C.EAT_RATIO * (1 + 0.25 * this.perk(small, 'hull'));
        if (rBig < rSmall * need || small.protect > 0 || big.protect > 0) continue;
        if (dist2(a.x, a.y, b.x, b.y) < (rBig * 0.85) ** 2) {
          const gain = Math.floor(small.shards * 0.5);
          big.shards += gain;
          small.shards -= gain;
          this.kill(small, big, 'eaten');
        }
      }
    }

    this.updateBurrowers(dt);
    this.updateEvents(dt);

    if (this.shards.size < C.SHARD_TARGET) {
      const n = Math.min(C.SHARD_TARGET - this.shards.size, Math.ceil(40 * dt));
      for (let i = 0; i < n; i++) this.spawnShard();
    }
  }

  // ---------- network state ----------
  // flags: 1 dash, 2 relic, 4 boosting, 8 protected; bits 4-7: bank progress 0..15
  playerRow(p) {
    const bank = p.bankT > 0 ? Math.min(15, Math.round(p.bankT / this.bankTime(p) * 15)) : 0;
    const flags = (p.dashT > 0 ? 1 : 0) | (p.relic ? 2 : 0) | (p.boosting ? 4 : 0) | (p.protect > 0 ? 8 : 0) | (bank << 4);
    return [p.id, Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.angle * 1000) / 1000, Math.floor(p.shards),
      p.alive ? 1 : 0, flags, p.alive ? 0 : Math.ceil(p.respawnAt), p.kills, Math.floor(p.banked)];
  }

  // shared part of the tick message, built once per tick
  sharedState() {
    return {
      t: 's', k: this.tick, ph: this.phase, tm: Math.ceil(this.timeLeft), st: Math.round(this.stormRadius()),
      p: this.phase === 'lobby' ? [] : [...this.players.values()].map(p => this.playerRow(p)),
      b: this.burrowers.map(b => [Math.round(b.x), Math.round(b.y), b.state, b.radius, Math.round(b.tx), Math.round(b.ty), Math.round(b.timer * 100) / 100]),
      rel: this.relic ? [Math.round(this.relic.x), Math.round(this.relic.y), this.relic.carrier] : 0,
      met: (this.meteors || []).map(m => [Math.round(m.x), Math.round(m.y), Math.round(m.t * 10) / 10]),
      ae: this.activeEvent ? { k: this.activeEvent.k, t: Math.ceil(this.activeEvent.t) } : null,
      sa: this.shardAdds.length ? this.shardAdds.slice() : undefined,
      sr: this.shardRemoves.length ? this.shardRemoves.slice() : undefined,
      res: this.phase === 'intermission' ? this.lastResults : undefined,
    };
  }

  // per-viewer extras: everything needed to predict and draw your own HUD
  privateState(id) {
    const p = this.players.get(id);
    if (!p) return null;
    return {
      ack: p.ack, x: p.x, y: p.y, a: p.angle, vx: p.vx, vy: p.vy, dashT: p.dashT, sh: p.shards,
      dcd: Math.round(p.dashCd * 100) / 100, pcd: Math.round(p.pulseCd * 100) / 100,
      dmax: C.DASH_CD * this.cooldownMul(p), pmax: C.PULSE_CD * this.cooldownMul(p),
      bank: p.bankT > 0 ? Math.round(p.bankT / this.bankTime(p) * 100) / 100 : 0,
      perks: p.perks, choices: p.perkChoices, ptime: p.perkChoices ? Math.ceil(p.perkTimer) : 0,
      next: p.nextPerk, got: p.collected, relic: p.relic,
    };
  }

  allShards() {
    const out = [];
    for (const s of this.shards.values()) out.push(s.id, s.x, s.y, s.v);
    return out;
  }

  clearDeltas() { this.shardAdds.length = 0; this.shardRemoves.length = 0; this.shardReset = false; }

  lobbyState() {
    return {
      code: this.code, mode: this.mode, host: this.host, settings: this.settings, phase: this.phase,
      players: [...this.players.values()].filter(p => !p.isBot).map(p => ({ id: p.id, name: p.name, color: p.color, ready: p.ready })),
    };
  }

  applySettings(byId, s) {
    if (this.mode !== 'party' || byId !== this.host) return false;
    const out = { ...this.settings };
    if (typeof s.bots === 'boolean') out.bots = s.bots;
    if (Number.isFinite(s.botCount)) out.botCount = clamp(Math.round(s.botCount), 0, 7);
    if (DIFFICULTY[s.difficulty]) out.difficulty = s.difficulty;
    if ([180, 240, 300, 360].includes(s.roundSeconds)) out.roundSeconds = s.roundSeconds;
    if (Number.isFinite(s.maxPlayers)) out.maxPlayers = clamp(Math.round(s.maxPlayers), 2, 8);
    this.settings = out;
    if (s.reroll) this.rerollMap();
    if (this.phase !== 'lobby') this.balanceBots();
    return true;
  }

  start(byId) {
    if (this.mode !== 'party' || byId !== this.host || this.phase !== 'lobby') return false;
    this.startRound();
    return true;
  }

  roster() {
    return [...this.players.values()].map(p => ({ id: p.id, name: p.name, color: p.color, bot: p.isBot, hull: p.hull }));
  }
}

module.exports = { Room, C, PERKS, DIFFICULTY, radiusFor, speedFor };
