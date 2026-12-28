// The Hunger: authoritative game simulation for one room.
// Pure logic, no networking, so it can be unit tested.
//
// One (or two) players start each round as blind burrowers under the sand. Everyone a
// burrower eats becomes a burrower too. Skimmers that survive until the timer runs out win.
const { generateMap, hashString } = require('./world');
const SIM = require('./shared/sim');
const { K, ROLE, clamp, onPan, stepPlayer } = SIM;

const C = {
  WORLD: K.WORLD,
  MAX_PLAYERS: 8,
  PUBLIC_FILL: 8,             // Play Now rooms: bots fill up to this many players
  ROUND_SECONDS: Number(process.env.ROUND_SECONDS) || 240,
  DROP_TIME: Number(process.env.DROP_TIME) || 8,
  LAST_LIGHT: 60,
  INTERMISSION: Number(process.env.INTERMISSION) || 7,
  MATCH_END: 12,
  FUEL_SMALL: 9,
  FUEL_BIG: 24,
  FUEL_PICKUPS: 260,
  PICKUP_REACH: K.SKIM_RADIUS + 14,
  DASH_COST: K.DASH_COST,
  DASH_CD: K.DASH_CD,
  FLARES: 1,
  FLARE_RADIUS: 260,
  FLARE_BLIND: 3,
  THUMPERS: 2,
  THUMPER_TIME: 6,
  ERUPT_WINDUP: K.ERUPT_WINDUP,
  BOT_WINDUP: 0.44,
  ERUPT_RADIUS: K.ERUPT_RADIUS,
  ERUPT_MISS_STUN: 1.6,
  ERUPT_HIT_STUN: 0.5,
  ERUPT_CD: 2.2,
  PAN_MIN_FRAC: 0.55,         // pans crack down to 55% of their radius over last light
  HUNTER_MIN_DIST: 600,
  SENSE_RADIUS: 240,          // burrowers feel skimmers this close (not on glass)
  SENSE_WOBBLE: 12,       // burrowers start at least this far from every skimmer
  // noise
  NOISE_CRUISE: 0.25,
  NOISE_BOOST: 0.7,
  NOISE_DASH: 1.0, NOISE_DASH_T: 0.4,
  NOISE_PICK: 0.6, NOISE_PICK_BIG: 0.9, NOISE_PICK_T: 0.3,
  NOISE_FLARE: 1.0, NOISE_FLARE_T: 0.3,
  NOISE_EMPTY: 0.1,
  NOISE_GLASS_MULT: 0.5,
  NOISE_THUMPER: 1.0,
  RIPPLE_JITTER: 60,
  // scoring
  PTS_SURVIVE_EVERY: 10,
  PTS_EAT: 3,
  PTS_SURVIVOR: 8,
  PTS_BURROWER_WIN: 3,
  PTS_FLARE_WINDUP: 2,
};

const DIFFICULTY = {
  // react: seconds before a skimmer bot notices a crack; notice: chance it notices at all
  // burrower bots: aim = how far off their read of a target is (units), commit = ripples heard
  // before striking, strike = chance per think to erupt when in range, foresee = reads fuel stops
  easy:   { think: [0.4, 0.6],   noise: 0.5,  ability: 0.2,  boost: 0.12, erupt: 46, sneaky: 0.0, react: 0.55, notice: 0.5,
            aim: 70, commit: 9, strike: 0.25, foresee: false },
  normal: { think: [0.22, 0.34], noise: 0.3,  ability: 0.4,  boost: 0.07, erupt: 56, sneaky: 0.3, react: 0.42, notice: 0.65,
            aim: 48, commit: 7, strike: 0.4, foresee: false },
  hard:   { think: [0.09, 0.16], noise: 0.1,  ability: 0.9,  boost: 0.03, erupt: 68, sneaky: 0.8, react: 0.2,  notice: 0.95,
            aim: 14, commit: 4, strike: 0.8, foresee: true },
};

const COLORS = ['#e8553d', '#3da5e8', '#5fd16a', '#e8c23d', '#b15fe8', '#e85fae', '#3de8d0', '#ff8f3d',
  '#8fa3ff', '#c8ff5f', '#ff5f5f', '#ffffff'];
const BOT_NAMES = ['Dustbiter', 'Mirage', 'Saltwind', 'Glasshand', 'Ember', 'Drifter', 'Kestrel', 'Scour', 'Sirocco', 'Flint'];

let nextId = 1;
const uid = () => nextId++;
const dist2 = (ax, ay, bx, by) => (ax - bx) ** 2 + (ay - by) ** 2;
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const r1 = v => Math.round(v * 10) / 10;
const r2 = v => Math.round(v * 100) / 100;

const DEFAULT_SETTINGS = {
  bots: true, botCount: 3, difficulty: 'normal', roundSeconds: 240, rounds: 3,
  startHunters: 1, sabotage: true, maxPlayers: 8,
};

class Room {
  // opts.mode: 'public' (Play Now) or 'party' (private lobby with host settings)
  constructor(code, opts = {}) {
    this.code = code;
    this.mode = opts.mode || 'public';
    this.settings = { ...DEFAULT_SETTINGS, roundSeconds: C.ROUND_SECONDS, ...(opts.settings || {}) };
    this.seed = hashString(String(code));
    this.map = generateMap(C.WORLD, this.seed);
    this.players = new Map();
    this.shards = new Map();          // fuel pickups: id -> { id, x, y, v } (v 1 small, 5 big)
    this.thumpers = [];               // { x, y, t, owner }
    this.ripples = [];                // [[x, y, s0to9]] built each hunt tick (the burrower view)
    this.quakes = [];                 // recent warns/eruptions { x, y, age, kind } (public knowledge)
    this.events = [];                 // both views
    this.skimEvents = [];             // skimmer view only
    this.shardAdds = [];
    this.shardRemoves = [];
    this.shardReset = false;
    this.rosterDirty = false;
    this.host = null;
    this.tick = 0;
    this.round = 0;
    this.timeLeft = 0;
    this.lastLight = 0;
    this.panScale = 1;
    this.crownId = null;
    this.firstEatenLast = null;       // first player eaten last round: hunts first this round
    this.firstEaten = null;
    this.results = null;
    this.setPanScale(1);
    if (this.mode === 'party') this.phase = 'lobby';
    else this.startMatch();
  }

