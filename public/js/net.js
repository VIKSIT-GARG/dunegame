// Netcode: client-side prediction for your own player (skimmer or burrower), and a
// snapshot interpolation buffer for everything else the server lets you see.
const SIM = globalThis.SSSim;
const DT = 1 / SIM.K.TICK_RATE;
const INTERP_DELAY = 0.1;      // seconds behind the newest snapshot that remote players are drawn
// server rule constants the prediction needs (docs/hunger-spec.md)
const DASH_COST = SIM.K.DASH_COST;
const ERUPT_WINDUP = SIM.K.ERUPT_WINDUP;

const lerpAngle = (a, b, t) => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

export class Net {
  constructor() { this.reset(); }

  reset() {
    this.snaps = [];          // [{ time, tick, players: Map(id -> row) }]
    this.clockOffset = null;
    this.latest = null;       // last full state message
    this.shards = new Map();  // id -> [x, y, v]
    this.pending = [];        // inputs the server hasn't acknowledged yet
    this.seq = 0;
    this.pred = null;         // predicted own player
    this.me = null;           // last private `me`
    this.role = 0;
    this.err = { x: 0, y: 0 }; // visual error offset, decays to hide corrections
    this.lastUpdate = null;
    this.acc = 0;
    this.map = null;
    this.simMap = null; this.simPr = null; this.simBase = null;
    this.myId = null;
    this.ping = 0;
    this.dashReady = false;
    this.eruptReady = false;
    this.strike = null;
    this.boosting = false;
    this.fresh = new Map();    // id -> tick the row (re)appeared at: never interpolate from before it
  }

  setShards(flat) {
    this.shards.clear();
    for (let i = 0; i < flat.length; i += 4) this.shards.set(flat[i], [flat[i + 1], flat[i + 2], flat[i + 3]]);
  }

  // ---- incoming state
  onState(m, now) {
    if (m.sall) this.setShards(m.sall);
    if (m.sr) for (const id of m.sr) this.shards.delete(id);
    if (m.sa) for (let i = 0; i < m.sa.length; i += 4) this.shards.set(m.sa[i], [m.sa[i + 1], m.sa[i + 2], m.sa[i + 3]]);
    const t = m.k * DT;
    // smooth clock: track the minimum offset (least delayed packet) and drift slowly
    const off = now - t;
    if (this.clockOffset === null || off < this.clockOffset) this.clockOffset = off;
    else this.clockOffset += (off - this.clockOffset) * 0.02;
    const prev = this.snaps.length ? this.snaps[this.snaps.length - 1] : null;
    const players = new Map();
    for (const row of m.p || []) {
      players.set(row[0], row);
      // (re)appeared, or changed role: this snapshot is the first trustworthy position
      const pr = prev && prev.players.get(row[0]);
      if (!pr || pr[4] !== row[4]) this.fresh.set(row[0], m.k);
    }
    // A teleport is a discontinuity even when a wall shortens the jump.
    for (const ev of m.ev || []) if (ev.k === 'blink') this.fresh.set(ev.id, m.k);
    if (this.fresh.size > 64) for (const [id, k] of this.fresh) if (k < m.k - 300) this.fresh.delete(id);
    this.snaps.push({ time: t, tick: m.k, players });
    while (this.snaps.length > 30) this.snaps.shift();
    this.latest = m;
    this.updatePredMap(m.pr);
    if (m.me) this.reconcile(m.me, m.ph, now);
  }

  // the server steps movement with the current (cracking) pan radii, not welcome.map's originals
  updatePredMap(pr) {
    if (!this.map) return;
    if (!pr) { this.simMap = this.map; return; }
    if (this.simMap && this.simPr && pr.length === this.simPr.length && pr.every((r, i) => r === this.simPr[i]) && this.simBase === this.map) return;
    this.simPr = pr.slice(); this.simBase = this.map;
    this.simMap = { obstacles: this.map.obstacles, pans: this.map.pans.map((p, i) => ({ ...p, r: pr[i] ?? p.r })) };
  }

