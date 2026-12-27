// Procedural PBR texture sets (albedo, normal, roughness, metalness), all generated
// at startup: no image files. Every texture tiles seamlessly.
import * as THREE from 'three';

function hash2(x, y, seed) {
  const s = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
  return s - Math.floor(s);
}
const smooth = t => t * t * (3 - 2 * t);
const mod = (a, n) => ((a % n) + n) % n;

// value noise that repeats every `period` lattice cells
function tnoise(x, y, period, seed) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = smooth(x - x0), fy = smooth(y - y0);
  const ix0 = mod(x0, period), iy0 = mod(y0, period), ix1 = mod(x0 + 1, period), iy1 = mod(y0 + 1, period);
  const a = hash2(ix0, iy0, seed), b = hash2(ix1, iy0, seed), c = hash2(ix0, iy1, seed), d = hash2(ix1, iy1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
// fractal noise over u,v in [0,1), tileable
function fbm(u, v, base, octaves, seed, gain = 0.5) {
  let sum = 0, amp = 0.5, norm = 0, p = base;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tnoise(u * p, v * p, p, seed + o * 13);
    norm += amp; amp *= gain; p *= 2;
  }
  return sum / norm;
}

function field(size, fn) {
  const f = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) f[y * size + x] = fn(x / size, y / size, x, y);
  return f;
}

function toTexture(size, data, srgb) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

// normal map from a height field (tangent space, wraps at edges)
function normalFromHeight(size, h, strength) {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const l = h[y * size + mod(x - 1, size)], r = h[y * size + mod(x + 1, size)];
      const u = h[mod(y - 1, size) * size + x], d = h[mod(y + 1, size) * size + x];
      let nx = (l - r) * strength, ny = (u - d) * strength, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      const i = (y * size + x) * 4;
      out[i] = (nx / len * 0.5 + 0.5) * 255;
      out[i + 1] = (ny / len * 0.5 + 0.5) * 255;
      out[i + 2] = (nz / len * 0.5 + 0.5) * 255;
      out[i + 3] = 255;
    }
  }
  return toTexture(size, out, false);
}

function packGray(size, f, srgb = false) {
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const v = Math.max(0, Math.min(255, f[i] * 255));
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v; out[i * 4 + 3] = 255;
  }
  return toTexture(size, out, srgb);
}

function packColor(size, fn) {
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const [r, g, b] = fn(i);
    out[i * 4] = Math.max(0, Math.min(255, r * 255));
    out[i * 4 + 1] = Math.max(0, Math.min(255, g * 255));
    out[i * 4 + 2] = Math.max(0, Math.min(255, b * 255));
    out[i * 4 + 3] = 255;
  }
  return toTexture(size, out, true);
}

const mix = (a, b, t) => a + (b - a) * t;

// Wind-rippled sand
export function makeSand(size = 512) {
  const warp = field(size, (u, v) => fbm(u, v, 4, 3, 1));
  const grain = field(size, (u, v, x, y) => hash2(x, y, 9));
  const height = field(size, (u, v, x, y) => {
    const w = warp[y * size + x];
    const ripple = Math.sin((v * 22 + w * 3.2 + u * 2) * Math.PI * 2); // integer freqs keep it tileable
    const r = Math.pow(ripple * 0.5 + 0.5, 1.6);
    return r * 0.7 + fbm(u, v, 8, 4, 3) * 0.3 + grain[y * size + x] * 0.06;
  });
  const albedo = packColor(size, i => {
    const h = height[i], g = grain[i];
    const t = Math.min(1, h * 1.1);
    let r = mix(0.62, 0.86, t), gg = mix(0.40, 0.62, t), b = mix(0.24, 0.40, t);
    if (g > 0.985) { r *= 0.55; gg *= 0.5; b *= 0.5; }        // dark grains
    else if (g < 0.02) { r *= 1.15; gg *= 1.12; b *= 1.1; }   // bright quartz
    return [r, gg, b];
  });
  const rough = packGray(size, height.map((h, i) => 0.78 + (1 - h) * 0.12 + (grain[i] - 0.5) * 0.1));
  return { map: albedo, normalMap: normalFromHeight(size, height, 6), roughnessMap: rough };
}

// Layered sandstone for spires and boulders
export function makeRock(size = 512) {
  const n1 = field(size, (u, v) => fbm(u, v, 4, 5, 21));
  const cracks = field(size, (u, v) => 1 - Math.abs(fbm(u, v, 6, 3, 33) * 2 - 1));
  const height = field(size, (u, v, x, y) => {
    const i = y * size + x;
    const strata = Math.sin((v * 12 + n1[i] * 1.5) * Math.PI * 2) * 0.5 + 0.5;
    return strata * 0.35 + n1[i] * 0.5 - Math.pow(cracks[i], 12) * 0.5;
  });
  const albedo = packColor(size, i => {
    const v = Math.floor(i / size) / size;
    const band = Math.sin((v * 12 + n1[i] * 1.5) * Math.PI * 2) * 0.5 + 0.5;
    const r = mix(0.42, 0.66, band) * (0.8 + n1[i] * 0.4);
    const g = mix(0.24, 0.40, band) * (0.8 + n1[i] * 0.4);
    const b = mix(0.16, 0.26, band) * (0.8 + n1[i] * 0.4);
    const crack = 1 - Math.pow(cracks[i], 10) * 0.6;
    return [r * crack, g * crack, b * crack];
  });
  const rough = packGray(size, height.map(h => 0.72 + (1 - h) * 0.2));
  return { map: albedo, normalMap: normalFromHeight(size, height, 9), roughnessMap: rough };
}