  get roundsTotal() { return this.settings.rounds; }

  // ---------- pans (cracking) ----------
  // the map-like object handed to stepPlayer: rocks as-is, pans with their current radii
  setPanScale(s) {
    this.panScale = s;
    this.simMap = { obstacles: this.map.obstacles, pans: this.map.pans.map(p => ({ x: p.x, y: p.y, r: r1(p.r * s) })) };
  }
  panRadii() { return this.simMap.pans.map(p => p.r); }
  onPan(x, y, pad = 0) { return !!onPan(this.simMap, x, y, pad); }
  insideObstacle(x, y, pad = 0) {
    for (const o of this.map.obstacles) if (dist2(x, y, o.x, o.y) < (o.r + pad) ** 2) return o;
    return null;
  }
  rerollMap() {
    this.seed = (Math.random() * 4294967296) >>> 0;
    this.map = generateMap(C.WORLD, this.seed);
    this.setPanScale(this.panScale);
  }

  // ---------- match / round lifecycle ----------
  pushPhase() { this.events.push({ k: 'phase', ph: this.phase, rd: this.round }); }

  startMatch() {
    this.round = 0;
    this.crownId = null;
    this.firstEatenLast = null;
    this.results = null;
    for (const p of this.players.values()) { p.score = 0; p.totalEats = 0; }
    this.rosterDirty = true;
    this.startDrop();
  }

  startDrop() {
    this.round++;
    this.phase = 'drop';
    this.timeLeft = C.DROP_TIME;
    this.lastLight = 0;
    this.setPanScale(1);
    this.thumpers = [];
    this.ripples = [];
    this.quakes = [];
    this.firstEaten = null;
    this.shards.clear();
    this.shardAdds.length = 0; this.shardRemoves.length = 0; this.shardReset = true;
    this.balanceBots();
    for (const p of this.players.values()) this.resetPlayer(p);
    for (let i = 0; this.shards.size < C.FUEL_PICKUPS && i < C.FUEL_PICKUPS * 4; i++) this.spawnShard();
    this.pushPhase();
  }

  startHunt() {
    this.phase = 'hunt';
    this.timeLeft = this.settings.roundSeconds;
    const pool = [...this.players.values()].filter(p => p.alive);
    const n = pool.length < 2 ? pool.length : Math.min(this.settings.startHunters, pool.length - 1);
    const hunters = [];
    const first = pool.find(p => p.id === this.firstEatenLast);
    if (first) hunters.push(first);
    const rest = pool.filter(p => p !== first);
    while (hunters.length < n && rest.length) hunters.push(rest.splice(Math.floor(Math.random() * rest.length), 1)[0]);
    for (const h of hunters) this.makeHunter(h);
    this.pushPhase();
  }

  // turn a skimmer into a burrower at a sand spot far from every skimmer
  makeHunter(p) {
    p.role = ROLE.BURROWER;
    const spot = this.hunterSpawn(p);
    p.x = spot.x; p.y = spot.y;
    this.toBurrowerState(p);
  }

  toBurrowerState(p) {
    p.role = ROLE.BURROWER;
    p.vx = p.vy = 0; p.dashT = 0; p.stun = 0; p.windT = 0; p.outT = 0;
    p.ecd = 0; p.boosting = false; p.noiseT = 0; p.survT = 0;
    p.dusk = this.lastLight;
    p.input.b = false;
  }

  hunterSpawn(self) {
    const skimmers = [...this.players.values()].filter(o => o !== self && o.alive && o.role === ROLE.SKIMMER);
    let best = null, bestD = -1;
    for (let i = 0; i < 300; i++) {
      const x = rand(120, C.WORLD - 120), y = rand(120, C.WORLD - 120);
      if (this.onPan(x, y, K.BURROW_RADIUS + 10)) continue;
      let near = Infinity;
      for (const o of skimmers) near = Math.min(near, dist2(x, y, o.x, o.y));
      if (near >= C.HUNTER_MIN_DIST ** 2 && i > 30) return { x, y };
      if (near > bestD) { bestD = near; best = { x, y }; }
    }
    return best || { x: 120, y: 120 };
  }

  endRound(winner) {
    const skimmers = [...this.players.values()].filter(p => p.alive && p.role === ROLE.SKIMMER);
    const survivors = winner === 'skimmers' ? skimmers.map(p => p.id) : [];
    if (winner === 'skimmers') for (const p of skimmers) p.score += C.PTS_SURVIVOR;
    else for (const p of this.players.values()) if (p.alive && p.role === ROLE.BURROWER) p.score += C.PTS_BURROWER_WIN;
    let crown = null, most = 0;
    for (const p of this.players.values()) if (p.eats > most) { most = p.eats; crown = p.id; }
    this.crownId = crown;
    this.firstEatenLast = this.firstEaten;
    this.thumpers = [];
    this.ripples = [];
    this.events.push({ k: 'roundEnd', winner, survivors, crown });
    this.rosterDirty = true;
    if (this.round >= this.roundsTotal) {
      this.phase = 'final';
      this.timeLeft = C.MATCH_END;
      const standings = this.standings();
      this.results = standings;
      this.events.push({ k: 'matchEnd', standings });
    } else {
      this.phase = 'intermission';
      this.timeLeft = C.INTERMISSION;
    }
    this.pushPhase();
  }

  standings() {
    return [...this.players.values()].sort((a, b) => b.score - a.score).map(p => [p.id, p.score]);
  }

  toLobby() {
    this.phase = 'lobby';
    this.timeLeft = 0;
    this.thumpers = [];
    this.ripples = [];
    this.shards.clear();
    this.shardReset = true;
    this.setPanScale(1);
    this.lastLight = 0;
    for (const p of [...this.players.values()]) if (p.isBot) this.players.delete(p.id);
    for (const p of this.players.values()) { p.ready = false; p.alive = false; p.role = ROLE.SKIMMER; }
    this.rosterDirty = true;
    this.pushPhase();
  }

  // ---------- players ----------
  // Play Now can replace an unthreatened bot without adding a survivor to
  // an ongoing hunt. Keep party rules and the end of a close round intact.
  openSkimmer() {
    if (this.mode !== 'public' || this.phase !== 'hunt' || this.lastLight) return null;
    for (const p of this.players.values()) {
      if (p.isBot && p.alive && p.role === ROLE.SKIMMER && !this.dangerFor(p) && !p.dashT && p.fuel >= C.DASH_COST) return p;
    }
    return null;
  }

