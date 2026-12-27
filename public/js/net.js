// Netcode: client-side prediction for your own skimmer, and a snapshot
// interpolation buffer for everything else.
const SIM = window.SSSim;
const DT = 1 / 30;
const INTERP_DELAY = 0.1;      // seconds behind the newest snapshot that remote skimmers are drawn

const lerpAngle = (a, b, t) => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

export class Net {
  constructor() { this.reset(); }

  reset() {
    this.snaps = [];          // [{ time, players: Map(id -> row) }]
    this.serverTime = 0;      // estimated server clock (seconds), driven by snapshot arrivals
    this.clockOffset = null;
    this.latest = null;       // last full state message
    this.shards = new Map();  // id -> [x, y, v]
    this.pending = [];        // inputs the server hasn't acknowledged yet
    this.seq = 0;
    this.pred = null;         // predicted own skimmer
    this.err = { x: 0, y: 0 }; // visual error offset, decays to hide corrections
    this.back = { x: 0, y: 0, a: 0 }; // previous predicted step relative to the current one (for render smoothing)
    this.acc = 0;
    this.map = null;
    this.myId = null;
    this.ping = 0;
    this.lastInput = null;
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
    const players = new Map();
    for (const row of m.p) players.set(row[0], row);
    this.snaps.push({ time: t, players });
    while (this.snaps.length > 30) this.snaps.shift();
    this.latest = m;
    if (m.me) this.reconcile(m.me, players.get(this.myId));
  }

  reconcile(me, row) {
    if (!row || !row[5]) { this.pred = null; this.pending.length = 0; return; }
    const auth = { x: me.x, y: me.y, angle: me.a, shards: me.sh, dashT: me.dashT, vx: me.vx, vy: me.vy, relic: !!me.relic };
    // drop acknowledged inputs, then replay the rest on top of the server state
    while (this.pending.length && this.pending[0].s <= me.ack) this.pending.shift();
    for (const inp of this.pending) {
      if (inp.pd) auth.dashT = SIM.K.DASH_TIME;   // a dash we predicted that the server hasn't processed yet
      SIM.stepSkimmer(auth, inp, DT, this.map);
    }
    this.dashReady = me.dcd <= 0 && !this.pending.some(p => p.pd);
    if (this.pred) {
      const ex = this.pred.x - auth.x, ey = this.pred.y - auth.y;
      if (ex * ex + ey * ey > 250 * 250) { this.err.x = this.err.y = 0; this.back.x = this.back.y = 0; }   // teleport (respawn): snap
      else { this.err.x += ex; this.err.y += ey; }
    }
    this.pred = auth;
  }

  // ---- outgoing input: fixed 30 Hz steps, predicted locally the same way the server runs them
  // returns the inputs to send this frame
  update(dt, input) {
    const out = [];
    this.acc = Math.min(this.acc + dt, DT * 5);
    while (this.acc >= DT) {
      this.acc -= DT;
      const inp = { s: ++this.seq, a: input.a, b: input.b, d: input.dash, e: input.pulse };
      if (input.perk >= 0) { inp.pk = input.perk; input.perk = -1; }
      input.dash = input.pulse = false;
      if (this.pred) {
        const px = this.pred.x, py = this.pred.y, pa = this.pred.angle;
        if (inp.d && this.dashReady) { this.pred.dashT = SIM.K.DASH_TIME; this.dashReady = false; inp.pd = true; }
        SIM.stepSkimmer(this.pred, inp, DT, this.map);
        this.back.x = px - this.pred.x; this.back.y = py - this.pred.y; this.back.a = pa - this.pred.angle;
      }
      this.pending.push(inp);
      if (this.pending.length > 90) this.pending.shift();
      out.push(inp);
    }
    // decay the correction offset over ~100 ms
    const k = Math.exp(-dt * 12);
    this.err.x *= k; this.err.y *= k;
    return out;
  }

  // ---- interpolated view of every skimmer for rendering
  view(now) {
    if (!this.snaps.length) return [];
    const renderT = now - this.clockOffset - INTERP_DELAY;
    let a = this.snaps[0], b = this.snaps[this.snaps.length - 1];
    for (let i = this.snaps.length - 1; i > 0; i--) {
      if (this.snaps[i - 1].time <= renderT) { a = this.snaps[i - 1]; b = this.snaps[i]; break; }
    }
    const span = b.time - a.time;
    const t = span > 0 ? Math.max(0, Math.min(1.25, (renderT - a.time) / span)) : 1;
    const out = [];
    for (const [id, rb] of b.players) {
      const ra = a.players.get(id) || rb;
      const jump = Math.abs(ra[1] - rb[1]) + Math.abs(ra[2] - rb[2]) > 300;
      const p = {
        id, x: jump ? rb[1] : ra[1] + (rb[1] - ra[1]) * t, y: jump ? rb[2] : ra[2] + (rb[2] - ra[2]) * t,
        a: jump ? rb[3] : lerpAngle(ra[3], rb[3], Math.min(1, t)), shards: rb[4], alive: rb[5], flags: rb[6],
        respawn: rb[7], kills: rb[8], banked: rb[9],
      };
      if (id === this.myId && this.pred && rb[5]) {
        // the prediction advances in 30 Hz steps; blend between the last two so 60+ fps looks continuous
        const f = 1 - this.acc / DT;
        p.x = this.pred.x + this.back.x * f + this.err.x; p.y = this.pred.y + this.back.y * f + this.err.y;
        let ba = this.back.a; if (ba > Math.PI) ba -= Math.PI * 2; if (ba < -Math.PI) ba += Math.PI * 2;
        p.a = this.pred.angle + ba * f;
        p.flags = (p.flags & ~1) | (this.pred.dashT > 0 ? 1 : 0);
      }
      out.push(p);
    }
    return out;
  }
}