// Painted metal hull plating: panel seams, rivets, worn edges
export function makeHull(size = 256) {
  const wear = field(size, (u, v) => fbm(u, v, 8, 4, 51));
  const scratch = field(size, (u, v, x, y) => tnoise(u * 4, v * 64, 64, 61));
  const height = field(size, (u, v, x, y) => {
    const gx = (u * 4) % 1, gy = (v * 3 + (Math.floor(u * 4) % 2) * 0.5) % 1;
    const seam = Math.min(gx, 1 - gx, gy, 1 - gy);
    let h = seam < 0.025 ? 0 : 1;
    const rx = (u * 16) % 1, ry = (v * 12) % 1;
    if (seam > 0.025 && seam < 0.06 && Math.hypot(rx - 0.5, ry - 0.5) < 0.18) h = 1.15; // rivets
    return h;
  });
  // edge wear: paint chips away along panel seams and rivets first, exposing bare metal
  const seamDist = field(size, (u, v) => {
    const gx = (u * 4) % 1, gy = (v * 3 + (Math.floor(u * 4) % 2) * 0.5) % 1;
    return Math.min(gx, 1 - gx, gy, 1 - gy);
  });
  const chip = field(size, (u, v) => fbm(u, v, 16, 3, 91));
  const bare = seamDist.map((d, i) => {
    const edge = Math.max(0, 1 - d / 0.09);                  // 1 at the seam, 0 a little away
    return (edge * 0.9 + wear[i] * 0.5) * chip[i] > 0.42 ? 1 : 0;
  });
  const albedo = packColor(size, i => {
    const w = wear[i], s = scratch[i];
    let c = 0.92 - (w > 0.62 ? (w - 0.62) * 1.0 : 0) - (s > 0.85 ? 0.08 : 0);
    if (bare[i]) c = 1.0;                                    // bright bare metal
    if (height[i] === 0) c *= 0.62;                          // grime in the seams
    return [c, c, c];
  });
  const rough = packGray(size, wear.map((w, i) => bare[i] ? 0.18 + (scratch[i] > 0.7 ? 0.15 : 0) : 0.3 + w * 0.3 + (scratch[i] > 0.8 ? 0.2 : 0) + (height[i] === 0 ? 0.3 : 0)));
  const metal = packGray(size, wear.map((w, i) => (bare[i] || w > 0.66 ? 1 : 0.3)));
  return { map: albedo, normalMap: normalFromHeight(size, height, 2.5), roughnessMap: rough, metalnessMap: metal };
}

// Gentle undulation for the glass pans (distorts the reflection)
export function makeGlassNormal(size = 256) {
  const h = field(size, (u, v) => fbm(u, v, 3, 4, 71) + Math.sin((u * 6 + fbm(u, v, 2, 2, 81)) * Math.PI * 2) * 0.05);
  return normalFromHeight(size, h, 10);
}

// soft radial glow sprite (shard light pools on the ground)
export function makeGlow(size = 128) {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.hypot(x / size - 0.5, y / size - 0.5) * 2;
    const a = Math.max(0, 1 - d) ** 2.2;
    const i = (y * size + x) * 4;
    out[i] = out[i + 1] = out[i + 2] = 255; out[i + 3] = a * 255;
  }
  const t = new THREE.DataTexture(out, size, size, THREE.RGBAFormat);
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// Lens dirt: faint smudges, dust specks and a couple of wipe streaks. Only the bloom is
// multiplied by it, so it shows up when something bright is on screen.
export function makeLensDirt(size = 256) {
  let seed = 1337;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const img = new Float32Array(size * size);
  const blob = (cx, cy, r, a) => {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(size - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(size - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy) / r;
      if (d < 1) img[y * size + x] += a * (1 - d * d) * (0.6 + 0.4 * (d > 0.75 ? 1 : 0));   // rings brighter at the edge
    }
  };
  for (let i = 0; i < 40; i++) blob(rnd() * size, rnd() * size, 8 + rnd() * 34, 0.08 + rnd() * 0.12);
  for (let i = 0; i < 260; i++) blob(rnd() * size, rnd() * size, 1 + rnd() * 3, 0.25 + rnd() * 0.5);
  for (let k = 0; k < 3; k++) {                                     // wipe streaks
    let x = rnd() * size, y = rnd() * size; const a = rnd() * Math.PI;
    for (let s = 0; s < 120; s++) { blob(x, y, 6, 0.025); x += Math.cos(a) * 1.5; y += Math.sin(a) * 1.5 + Math.sin(s * 0.08) * 0.6; }
  }
  for (let i = 0; i < size * size; i++) img[i] += fbm((i % size) / size, Math.floor(i / size) / size, 4, 4, 101) * 0.18;
  return packGray(size, img.map(v => Math.min(1, v)));
}