  addPlayer(name, isBot = false, prefs = {}) {
    const seat = !isBot && this.openSkimmer();
    if (seat) this.players.delete(seat.id);
    const used = new Set([...this.players.values()].map(p => p.color));
    let color = prefs.color && COLORS.includes(prefs.color) && !used.has(prefs.color) ? prefs.color : null;
    color = color || COLORS.find(c => !used.has(c)) || pick(COLORS);
    const p = {
      id: uid(), name: (name || 'Skimmer').slice(0, 16), isBot, color, hull: SIM.HULLS[Number(prefs.hull)] ? Number(prefs.hull) : 0,
      role: ROLE.SKIMMER, x: C.WORLD / 2, y: C.WORLD / 2, angle: 0, vx: 0, vy: 0,
      fuel: K.FUEL_START, dashT: 0, stun: 0, crown: 0, dusk: 0,
      input: { a: 0, b: false }, queue: [], ack: 0,
      alive: false, ready: false, score: 0, eats: 0, totalEats: 0,
      dcd: 0, ecd: 0, flares: 0, thumpersLeft: 0, windT: 0, outT: 0, blindT: 0,
      noiseLvl: 0, noiseT: 0, noise: 0, survT: 0, boosting: false,
      bot: isBot ? { think: 0, want: {}, diff: DIFFICULTY[this.settings.difficulty] || DIFFICULTY.normal, mem: null, wander: null } : null,
    };
    this.players.set(p.id, p);
    if (!isBot && this.mode === 'party' && this.host === null) this.host = p.id;
    if (this.phase === 'drop') this.resetPlayer(p);
    if (seat) {
      // Transfer the craft, never the bot's score, identity or input history.
      for (const key of ['x', 'y', 'angle', 'fuel', 'dcd', 'blinks', 'flares', 'thumpersLeft', 'charge', 'shieldUsed', 'guardT', 'noiseT', 'noiseLvl']) p[key] = seat[key];
      p.input.a = p.angle;
      p.alive = true;
    }
    if (!isBot) this.balanceBots();
    this.rosterDirty = true;
    return p;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    if (this.host === id) {
      const next = [...this.players.values()].find(o => !o.isBot);
      this.host = next ? next.id : null;
    }
    this.balanceBots();
    this.rosterDirty = true;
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
      bots.push(this.addPlayer(BOT_NAMES.find(n => !taken.has(n)) || 'Drone', true, { hull: bots.length % SIM.HULLS.length }));
    }
    while (bots.length > wanted) { const b = bots.pop(); this.players.delete(b.id); this.rosterDirty = true; }
    for (const b of this.players.values()) if (b.isBot) b.bot.diff = DIFFICULTY[this.settings.difficulty] || DIFFICULTY.normal;
  }

  // drop: everyone respawns as a skimmer on or near a glass pan
  resetPlayer(p) {
    const spot = this.dropSpot();
    p.role = ROLE.SKIMMER;
    p.x = spot.x; p.y = spot.y; p.vx = p.vy = 0;
    p.angle = rand(-Math.PI, Math.PI);
    p.input = { a: p.angle, b: false };
    p.queue.length = 0;
    p.starve = 0;
    p.fuel = K.FUEL_START;
    p.braking = false;
    p.blinks = K.BLINKS;
    p.charge = 0;
    p.shieldUsed = false;
    p.guardT = 0;
    p.dashT = 0; p.stun = 0; p.windT = 0; p.outT = 0; p.blindT = 0;
    p.dcd = 0; p.ecd = 0;
    p.flares = C.FLARES;
    p.thumpersLeft = this.settings.sabotage ? C.THUMPERS : 0;
    p.crown = p.id === this.crownId ? 1 : 0;
    p.dusk = 0;
    p.eats = 0; p.survT = 0; p.noiseT = 0; p.noise = 0; p.boosting = false;
    p.alive = true;
    if (p.bot) { p.bot.mem = null; p.bot.wander = null; p.bot.want = {}; }
  }

  dropSpot() {
    const pans = this.map.pans;
    let best = null, bestScore = -1;
    for (let i = 0; i < 16; i++) {
      let x, y;
      if (pans.length) {
        const pan = pick(pans), a = rand(0, Math.PI * 2), d = Math.sqrt(Math.random()) * (pan.r + 150);
        x = clamp(pan.x + Math.cos(a) * d, 60, C.WORLD - 60); y = clamp(pan.y + Math.sin(a) * d, 60, C.WORLD - 60);
      } else { x = rand(300, C.WORLD - 300); y = rand(300, C.WORLD - 300); }
      if (this.insideObstacle(x, y, K.SKIM_RADIUS + 20)) continue;
      let nearest = Infinity;
      for (const o of this.players.values()) if (o.alive) nearest = Math.min(nearest, dist2(x, y, o.x, o.y));
      if (nearest > bestScore) { bestScore = nearest; best = { x, y }; }
    }
    return best || { x: C.WORLD / 2, y: C.WORLD / 2 };
  }

  // input from a client: { s: seq, a: angle, b: boost, brake: air brake, d: dash, w: teleport, f: flare, h: thumper, e: erupt }
  queueInput(id, inp) {
    const p = this.players.get(id);
    if (!p || p.isBot || (this.phase !== 'hunt' && this.phase !== 'drop')) return;
    const seq = Number(inp.s) | 0;
    if (seq <= p.ack && p.queue.length === 0 && seq !== 0) return;
    p.queue.push({ s: seq, a: Number(inp.a), b: !!inp.b, brake: !!inp.brake, d: !!inp.d, w: !!inp.w, f: !!inp.f, h: !!inp.h, e: !!inp.e });
    // A strike locks the current position. Don't make it wait behind stale
    // steering packets or acknowledge any movement before it is simulated.
    if (inp.e && p.role === ROLE.BURROWER && p.queue.length > 1) {
      p.queue.at(-1).e = false;
      p.queue[0].e = true;
    }
    if (p.queue.length > 20) {
      // client is far ahead (lag spike): keep the newest few but don't lose any presses
      const dropped = p.queue.splice(0, p.queue.length - 3);
      for (const k of ['d', 'w', 'f', 'h', 'e']) if (dropped.some(q => q[k])) p.queue[0][k] = true;
    }
  }

  // kept for tests and simple callers
  setInput(id, angle, boost) { this.queueInput(id, { s: 0, a: angle, b: boost }); }

  // ---------- fuel pickups ----------
  spawnShard(x, y, big) {
    if (x === undefined) {
      x = rand(40, C.WORLD - 40); y = rand(40, C.WORLD - 40);
      big = Math.random() < 1 / 8;
      // never on glass (checked against the full radius so cracking pans don't expose any)
      if (this.insideObstacle(x, y, 14) || onPan(this.map, x, y, 8)) return null;
    }
    const s = { id: uid(), x: Math.round(x), y: Math.round(y), v: big ? 5 : 1 };
    this.shards.set(s.id, s);
    this.shardAdds.push(s.id, s.x, s.y, s.v);
    return s;
  }

  removeShard(id) { if (this.shards.delete(id)) this.shardRemoves.push(id); }

  // ---------- abilities ----------
  setNoise(p, lvl, t) { if (lvl >= p.noiseLvl || p.noiseT <= 0) { p.noiseLvl = lvl; p.noiseT = Math.max(p.noiseT, t); } }

  tryDash(p) {
    if (p.role !== ROLE.SKIMMER || p.dcd > 0 || p.fuel < C.DASH_COST) return;
    SIM.launchDash(p, p.input.a);
    p.dcd = SIM.HULLS[p.hull].dashCD || C.DASH_CD;
    this.setNoise(p, C.NOISE_DASH, C.NOISE_DASH_T);
  }

  tryBlink(p) {
    const x = p.x, y = p.y;
    if (!SIM.blink(p, p.input.a, this.simMap)) return;
    this.setNoise(p, C.NOISE_DASH, C.NOISE_DASH_T);
    this.skimEvents.push({ k: 'blink', id: p.id, x: r1(x), y: r1(y), tx: r1(p.x), ty: r1(p.y) });
  }

  tryFlare(p) {
    if (p.role !== ROLE.SKIMMER || p.flares <= 0 || this.phase !== 'hunt') return;
    p.flares--;
    this.setNoise(p, C.NOISE_FLARE, C.NOISE_FLARE_T);
    for (const b of this.players.values()) {
      if (!b.alive || b.role !== ROLE.BURROWER) continue;
      if (dist2(b.x, b.y, p.x, p.y) > C.FLARE_RADIUS ** 2) continue;
      if (b.windT > 0) {
        // A well-timed flare interrupts the strike for everyone in its radius.
        b.windT = 0; b.stun = 0; b.ecd = C.ERUPT_CD;
        p.score += C.PTS_FLARE_WINDUP; this.rosterDirty = true;
        this.events.push({ k: 'interrupt', id: b.id, by: p.id, x: b.x, y: b.y });
      }
      b.blindT = C.FLARE_BLIND;
      if (b.bot) b.bot.mem = null;
    }
    this.events.push({ k: 'flare', id: p.id, x: Math.round(p.x), y: Math.round(p.y) });
  }

  tryThumper(p) {
    if (p.role !== ROLE.SKIMMER || p.thumpersLeft <= 0 || !this.settings.sabotage || this.phase !== 'hunt') return;
    p.thumpersLeft--;
    this.thumpers.push({ x: Math.round(p.x), y: Math.round(p.y), t: C.THUMPER_TIME, owner: p.id });
    this.skimEvents.push({ k: 'thump', id: p.id, x: Math.round(p.x), y: Math.round(p.y) });
  }

  tryErupt(p) {
    if (p.role !== ROLE.BURROWER || p.ecd > 0 || p.stun > 0 || p.windT > 0 || this.phase !== 'hunt') return;
    const duration = p.isBot ? C.BOT_WINDUP : C.ERUPT_WINDUP;
    p.windT = p.stun = duration;
    p.vx = p.vy = 0;
    const q = { k: 'warn', id: p.id, duration, x: Math.round(p.x), y: Math.round(p.y) };
    this.events.push(q);
    this.quakes.push({ kind: 'warn', duration, x: p.x, y: p.y, age: 0, roll: Math.random() });
  }

  erupt(b) {
    const R2 = C.ERUPT_RADIUS ** 2;
    let hit = 0;
    for (const s of this.players.values()) {
      if (!s.alive || s.role !== ROLE.SKIMMER) continue;
      if (dist2(s.x, s.y, b.x, b.y) >= R2) continue;
      if (this.onPan(s.x, s.y)) continue;             // glass protects (current, cracked radius)
      if (s.guardT > 0) continue;
      if (s.charge === K.SHIELD_CHARGE) {
        s.charge = 0;
        s.shieldUsed = true;
        s.guardT = 1; // overlapping attacks cannot consume the escape window
        s.dcd = 0;
        s.fuel = Math.max(s.fuel, C.DASH_COST + 4);
        this.events.push({ k: 'block', id: s.id, by: b.id });
        continue;
      }
      this.eat(s, b);
      hit++;
    }
    b.stun = hit ? C.ERUPT_HIT_STUN : C.ERUPT_MISS_STUN;
    b.outT = b.stun;
    b.ecd = C.ERUPT_CD;
    this.events.push({ k: 'erupt', id: b.id, x: Math.round(b.x), y: Math.round(b.y), a: r2(b.angle), hit });
    this.quakes.push({ kind: 'erupt', x: b.x, y: b.y, age: 0, roll: Math.random() });
  }

  eat(victim, by) {
    by.eats++; by.totalEats++;
    by.score += C.PTS_EAT;
    if (this.firstEaten === null) this.firstEaten = victim.id;
    this.toBurrowerState(victim);
    victim.ecd = C.ERUPT_CD;                           // no instant counter-eruption
    if (victim.bot) { victim.bot.mem = null; victim.bot.wander = null; }
    this.events.push({ k: 'eaten', id: victim.id, by: by.id, x: Math.round(victim.x), y: Math.round(victim.y) });
    this.rosterDirty = true;
  }

  // ---------- bots ----------
  botSkimmer(p) {
    const d = p.bot.diff, want = p.bot.want;
    let flee = null, urgent = false, retreat = false, warnNear = Infinity;
    for (const q of this.quakes) {
      if (q.age < d.react || q.roll > d.notice) continue;   // human-like reaction time
      const dd = Math.sqrt(dist2(q.x, q.y, p.x, p.y));
      if (q.kind === 'warn' && q.age < q.duration + 0.1) {
        warnNear = Math.min(warnNear, dd);
        if (dd < C.ERUPT_RADIUS + 90) { flee = q; urgent = true; }
      }
      if (dd < 400) retreat = true;
    }
    for (const b of this.players.values()) {
      if (!b.alive || b.role !== ROLE.BURROWER || !(b.windT > 0 || b.stun > 0)) continue; // only surfaced ones are visible
      if (dist2(b.x, b.y, p.x, p.y) < 240 ** 2 && !flee) flee = b;
    }
    if (warnNear < 120 && p.flares > 0 && Math.random() < d.ability) want.f = true;
    if (urgent && p.dcd <= 0 && p.fuel > C.DASH_COST + 4 && Math.random() < d.ability) want.d = true;
    if (flee && p.thumpersLeft > 0 && Math.random() < 0.12 * d.ability) want.h = true;

    const onGlass = this.onPan(p.x, p.y);
    let goal = null, a;
    if (!flee && retreat) {
      let best = null, bd = Infinity;
      for (const pan of this.simMap.pans) { const dd = dist2(pan.x, pan.y, p.x, p.y); if (dd < bd) { bd = dd; best = pan; } }
      if (best) {
        if (onGlass && bd < (best.r * 0.5) ** 2) a = p.angle + 1.2; // circle on the glass
        else goal = best;
      }
    }
    if (!flee && !goal && a === undefined) {
      let best = 900 ** 2;
      const held = p.bot.goalId && this.shards.get(p.bot.goalId);
      if (held) { goal = held; best = -1; }            // commit to a pickup until it's gone
      const cx = Math.cos(p.angle), cy = Math.sin(p.angle);
      for (const s of this.shards.values()) {
        const dx = s.x - p.x, dy = s.y - p.y, l = Math.hypot(dx, dy) || 1;
        // prefer fuel ahead: smooth lines rather than jittery zig-zags
        const dd = l * l * (1 + 1.5 * (1 - (dx * cx + dy * cy) / l)) / (s.v > 1 ? 2 : 1);
        if (dd < best) { best = dd; goal = s; }
      }
      p.bot.goalId = goal && goal.id;
    }
    if (a === undefined) {
      if (flee) a = Math.atan2(p.y - flee.y, p.x - flee.x) + rand(-0.3, 0.3);
      else if (goal) a = Math.atan2(goal.y - p.y, goal.x - p.x);
      else a = Math.atan2(C.WORLD / 2 - p.y, C.WORLD / 2 - p.x) + rand(-1, 1);
    }
    a += rand(-d.noise, d.noise) * 0.3;
    for (const o of this.map.obstacles) {
      const dx = o.x - p.x, dy = o.y - p.y, dd = Math.hypot(dx, dy);
      if (dd > o.r + K.SKIM_RADIUS + 110) continue;
      const toward = Math.atan2(dy, dx), off = Math.atan2(Math.sin(toward - a), Math.cos(toward - a));
      if (Math.abs(off) < 1.1) a = toward + (off > 0 ? -1.3 : 1.3);
    }
    // stay off the edges
    if (p.x < 80 || p.y < 80 || p.x > C.WORLD - 80 || p.y > C.WORLD - 80) a = Math.atan2(C.WORLD / 2 - p.y, C.WORLD / 2 - p.x);
    p.input.a = a;
    // sneaky bots rarely boost (boosting is loud)
    p.input.b = p.fuel > 25 && (urgent || (flee && Math.random() > d.sneaky) || Math.random() < d.boost);
  }

  // burrower bots only ever read the burrower view's ripples (never true skimmer positions).
  // Every tick they follow one noise source and keep a short history of its (jittered) fixes.
  botTrack(p) {
    const bot = p.bot, ripples = p.blindT > 0 ? [] : this.ripples;
    const tr = bot.mem;
    if (!tr) return;
    const pr = this.predictTrack(tr, 0);
    let near = null, nd = 120 ** 2;
    for (const r of ripples) { const q = dist2(r[0], r[1], pr.x, pr.y); if (q < nd) { nd = q; near = r; } }
    if (near) {
      tr.h.push([near[0], near[1], this.tick]);
      while (tr.h.length > 24) tr.h.shift();
      tr.last = this.tick;
      this.fitTrack(tr);
      // checked every tick: a head-on pass closes ~450 units/s, too fast for the think cadence
      const lead = this.predictTrack(tr, C.BOT_WINDUP);
      if (tr.h.length >= bot.diff.commit && dist2(lead.x, lead.y, p.x, p.y) < bot.diff.erupt ** 2 && p.ecd <= 0 && p.stun <= 0 && Math.random() < bot.diff.strike * 0.5) {
        bot.want.e = true; bot.mem = null;
      }
    } else if (this.tick - tr.last > K.TICK_RATE * 2.5) bot.mem = null;
  }

  // linear fit over the history: mean position + velocity (jitter averages out)
  fitTrack(tr) {
    const h = tr.h, n = h.length;
    let mt = 0, mx = 0, my = 0;
    for (const q of h) { mt += q[2]; mx += q[0]; my += q[1]; }
    mt /= n; mx /= n; my /= n;
    let stt = 0, stx = 0, sty = 0;
    for (const q of h) { const dt = q[2] - mt; stt += dt * dt; stx += dt * (q[0] - mx); sty += dt * (q[1] - my); }
    let vx = 0, vy = 0;
    if (n >= 4 && stt > 0) { vx = stx / stt * K.TICK_RATE; vy = sty / stt * K.TICK_RATE; }
    const sp = Math.hypot(vx, vy), max = K.SKIM_SPEED * K.BOOST_MULT;
    if (sp > max) { vx *= max / sp; vy *= max / sp; }
    tr.mx = mx; tr.my = my; tr.mt = mt; tr.vx = vx; tr.vy = vy;
    // skimmers head for fuel: the pickup right ahead on its line is where it will be (then it turns)
    tr.stop = null;
    const v = Math.hypot(vx, vy);
    if (v > 60) {
      const ux = vx / v, uy = vy / v, nowT = (this.tick - mt) / K.TICK_RATE;
      const cx = mx + vx * nowT, cy = my + vy * nowT;
      let bestF = 500;
      for (const s of this.shards.values()) {           // pickups are in the burrower view too
        const dx = s.x - cx, dy = s.y - cy, f = dx * ux + dy * uy;
        if (f <= 0 || f >= bestF) continue;
        if (Math.abs(dx * uy - dy * ux) < C.PICKUP_REACH + 6) { bestF = f; tr.stop = { x: s.x, y: s.y, t: this.tick + f / v * K.TICK_RATE }; }
      }
    }
  }

  predictTrack(tr, ahead) {
    const ox = tr.ox || 0, oy = tr.oy || 0;
    if (tr.stop && tr.foresee && this.tick + ahead * K.TICK_RATE >= tr.stop.t) return { x: tr.stop.x + ox, y: tr.stop.y + oy };
    const t = (this.tick - tr.mt) / K.TICK_RATE + ahead;
    return { x: tr.mx + tr.vx * t + ox, y: tr.my + tr.vy * t + oy };
  }

  botBurrower(p) {
    const d = p.bot.diff, bot = p.bot;
    const ripples = p.blindT > 0 ? [] : this.ripples;
    if (!bot.mem) {
      let best = null, bestScore = 0;
      for (const r of ripples) {
        if (onPan(this.simMap, r[0], r[1], -6)) continue;     // can't reach anything on glass
        const dd = Math.sqrt(dist2(r[0], r[1], p.x, p.y));
        if (dd > 1600) continue;
        const sc = (r[2] + 1) / (dd + 150);
        if (sc > bestScore) { bestScore = sc; best = r; }
      }
      if (best) {
        const ea = Math.random() * Math.PI * 2, em = d.aim * (0.4 + Math.random() * 0.6);
        bot.mem = { h: [[best[0], best[1], this.tick]], last: this.tick, ox: Math.cos(ea) * em, oy: Math.sin(ea) * em, foresee: d.foresee };
        this.fitTrack(bot.mem);
      }
    }
    let aim;
    const tr = bot.mem;
    if (tr) {
      // lead the target by the windup, so the eruption lands where it is going to be
      const lead = this.predictTrack(tr, C.BOT_WINDUP);
      const dl = Math.sqrt(dist2(lead.x, lead.y, p.x, p.y));
      // intercept: the earliest point on its predicted path we can reach a windup before it does
      const speed = K.BURROW_SPEED * (p.crown ? K.CROWN_MULT : 1) * (p.dusk ? K.DUSK_MULT : 1);
      aim = lead;
      for (let t = 0.1; t <= 4; t += 0.1) {
        const q = this.predictTrack(tr, t + C.BOT_WINDUP);
        if (q.x < 40 || q.y < 40 || q.x > C.WORLD - 40 || q.y > C.WORLD - 40) break;
        if (Math.sqrt(dist2(q.x, q.y, p.x, p.y)) <= speed * t) { aim = q; break; }
      }
      if (onPan(this.simMap, aim.x, aim.y, -6)) aim = lead;
      if (tr.h.length >= d.commit && dl < d.erupt && p.ecd <= 0 && p.stun <= 0 && Math.random() < d.strike) { bot.want.e = true; bot.mem = null; }
    } else {
      if (!bot.wander || dist2(bot.wander.x, bot.wander.y, p.x, p.y) < 120 ** 2) {
        bot.wander = { x: rand(250, C.WORLD - 250), y: rand(250, C.WORLD - 250) };
      }
      aim = bot.wander;
    }
    p.input.a = Math.atan2(aim.y - p.y, aim.x - p.x) + rand(-d.noise, d.noise) * 0.5;
    p.input.b = false;
  }

  // ---------- main step ----------
  step(dt) {
    this.tick++;
    if (this.phase === 'lobby') return;
    this.timeLeft -= dt;
    if (this.phase === 'intermission' && this.timeLeft <= 0) { this.startDrop(); return; }
    if (this.phase === 'final' && this.timeLeft <= 0) {
      if (this.mode === 'party') this.toLobby(); else this.startMatch();
      return;
    }
    if (this.phase === 'drop' && this.timeLeft <= 0) { this.startHunt(); }
    const hunt = this.phase === 'hunt';

    if (hunt) {
      if (!this.lastLight && this.timeLeft <= C.LAST_LIGHT) {
        this.lastLight = 1;
        this.events.push({ k: 'lastlight' });
        for (const p of this.players.values()) if (p.role === ROLE.BURROWER) p.dusk = 1;
      }
      if (this.lastLight) {
        const t = clamp(1 - this.timeLeft / C.LAST_LIGHT, 0, 1);
        this.setPanScale(1 - t * (1 - C.PAN_MIN_FRAC));
      }
    }

    for (const q of this.quakes) q.age += dt;
    this.quakes = this.quakes.filter(q => q.age < 3);

    for (const p of this.players.values()) {
      if (!p.alive) {
        // spectating: keep acking so the client's prediction buffer doesn't pile up
        while (p.queue.length) { const q = p.queue.shift(); if (q.s) p.ack = q.s; }
        continue;
      }
      let press = {};
      if (p.isBot) {
        p.bot.think -= dt;
        if (p.bot.think <= 0) {
          p.bot.think = rand(p.bot.diff.think[0], p.bot.diff.think[1]);
          if (p.role === ROLE.SKIMMER) this.botSkimmer(p); else this.botBurrower(p);
        } else if (p.role === ROLE.BURROWER) this.botTrack(p);
        press = p.bot.want; p.bot.want = {};
      }
      // humans move once per input they sent, exactly like their client predicted it. A small
      // backlog (network jitter, a server tick that ran late) is worked off two steps a tick
      // instead of being dropped, and a starved player keeps gliding on its last input.
      let moves = 1;
      if (!p.isBot) {
        moves = p.queue.length > 2 ? 2 : Math.min(1, p.queue.length);
        if (moves === 0) { p.starve = (p.starve || 0) + 1; moves = p.starve > 4 ? 1 : 0; }
        else p.starve = 0;
      }
      p.guardT = Math.max(0, p.guardT - dt);
      p.dcd = Math.max(0, p.dcd - dt);
      p.ecd = Math.max(0, p.ecd - dt);
      p.blindT = Math.max(0, p.blindT - dt);
      p.outT = Math.max(0, p.outT - dt);
      p.noiseT = Math.max(0, p.noiseT - dt);
      for (let m = 0; m < Math.max(1, moves); m++) {
        if (!p.isBot && p.queue.length && moves > 0) {
          const q = p.queue.shift();
          if (Number.isFinite(q.a)) p.input.a = q.a;
          p.input.b = q.b; p.input.brake = q.brake;
          press = q;
          if (q.s) p.ack = q.s;
        }
        if (press.w) this.tryBlink(p);
        else if (press.d) this.tryDash(p);
        if (press.f) this.tryFlare(p);
        if (press.h) this.tryThumper(p);
        if (press.e) this.tryErupt(p);
        press = {};
        if (m === 0 && p.windT > 0) {
          p.windT -= dt;
          if (p.windT <= 1e-9) { p.windT = 0; if (hunt) this.erupt(p); else p.stun = 0; }
        }
        // A catch-up step must not tick down the lock twice or let the
        // hunter swim away from the spot skimmers were warned about.
        if (p.windT > 0) { p.stun = p.windT; continue; }
        if (moves === 0) break;          // waiting for this player's next input: hold still
        const res = stepPlayer(p, p.input, dt, this.simMap);
        p.boosting = res.boosting; p.braking = !!res.braking;
      }
    }

    // Crystals are collectible from the moment they appear, including the drop.
    if (hunt || this.phase === 'drop') {
      for (const p of this.players.values()) {
        if (!p.alive || p.role !== ROLE.SKIMMER) continue;
        const reach2 = (C.PICKUP_REACH * (SIM.HULLS[p.hull].scoop || 1)) ** 2;
        for (const s of this.shards.values()) {
          if (dist2(p.x, p.y, s.x, s.y) >= reach2) continue;
          const big = s.v > 1;
          p.fuel = Math.min(K.FUEL_MAX, p.fuel + (big ? C.FUEL_BIG : C.FUEL_SMALL));
          // Bots gather crystals continuously. Let them bank partial charge
          // for a future pilot, but reserve the one-hit save for human players.
          const cap = p.isBot ? K.SHIELD_CHARGE - 1 : K.SHIELD_CHARGE;
          if (!p.shieldUsed) p.charge = Math.min(cap, p.charge + (big ? 2 : 1));
          this.setNoise(p, big ? C.NOISE_PICK_BIG : C.NOISE_PICK, C.NOISE_PICK_T);
          this.removeShard(s.id);
          this.skimEvents.push({ k: 'pick', id: p.id, x: s.x, y: s.y, big: big ? 1 : 0 });
        }
      }
    }
    if (hunt) {
      // survival points
      for (const p of this.players.values()) {
        if (!p.alive || p.role !== ROLE.SKIMMER) continue;
        p.survT += dt;
        if (p.survT >= C.PTS_SURVIVE_EVERY) { p.survT -= C.PTS_SURVIVE_EVERY; p.score += 1; this.rosterDirty = true; }
      }
      for (const t of this.thumpers) t.t -= dt;
      this.thumpers = this.thumpers.filter(t => t.t > 0);
      this.buildRipples();

      let sk = 0, bw = 0;
      for (const p of this.players.values()) if (p.alive) { if (p.role === ROLE.SKIMMER) sk++; else bw++; }
      if (bw === 0 && sk >= 2) {
        // every burrower left: someone has to hunt
        const pool = [...this.players.values()].filter(p => p.alive);
        this.makeHunter(pick(pool)); sk--; bw++;
      }
      if (sk === 0) this.endRound('burrowers');
      else if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRound('skimmers'); }

      if (this.phase === 'hunt' && this.shards.size < C.FUEL_PICKUPS) {
        const n = Math.min(C.FUEL_PICKUPS - this.shards.size, Math.ceil(12 * dt));
        for (let i = 0; i < n; i++) this.spawnShard();
      }
    }
  }

  noiseOf(p) {
    let n = p.braking ? 0.10 : p.fuel <= 0 ? C.NOISE_EMPTY : p.boosting ? (SIM.HULLS[p.hull].boostNoise || C.NOISE_BOOST) : C.NOISE_CRUISE;
    if (p.noiseT > 0) n = Math.max(n, p.noiseLvl);
    if (this.onPan(p.x, p.y)) n *= C.NOISE_GLASS_MULT;
    return n;
  }

  buildRipples() {
    const out = [];
    const add = (x, y, s) => {
      const j = (1 - s) * C.RIPPLE_JITTER;
      if (j > 0) { const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * j; x += Math.cos(a) * d; y += Math.sin(a) * d; }
      out.push([Math.round(x), Math.round(y), clamp(Math.round(s * 9), 0, 9)]);
    };
    for (const p of this.players.values()) {
      if (!p.alive || p.role !== ROLE.SKIMMER) { p.noise = 0; continue; }
      p.noise = this.noiseOf(p);
      if (p.noise > 0) add(p.x, p.y, p.noise);
    }
    for (const t of this.thumpers) add(t.x, t.y, C.NOISE_THUMPER);
    // shuffle so row order can't be used to tell thumpers from skimmers
    for (let i = out.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [out[i], out[k]] = [out[k], out[i]]; }
    this.ripples = out;
  }

  // ---------- network state ----------
  surfaced(p) { return p.role === ROLE.BURROWER && (p.windT > 0 || p.stun > 0); }

  // [id, x, y, angle, role, flags, crown]; flags: 1 dash, 2 boost, 4 surfaced, 8 windup, 16 blind
  playerRow(p) {
    const flags = (p.dashT > 0 ? 1 : 0) | (p.boosting ? 2 : 0) | (this.surfaced(p) ? 4 : 0) | (p.windT > 0 ? 8 : 0) | (p.blindT > 0 ? 16 : 0);
    return [p.id, r1(p.x), r1(p.y), Math.round(p.angle * 1000) / 1000, p.role, flags, p.crown ? 1 : 0];
  }

  viewFor(id) {
    const p = this.players.get(id);
    return p && p.alive && p.role === ROLE.BURROWER ? 'b' : 's';
  }

  // the two shared views for this tick (objects; the server stringifies each once).
  // Burrower view comes in a normal and a blinded variant (rp emptied) for flared burrowers.
  sharedViews() {
    const base = {
      t: 's', k: this.tick, ph: this.phase, tm: Math.max(0, Math.ceil(this.timeLeft)), rd: this.round, rn: this.roundsTotal,
      ll: this.lastLight, pr: this.panRadii(), sk: 0, bw: 0,
      sa: this.shardAdds.length ? this.shardAdds.slice() : undefined,
      sr: this.shardRemoves.length ? this.shardRemoves.slice() : undefined,
    };
    if (this.shardReset) { base.sa = undefined; base.sr = undefined; base.sall = this.allShards(); }
    const sRows = [], bRows = [];
    if (this.phase !== 'lobby') {
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        if (p.role === ROLE.SKIMMER) { base.sk++; sRows.push(this.playerRow(p)); }
        else { base.bw++; const row = this.playerRow(p); bRows.push(row); if (this.surfaced(p)) sRows.push(row); }
      }
    }
    if (this.phase === 'final' && this.results) base.res = this.results;
    const ev = this.events.splice(0), sev = this.skimEvents.splice(0);
    const skim = { ...base, p: sRows, th: this.thumpers.map(t => [t.x, t.y, Math.ceil(t.t * 10)]), ev: ev.concat(sev) };
    const burrow = { ...base, p: bRows, rp: this.phase === 'hunt' ? this.ripples : [], ev };
    const burrowBlind = { ...burrow, rp: [] };
    return { skim, burrow, burrowBlind };
  }

  // per-viewer extras: everything needed to predict and draw your own HUD
  privateState(id) {
    const p = this.players.get(id);
    if (!p) return null;
    return {
      ack: p.ack, role: p.role, x: p.x, y: p.y, a: p.angle, vx: p.vx, vy: p.vy, dashT: p.dashT, stun: p.stun,
      fuel: r2(p.fuel), dcd: r2(p.dcd), flares: p.flares, thumpers: p.thumpersLeft, ecd: r2(p.ecd),
      crown: p.crown ? 1 : 0, dusk: p.dusk ? 1 : 0, alive: p.alive && this.phase !== 'lobby', score: p.score,
      blind: r2(p.blindT), windup: r2(p.windT), noise: r2(p.noise),
      shield: p.role === ROLE.SKIMMER && p.alive ? (p.shieldUsed ? -1 : p.charge) : undefined,
      blinks: p.role === ROLE.SKIMMER && p.alive ? p.blinks : undefined,
      guard: p.guardT > 0 ? r2(p.guardT) : undefined,
      wake: p.role === ROLE.SKIMMER && p.alive && this.phase === 'hunt' ? this.wakesFor(p) : undefined,
      danger: p.role === ROLE.SKIMMER && p.alive && this.phase === 'hunt' ? this.dangerFor(p) : undefined,
      tr: p.role === ROLE.BURROWER && p.alive && this.phase === 'hunt' ? this.tremorsFor(p) : undefined,
    };
  }

  // Only local disturbances in the sand. A coarse grid keeps the wake
  // anonymous and distinct from surfaced player rows and minimap markers.
  wakesFor(p) {
    const wake = [];
    for (const b of this.players.values()) {
      if (!b.alive || b.role !== ROLE.BURROWER || this.surfaced(b)) continue;
      if (dist2(p.x, p.y, b.x, b.y) > 520 ** 2) continue;
      wake.push(Math.round(b.x / 16) * 16, Math.round(b.y / 16) * 16);
    }
    return wake.length ? wake : undefined;
  }

  // Coarse proximity only. No hidden positions, direction, count, or IDs.
  dangerFor(p) {
    if (this.onPan(p.x, p.y)) return 0;
    let level = 0;
    for (const b of this.players.values()) {
      if (!b.alive || b.role !== ROLE.BURROWER || b.stun > 0 && !b.windT) continue;
      const d = dist2(p.x, p.y, b.x, b.y);
      if (d < 160 ** 2) return 2;
      if (d < 320 ** 2) level = 1;
    }
    return level;
  }

  // A burrower physically feels skimmers right above it: [[id, x, y, closeness 0..9]] within
  // SENSE_RADIUS, nobody on glass, nothing while blinded. Each position wobbles slowly by up to
  // SENSE_WOBBLE so it reads as a feeling, not a radar blip.
  tremorsFor(p) {
    if (p.blindT > 0) return [];
    const out = [], R = C.SENSE_RADIUS;
    for (const q of this.players.values()) {
      if (!q.alive || q.role !== ROLE.SKIMMER) continue;
      const d2 = dist2(q.x, q.y, p.x, p.y);
      if (d2 > R * R || this.onPan(q.x, q.y)) continue;
      const h = (q.id * 2.399) % 6.283, w = this.tick * 0.07 + h;
      out.push([q.id, Math.round(q.x + Math.cos(w) * C.SENSE_WOBBLE), Math.round(q.y + Math.sin(w * 1.3) * C.SENSE_WOBBLE),
        Math.round((1 - Math.sqrt(d2) / R) * 9)]);
    }
    return out;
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
    if (this.mode !== 'party' || byId !== this.host || !s || typeof s !== 'object') return false;
    const out = { ...this.settings };
    if (typeof s.bots === 'boolean') out.bots = s.bots;
    if (Number.isFinite(s.botCount)) out.botCount = clamp(Math.round(s.botCount), 0, 7);
    if (DIFFICULTY[s.difficulty]) out.difficulty = s.difficulty;
    if ([180, 240, 300, 360].includes(s.roundSeconds)) out.roundSeconds = s.roundSeconds;
    if ([3, 5].includes(s.rounds)) out.rounds = s.rounds;
    if ([1, 2].includes(s.startHunters)) out.startHunters = s.startHunters;
    if (typeof s.sabotage === 'boolean') out.sabotage = s.sabotage;
    if (Number.isFinite(s.maxPlayers)) out.maxPlayers = clamp(Math.round(s.maxPlayers), 2, 8);
    this.settings = out;
    if (s.reroll === true) this.rerollMap();
    if (this.phase !== 'lobby') this.balanceBots();
    return true;
  }

  start(byId) {
    if (this.mode !== 'party' || byId !== this.host || this.phase !== 'lobby') return false;
    this.startMatch();
    return true;
  }

  roster() {
    return [...this.players.values()].map(p => ({
      id: p.id, name: p.name, color: p.color, bot: p.isBot, hull: p.hull,
      score: p.score, eats: p.totalEats, crown: p.id === this.crownId ? 1 : 0,
    }));
  }
}

module.exports = { Room, C, DIFFICULTY, DEFAULT_SETTINGS };