  reconcile(me, ph, now) {
    const prevRole = this.me ? this.me.role : null;
    this.me = me;
    this.role = me.role | 0;
    // Only predict the windup. Acknowledgement, interruption and hit
    // resolution always come from the server.
    if (!me.alive || me.role !== 1 || ph !== 'hunt' || me.ecd > 0 ||
        (this.strike && me.ack >= this.strike.seq && !me.windup)) this.strike = null;
    if (!me.alive || (ph !== 'hunt' && ph !== 'drop')) {
      this.pred = this.lastUpdate = null;
      this.pending.length = this.acc = 0;
      this.boosting = false;
      return;
    }
    if (this.lastUpdate === null) this.lastUpdate = now;
    const auth = {
      blinks: me.blinks || 0, role: me.role | 0, x: me.x, y: me.y, angle: me.a, fuel: me.fuel || 0, dashT: me.dashT || 0, stun: me.stun || 0,
      vx: me.vx || 0, vy: me.vy || 0, crown: me.crown ? 1 : 0, dusk: me.dusk ? 1 : 0,
    };
    // drop acknowledged inputs, then replay the rest on top of the server state
    while (this.pending.length && this.pending[0].s <= me.ack) this.pending.shift();
    for (const inp of this.pending) {
      // The server pins the strike location even while draining a backlog.
      if (auth.role === 1 && me.windup > 0) break;
      if (inp.w) SIM.blink(auth, inp.a, this.simMap || this.map);
      if (inp.pd && auth.role === 0) SIM.launchDash(auth, inp.a);
      if (inp.pe && auth.role === 1 && !me.ecd) auth.stun = Math.max(auth.stun, ERUPT_WINDUP);
      SIM.stepPlayer(auth, inp, DT, this.simMap || this.map);
    }
    const hunting = ph === 'hunt';
    this.dashReady = auth.role === 0 && (hunting || ph === 'drop') && me.dcd <= 0 && auth.fuel >= DASH_COST && !this.pending.some(p => p.pd);
    this.eruptReady = auth.role === 1 && hunting && me.ecd <= 0 && (me.stun || 0) <= 0 && !this.pending.some(p => p.pe);
    if (this.pred && prevRole === auth.role) {
      const ex = this.pred.x - auth.x, ey = this.pred.y - auth.y;
      if (auth.blinks !== this.pred.blinks || ex * ex + ey * ey > 250 * 250) { this.err.x = this.err.y = 0; }   // teleport (respawn): snap
      else { this.err.x += ex; this.err.y += ey; }
    } else { this.err.x = this.err.y = 0; }   // first state or eaten: snap
    this.pred = auth;
  }

  // ---- outgoing input: fixed 30 Hz steps, predicted locally the same way the server runs them.
  // Pressed flags (dash, flare, thumper, erupt) stay latched in `input` until a step carries them,
  // so a tap between two steps is never lost. Returns the inputs to send this frame.
  update(now, input) {
    const urgent = input.erupt && this.eruptReady && this.pred?.role === 1;
    if (this.lastUpdate === null || now < this.lastUpdate || (now === this.lastUpdate && !urgent)) return [];
    const dt = now - this.lastUpdate;
    this.lastUpdate = now;
    const out = [];
    // The timer and renderer share one monotonic clock. Beyond four missed
    // ticks the server already glides on the last input (e.g. a background tab).
    this.acc += Math.min(dt, DT * 4);
    // Borrow the next tick on press. Its time is paid back before the next
    // movement packet, preserving the 30 Hz simulation and sequence numbers.
    while (this.acc + 1e-9 >= DT || (urgent && !out.length)) {
      this.acc -= DT;
      if (Math.abs(this.acc) < 1e-9) this.acc = 0;
      const inp = { s: ++this.seq, a: input.a, b: !!input.b, brake: !!input.brake, d: !!input.dash && !input.blink, w: !!input.blink, f: !!input.flare, h: !!input.thump, e: !!input.erupt };
      input.dash = input.blink = input.flare = input.thump = input.erupt = false;
      if (inp.w) {
        const { x, y } = this.pred;
        if (SIM.blink(this.pred, inp.a, this.simMap || this.map)) {
          this.err.x = this.err.y = 0;
          inp.jump = { x, y, tx: this.pred.x, ty: this.pred.y };
        }
      }
      if (inp.d && this.dashReady) {
        SIM.launchDash(this.pred, inp.a);
        this.dashReady = false; inp.pd = true;
      }
      if (inp.e && this.eruptReady) {
        this.strike = { seq: inp.s, start: now };
        this.pred.stun = Math.max(this.pred.stun, ERUPT_WINDUP);
        this.eruptReady = false;
        inp.pe = true;
      }
      if (this.strike) this.pred.stun = Math.max(this.pred.stun, DT);
      const r = SIM.stepPlayer(this.pred, inp, DT, this.simMap || this.map);
      this.boosting = !!r.boosting;
      this.pending.push(inp);
      if (this.pending.length > 90) this.pending.shift();
      out.push(inp);
    }
    // decay the correction offset over ~100 ms
    const k = Math.exp(-dt * 12);
    this.err.x *= k; this.err.y *= k;
    return out;
  }

