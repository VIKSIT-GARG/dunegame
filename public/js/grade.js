// Colour grading baked into 3D LUTs. Each mood is a set of display-space grading
// parameters; it's baked once into a 32³ table, and the live LUT is a blend of the
// moods the game is in (calm dusk, final minute / last light, storm, victory, death,
// and the burrower's blind view).
import * as THREE from 'three';

export const LUT_SIZE = 32;

const MOODS = {
  calm:    { contrast: 1.09, sat: 1.08, mul: [1, 1, 1],         lift: 0,     gain: 1,    shadow: [-0.55, 0.19, 0.68], high: [0.52, 0.36, -0.24] },
  final:   { contrast: 1.2,  sat: 1.2,  mul: [1.02, 0.98, 1.0], lift: -0.01, gain: 1.02, shadow: [-0.6, 0.0, 0.85],   high: [0.6, 0.2, -0.35] },
  storm:   { contrast: 1.28, sat: 1.1,  mul: [1.22, 0.86, 0.62], lift: -0.035, gain: 1.0, shadow: [0.25, -0.05, -0.25], high: [0.55, 0.12, -0.45] },
  victory: { contrast: 1.04, sat: 1.22, mul: [1.04, 1.0, 0.94], lift: 0.03,  gain: 1.06, shadow: [-0.15, 0.05, 0.3],  high: [0.7, 0.35, -0.2] },
  death:   { contrast: 1.0,  sat: 0.15, mul: [0.95, 0.98, 1.05], lift: 0,    gain: 0.6,  shadow: [-0.2, 0.0, 0.35],   high: [0, 0, 0] },
  // the burrower's sense of the world: crushed blacks, cold mids, heat kept in the highlights
  blind:   { contrast: 1.3,  sat: 0.75, mul: [0.94, 1.0, 1.1], lift: -0.012, gain: 1.04, shadow: [-0.45, 0.2, 0.7], high: [0.5, 0.18, -0.25] },
};
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function bake(m) {
  const N = LUT_SIZE, out = new Float32Array(N * N * N * 3);
  let o = 0;
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    let c = [r / (N - 1), g / (N - 1), b / (N - 1)];
    c = c.map((v, i) => v * m.mul[i]);
    c = c.map(v => (v - 0.5) * m.contrast + 0.5);
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    c = c.map(v => l + (v - l) * m.sat);
    const sh = 1 - smooth(0, 0.55, l), hi = smooth(0.45, 1, l);
    c = c.map((v, i) => v + m.shadow[i] * 0.07 * sh + m.high[i] * 0.06 * hi);
    c = c.map(v => m.lift + v * (m.gain - m.lift));
    // Roll bright sand and exhaust into white smoothly in the two flight
    // grades. Leave the burrower's thermal palette and end screens independent.
    if (m === MOODS.calm || m === MOODS.final) {
      c = c.map(v => v <= 0.82 ? v : 1 - 0.18 * Math.exp((0.82 - v) / 0.18));
    }
    out[o++] = c[0]; out[o++] = c[1]; out[o++] = c[2];
  }
  return out;
}

export class MoodLUT {
  constructor() {
    this.base = Object.fromEntries(Object.entries(MOODS).map(([k, m]) => [k, bake(m)]));
    const N = LUT_SIZE;
    this.data = new Uint8Array(N * N * N * 4);
    this.texture = new THREE.Data3DTexture(this.data, N, N, N);
    this.texture.format = THREE.RGBAFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = this.texture.wrapT = this.texture.wrapR = THREE.ClampToEdgeWrapping;
    this.texture.unpackAlignment = 1;
    this.weights = { final: -1, storm: -1, victory: -1, death: -1, blind: -1 };
    this.update({ final: 0, storm: 0, victory: 0, death: 0, blind: 0 });
  }

  // weights in 0..1, applied in order on top of calm: final minute, storm, victory, death, blind
  update(w) {
    const keys = ['final', 'storm', 'victory', 'death', 'blind'];
    for (const k of keys) if (!(w[k] >= 0)) w[k] = 0;
    if (keys.every(k => Math.abs(w[k] - this.weights[k]) < 0.004)) return false;
    keys.forEach(k => { this.weights[k] = w[k]; });
    const B = this.base, d = this.data, n = LUT_SIZE ** 3;
    const wf = w.final, ws = w.storm, wv = w.victory, wd = w.death, wb = w.blind;
    for (let i = 0, j = 0, o = 0; i < n; i++, o += 4) {
      for (let ch = 0; ch < 3; ch++, j++) {
        let v = B.calm[j];
        if (wf) v += (B.final[j] - v) * wf;
        if (ws) v += (B.storm[j] - v) * ws;
        if (wv) v += (B.victory[j] - v) * wv;
        if (wd) v += (B.death[j] - v) * wd;
        if (wb) v += (B.blind[j] - v) * wb;
        d[o + ch] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
      }
      d[o + 3] = 255;
    }
    this.texture.needsUpdate = true;
    return true;
  }
}