  windup(now) {
    if (!this.strike) return this.me?.windup || 0;
    // Keep the ring closed until confirmation, even on a slow connection.
    return Math.max(0.001, Math.min(this.me?.windup || ERUPT_WINDUP,
      ERUPT_WINDUP - (now - this.strike.start)));
  }

  // ---- interpolated view of every visible player for rendering
  // returns [{ id, x, y, a, role, flags, crown }]
  view(now, input) {
    if (!this.snaps.length) return [];
    const renderT = now - this.clockOffset - INTERP_DELAY;
    let a = this.snaps[0], b = this.snaps[this.snaps.length - 1];
    if (renderT < a.time) b = a;
    for (let i = this.snaps.length - 1; i > 0; i--) {
      if (this.snaps[i - 1].time <= renderT) { a = this.snaps[i - 1]; b = this.snaps[i]; break; }
    }
    const span = b.time - a.time;
    const t = span > 0 ? Math.max(0, Math.min(1.25, (renderT - a.time) / span)) : 1;
    const out = [];
    let mine = false;
    for (const [id, rb] of b.players) {
      let ra = a.players.get(id);
      // no interpolation from a position the row had before it vanished (or before a role switch)
      const fresh = this.fresh.get(id);
      if (!ra || (fresh !== undefined && fresh > a.tick) || ra[4] !== rb[4]) ra = rb;
      const jump = Math.abs(ra[1] - rb[1]) + Math.abs(ra[2] - rb[2]) > 300;
      const p = {
        id, x: jump ? rb[1] : ra[1] + (rb[1] - ra[1]) * t, y: jump ? rb[2] : ra[2] + (rb[2] - ra[2]) * t,
        a: jump ? rb[3] : lerpAngle(ra[3], rb[3], Math.min(1, t)), role: rb[4], flags: rb[5], crown: rb[6] || 0,
      };
      if (id === this.myId) { mine = true; this.applyPred(p, input); }
      out.push(p);
    }
    // our own row can be missing from the view (e.g. a submerged burrower in a skimmer view): use the prediction
    if (!mine && this.pred && this.myId !== null) {
      const p = { id: this.myId, x: 0, y: 0, a: 0, role: this.pred.role, flags: 0, crown: this.pred.crown };
      this.applyPred(p, input);
      out.push(p);
    }
    return out;
  }

  applyPred(p, input) {
    if (!this.pred) return;
    // Preview the fraction of the upcoming tick using current controls. Never
    // mutate the replay base or consume a latched ability from the render path.
    const next = { ...this.pred };
    if (input && !this.strike && this.acc > 0) SIM.stepPlayer(next, input, DT, this.simMap || this.map);
    const f = Math.max(0, this.acc / DT);
    p.x = this.pred.x + (next.x - this.pred.x) * f + this.err.x;
    p.y = this.pred.y + (next.y - this.pred.y) * f + this.err.y;
    p.a = lerpAngle(this.pred.angle, next.angle, f);
    p.role = this.pred.role;
    if (p.role === 1) {
      const flags = this.snaps.at(-1)?.players.get(this.myId)?.[5] || 0;
      p.flags = this.strike ? flags | 12 : flags;
    }
    if (p.role === 0) p.flags = (p.flags & ~3) | (this.pred.dashT > 0 ? 1 : 0) | (this.boosting ? 2 : 0);
  }
}
